import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  escapeHtml, fmtMoney, fmtDateTime, fmtDateTimeFull, PAYMENTS, openModal, confirmDialog, toast, printReceipt, debounce,
} from '../utils.js';

const STATUS_TABS = [
  { key: 'all', label: '全部' },
  { key: 'completed', label: '已完成' },
  { key: 'refunded', label: '已退款' },
];

const RANGE_TABS = [
  { key: 'today', label: '今日' },
  { key: '7d', label: '近 7 天' },
  { key: '30d', label: '近 30 天' },
  { key: 'all', label: '全部' },
];

export async function render(container, ctx) {
  const filters = { status: 'all', range: '7d', q: '' };
  let requestSeq = 0;

  container.innerHTML = `
    <div class="page-stack">
      <div class="page-toolbar">
        <div class="toolbar__group">
          <div class="segmented" id="order-status-tabs" role="tablist" aria-label="订单状态筛选">
            ${STATUS_TABS.map((t) => `<button type="button" class="${t.key === filters.status ? 'is-active' : ''}" data-status="${t.key}">${t.label}</button>`).join('')}
          </div>
          <div class="segmented segmented--plain" id="order-range-tabs" role="tablist" aria-label="订单时间范围">
            ${RANGE_TABS.map((t) => `<button type="button" class="${t.key === filters.range ? 'is-active' : ''}" data-range="${t.key}">${t.label}</button>`).join('')}
          </div>
        </div>
        <div class="search-field">
          <span class="search-field__icon">${icon('search', 16)}</span>
          <input type="text" id="orders-search" class="search-field__input" placeholder="搜索订单号、会员或商品…" autocomplete="off" aria-label="搜索订单">
        </div>
      </div>

      <div class="table-card">
        <div class="table-card__head">
          <div class="table-card__summary" id="orders-summary">正在加载订单…</div>
          <span class="table-card__hint">${icon('info', 14)} 点击任意订单查看明细，已完成订单支持整单退款</span>
        </div>
        <div class="table-wrap">
          <table class="data-table orders-table">
            <thead>
              <tr>
                <th>订单号</th>
                <th>下单时间</th>
                <th>商品</th>
                <th>会员</th>
                <th>支付方式</th>
                <th class="text-right">实收金额</th>
                <th>状态</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody id="orders-tbody">
              <tr><td colspan="8"><div class="table-loading"><span class="spinner"></span>正在加载订单…</div></td></tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>`;

  const tbody = container.querySelector('#orders-tbody');
  const summaryEl = container.querySelector('#orders-summary');

  function rowHtml(order) {
    const names = order.item_names || [];
    const summary = names.length === 0
      ? '—'
      : names.length === 1 && order.item_count <= 1
        ? names[0]
        : `${names[0]} 等 ${order.item_count} 件`;
    const pay = PAYMENTS[order.payment_method] || PAYMENTS.wechat;
    const statusBadge = order.status === 'refunded'
      ? '<span class="badge badge--red">已退款</span>'
      : '<span class="badge badge--green">已完成</span>';
    return `
      <tr class="order-row" data-order-id="${order.id}">
        <td><span class="order-no-text">${escapeHtml(order.order_no)}</span></td>
        <td class="muted nowrap">${fmtDateTime(order.created_at)}</td>
        <td><span class="order-items-summary" title="${escapeHtml(names.join('、'))}">${escapeHtml(summary)}</span></td>
        <td>${order.member_name
          ? `<span class="member-inline"><span class="member-inline__avatar">${escapeHtml(order.member_name.slice(0, 1))}</span><span>${escapeHtml(order.member_name)}</span></span>`
          : '<span class="muted">散客</span>'}</td>
        <td><span class="pay-badge"><span class="pay-badge__glyph pay-badge__glyph--${pay.cls}">${pay.glyph}</span>${pay.label}${order.pay_mode === 'scan' ? '<em class="pay-badge__tag">扫码</em>' : ''}</span></td>
        <td class="num text-right"><b>${fmtMoney(order.total_cents)}</b></td>
        <td>${statusBadge}</td>
        <td class="text-right"><button type="button" class="link-btn" data-order-id="${order.id}">详情</button></td>
      </tr>`;
  }

  function updateSummary(orders) {
    const completed = orders.filter((o) => o.status === 'completed');
    const refunded = orders.filter((o) => o.status === 'refunded');
    const sum = completed.reduce((s, o) => s + o.total_cents, 0);
    summaryEl.innerHTML = `共 <b>${orders.length}</b> 笔订单 · 已完成 <b>${completed.length}</b> 笔，实收合计 <b>${fmtMoney(sum)}</b>${refunded.length ? ` · 已退款 <b>${refunded.length}</b> 笔` : ''}`;
  }

  function emptyRow() {
    return `
      <tr><td colspan="8">
        <div class="empty empty--compact">
          <div class="empty__icon">${icon('orders', 26)}</div>
          <h4>没有找到符合条件的订单</h4>
          <p>换一个时间范围或关键词试试，或者去收银台完成一笔新收款。</p>
        </div>
      </td></tr>`;
  }

  async function loadOrders() {
    const seq = ++requestSeq;
    tbody.classList.add('is-loading');
    const params = new URLSearchParams({ status: filters.status, range: filters.range, limit: '200' });
    if (filters.q.trim()) params.set('q', filters.q.trim());
    try {
      const res = await api.get(`/api/orders?${params.toString()}`);
      if (seq !== requestSeq) return;
      const orders = res.orders;
      tbody.innerHTML = orders.length ? orders.map(rowHtml).join('') : emptyRow();
      updateSummary(orders);
    } catch (err) {
      if (seq !== requestSeq) return;
      tbody.innerHTML = `
        <tr><td colspan="8">
          <div class="empty empty--compact">
            <div class="empty__icon empty__icon--red">${icon('alert', 26)}</div>
            <h4>订单加载失败</h4>
            <p>${escapeHtml(err.message || '请稍后重试')}</p>
            <button type="button" class="btn btn--ghost btn--sm" id="orders-retry">${icon('refresh', 14)}重新加载</button>
          </div>
        </td></tr>`;
      summaryEl.textContent = '暂时无法读取订单数据';
    } finally {
      if (seq === requestSeq) tbody.classList.remove('is-loading');
    }
  }

  function detailHtml(order) {
    const refunded = order.status === 'refunded';
    const pay = PAYMENTS[order.payment_method] || PAYMENTS.wechat;
    const totalQty = order.items.reduce((s, it) => s + it.qty, 0);
    return `
      <div class="order-detail">
        <div class="order-detail__banner ${refunded ? 'is-refunded' : ''}">
          <span class="order-detail__status-icon">${icon(refunded ? 'refresh' : 'check-circle', 22)}</span>
          <div class="order-detail__banner-text">
            <b>${refunded ? '订单已退款' : '交易已完成'}</b>
            <span>${refunded ? `退款时间 ${fmtDateTimeFull(order.refunded_at)}` : `下单时间 ${fmtDateTimeFull(order.created_at)}`}</span>
          </div>
          <span class="order-detail__amount num">${fmtMoney(order.total_cents)}</span>
        </div>

        <div class="detail-grid">
          <div><small>订单号</small><span class="num">${escapeHtml(order.order_no)}</span></div>
          <div><small>收银员</small><span>${escapeHtml(order.cashier_name || ctx.meta.store.cashier)} · ${escapeHtml(ctx.meta.store.station)}</span></div>
          <div><small>会员</small><span>${order.member_name ? `${escapeHtml(order.member_name)}${order.member_level ? ` · ${escapeHtml(order.member_level)}` : ''}` : '散客'}</span></div>
          <div><small>支付方式</small><span>${order.pay_mode === 'scan'
            ? `扫码支付（${pay.label}${order.pay_tail ? ` · 付款码尾号 ${escapeHtml(order.pay_tail)}` : order.pay_no ? ` · 收款单 ${escapeHtml(order.pay_no)}` : ''}）`
            : `${pay.label}${order.payment_method === 'cash' ? `（实收 ${fmtMoney(order.received_cents)}，找零 ${fmtMoney(order.change_cents)}）` : ''}`}</span></div>
        </div>

        <div class="detail-section-title">商品明细 <small>共 ${totalQty} 件</small></div>
        <div class="detail-items">
          ${order.items.map((it) => `
            <div class="detail-item">
              <span class="mini-tile" style="background:${escapeHtml(it.product_color || '#F3EEE6')}">${escapeHtml(it.product_emoji || '📦')}</span>
              <div class="detail-item__main">
                <b>${escapeHtml(it.product_name)}</b>
                <small>${escapeHtml(it.spec || '')} · ${fmtMoney(it.unit_price_cents)} × ${it.qty}</small>
              </div>
              <span class="detail-item__total num">${fmtMoney(it.line_total_cents)}</span>
            </div>`).join('')}
        </div>

        <div class="detail-totals">
          <div><span>商品小计（${totalQty} 件）</span><b>${fmtMoney(order.subtotal_cents)}</b></div>
          ${order.discount_cents > 0 ? `<div class="is-discount"><span>会员优惠</span><b>-${fmtMoney(order.discount_cents)}</b></div>` : ''}
          <div><span>${order.pay_mode === 'scan' ? `扫码支付 · ${pay.label}` : `${pay.label}收款`}</span><b>${fmtMoney(order.received_cents)}</b></div>
          ${order.pay_mode === 'scan' ? `<div><span>${order.pay_tail ? '付款码尾号' : '收款单号'}</span><b class="num">${escapeHtml(order.pay_tail ? `****${order.pay_tail}` : (order.pay_no || '—'))}</b></div>` : ''}
          ${order.payment_method === 'cash' ? `<div><span>找零</span><b>${fmtMoney(order.change_cents)}</b></div>` : ''}
          ${order.member_name ? `<div class="is-points"><span>本单积分</span><b>+${order.points_earned} 分</b></div>` : ''}
          <div class="detail-totals__grand"><span>订单合计</span><b>${fmtMoney(order.total_cents)}</b></div>
        </div>

        <div class="detail-actions">
          <button type="button" class="btn btn--ghost" id="detail-print">${icon('printer', 16)}打印小票</button>
          ${refunded
            ? '<span class="detail-refunded-chip">' + icon('check-circle', 15) + ' 已退款，库存与积分已回退</span>'
            : `<button type="button" class="btn btn--danger-soft" id="detail-refund">${icon('refresh', 16)}整单退款</button>`}
        </div>
      </div>`;
  }

  async function handleRefund(order, closeModal) {
    const totalQty = order.items.reduce((s, it) => s + it.qty, 0);
    const ok = await confirmDialog({
      title: '确认整单退款？',
      message: `订单 ${order.order_no} 将全额退款 ${fmtMoney(order.total_cents)}，退款后无法撤销。`,
      detail: `
        <div class="confirm__stats">
          <div><span>退款金额</span><b>${fmtMoney(order.total_cents)}</b></div>
          <div><span>库存回补</span><b>${totalQty} 件</b></div>
          ${order.member_id ? `<div><span>积分扣回</span><b>${order.points_earned} 分</b></div>` : ''}
        </div>`,
      confirmText: '确认退款',
      cancelText: '暂不退款',
      danger: true,
      iconName: 'refresh',
    });
    if (!ok) return;
    try {
      await api.post(`/api/orders/${order.id}/refund`, {});
      closeModal();
      await loadOrders();
      ctx.refreshShell();
      toast(`订单 ${order.order_no} 已退款，库存与积分已同步回退`, 'success', 3000);
    } catch (err) {
      toast(err.message || '退款失败，请稍后重试', 'error', 3200);
      if (err.status === 409) {
        closeModal();
        loadOrders();
      }
    }
  }

  async function openOrderDetail(orderId) {
    let order;
    try {
      const res = await api.get(`/api/orders/${orderId}`);
      order = res.order;
    } catch (err) {
      toast(err.message || '订单详情加载失败', 'error');
      return;
    }
    let modal;
    modal = openModal({
      title: '订单详情',
      subtitle: order.order_no,
      size: 'md',
      className: 'order-detail-modal',
      content: detailHtml(order),
      onMount: ({ overlay, close }) => {
        const printBtn = overlay.querySelector('#detail-print');
        if (printBtn) printBtn.addEventListener('click', () => printReceipt(order));
        const refundBtn = overlay.querySelector('#detail-refund');
        if (refundBtn) refundBtn.addEventListener('click', () => handleRefund(order, close));
      },
    });
    return modal;
  }

  const debouncedSearch = debounce(() => loadOrders(), 280);

  function handleClick(event) {
    const statusBtn = event.target.closest('[data-status]');
    if (statusBtn) {
      filters.status = statusBtn.dataset.status;
      container.querySelectorAll('#order-status-tabs button').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.status === filters.status));
      loadOrders();
      return;
    }
    const rangeBtn = event.target.closest('[data-range]');
    if (rangeBtn) {
      filters.range = rangeBtn.dataset.range;
      container.querySelectorAll('#order-range-tabs button').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.range === filters.range));
      loadOrders();
      return;
    }
    if (event.target.closest('#orders-retry')) {
      loadOrders();
      return;
    }
    const orderEl = event.target.closest('[data-order-id]');
    if (orderEl) {
      openOrderDetail(Number(orderEl.dataset.orderId));
    }
  }

  function handleInput(event) {
    if (event.target.id === 'orders-search') {
      filters.q = event.target.value;
      debouncedSearch();
    }
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  await loadOrders();

  return function cleanup() {
    container.removeEventListener('click', handleClick);
    container.removeEventListener('input', handleInput);
  };
}
