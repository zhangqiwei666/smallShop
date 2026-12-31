import { icon } from './icons.js';

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const moneyFormatter = new Intl.NumberFormat('zh-CN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** 分 -> 金额字符串；opts.symbol 是否带 ¥，opts.space 是否在符号后加空格 */
export function fmtMoney(cents, opts = {}) {
  const { symbol = true, space = false } = opts;
  const value = (Number(cents || 0) / 100).toLocaleString('zh-CN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  return symbol ? `¥${space ? ' ' : ''}${value}` : value;
}

export function fmtMoneyCompact(cents) {
  const yuan = Number(cents || 0) / 100;
  if (Math.abs(yuan) >= 10000) return `¥${(yuan / 10000).toFixed(1)}万`;
  return `¥${Math.round(yuan).toLocaleString('zh-CN')}`;
}

export function fmtNumber(value) {
  return Number(value || 0).toLocaleString('zh-CN');
}

export function yuanToCents(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return NaN;
  return Math.round(n * 100);
}

export function centsToYuanInput(cents) {
  return (Number(cents || 0) / 100).toFixed(2);
}

export function parseLocalDate(str) {
  if (!str) return null;
  if (str instanceof Date) return str;
  const d = new Date(String(str).replace(' ', 'T'));
  return Number.isNaN(d.getTime()) ? null : d;
}

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

export function fmtDate(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日`;
}

export function fmtDateFull(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${WEEKDAYS[d.getDay()]}`;
}

export function fmtDateShort(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function fmtTime(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function fmtDateTime(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${d.getMonth() + 1}月${d.getDate()}日 ${fmtTime(str)}`;
}

export function fmtDateTimeFull(str) {
  const d = parseLocalDate(str);
  if (!d) return '—';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${fmtTime(str)}:${String(d.getSeconds()).padStart(2, '0')}`;
}

export function relativeTime(str) {
  const d = parseLocalDate(str);
  if (!d) return '';
  const diff = Date.now() - d.getTime();
  if (diff < 60 * 1000) return '刚刚';
  if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
  if (diff < 24 * 60 * 60 * 1000) return `${Math.floor(diff / 3600000)} 小时前`;
  return fmtDateTime(str);
}

export function greetingByHour(hour = new Date().getHours()) {
  if (hour < 6) return '夜深了';
  if (hour < 11) return '早上好';
  if (hour < 13) return '中午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}

export const PAYMENTS = {
  scan: { label: '扫码支付', short: '扫码', glyph: '码', cls: 'scan', hint: '扫描顾客付款码，或出示收款码让顾客扫码' },
  wechat: { label: '微信支付', short: '微信', glyph: '微', cls: 'wechat', hint: '请顾客出示微信付款码' },
  alipay: { label: '支付宝', short: '支付宝', glyph: '支', cls: 'alipay', hint: '请顾客出示支付宝付款码' },
  cash: { label: '现金', short: '现金', glyph: '现', cls: 'cash', hint: '收取现金并准确找零' },
  card: { label: '银行卡', short: '银行卡', glyph: '卡', cls: 'card', hint: '请顾客刷卡或插卡支付' },
};

const PAY_CHANNELS = ['wechat', 'alipay', 'cash', 'card'];

export function payLabel(method) {
  return PAYMENTS[method]?.label || method || '—';
}

/** 订单支付方式的展示文案：扫码支付单显示为「扫码支付（微信支付）」 */
export function orderPayText(order) {
  const base = payLabel(order?.payment_method);
  if (order?.pay_mode === 'scan' && PAY_CHANNELS.includes(order.payment_method)) {
    return `扫码支付（${base}）`;
  }
  return base;
}

export function levelClass(level) {
  if (level === '金卡会员') return 'lv-gold';
  if (level === '银卡会员') return 'lv-silver';
  return 'lv-normal';
}

export function maskPhone(phone) {
  const s = String(phone || '');
  if (s.length !== 11) return s;
  return `${s.slice(0, 3)}****${s.slice(7)}`;
}

export function discountLabel(rate) {
  const zhe = Number(rate) * 10;
  return `${Number(zhe.toFixed(1))} 折`;
}

export function debounce(fn, wait = 250) {
  let timer = null;
  return function debounced(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

/* ---------------- Toast ---------------- */
export function toast(message, type = 'success', duration = 2400) {
  const root = document.getElementById('toast-root');
  if (!root) return;
  const el = document.createElement('div');
  el.className = `toast toast--${type}`;
  const iconName = type === 'success' ? 'check-circle' : type === 'error' ? 'alert' : 'info';
  el.innerHTML = `<span class="toast__icon">${icon(iconName, 18)}</span><span class="toast__msg">${escapeHtml(message)}</span>`;
  root.appendChild(el);
  requestAnimationFrame(() => el.classList.add('is-visible'));
  setTimeout(() => {
    el.classList.remove('is-visible');
    setTimeout(() => el.remove(), 260);
  }, duration);
}

/* ---------------- Modal ---------------- */
const modalStack = [];

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || modalStack.length === 0) return;
  const top = modalStack[modalStack.length - 1];
  if (top.dismissible) {
    event.preventDefault();
    top.close();
  }
});

export function openModal({
  title = '',
  subtitle = '',
  content = '',
  size = 'md',
  className = '',
  dismissible = true,
  showClose = true,
  onClose = null,
  onMount = null,
} = {}) {
  const root = document.getElementById('modal-root');
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal modal--${size} ${className}" role="dialog" aria-modal="true" aria-label="${escapeHtml(title || '对话框')}">
      ${title || showClose ? `
        <div class="modal__head">
          <div class="modal__titles">
            <h3 class="modal__title">${escapeHtml(title)}</h3>
            ${subtitle ? `<p class="modal__subtitle">${escapeHtml(subtitle)}</p>` : ''}
          </div>
          ${showClose && dismissible ? `<button type="button" class="icon-btn modal__close" aria-label="关闭" data-modal-close>${icon('x', 20)}</button>` : ''}
        </div>` : ''}
      <div class="modal__body">${content}</div>
    </div>
  `;
  const modalEl = overlay.querySelector('.modal');
  let closed = false;
  const previouslyFocused = document.activeElement;

  const entry = {
    el: overlay,
    dismissible,
    close() {
      if (closed) return;
      closed = true;
      const idx = modalStack.indexOf(entry);
      if (idx >= 0) modalStack.splice(idx, 1);
      overlay.classList.remove('is-open');
      setTimeout(() => overlay.remove(), 180);
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        try { previouslyFocused.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
      }
      if (typeof onClose === 'function') onClose();
    },
  };

  overlay.addEventListener('mousedown', (event) => {
    if (event.target === overlay && dismissible) entry.close();
  });
  overlay.querySelectorAll('[data-modal-close]').forEach((btn) => {
    btn.addEventListener('click', () => entry.close());
  });

  root.appendChild(overlay);
  modalStack.push(entry);
  requestAnimationFrame(() => {
    overlay.classList.add('is-open');
    const focusTarget = overlay.querySelector('[autofocus]') || overlay.querySelector('input:not([type="hidden"]), select, textarea, button:not([data-modal-close])');
    if (focusTarget) {
      try { focusTarget.focus({ preventScroll: true }); } catch (e) { /* ignore */ }
    }
  });

  if (typeof onMount === 'function') onMount({ overlay, modalEl, close: entry.close });
  return { overlay, modalEl, close: entry.close };
}

export function confirmDialog({
  title = '请确认操作',
  message = '',
  detail = '',
  confirmText = '确认',
  cancelText = '取消',
  danger = false,
  iconName = 'alert',
} = {}) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    const modal = openModal({
      title: '',
      showClose: false,
      size: 'sm',
      className: 'confirm-modal',
      content: `
        <div class="confirm">
          <div class="confirm__icon ${danger ? 'is-danger' : ''}">${icon(iconName, 26)}</div>
          <h3 class="confirm__title">${escapeHtml(title)}</h3>
          ${message ? `<p class="confirm__message">${escapeHtml(message)}</p>` : ''}
          ${detail ? `<div class="confirm__detail">${detail}</div>` : ''}
          <div class="confirm__actions">
            <button type="button" class="btn btn--ghost" data-act="cancel">${escapeHtml(cancelText)}</button>
            <button type="button" class="btn ${danger ? 'btn--danger' : 'btn--primary'}" data-act="ok">${escapeHtml(confirmText)}</button>
          </div>
        </div>
      `,
      onClose: () => finish(false),
      onMount: ({ overlay }) => {
        overlay.querySelector('[data-act="cancel"]').addEventListener('click', () => modal.close());
        overlay.querySelector('[data-act="ok"]').addEventListener('click', () => {
          finish(true);
          modal.close();
        });
      },
    });
  });
}

export function closeAllModals() {
  [...modalStack].reverse().forEach((entry) => {
    if (entry.dismissible) entry.close();
  });
}

/* ---------------- 小票打印 ---------------- */
export function buildReceiptHtml(order) {
  const storeName = '巷口小卖部';
  const itemsHtml = order.items.map((item) => `
    <div class="r-item">
      <div class="r-item-name">${escapeHtml(item.product_name)}</div>
      <div class="r-item-line">
        <span>${fmtMoney(item.unit_price_cents, { symbol: false })} × ${item.qty}</span>
        <span>${fmtMoney(item.line_total_cents, { symbol: false })}</span>
      </div>
    </div>`).join('');
  const isScan = order.pay_mode === 'scan';
  const pay = order.payment_method === 'cash'
    ? `<div class="r-row"><span>现金实收</span><span>${fmtMoney(order.received_cents, { symbol: false })}</span></div>
       <div class="r-row"><span>找零</span><span>${fmtMoney(order.change_cents, { symbol: false })}</span></div>`
    : `<div class="r-row"><span>${escapeHtml(isScan ? `扫码支付（${payLabel(order.payment_method)}）` : payLabel(order.payment_method))}</span><span>${fmtMoney(order.received_cents, { symbol: false })}</span></div>
       ${isScan ? `<div class="r-row muted"><span>${order.pay_tail ? '付款码尾号' : '收款单号'}</span><span>${escapeHtml(order.pay_tail ? `****${order.pay_tail}` : (order.pay_no || '—'))}</span></div>` : ''}`;
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>小票 ${escapeHtml(order.order_no)}</title>
<style>
  *{box-sizing:border-box} html,body{margin:0;padding:0;background:#fff;color:#111;font-family:"Microsoft YaHei","PingFang SC",sans-serif;}
  .receipt{width:76mm;padding:8mm 5mm 6mm;margin:0 auto;}
  h1{font-size:19px;letter-spacing:2px;text-align:center;margin:0 0 4px;font-weight:800;}
  .sub{text-align:center;font-size:11px;color:#555;margin-bottom:12px;letter-spacing:1px;}
  .meta{font-size:12px;line-height:1.8;color:#222;}
  .meta .r-row{display:flex;justify-content:space-between;gap:12px;}
  .dash{border-top:1px dashed #999;margin:9px 0;}
  .r-item{font-size:12px;margin-bottom:7px;}
  .r-item-name{font-weight:600;margin-bottom:2px;}
  .r-item-line{display:flex;justify-content:space-between;color:#333;}
  .r-row{display:flex;justify-content:space-between;font-size:12px;line-height:1.9;gap:12px;}
  .r-row.total{font-size:16px;font-weight:800;line-height:2.2;}
  .r-row.muted{color:#555;}
  .member{font-size:12px;line-height:1.8;}
  .footer{text-align:center;font-size:11px;color:#444;margin-top:12px;line-height:1.8;}
  .barcode{height:34px;margin:10px auto 4px;width:80%;background:repeating-linear-gradient(90deg,#111 0 2px,transparent 2px 4px,#111 4px 5px,transparent 5px 8px,#111 8px 11px,transparent 11px 13px);}
  @media print{@page{margin:0;} .receipt{padding-top:6mm;}}
</style></head>
<body><div class="receipt">
  <h1>${storeName}</h1>
  <div class="sub">小满零售 · 收银小票</div>
  <div class="meta">
    <div class="r-row"><span>单号</span><span>${escapeHtml(order.order_no)}</span></div>
    <div class="r-row"><span>时间</span><span>${escapeHtml(fmtDateTimeFull(order.created_at))}</span></div>
    <div class="r-row"><span>收银员</span><span>${escapeHtml(order.cashier_name || '林小满')}</span></div>
  </div>
  <div class="dash"></div>
  ${itemsHtml}
  <div class="dash"></div>
  <div class="r-row muted"><span>商品小计</span><span>${fmtMoney(order.subtotal_cents, { symbol: false })}</span></div>
  ${order.discount_cents > 0 ? `<div class="r-row muted"><span>会员优惠</span><span>-${fmtMoney(order.discount_cents, { symbol: false })}</span></div>` : ''}
  <div class="r-row total"><span>应收合计</span><span>¥${fmtMoney(order.total_cents, { symbol: false })}</span></div>
  ${pay}
  <div class="dash"></div>
  ${order.member_name ? `<div class="member"><div class="r-row"><span>会员</span><span>${escapeHtml(order.member_name)}</span></div><div class="r-row"><span>本单积分</span><span>+${order.points_earned}</span></div><div class="r-row muted"><span>当前积分</span><span>${order.member_points ?? '—'}</span></div></div><div class="dash"></div>` : ''}
  <div class="barcode"></div>
  <div class="footer">谢谢惠顾，欢迎下次光临<br>小满零售 · 让每一笔小生意都清清楚楚</div>
</div></body></html>`;
}

export function printReceipt(order) {
  const html = buildReceiptHtml(order);
  const iframe = document.createElement('iframe');
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden;';
  document.body.appendChild(iframe);
  const doc = iframe.contentWindow.document;
  doc.open();
  doc.write(html);
  doc.close();
  setTimeout(() => {
    try {
      iframe.contentWindow.focus();
      iframe.contentWindow.print();
    } catch (err) {
      toast('浏览器阻止了打印，请检查打印权限', 'error');
    }
    setTimeout(() => iframe.remove(), 60000);
  }, 180);
}

export { moneyFormatter };
