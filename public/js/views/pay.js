/**
 * 顾客付款页（#/pay/PAY...）
 *
 * 收银台选择「扫码支付 → 出示收款码」后，顾客用手机扫描二维码即可打开本页：
 * 页面展示门店与应付金额，顾客选择微信 / 支付宝并点击支付。
 * 演示环境通过 POST /api/payments/:payNo/confirm 模拟支付网关回调，
 * 收银台轮询到已支付状态后自动完成下单。
 */
import { api } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml, fmtMoney, toast } from '../utils.js';

export async function render(container, ctx) {
  const payNo = ctx.payNo;
  // 付款链接中的密钥 k：未登录的顾客凭它查询与确认这一笔收款单
  const paySecret = ctx.secret || '';
  const keyQuery = paySecret ? `?k=${encodeURIComponent(paySecret)}` : '';
  const store = ctx.meta?.store || { name: '巷口小卖部', station: '收银台 01' };

  let payment = null;
  let loadError = '';
  let confirming = '';
  let deadline = 0;
  let pollTimer = null;
  let tickTimer = null;
  let refreshing = false;
  let disposed = false;

  container.innerHTML = `<div class="paypage" id="paypage"></div>`;
  const root = container.querySelector('#paypage');
  root.innerHTML = `
    <div class="paypage__loading">
      <span class="spinner"></span>
      <span>正在读取收款信息…</span>
    </div>`;

  function clearTimers() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  }

  function formatRemain(ms) {
    const sec = Math.max(0, Math.ceil(ms / 1000));
    return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
  }

  function brandHtml() {
    return `
      <div class="paypage__brand">
        <span class="paypage__brand-mark">
          <svg width="24" height="24" viewBox="0 0 32 32" fill="none" aria-hidden="true">
            <path d="M7 11h18l2 15H5L7 11Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
            <path d="M11 11a5 5 0 0 1 10 0" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
            <circle cx="16" cy="18.5" r="2" fill="currentColor"/>
          </svg>
        </span>
        <span class="paypage__brand-text"><b>小满零售</b><small>安全 · 快捷 · 免排队</small></span>
      </div>`;
  }

  function errorCardHtml(title, message) {
    return `
      ${brandHtml()}
      <div class="paypage__card paypage__card--center">
        <div class="paypage__state-icon is-warn">${icon('alert', 30)}</div>
        <h2 class="paypage__state-title">${escapeHtml(title)}</h2>
        <p class="paypage__state-desc">${escapeHtml(message)}</p>
        <button type="button" class="btn btn--primary paypage__wide-btn" data-pay-reload>${icon('refresh', 16)}重新查询</button>
      </div>`;
  }

  function renderPending() {
    return `
      ${brandHtml()}
      <div class="paypage__card">
        <div class="paypage__merchant">
          <span class="paypage__merchant-icon">${icon('store', 19)}</span>
          <div class="paypage__merchant-text">
            <b>${escapeHtml(store.name)}</b>
            <small>${escapeHtml(store.station)} · 扫码付款</small>
          </div>
          <span class="paypage__badge">待支付</span>
        </div>
        <div class="paypage__label">应付金额</div>
        <div class="paypage__amount"><small>¥</small>${fmtMoney(payment.amount_cents, { symbol: false })}</div>
        <div class="paypage__timer">
          ${icon('clock', 14)}
          <span>请在 <b id="pay-countdown" class="num">--:--</b> 内完成支付</span>
        </div>
        <div class="paypage__methods">
          <button type="button" class="paypage__pay paypage__pay--wechat" data-pay-channel="wechat" ${confirming ? 'disabled' : ''}>
            <span class="paypage__pay-glyph">微</span>
            <span class="paypage__pay-text"><b>微信支付</b><small>${confirming === 'wechat' ? '正在确认支付…' : '推荐使用'}</small></span>
            ${confirming === 'wechat' ? '<span class="btn-spinner"></span>' : icon('chevron-right', 18)}
          </button>
          <button type="button" class="paypage__pay paypage__pay--alipay" data-pay-channel="alipay" ${confirming ? 'disabled' : ''}>
            <span class="paypage__pay-glyph">支</span>
            <span class="paypage__pay-text"><b>支付宝</b><small>${confirming === 'alipay' ? '正在确认支付…' : '花呗 / 余额可用'}</small></span>
            ${confirming === 'alipay' ? '<span class="btn-spinner"></span>' : icon('chevron-right', 18)}
          </button>
        </div>
        <p class="paypage__note">${icon('info', 13)} 点击即完成付款授权（演示环境模拟支付，不会产生真实扣款）。</p>
        <div class="paypage__foot"><span>收款单号</span><span class="num">${escapeHtml(payment.pay_no)}</span></div>
      </div>`;
  }

  function renderSuccess() {
    const consumed = payment.status === 'consumed';
    const channelLabel = payment.channel === 'alipay' ? '支付宝' : '微信支付';
    return `
      ${brandHtml()}
      <div class="paypage__card paypage__card--center">
        <div class="paypage__state-icon is-ok">${icon('check', 34)}</div>
        <h2 class="paypage__state-title">支付成功</h2>
        <div class="paypage__state-amount"><small>¥</small>${fmtMoney(payment.amount_cents, { symbol: false })}</div>
        <div class="paypage__state-desc">
          ${consumed
            ? `收银台已确认，订单 ${escapeHtml(payment.order_no || '')} 已完成，感谢惠顾！`
            : '已通知收银台，请稍候，收银员马上为您出票'}
        </div>
        <div class="paypage__receipt">
          <div><span>付款方式</span><b>${channelLabel}</b></div>
          <div><span>收款门店</span><b>${escapeHtml(store.name)}</b></div>
          <div><span>收款单号</span><b class="num">${escapeHtml(payment.pay_no)}</b></div>
          <div><span>支付时间</span><b class="num">${escapeHtml((payment.paid_at || '').slice(11, 19) || '—')}</b></div>
        </div>
        <p class="paypage__note">${icon('sparkles', 13)} 请保留本页面，如需小票可向收银员索取。</p>
      </div>`;
  }

  function renderClosed() {
    const map = {
      cancelled: {
        title: '收款已取消',
        desc: '收银员已取消本次收款，如仍需付款请联系收银员重新发起。',
        icon: 'x',
      },
      expired: {
        title: '收款码已过期',
        desc: '为保障资金安全，收款码超过有效期会自动失效，请让收银员刷新收款码后重新扫码。',
        icon: 'clock',
      },
      refunded: {
        title: '该笔收款已退回',
        desc: '本次收款未完成，款项已原路退回，如需帮助请联系收银员。',
        icon: 'refresh',
      },
    };
    const info = map[payment.status] || map.expired;
    return `
      ${brandHtml()}
      <div class="paypage__card paypage__card--center">
        <div class="paypage__state-icon is-warn">${icon(info.icon, 30)}</div>
        <h2 class="paypage__state-title">${info.title}</h2>
        <p class="paypage__state-desc">${info.desc}</p>
        <div class="paypage__foot paypage__foot--center"><span class="num">${escapeHtml(payment.pay_no)}</span></div>
        <button type="button" class="btn btn--ghost paypage__wide-btn" data-pay-reload>${icon('refresh', 16)}重新查询</button>
      </div>`;
  }

  function paint() {
    if (disposed) return;
    if (!payment) {
      root.innerHTML = errorCardHtml('无法查看收款单', loadError || '请确认扫码链接是否完整，或让收银员重新生成收款码。');
      return;
    }
    const s = payment.status;
    if (s === 'pending') root.innerHTML = renderPending();
    else if (s === 'paid' || s === 'consumed') root.innerHTML = renderSuccess();
    else if (s === 'cancelled' || s === 'expired' || s === 'refunded') root.innerHTML = renderClosed();
    else root.innerHTML = errorCardHtml('暂时无法查看收款信息', '请让收银员重新生成收款码后再试。');
    updateCountdown();
  }

  function updateCountdown() {
    const el = root.querySelector('#pay-countdown');
    if (!el || !payment || payment.status !== 'pending') return;
    const remain = deadline - Date.now();
    el.textContent = formatRemain(remain);
    el.classList.toggle('is-low', remain <= 15000);
    if (remain <= 0) refreshStatus();
  }

  function applyPayment(next) {
    if (!next) return;
    payment = next;
    if (next.status === 'pending') {
      const remainMs = (next.expires_in || 0) * 1000;
      if (!deadline || Math.abs((deadline - Date.now()) - remainMs) > 2500) {
        deadline = Date.now() + remainMs;
      }
    }
    paint();
    manageTimers();
  }

  function manageTimers() {
    if (!payment) return;
    const s = payment.status;
    if (s === 'pending') {
      if (!tickTimer) tickTimer = setInterval(updateCountdown, 250);
      if (!pollTimer) {
        pollTimer = setInterval(() => { refreshStatus(); }, 1500);
      }
    } else if (s === 'paid') {
      if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
      if (!pollTimer) pollTimer = setInterval(() => { refreshStatus(); }, 1500);
    } else {
      clearTimers();
    }
  }

  async function refreshStatus() {
    // 定时轮询与倒计时归零都会触发刷新，避免并发重复请求；
    // 轮询不设次数上限：收款单过期/取消/完成时服务端状态会自动让计时器停止
    if (disposed || refreshing) return;
    refreshing = true;
    try {
      const res = await api.get(`/api/payments/${encodeURIComponent(payNo)}${keyQuery}`);
      if (disposed) return;
      const next = res.payment;
      const changed = !payment || payment.status !== next.status || payment.channel !== next.channel || payment.order_no !== next.order_no;
      if (next.status === 'pending' && payment && payment.status === 'pending' && !changed) {
        // 仍待支付：仅校准倒计时
        deadline = Date.now() + (next.expires_in || 0) * 1000;
        return;
      }
      if (changed) applyPayment(next);
    } catch (err) {
      if (disposed) return;
      if (err.status === 404) {
        clearTimers();
        payment = null;
        loadError = '收款单不存在或已失效，请让收银员重新生成收款码。';
        paint();
      }
    } finally {
      refreshing = false;
    }
  }

  async function load() {
    try {
      const res = await api.get(`/api/payments/${encodeURIComponent(payNo)}${keyQuery}`);
      if (disposed) return;
      applyPayment(res.payment);
      if (!['pending', 'paid'].includes(res.payment.status)) clearTimers();
    } catch (err) {
      if (disposed) return;
      payment = null;
      loadError = err.status === 404
        ? '收款单不存在或已失效，请让收银员重新生成收款码。'
        : (err.status === 401 ? (err.message || '收款链接无效或已失效，请重新扫描收银台的收款码。') : (err.message || '网络异常，请稍后重试'));
      paint();
    }
  }

  async function confirmPay(channel) {
    if (confirming || !payment || payment.status !== 'pending') return;
    confirming = channel;
    paint();
    try {
      const res = await api.post(`/api/payments/${encodeURIComponent(payNo)}/confirm`, { channel, k: paySecret });
      if (disposed) return;
      confirming = '';
      applyPayment(res.payment);
    } catch (err) {
      if (disposed) return;
      confirming = '';
      toast(err.message || '支付失败，请重试', 'error', 2800);
      await refreshStatus();
    }
  }

  root.addEventListener('click', (event) => {
    const payBtn = event.target.closest('[data-pay-channel]');
    if (payBtn) {
      confirmPay(payBtn.dataset.payChannel);
      return;
    }
    if (event.target.closest('[data-pay-reload]')) {
      payment = null;
      loadError = '';
      root.innerHTML = `
        <div class="paypage__loading"><span class="spinner"></span><span>正在重新查询…</span></div>`;
      deadline = 0;
      pollTimer = null;
      tickTimer = null;
      load();
    }
  });

  await load();

  return function cleanup() {
    disposed = true;
    clearTimers();
  };
}
