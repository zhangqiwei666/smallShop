import { api } from '../api.js';
import { icon } from '../icons.js';
import { cartStore } from '../state.js';
import { qrSvg } from '../qrcode.js';
import {
  escapeHtml, fmtMoney, yuanToCents, centsToYuanInput, PAYMENTS, discountLabel, levelClass,
  maskPhone, fmtNumber, openModal, confirmDialog, toast, printReceipt, relativeTime, fmtTime,
  fmtDateTimeFull,
} from '../utils.js';

export async function render(container, ctx) {
  const [productRes, memberRes, heldRes] = await Promise.all([
    api.get('/api/products?active=1'),
    api.get('/api/members'),
    api.get('/api/held-orders'),
  ]);

  let products = productRes.products;
  let productMap = new Map(products.map((p) => [p.id, p]));
  let members = memberRes.members;
  let memberMap = new Map(members.map((m) => [m.id, m]));
  let holds = heldRes.holds;

  let activeCategory = 'all';
  let searchTerm = '';
  let selectedPayment = 'scan';
  let cashReceivedInput = '';
  let isCheckoutBusy = false;
  let activeCheckoutOverlay = null;
  let scanHistory = [];
  let scanFlashHideTimer = null;
  let audioCtx = null;
  let scanBuffer = '';
  let scanLastKeyAt = 0;
  let scanDispatching = false;

  container.innerHTML = `
    <div class="pos" id="pos-root">
      <div class="pos-main">
        <div class="pos-search-row">
          <div class="pos-search">
            <span class="pos-search__icon">${icon('search', 19)}</span>
            <input type="text" id="pos-search" class="pos-search__input" placeholder="搜索商品名称、条码，或直接扫码…"
              autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="搜索商品">
            <button type="button" class="search-clear" id="pos-search-clear" aria-label="清除搜索" hidden>${icon('x', 14)}</button>
            <kbd class="search-kbd">F2</kbd>
          </div>
          <button type="button" class="camera-btn" id="camera-scan-btn" title="打开相机扫描商品条码" aria-label="打开相机扫描商品条码">${icon('camera', 21)}</button>
          <button type="button" class="scan-status" id="scan-status-btn" title="扫码枪已就绪：直接扫描商品条码即可加入订单；点击打开模拟扫码器">
            <span class="pulse-dot"></span>
            <span>扫码枪就绪</span>
            <em>模拟</em>
          </button>
        </div>

        <div class="category-row" id="category-row" role="tablist" aria-label="商品分类"></div>

        <div class="catalog-meta">
          <span id="catalog-count">共 0 件商品</span>
          <span class="catalog-meta__hint">${icon('corner-down-left', 13)} 点击商品加入订单，扫码后自动识别</span>
        </div>

        <div class="product-scroll" id="product-scroll">
          <div class="product-grid" id="product-grid"></div>
        </div>
      </div>

      <div class="cart-backdrop" id="cart-backdrop"></div>

      <aside class="cart-panel" id="cart-panel" aria-label="当前订单">
        <div class="cart-mobile-head">
          <span class="cart-grabber"></span>
          <b>当前订单</b>
          <button type="button" class="icon-btn icon-btn--sm" id="cart-mobile-close" aria-label="收起购物车">${icon('x', 18)}</button>
        </div>
        <div class="cart-header">
          <div class="cart-title">
            <h2>当前订单</h2>
            <span class="order-no" id="cart-order-hint">订单号收款后自动生成</span>
          </div>
          <div class="cart-header__actions">
            <button type="button" class="hold-btn" id="hold-list-btn" title="查看已挂起的订单">
              ${icon('bookmark', 15)}<span>挂单</span><span class="hold-btn__badge" id="hold-count" hidden>0</span>
            </button>
            <button type="button" class="icon-btn icon-btn--sm" id="clear-cart" aria-label="清空订单" title="清空订单">${icon('trash', 17)}</button>
            <button type="button" class="icon-btn icon-btn--sm cart-mobile-close" id="cart-close-btn" aria-label="收起购物车">${icon('x', 18)}</button>
          </div>
        </div>
        <button type="button" class="member-bar" id="member-bar"></button>
        <div class="cart-items" id="cart-items"></div>
        <div class="cart-summary" id="cart-summary"></div>
      </aside>

      <button type="button" class="cart-mobile-bar" id="cart-mobile-bar" hidden></button>

      <div class="scan-flash" id="scan-flash" role="status" aria-live="polite" hidden></div>
    </div>
  `;

  const $ = (sel) => container.querySelector(sel);
  const searchInput = $('#pos-search');
  const searchClear = $('#pos-search-clear');
  const gridEl = $('#product-grid');
  const catalogCount = $('#catalog-count');
  const categoryRow = $('#category-row');
  const cartPanel = $('#cart-panel');
  const cartBackdrop = $('#cart-backdrop');
  const cartItemsEl = $('#cart-items');
  const cartSummaryEl = $('#cart-summary');
  const cartHintEl = $('#cart-order-hint');
  const memberBarEl = $('#member-bar');
  const mobileBarEl = $('#cart-mobile-bar');
  const holdCountEl = $('#hold-count');
  const posRoot = $('#pos-root');

  /* ---------------- 数据与购物车校正 ---------------- */
  function getMember() {
    return cartStore.memberId ? memberMap.get(cartStore.memberId) || null : null;
  }

  function reconcileCart({ notify = false } = {}) {
    let changed = false;
    const notes = [];
    const nextItems = [];
    for (const it of cartStore.items) {
      const p = productMap.get(it.product_id);
      if (!p || p.stock <= 0) {
        changed = true;
        notes.push(p ? `${p.name} 已售罄` : '部分商品已下架');
        continue;
      }
      let qty = it.qty;
      if (qty > p.stock) {
        qty = p.stock;
        changed = true;
        notes.push(`${p.name} 库存仅剩 ${p.stock} ${p.unit}`);
      }
      if (qty > 0) nextItems.push({ product_id: p.id, qty });
    }
    let memberId = cartStore.memberId;
    if (memberId && !memberMap.has(memberId)) {
      memberId = null;
      changed = true;
    }
    if (changed) {
      cartStore.replace(nextItems, memberId);
      if (notify && notes.length) {
        toast(`购物车已更新：${[...new Set(notes)].slice(0, 2).join('，')}`, 'info', 3200);
      }
    }
    return changed;
  }

  async function reloadProducts() {
    const res = await api.get('/api/products?active=1');
    products = res.products;
    productMap = new Map(products.map((p) => [p.id, p]));
  }

  async function reloadMembers() {
    const res = await api.get('/api/members');
    members = res.members;
    memberMap = new Map(members.map((m) => [m.id, m]));
  }

  /* ---------------- 扫码枪（键盘口输入）与扫码反馈 ---------------- */
  const SCAN_GAP_MS = 45; // 扫码枪按键间隔通常在 30ms 内，人手输入远大于此值

  function isEditableElement(el) {
    if (!el || !el.tagName) return false;
    const tag = el.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable === true;
  }

  function ensureAudio() {
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) {
      try { audioCtx = new Ctor(); } catch (err) { return null; }
    }
    if (audioCtx.state === 'suspended') {
      try { audioCtx.resume(); } catch (err) { /* ignore */ }
    }
    return audioCtx;
  }

  /** 扫码提示音：ok 短促高音；error 低沉双响；pay 支付成功双连音 */
  function playBeep(kind = 'ok') {
    try {
      const ctxAudio = ensureAudio();
      if (!ctxAudio) return;
      const now = ctxAudio.currentTime;
      const tones = kind === 'ok'
        ? [[1320, 0, 0.07, 'sine', 0.09]]
        : kind === 'pay'
          ? [[988, 0, 0.08, 'sine', 0.09], [1319, 0.09, 0.14, 'sine', 0.1]]
          : [[300, 0, 0.11, 'square', 0.05], [240, 0.14, 0.16, 'square', 0.05]];
      for (const [freq, offset, dur, type, peak] of tones) {
        const osc = ctxAudio.createOscillator();
        const gain = ctxAudio.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now + offset);
        gain.gain.setValueAtTime(0.0001, now + offset);
        gain.gain.exponentialRampToValueAtTime(peak, now + offset + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + offset + dur);
        osc.connect(gain);
        gain.connect(ctxAudio.destination);
        osc.start(now + offset);
        osc.stop(now + offset + dur + 0.03);
      }
    } catch (err) { /* 静音环境忽略 */ }
  }

  function hideScanFlash() {
    const el = $('#scan-flash');
    if (!el || el.hidden) return;
    el.classList.remove('is-visible');
    setTimeout(() => {
      if (!el.classList.contains('is-visible')) {
        el.hidden = true;
        el.className = 'scan-flash';
      }
    }, 220);
  }

  function showScanFlash(state, duration = 2300) {
    const el = $('#scan-flash');
    if (!el) return;
    if (scanFlashHideTimer) clearTimeout(scanFlashHideTimer);
    const actionHtml = state.actionLabel
      ? `<button type="button" class="scan-flash__action" id="scan-flash-action">${escapeHtml(state.actionLabel)}</button>`
      : '';
    el.className = `scan-flash ${state.ok ? 'is-ok' : 'is-error'}`;
    el.innerHTML = `
      <span class="scan-flash__icon">${icon(state.ok ? 'check' : 'alert', 16)}</span>
      ${state.emoji ? `<span class="scan-flash__emoji" style="background:${escapeHtml(state.color || '#f3eee6')}">${escapeHtml(state.emoji)}</span>` : ''}
      <span class="scan-flash__text">
        <b>${escapeHtml(state.title)}</b>
        <small>${escapeHtml(state.detail || '')}</small>
      </span>
      ${actionHtml}`;
    el.hidden = false;
    el.classList.remove('is-visible');
    void el.offsetWidth; // 重置动画
    el.classList.add('is-visible');
    if (state.actionLabel && typeof state.onAction === 'function') {
      const btn = el.querySelector('#scan-flash-action');
      if (btn) {
        btn.addEventListener('click', () => {
          state.onAction();
          hideScanFlash();
        }, { once: true });
      }
      duration = Math.max(duration, 4500);
    }
    scanFlashHideTimer = setTimeout(hideScanFlash, duration);
  }

  function pushScanHistory(entry) {
    scanHistory.unshift({ ...entry, time: Date.now() });
    if (scanHistory.length > 8) scanHistory.length = 8;
    const simList = document.querySelector('#sim-history');
    if (simList) renderSimHistory(simList);
  }

  function renderSimHistory(el) {
    if (!el) return;
    if (scanHistory.length === 0) {
      el.innerHTML = '<div class="sim-history__empty">还没有扫码记录，点击上方示例条码或手动发射试试</div>';
      return;
    }
    el.innerHTML = scanHistory.map((h) => `
      <div class="sim-history__row ${h.ok ? 'is-ok' : 'is-err'}">
        <span class="sim-history__icon">${icon(h.ok ? 'check-circle' : 'alert', 15)}</span>
        <span class="sim-history__code num">${escapeHtml(h.code)}</span>
        <span class="sim-history__text">${escapeHtml(h.text)}</span>
      </div>`).join('');
  }

  /**
   * 统一处理一次条码扫描（硬件扫码枪、搜索框回车、模拟扫码器都走这里）
   * @returns {boolean} 是否成功加入购物车
   */
  function handleBarcodeScan(code, { source = 'scanner' } = {}) {
    const clean = String(code || '').replace(/\s+/g, '');
    if (!/^\d{6,24}$/.test(clean)) return false;
    const product = products.find((p) => p.barcode === clean) || null;

    if (!product) {
      playBeep('error');
      pushScanHistory({ code: clean, ok: false, text: '未建档条码' });
      showScanFlash({
        ok: false,
        title: '未找到该条码对应的商品',
        detail: `条码 ${clean} 暂未建档${source === 'simulator' ? '（模拟扫码）' : ''}`,
        actionLabel: '新增该商品',
        onAction: () => { location.hash = `#/products?add=1&barcode=${encodeURIComponent(clean)}`; },
      });
      return false;
    }

    if (product.stock <= 0) {
      playBeep('error');
      pushScanHistory({ code: clean, ok: false, text: `${product.name} · 已售罄` });
      showScanFlash({
        ok: false, emoji: product.emoji, color: product.color,
        title: `「${product.name}」已售罄`,
        detail: '库存为 0，请先到库存管理补货后再销售',
      }, 2800);
      return false;
    }

    const inCart = cartStore.items.find((it) => it.product_id === product.id)?.qty || 0;
    if (inCart >= product.stock) {
      playBeep('error');
      pushScanHistory({ code: clean, ok: false, text: `${product.name} · 超出库存` });
      showScanFlash({
        ok: false, emoji: product.emoji, color: product.color,
        title: `「${product.name}」已达库存上限`,
        detail: `购物车已有 ${inCart} ${product.unit}，当前库存仅 ${product.stock} ${product.unit}`,
      }, 2800);
      return false;
    }

    const added = addToCart(product.id, 1, { animate: true });
    if (!added) {
      playBeep('error');
      return false;
    }
    playBeep('ok');
    const qtyNow = inCart + 1;
    pushScanHistory({ code: clean, ok: true, text: `${product.name} ×${qtyNow}` });
    showScanFlash({
      ok: true, emoji: product.emoji, color: product.color,
      title: product.name,
      detail: `${fmtMoney(product.price_cents)} · 已加入购物车（第 ${qtyNow} ${product.unit}）${source === 'simulator' ? ' · 模拟扫码' : source === 'camera' ? ' · 相机扫码' : ''}`,
    });
    return true;
  }

  /** 全局监听键盘口扫码枪：快速连续的数字 + Enter 才视为一次扫码 */
  function handleScannerKeydown(event) {
    if (!document.body.contains(container)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const modalOpen = Boolean(document.querySelector('.modal-overlay'));
    if (modalOpen && !scanDispatching) {
      scanBuffer = '';
      return;
    }
    if (!scanDispatching && (isEditableElement(event.target) || isEditableElement(document.activeElement))) {
      scanBuffer = '';
      return;
    }
    const now = performance.now();
    if (event.key === 'Enter') {
      const ready = scanBuffer.length >= 6 && scanBuffer.length <= 24 && now - scanLastKeyAt < 160;
      const code = scanBuffer;
      scanBuffer = '';
      if (ready) {
        event.preventDefault();
        handleBarcodeScan(code, { source: scanDispatching ? 'simulator' : 'scanner' });
      }
      return;
    }
    if (!/^\d$/.test(event.key)) {
      scanBuffer = '';
      return;
    }
    if (now - scanLastKeyAt > SCAN_GAP_MS) scanBuffer = event.key;
    else scanBuffer = (scanBuffer + event.key).slice(-24);
    scanLastKeyAt = now;
  }

  /** 模拟扫码枪发射：按真实扫码枪的节奏向页面派发按键事件，完整走一遍监听逻辑 */
  function emitScannerKeys(code) {
    const text = String(code);
    scanDispatching = true;
    scanBuffer = '';
    if (isEditableElement(document.activeElement)) {
      try { document.activeElement.blur(); } catch (err) { /* ignore */ }
    }
    let i = 0;
    const step = () => {
      if (!document.body.contains(container)) { scanDispatching = false; return; }
      if (i < text.length) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: text[i], bubbles: true, cancelable: true }));
        i += 1;
        setTimeout(step, 12);
      } else {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
        setTimeout(() => { scanDispatching = false; }, 50);
      }
    };
    setTimeout(step, 20);
  }

  /** 手机 / 电脑摄像头扫描商品条码（手机上尤其适合没有扫码枪时使用） */
  async function openProductCameraScan() {
    try {
      const { openCameraScanner } = await import('../camera-scan.js');
      openCameraScanner({
        title: '相机扫描商品条码',
        subtitle: '将商品包装上的条码或二维码对准取景框，识别后自动加入购物车',
        tip: '识别成功后自动加购并关闭相机；光线不足或条码过小时请靠近一些',
        mode: 'product',
        onDetect: (text) => {
          const clean = String(text || '').replace(/\s+/g, '');
          if (!/^\d{6,24}$/.test(clean)) return false;
          handleBarcodeScan(clean, { source: 'camera' });
          return true;
        },
      });
    } catch (err) {
      toast(err.message || '相机扫码启动失败，请重试', 'error');
    }
  }

  function openScannerSimulator() {
    const pool = [];
    const pick = (fn) => { const p = products.find(fn); if (p && !pool.includes(p)) pool.push(p); };
    pick((p) => p.barcode === '6921168509256');
    pick((p) => p.barcode === '6928804011159');
    pick((p) => p.stock > 0 && p.stock <= p.low_stock);
    pick((p) => p.stock <= 0);
    const chips = pool.map((p) => `
      <button type="button" class="sim-code-chip ${p.stock <= 0 ? 'is-out' : ''}" data-sim-code="${escapeHtml(p.barcode)}">
        <span class="sim-code-chip__emoji">${escapeHtml(p.emoji)}</span>
        <span class="sim-code-chip__main">
          <b>${escapeHtml(p.name)}</b>
          <small class="num">${escapeHtml(p.barcode)} · ${p.stock <= 0 ? '已售罄' : `库存 ${p.stock}`}</small>
        </span>
        <span class="sim-code-chip__icon">${icon('scan', 15)}</span>
      </button>`).join('');

    openModal({
      title: '扫码枪 · 模拟扫码',
      subtitle: '真实扫码枪按「条码 + 回车」的方式输入，无需点击屏幕即可加购；没有硬件时可用这里模拟发射。',
      size: 'md',
      className: 'scan-sim-modal',
      content: `
        <div class="scan-sim">
          <div class="scan-sim__status">
            <span class="scan-sim__status-dot"></span>
            <div><b>扫码枪监听中</b><small>支持 6-24 位数字条码，以回车结尾；在收银台任意位置扫码都会自动捕获</small></div>
          </div>
          <div class="scan-sim__input-row">
            <input type="text" id="sim-code" class="input num" inputmode="numeric" autocomplete="off" maxlength="24"
              placeholder="输入或粘贴商品条码，回车即发射" autofocus aria-label="模拟条码">
            <button type="button" class="btn btn--primary" id="sim-emit">${icon('scan', 16)}发射扫码</button>
          </div>
          <div class="scan-sim__error" id="sim-error" hidden></div>
          <div class="scan-sim__section-title">示例条码 <small>点击即可让扫码枪「扫」一下</small></div>
          <div class="sim-code-grid">
            ${chips}
            <button type="button" class="sim-code-chip sim-code-chip--unknown" data-sim-code="6900000000009">
              <span class="sim-code-chip__emoji">❓</span>
              <span class="sim-code-chip__main"><b>未建档条码</b><small class="num">6900000000009 · 体验异常提示</small></span>
              <span class="sim-code-chip__icon">${icon('scan', 15)}</span>
            </button>
          </div>
          <div class="scan-sim__section-title">本次扫码记录</div>
          <div class="sim-history" id="sim-history"></div>
        </div>`,
      onMount: ({ overlay }) => {
        const input = overlay.querySelector('#sim-code');
        const errEl = overlay.querySelector('#sim-error');
        const historyEl = overlay.querySelector('#sim-history');
        renderSimHistory(historyEl);
        const emit = (raw, fromInput) => {
          const clean = String(raw || '').trim();
          if (!/^\d{6,24}$/.test(clean)) {
            errEl.hidden = false;
            errEl.textContent = '请输入 6-24 位数字条码后再发射';
            if (fromInput) input.focus();
            return;
          }
          errEl.hidden = true;
          if (fromInput) input.value = '';
          emitScannerKeys(clean);
        };
        overlay.addEventListener('click', (event) => {
          const chip = event.target.closest('[data-sim-code]');
          if (chip) {
            emit(chip.dataset.simCode, false);
            return;
          }
          if (event.target.closest('#sim-emit')) emit(input.value, true);
        });
        input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          event.stopPropagation();
          emit(input.value, true);
        });
        setTimeout(() => input.focus(), 80);
      },
    });
  }

  function computeTotals() {
    let subtotal = 0;
    let count = 0;
    const lines = [];
    for (const it of cartStore.items) {
      const p = productMap.get(it.product_id);
      if (!p) continue;
      const lineTotal = p.price_cents * it.qty;
      subtotal += lineTotal;
      count += it.qty;
      lines.push({ product: p, qty: it.qty, lineTotal });
    }
    const member = getMember();
    const discount = member ? Math.round(subtotal * (1 - Number(member.discount_rate))) : 0;
    return { lines, subtotal, discount, total: subtotal - discount, count, member };
  }

  /* ---------------- 商品区渲染 ---------------- */
  function renderCategories() {
    const counts = new Map();
    products.forEach((p) => counts.set(p.category_id, (counts.get(p.category_id) || 0) + 1));
    const chips = [
      `<button type="button" class="cat-chip ${activeCategory === 'all' ? 'is-active' : ''}" data-cat="all" role="tab" aria-selected="${activeCategory === 'all'}">
        <span>全部</span><small>${products.length}</small>
      </button>`,
      ...ctx.meta.categories.map((cat) => {
        const active = String(activeCategory) === String(cat.id);
        return `<button type="button" class="cat-chip ${active ? 'is-active' : ''}" data-cat="${cat.id}" role="tab" aria-selected="${active}">
          <span class="cat-chip__emoji">${escapeHtml(cat.emoji)}</span><span>${escapeHtml(cat.name)}</span><small>${counts.get(cat.id) || 0}</small>
        </button>`;
      }),
    ];
    categoryRow.innerHTML = chips.join('');
  }

  function getFilteredProducts() {
    const q = searchTerm.trim().toLowerCase();
    const list = products.filter((p) => {
      if (activeCategory !== 'all' && String(p.category_id) !== String(activeCategory)) return false;
      if (!q) return true;
      return [p.name, p.barcode, p.spec, p.category_name].some((v) => String(v || '').toLowerCase().includes(q));
    });
    return list.sort((a, b) => Number(b.stock > 0) - Number(a.stock > 0));
  }

  function productCardHtml(p) {
    const out = p.stock <= 0;
    const low = !out && p.stock <= p.low_stock;
    const inCart = cartStore.items.find((it) => it.product_id === p.id)?.qty || 0;
    return `
      <button type="button" class="product-card ${out ? 'is-out' : ''}" data-product-id="${p.id}" ${out ? 'disabled' : ''}
        aria-label="${escapeHtml(p.name)}，售价 ${fmtMoney(p.price_cents)}${out ? '，已售罄' : ''}">
        <div class="product-visual" style="background:${escapeHtml(p.color)}">
          <span class="product-emoji">${escapeHtml(p.emoji)}</span>
          ${out ? '<span class="stock-tag stock-tag--out">已售罄</span>' : ''}
          ${low ? `<span class="stock-tag stock-tag--low">仅剩 ${p.stock}</span>` : ''}
          ${!out ? `<span class="add-fab">${icon('plus', 15)}</span>` : ''}
        </div>
        <div class="product-info">
          <div class="product-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</div>
          <div class="product-spec">${escapeHtml(p.spec || p.category_name)}${inCart ? ` · 已选 ${inCart}` : ''}</div>
          <div class="product-foot">
            <span class="price"><i>¥</i>${fmtMoney(p.price_cents, { symbol: false })}</span>
            <span class="stock-text">${out ? '补货中' : `库存 ${p.stock}`}</span>
          </div>
        </div>
      </button>`;
  }

  function renderProductGrid() {
    const list = getFilteredProducts();
    const total = products.length;
    catalogCount.innerHTML = searchTerm.trim()
      ? `找到 <b>${list.length}</b> 件相关商品`
      : `共 <b>${total}</b> 件在售商品`;
    if (list.length === 0) {
      gridEl.innerHTML = `
        <div class="catalog-empty">
          <div class="catalog-empty__icon">${icon('search', 28)}</div>
          <h3>没有找到相关商品</h3>
          <p>换个关键词试试，或者清除筛选查看全部商品。</p>
          <button type="button" class="btn btn--ghost btn--sm" id="pos-clear-filters">清除筛选</button>
        </div>`;
      return;
    }
    gridEl.innerHTML = list.map(productCardHtml).join('');
  }

  /* ---------------- 购物车渲染 ---------------- */
  function renderMemberBar() {
    const member = getMember();
    if (member) {
      memberBarEl.className = 'member-bar is-member';
      memberBarEl.innerHTML = `
        <span class="member-bar__avatar">${escapeHtml(member.name.slice(0, 1))}</span>
        <span class="member-bar__text">
          <span class="member-bar__name">${escapeHtml(member.name)} <span class="level-badge ${levelClass(member.level)}">${escapeHtml(member.level)}</span></span>
          <small>专享 ${discountLabel(member.discount_rate)} · 积分 ${fmtNumber(member.points)}</small>
        </span>
        <span class="member-bar__action">更换 ${icon('chevron-right', 14)}</span>`;
    } else {
      memberBarEl.className = 'member-bar';
      memberBarEl.innerHTML = `
        <span class="member-bar__avatar">${icon('user-plus', 18)}</span>
        <span class="member-bar__text">
          <strong>选择会员</strong>
          <small>享受会员折扣，每消费 1 元积 1 分</small>
        </span>
        <span class="member-bar__arrow">${icon('chevron-right', 16)}</span>`;
    }
  }

  function quickAddProducts() {
    const names = ['农夫山泉 饮用天然水', '可口可乐 汽水', '伊利 纯牛奶'];
    const picked = [];
    for (const name of names) {
      const p = products.find((item) => item.name === name && item.stock > 0);
      if (p) picked.push(p);
    }
    for (const p of products) {
      if (picked.length >= 3) break;
      if (p.stock > 0 && !picked.includes(p)) picked.push(p);
    }
    return picked;
  }

  function cartItemHtml(line) {
    const p = line.product;
    const atMax = line.qty >= p.stock;
    return `
      <div class="cart-item" data-cart-id="${p.id}" style="--item-color:${escapeHtml(p.color)}">
        <div class="ci-thumb" style="background:${escapeHtml(p.color)}">${escapeHtml(p.emoji)}</div>
        <div class="ci-main">
          <div class="ci-top">
            <span class="ci-name" title="${escapeHtml(p.name)}">${escapeHtml(p.name)}</span>
            <button type="button" class="ci-del" data-cart-act="remove" data-id="${p.id}" aria-label="移除 ${escapeHtml(p.name)}">${icon('x', 14)}</button>
          </div>
          <div class="ci-spec">${escapeHtml(p.spec)} · ${fmtMoney(p.price_cents)} / ${escapeHtml(p.unit)}</div>
          <div class="ci-bottom">
            <span class="ci-price">${fmtMoney(line.lineTotal)}</span>
            <div class="stepper" aria-label="${escapeHtml(p.name)} 数量">
              <button type="button" data-cart-act="dec" data-id="${p.id}" aria-label="减少数量">${icon('minus', 14)}</button>
              <span>${line.qty}</span>
              <button type="button" data-cart-act="inc" data-id="${p.id}" aria-label="增加数量" ${atMax ? 'disabled' : ''}>${icon('plus', 14)}</button>
            </div>
          </div>
        </div>
      </div>`;
  }

  function emptyCartHtml() {
    const quick = quickAddProducts();
    return `
      <div class="cart-empty">
        <div class="cart-empty__art">${icon('bag', 40)}</div>
        <h3>购物车还是空的</h3>
        <p>从左侧挑选商品，或扫描商品条码，<br>选好的商品会出现在这里。</p>
        ${quick.length ? `
          <div class="quick-add">
            <span class="quick-add__label">常购快捷添加</span>
            <div class="quick-add__chips">
              ${quick.map((p) => `<button type="button" class="quick-chip" data-quick-add="${p.id}">
                <span>${escapeHtml(p.emoji)}</span>${escapeHtml(p.name.split(' ')[0])}<b>+</b>
              </button>`).join('')}
            </div>
          </div>` : ''}
      </div>`;
  }

  function renderMobileBar(totals) {
    const count = totals.count;
    mobileBarEl.hidden = count === 0;
    posRoot.classList.toggle('has-cart', count > 0);
    if (count === 0) return;
    mobileBarEl.innerHTML = `
      <span class="cart-mobile-bar__left">
        <span class="cart-mobile-bar__badge">${count}</span>
        <span class="cart-mobile-bar__info"><small>已选 ${count} 件</small><b>${fmtMoney(totals.total)}</b></span>
      </span>
      <span class="cart-mobile-bar__cta">查看订单 ${icon('chevron-right', 16)}</span>`;
  }

  function renderCart({ bump = false } = {}) {
    const totals = computeTotals();
    const count = totals.count;
    const { member } = totals;

    cartHintEl.textContent = count > 0 ? `共 ${count} 件商品 · 订单号收款后自动生成` : '订单号收款后自动生成';

    if (count === 0) {
      cartItemsEl.innerHTML = emptyCartHtml();
      if (cartPanel.classList.contains('is-open')) closeMobileCart();
    } else {
      cartItemsEl.innerHTML = totals.lines.map(cartItemHtml).join('');
    }

    const empty = count === 0;
    const activeMember = empty ? null : member;
    cartSummaryEl.innerHTML = `
      <div class="sum-row"><span>商品小计（${count} 件）</span><b>${fmtMoney(totals.subtotal)}</b></div>
      ${activeMember ? `<div class="sum-row sum-row--discount"><span>会员优惠 · ${discountLabel(activeMember.discount_rate)}</span><b>-${fmtMoney(totals.discount)}</b></div>` : ''}
      <div class="sum-total">
        <div>
          <span class="sum-total__label">应收合计</span>
          <div class="sum-total__meta">${activeMember ? `本单可积 ${Math.floor(totals.total / 100)} 分` : '支持扫码支付、微信、支付宝、现金、银行卡'}</div>
        </div>
        <div class="sum-total__value ${bump ? 'bump' : ''}" id="sum-total-value"><small>¥</small>${fmtMoney(totals.total, { symbol: false })}</div>
      </div>
      <div class="cart-actions">
        <button type="button" class="btn btn--ghost" id="hold-order-btn" ${empty ? 'disabled' : ''}>${icon('bookmark', 16)}挂单</button>
        <button type="button" class="btn btn--primary" id="checkout-btn" ${empty ? 'disabled' : ''}>立即收款 ${icon('arrow-right', 17)}<kbd>F9</kbd></button>
      </div>`;

    renderMobileBar(totals);
    updateHoldBadge();
    return totals;
  }

  function updateHoldBadge() {
    holdCountEl.hidden = holds.length === 0;
    holdCountEl.textContent = String(holds.length);
  }

  /* ---------------- 移动端购物车 ---------------- */
  function openMobileCart() {
    if (computeTotals().count === 0) return;
    cartPanel.classList.add('is-open');
    cartBackdrop.classList.add('is-open');
    posRoot.classList.add('cart-open');
  }

  function closeMobileCart() {
    cartPanel.classList.remove('is-open');
    cartBackdrop.classList.remove('is-open');
    posRoot.classList.remove('cart-open');
  }

  /* ---------------- 加入购物车 ---------------- */
  function addToCart(productId, qty = 1, { animate = true } = {}) {
    const p = productMap.get(productId);
    if (!p) return false;
    if (p.stock <= 0) {
      toast(`「${p.name}」已售罄，请及时补货`, 'error');
      return false;
    }
    const existing = cartStore.items.find((it) => it.product_id === productId);
    const nextQty = (existing ? existing.qty : 0) + qty;
    if (nextQty > p.stock) {
      toast(`「${p.name}」库存仅剩 ${p.stock} ${p.unit}`, 'error');
      return false;
    }
    if (existing) existing.qty = nextQty;
    else cartStore.items.push({ product_id: productId, qty });
    cartStore.persist();
    renderCart({ bump: true });
    if (animate) {
      const card = gridEl.querySelector(`[data-product-id="${productId}"]`);
      if (card) {
        card.classList.add('is-added');
        setTimeout(() => card.classList.remove('is-added'), 320);
      }
    }
    const list = $('#cart-items');
    if (list) list.scrollTop = list.scrollHeight;
    return true;
  }

  function changeCartQty(productId, delta) {
    const item = cartStore.items.find((it) => it.product_id === productId);
    if (!item) return;
    const p = productMap.get(productId);
    if (delta > 0) {
      if (!p || item.qty >= p.stock) {
        toast(`「${p?.name || '该商品'}」库存仅剩 ${p?.stock ?? 0} ${p?.unit || '件'}`, 'error');
        return;
      }
      item.qty += 1;
    } else if (delta < 0) {
      item.qty -= 1;
      if (item.qty <= 0) cartStore.items = cartStore.items.filter((it) => it.product_id !== productId);
    }
    cartStore.persist();
    renderCart({ bump: true });
  }

  function removeCartItem(productId) {
    cartStore.items = cartStore.items.filter((it) => it.product_id !== productId);
    cartStore.persist();
    renderCart();
    if (cartStore.items.length > 0) {
      const list = $('#cart-items');
      if (list) list.scrollTop = list.scrollHeight;
    }
  }

  /* ---------------- 会员选择 ---------------- */
  function openMemberModal() {
    let keyword = '';
    let modal;
    modal = openModal({
      title: '选择会员',
      subtitle: '绑定会员后自动计算专属折扣，并累计消费积分',
      size: 'md',
      className: 'member-modal',
      content: `
        <div class="member-picker">
          <div class="search-field search-field--grow">
            <span class="search-field__icon">${icon('search', 16)}</span>
            <input type="text" id="member-search" class="search-field__input" placeholder="搜索会员姓名或手机号…" autocomplete="off" aria-label="搜索会员">
          </div>
          <div class="member-pick-list" id="member-pick-list"></div>
          <p class="member-picker__hint">${icon('info', 14)} 新顾客入会请前往「会员管理」添加，立享会员价。</p>
        </div>`,
      onMount: ({ overlay, close }) => {
        const listEl = overlay.querySelector('#member-pick-list');
        const searchEl = overlay.querySelector('#member-search');
        const renderList = () => {
          const q = keyword.trim().toLowerCase();
          const list = members.filter((m) => !q || m.name.toLowerCase().includes(q) || m.phone.includes(q));
          const guestSelected = !cartStore.memberId;
          const rows = [
            `<button type="button" class="pick-member ${guestSelected ? 'is-selected' : ''}" data-member-id="">
              <span class="avatar avatar--ghost">${icon('user', 18)}</span>
              <span class="pick-member__main">
                <span class="pick-member__name">散客结算</span>
                <span class="pick-member__sub">按原价结算，不累计积分</span>
              </span>
              <span class="pick-member__check">${icon('check', 14)}</span>
            </button>`,
            ...list.map((m) => {
              const selected = Number(cartStore.memberId) === m.id;
              return `<button type="button" class="pick-member ${selected ? 'is-selected' : ''}" data-member-id="${m.id}">
                <span class="avatar avatar--member ${levelClass(m.level)}">${escapeHtml(m.name.slice(0, 1))}</span>
                <span class="pick-member__main">
                  <span class="pick-member__name">${escapeHtml(m.name)} <span class="level-badge ${levelClass(m.level)}">${escapeHtml(m.level)}</span></span>
                  <span class="pick-member__sub">${maskPhone(m.phone)} · 专享 ${discountLabel(m.discount_rate)}</span>
                </span>
                <span class="pick-member__side"><b>${fmtNumber(m.points)}</b><small>积分</small></span>
                <span class="pick-member__check">${icon('check', 14)}</span>
              </button>`;
            }),
          ];
          if (list.length === 0) {
            rows.push(`<div class="mini-empty">没有找到匹配的会员，换个关键词试试。</div>`);
          }
          listEl.innerHTML = rows.join('');
        };
        renderList();
        searchEl.addEventListener('input', () => {
          keyword = searchEl.value;
          renderList();
        });
        listEl.addEventListener('click', (event) => {
          const row = event.target.closest('[data-member-id]');
          if (!row) return;
          const id = row.dataset.memberId ? Number(row.dataset.memberId) : null;
          const prevId = cartStore.memberId;
          cartStore.memberId = id;
          cartStore.persist();
          renderMemberBar();
          renderCart({ bump: true });
          close();
          if (id && id !== prevId) {
            const m = memberMap.get(id);
            if (m) toast(`已为 ${m.name} 绑定会员，专享 ${discountLabel(m.discount_rate)}`, 'success');
          } else if (!id && prevId) {
            toast('已切换为散客结算', 'info');
          }
        });
        setTimeout(() => searchEl.focus(), 80);
      },
    });
    return modal;
  }

  /* ---------------- 挂单 ---------------- */
  async function holdCurrentOrder() {
    if (cartStore.items.length === 0) {
      toast('购物车为空，无需挂单', 'info');
      return;
    }
    try {
      const res = await api.post('/api/held-orders', {
        items: cartStore.items.map((it) => ({ product_id: it.product_id, qty: it.qty })),
        member_id: cartStore.memberId,
      });
      holds.unshift(res.hold);
      cartStore.clear();
      closeMobileCart();
      renderMemberBar();
      renderCart();
      ctx.refreshShell();
      toast(`已挂单 ${res.hold.hold_no}，可在「挂单」中随时取回`, 'success', 2800);
    } catch (err) {
      toast(err.message || '挂单失败，请重试', 'error');
    }
  }

  function openHeldModal() {
    let modal;
    modal = openModal({
      title: '挂单列表',
      subtitle: '临时走开的顾客，订单可以随时取回继续结算',
      size: 'md',
      className: 'held-modal',
      content: `<div class="hold-list" id="hold-list"></div>`,
      onMount: ({ overlay, close }) => {
        const listEl = overlay.querySelector('#hold-list');
        const refreshTitle = () => {
          const sub = overlay.querySelector('.modal__subtitle');
          if (sub) sub.textContent = holds.length > 0 ? `当前有 ${holds.length} 笔挂单，取回后可继续编辑并收款` : '临时走开的顾客，订单可以随时取回继续结算';
        };
        const renderList = () => {
          refreshTitle();
          if (holds.length === 0) {
            listEl.innerHTML = `
              <div class="empty empty--compact">
                <div class="empty__icon">${icon('bookmark', 26)}</div>
                <h4>暂时没有挂单</h4>
                <p>顾客临时走开时，可以先把订单挂起，<br>回来后在「挂单」中一键取回。</p>
              </div>`;
            return;
          }
          listEl.innerHTML = holds.map((hold) => {
            const shown = hold.items.slice(0, 4);
            const extraCount = hold.items.length - shown.length;
            return `
              <div class="hold-card">
                <div class="hold-card__top">
                  <div class="hold-card__id">
                    <b class="num">${escapeHtml(hold.hold_no)}</b>
                    <span>${relativeTime(hold.created_at)} · ${fmtTime(hold.created_at)}</span>
                  </div>
                  <span class="badge badge--gray">${hold.item_count} 件</span>
                </div>
                ${hold.member_name ? `<div class="hold-card__member">${icon('user', 13)} ${escapeHtml(hold.member_name)}${hold.member_level ? ` · ${escapeHtml(hold.member_level)}` : ''}</div>` : ''}
                <div class="hold-items">
                  ${shown.map((it) => `<span class="hold-item">${escapeHtml(it.emoji)} ${escapeHtml(it.name)} ×${it.qty}</span>`).join('')}
                  ${extraCount > 0 ? `<span class="hold-item">+${extraCount}</span>` : ''}
                </div>
                ${hold.note ? `<div class="hold-note">备注：${escapeHtml(hold.note)}</div>` : ''}
                <div class="hold-card__bottom">
                  <div class="hold-total"><small>预计应收</small><b>${fmtMoney(hold.total_cents)}</b></div>
                  <div class="hold-actions">
                    <button type="button" class="btn btn--ghost btn--sm" data-hold-del="${hold.id}">${icon('trash', 14)}删除</button>
                    <button type="button" class="btn btn--primary btn--sm" data-hold-get="${hold.id}">取回订单 ${icon('arrow-right', 14)}</button>
                  </div>
                </div>
              </div>`;
          }).join('');
        };
        renderList();

        async function retrieveHold(hold) {
          const newItems = [];
          let adjusted = false;
          for (const it of hold.items) {
            const p = productMap.get(it.product_id);
            if (!p || p.stock <= 0) {
              adjusted = true;
              continue;
            }
            const qty = Math.min(it.qty, p.stock);
            if (qty < it.qty) adjusted = true;
            if (qty > 0) newItems.push({ product_id: p.id, qty });
          }
          if (newItems.length === 0) {
            toast('挂单中的商品都已售罄或下架，无法取回', 'error', 3000);
            return;
          }
          if (cartStore.items.length > 0) {
            const ok = await confirmDialog({
              title: '取回挂单并替换当前订单？',
              message: `当前购物车已有 ${cartStore.count()} 件商品，取回后将被这笔挂单替换。`,
              confirmText: '取回并替换',
              cancelText: '取消',
              iconName: 'bookmark',
            });
            if (!ok) return;
          }
          try {
            await api.del(`/api/held-orders/${hold.id}`);
          } catch (err) {
            toast(err.message || '取回失败，请重试', 'error');
            return;
          }
          holds = holds.filter((h) => h.id !== hold.id);
          const memberId = hold.member_id && memberMap.has(hold.member_id) ? hold.member_id : null;
          cartStore.replace(newItems, memberId);
          renderMemberBar();
          renderCart({ bump: true });
          close();
          ctx.refreshShell();
          toast(adjusted ? '已取回订单，部分商品库存有变动，已自动调整数量' : '已取回订单，可以继续编辑并收款', adjusted ? 'info' : 'success', 2800);
          const list = $('#cart-items');
          if (list) list.scrollTop = list.scrollHeight;
        }

        async function deleteHold(hold) {
          const ok = await confirmDialog({
            title: '删除这笔挂单？',
            message: `挂单 ${hold.hold_no} 共 ${hold.item_count} 件商品，删除后无法恢复。`,
            confirmText: '删除挂单',
            cancelText: '保留',
            danger: true,
            iconName: 'trash',
          });
          if (!ok) return;
          try {
            await api.del(`/api/held-orders/${hold.id}`);
          } catch (err) {
            toast(err.message || '删除失败，请重试', 'error');
            return;
          }
          holds = holds.filter((h) => h.id !== hold.id);
          renderList();
          updateHoldBadge();
          ctx.refreshShell();
          toast('已删除挂单', 'info');
        }

        listEl.addEventListener('click', (event) => {
          const getBtn = event.target.closest('[data-hold-get]');
          if (getBtn) {
            const hold = holds.find((h) => h.id === Number(getBtn.dataset.holdGet));
            if (hold) retrieveHold(hold);
            return;
          }
          const delBtn = event.target.closest('[data-hold-del]');
          if (delBtn) {
            const hold = holds.find((h) => h.id === Number(delBtn.dataset.holdDel));
            if (hold) deleteHold(hold);
          }
        });
      },
    });
  }

  /* ---------------- 清空订单 ---------------- */
  async function clearCurrentOrder() {
    const totals = computeTotals();
    if (totals.count === 0) return;
    const ok = await confirmDialog({
      title: '清空当前订单？',
      message: `将移除购物车中的 ${totals.count} 件商品${totals.member ? `，并取消已选会员「${totals.member.name}」` : ''}。`,
      confirmText: '清空订单',
      cancelText: '再想想',
      danger: true,
      iconName: 'trash',
    });
    if (!ok) return;
    cartStore.clear();
    closeMobileCart();
    renderMemberBar();
    renderCart();
    toast('已清空当前订单', 'info');
    searchInput.focus();
  }

  /* ---------------- 结算收款 ---------------- */
  function buildQuickAmounts(total) {
    const map = new Map();
    map.set(total, '刚好');
    const candidates = [Math.ceil(total / 1000) * 1000, 2000, 5000, 10000, 20000];
    for (const v of candidates) {
      if (v > total && !map.has(v) && map.size < 4) map.set(v, fmtMoney(v, { symbol: true }));
    }
    return Array.from(map.entries()).map(([value, label]) => ({ value, label }));
  }

  function openCheckout() {
    if (isCheckoutBusy) return;
    const totals = computeTotals();
    if (totals.count === 0) {
      toast('购物车还是空的，先挑选商品吧', 'info');
      return;
    }
    selectedPayment = 'scan';
    cashReceivedInput = '';
    isCheckoutBusy = false;

    // 扫码支付状态：code = 扫顾客付款码（被扫）；qr = 出示收款码（主扫）
    let scanMode = 'code';
    let scanCode = '';
    let scanError = '';
    let paySession = null;
    let payDeadline = 0;
    let payPollTimer = null;
    let countdownTimer = null;
    let qrState = 'idle'; // idle | creating | pending | paid | expired | cancelled | error
    let qrError = '';

    function stopScanTimers() {
      if (payPollTimer) { clearInterval(payPollTimer); payPollTimer = null; }
      if (countdownTimer) { clearInterval(countdownTimer); countdownTimer = null; }
    }

    function cancelSessionBestEffort() {
      if (paySession && (qrState === 'pending' || paySession.status === 'pending')) {
        api.post(`/api/payments/${paySession.pay_no}/cancel`).catch(() => {});
      }
    }

    const modalContent = `
      <div class="checkout" id="checkout-root">
        <div class="checkout__hero">
          <div class="checkout__label">本单应收 · ${totals.count} 件商品</div>
          <div class="checkout__amount"><small>¥</small>${fmtMoney(totals.total, { symbol: false })}</div>
          ${totals.discount > 0
            ? `<div class="checkout__discount">${icon('gift', 13)} 已为 ${escapeHtml(totals.member.name)} 优惠 ${fmtMoney(totals.discount)}</div>`
            : `<div class="checkout__discount checkout__discount--plain">${totals.member ? `${escapeHtml(totals.member.name)} · 会员折扣已自动计算` : '散客订单 · 暂无会员优惠'}</div>`}
        </div>
        <div class="pay-grid" role="group" aria-label="选择收款方式">
          ${Object.entries(PAYMENTS).map(([key, pay]) => `
            <button type="button" class="pay-option ${key === selectedPayment ? 'is-active' : ''}" data-pay="${key}" aria-pressed="${key === selectedPayment}">
              <span class="pay-option__glyph pay-option__glyph--${pay.cls}">${pay.glyph}</span>
              <span>${pay.label}</span>
              <span class="pay-option__check">${icon('check', 12)}</span>
            </button>`).join('')}
        </div>
        <div id="pay-detail"></div>
        <div class="checkout__actions">
          <button type="button" class="btn btn--ghost" data-checkout-cancel>再想想</button>
          <button type="button" class="btn btn--primary" id="confirm-pay"></button>
        </div>
      </div>`;

    openModal({
      title: '确认收款',
      subtitle: '请选择顾客的付款方式并完成收款',
      size: 'md',
      className: 'checkout-modal',
      content: modalContent,
      onClose: () => {
        stopScanTimers();
        cancelSessionBestEffort();
        activeCheckoutOverlay = null;
      },
      onMount: ({ overlay, close }) => {
        activeCheckoutOverlay = overlay;

        function getReceivedCents() {
          if (selectedPayment !== 'cash') return totals.total;
          if (cashReceivedInput === '' || cashReceivedInput === null) return NaN;
          const n = Number(cashReceivedInput);
          if (!Number.isFinite(n)) return NaN;
          return Math.round(n * 100);
        }

        function updateConfirmButton() {
          const btn = overlay.querySelector('#confirm-pay');
          if (!btn) return;
          const isQrScan = selectedPayment === 'scan' && scanMode === 'qr';
          btn.style.display = isQrScan ? 'none' : '';
          if (isQrScan) return;
          let disabled = isCheckoutBusy;
          if (selectedPayment === 'cash') {
            const received = getReceivedCents();
            if (!Number.isFinite(received) || received < totals.total) disabled = true;
          }
          btn.disabled = disabled;
          if (isCheckoutBusy) {
            btn.innerHTML = '<span class="btn-spinner"></span>正在收款…';
          } else if (selectedPayment === 'scan' || selectedPayment === 'cash') {
            btn.innerHTML = `确认收款 <b>${fmtMoney(totals.total)}</b>`;
          } else {
            btn.innerHTML = `确认已收款 <b>${fmtMoney(totals.total)}</b>`;
          }
        }

        function updateCashSummary() {
          const changeBox = overlay.querySelector('#change-box');
          const changeValue = overlay.querySelector('#change-value');
          if (!changeBox || !changeValue) return;
          const received = getReceivedCents();
          if (!Number.isFinite(received)) {
            changeBox.classList.add('is-short');
            changeValue.textContent = '请输入金额';
          } else if (received < totals.total) {
            changeBox.classList.add('is-short');
            changeValue.textContent = `还差 ${fmtMoney(totals.total - received)}`;
          } else {
            changeBox.classList.remove('is-short');
            changeValue.textContent = fmtMoney(received - totals.total);
          }
          overlay.querySelectorAll('[data-cash]').forEach((chip) => {
            chip.classList.toggle('is-active', Number.isFinite(received) && Number(chip.dataset.cash) === received);
          });
          updateConfirmButton();
        }

        /* ---------- 扫码支付：面板 / 收款单 / 轮询 ---------- */
        function formatCountdown(ms) {
          const sec = Math.max(0, Math.ceil(ms / 1000));
          return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`;
        }

        function updateCountdown() {
          const el = overlay.querySelector('#scan-qr-countdown');
          if (!el) return;
          const remain = payDeadline - Date.now();
          el.textContent = formatCountdown(remain);
          el.classList.toggle('is-low', remain <= 15000);
        }

        function renderScanDetail() {
          const detailEl = overlay.querySelector('#pay-detail');
          if (!detailEl) return;
          detailEl.innerHTML = `
            <div class="scan-pay">
              <div class="scan-tabs" role="tablist" aria-label="扫码支付方式">
                <button type="button" class="scan-tab ${scanMode === 'code' ? 'is-active' : ''}" data-scan-mode="code" role="tab" aria-selected="${scanMode === 'code'}">${icon('scan', 15)}扫顾客付款码</button>
                <button type="button" class="scan-tab ${scanMode === 'qr' ? 'is-active' : ''}" data-scan-mode="qr" role="tab" aria-selected="${scanMode === 'qr'}">${icon('qr', 15)}出示收款码</button>
              </div>
              <div id="scan-pay-body"></div>
            </div>`;
          renderScanBody();
        }

        function renderScanBody() {
          const body = overlay.querySelector('#scan-pay-body');
          if (!body) return;
          if (scanMode === 'code') renderScanCode(body);
          else renderScanQr(body);
        }

        function renderScanCode(body) {
          body.innerHTML = `
            <div class="scan-code">
              <div class="scan-code__field ${scanError ? 'is-error' : ''}">
                <span class="scan-code__icon">${icon('scan', 20)}</span>
                <input type="text" id="scan-pay-input" class="scan-code__input num" inputmode="numeric" autocomplete="off"
                  maxlength="24" placeholder="扫描或输入顾客的微信 / 支付宝付款码" value="${escapeHtml(scanCode)}"
                  aria-label="顾客付款码" ${isCheckoutBusy ? 'disabled' : ''}>
                <button type="button" class="scan-code__cam" id="scan-pay-camera" aria-label="用相机扫描顾客付款码" title="用相机扫描顾客付款码" ${isCheckoutBusy ? 'disabled' : ''}>${icon('camera', 19)}</button>
                <button type="button" class="scan-code__clear" id="scan-pay-clear" aria-label="清空付款码" ${scanCode && !isCheckoutBusy ? '' : 'hidden'}>${icon('x', 14)}</button>
              </div>
              ${scanError
                ? `<div class="scan-code__error" id="scan-pay-error" role="alert">${icon('alert', 14)}<span>${escapeHtml(scanError)}</span></div>`
                : `<div class="scan-code__hint">${icon('info', 13)}<span>支持微信、支付宝付款码（16-24 位数字）：可用扫码枪扫描、点右侧相机用摄像头扫，扫描后按回车完成扣款。</span></div>`}
              <div class="scan-demo">
                <span class="scan-demo__label">没有实物付款码？</span>
                <button type="button" class="scan-demo__chip scan-demo__chip--wechat" data-demo-code="wechat" ${isCheckoutBusy ? 'disabled' : ''}>${icon('scan', 13)}模拟微信付款码</button>
                <button type="button" class="scan-demo__chip scan-demo__chip--alipay" data-demo-code="alipay" ${isCheckoutBusy ? 'disabled' : ''}>${icon('scan', 13)}模拟支付宝付款码</button>
              </div>
            </div>`;
          const input = body.querySelector('#scan-pay-input');
          if (input && !isCheckoutBusy) {
            setTimeout(() => {
              if (document.body.contains(input) && overlay.contains(input) && !isCheckoutBusy) {
                try { input.focus({ preventScroll: true }); } catch (err) { /* ignore */ }
              }
            }, 50);
          }
        }

        function renderScanQr(body) {
          if (qrState === 'idle' || qrState === 'creating') {
            body.innerHTML = '<div class="scan-qr-status"><span class="spinner"></span><span>正在生成收款码…</span></div>';
            return;
          }
          if (qrState === 'error') {
            body.innerHTML = `
              <div class="scan-qr-status is-error">
                <span class="scan-qr-status__icon">${icon('alert', 22)}</span>
                <b>收款未完成</b>
                <small>${escapeHtml(qrError || '生成收款码失败，请重试')}</small>
                <button type="button" class="btn btn--primary btn--sm" data-qr-refresh>${icon('refresh', 14)}重新生成收款码</button>
              </div>`;
            return;
          }
          if (qrState === 'expired' || qrState === 'cancelled') {
            const isExpired = qrState === 'expired';
            body.innerHTML = `
              <div class="scan-qr-status">
                <span class="scan-qr-status__icon">${icon(isExpired ? 'clock' : 'x', 22)}</span>
                <b>${isExpired ? '收款码已过期' : '本次收款已取消'}</b>
                <small>${isExpired ? '为保障资金安全，收款码超过有效期会自动失效' : '顾客无法再扫描此收款码付款'}</small>
                <button type="button" class="btn btn--primary btn--sm" data-qr-refresh>${icon('refresh', 14)}重新生成收款码</button>
              </div>`;
            return;
          }
          if (qrState === 'paid' || qrState === 'finalizing') {
            body.innerHTML = '<div class="scan-qr-status is-success"><span class="spinner"></span><span>已收到顾客付款，正在完成订单…</span></div>';
            return;
          }
          // pending：展示收款二维码与有效期
          if (!paySession) return;
          const svg = qrSvg(paySession.qr_text, { size: 208, margin: 2, dark: '#1e2a24', light: '#ffffff' });
          body.innerHTML = `
            <div class="scan-qr">
              <div class="scan-qr__card">
                <div class="scan-qr__brand">
                  <span class="scan-qr__logo">${icon('scan', 17)}</span>
                  <span class="scan-qr__brand-text"><b>扫码支付</b><small>${escapeHtml(ctx.meta.store.name)}</small></span>
                </div>
                <div class="scan-qr__code" id="scan-qr-code">${svg}</div>
                <div class="scan-qr__amount"><small>¥</small>${fmtMoney(paySession.amount_cents, { symbol: false })}</div>
                <div class="scan-qr__no num">${escapeHtml(paySession.pay_no)}</div>
              </div>
              <div class="scan-qr__side">
                <div class="scan-qr__timer">
                  <small>收款码有效期</small>
                  <b id="scan-qr-countdown">--:--</b>
                </div>
                <p class="scan-qr__hint">${icon('info', 13)}<span>请顾客使用微信或支付宝「扫一扫」扫描左侧二维码，支付成功后会自动完成收款。</span></p>
                <a class="scan-qr__link" href="${escapeHtml(paySession.pay_url)}" target="_blank" rel="noopener">${icon('smartphone', 14)}在电脑上打开付款页（模拟手机扫码）</a>
                <div class="scan-qr__demo">
                  <span class="scan-qr__demo-label">演示：模拟顾客支付成功</span>
                  <div class="scan-qr__demo-btns">
                    <button type="button" class="scan-demo__chip scan-demo__chip--wechat" data-demo-confirm="wechat">模拟微信支付</button>
                    <button type="button" class="scan-demo__chip scan-demo__chip--alipay" data-demo-confirm="alipay">模拟支付宝支付</button>
                  </div>
                </div>
                <div class="scan-qr__ops">
                  <button type="button" class="link-btn" data-qr-refresh>${icon('refresh', 13)}刷新收款码</button>
                  <button type="button" class="link-btn link-btn--danger" data-qr-cancel>${icon('x', 13)}取消本次收款</button>
                </div>
              </div>
            </div>`;
          if (!payPollTimer) payPollTimer = setInterval(pollQrPayment, 1500);
          if (!countdownTimer) countdownTimer = setInterval(updateCountdown, 250);
          updateCountdown();
        }

        async function createQrSession() {
          stopScanTimers();
          qrState = 'creating';
          qrError = '';
          paySession = null;
          if (scanMode === 'qr') renderScanBody();
          try {
            const res = await api.post('/api/payments', { amount_cents: totals.total });
            if (!document.body.contains(overlay) || !overlay.isConnected) {
              api.post(`/api/payments/${res.payment.pay_no}/cancel`).catch(() => {});
              return;
            }
            paySession = res.payment;
            payDeadline = Date.now() + (res.payment.expires_in || 120) * 1000;
            qrState = 'pending';
            if (scanMode === 'qr') renderScanBody();
          } catch (err) {
            qrState = 'error';
            qrError = err.message || '生成收款码失败，请重试';
            if (scanMode === 'qr') renderScanBody();
          }
        }

        async function pollQrPayment() {
          if (!paySession || qrState !== 'pending' || isCheckoutBusy) return;
          const payNo = paySession.pay_no;
          try {
            const res = await api.get(`/api/payments/${payNo}`);
            if (!paySession || paySession.pay_no !== payNo || qrState !== 'pending') return;
            const p = res.payment;
            paySession = { ...paySession, ...p };
            if (p.status === 'paid') {
              stopScanTimers();
              qrState = 'paid';
              if (scanMode === 'qr') renderScanBody();
              submitOrder({ pay_no: p.pay_no });
            } else if (p.status === 'expired' || p.status === 'cancelled') {
              stopScanTimers();
              qrState = p.status;
              if (scanMode === 'qr') renderScanBody();
            }
          } catch (err) {
            if (err.status === 404 && qrState === 'pending') {
              stopScanTimers();
              qrState = 'error';
              qrError = '收款单已失效，请重新生成收款码';
              if (scanMode === 'qr') renderScanBody();
            }
          }
        }

        async function demoConfirmQr(channel) {
          if (!paySession || qrState !== 'pending' || isCheckoutBusy) return;
          try {
            await api.post(`/api/payments/${paySession.pay_no}/confirm`, { channel });
          } catch (err) {
            toast(err.message || '模拟支付失败，请重试', 'error');
          }
          await pollQrPayment();
        }

        async function cancelCurrentQr() {
          if (!paySession || qrState !== 'pending') return;
          stopScanTimers();
          const payNo = paySession.pay_no;
          try {
            const res = await api.post(`/api/payments/${payNo}/cancel`);
            paySession = { ...paySession, ...res.payment };
          } catch (err) { /* 忽略：服务端可能已过期 */ }
          qrState = 'cancelled';
          if (scanMode === 'qr') renderScanBody();
        }

        function switchScanMode(next) {
          if (next === scanMode || isCheckoutBusy) return;
          if (next === 'qr') {
            scanMode = 'qr';
            scanError = '';
            renderScanDetail();
            if (qrState === 'idle') createQrSession();
          } else {
            cancelSessionBestEffort();
            stopScanTimers();
            paySession = null;
            qrState = 'idle';
            scanMode = 'code';
            renderScanDetail();
          }
          updateConfirmButton();
        }

        function leaveScanMode() {
          cancelSessionBestEffort();
          stopScanTimers();
          paySession = null;
          qrState = 'idle';
          qrError = '';
          scanError = '';
          scanMode = 'code';
        }

        function demoPayCode(channel) {
          let digits = '';
          for (let i = 0; i < 16; i += 1) digits += String(Math.floor(Math.random() * 10));
          return channel === 'alipay' ? `28${digits}` : `13${digits}`;
        }

        function submitScanCode(raw) {
          if (isCheckoutBusy) return;
          const code = String(raw || '').replace(/\s+/g, '');
          scanCode = code;
          if (!/^\d{16,24}$/.test(code)) {
            scanError = '付款码应为 16-24 位数字，请重新扫描顾客的付款码';
            playBeep('error');
            if (scanMode === 'code') renderScanBody();
            return;
          }
          scanError = '';
          submitOrder({ pay_code: code });
        }

        /** 手机 / 电脑摄像头扫描顾客付款码 */
        async function openPayCodeCameraScan() {
          try {
            const { openCameraScanner } = await import('../camera-scan.js');
            openCameraScanner({
              title: '相机扫描顾客付款码',
              subtitle: '对准顾客手机上的微信 / 支付宝付款码，识别后自动完成扣款',
              tip: '支持一维付款码与二维码；识别成功后自动收款并关闭相机',
              mode: 'paycode',
              onDetect: (text) => {
                const clean = String(text || '').replace(/\s+/g, '');
                if (!/^\d{16,24}$/.test(clean)) return false;
                scanCode = clean;
                submitScanCode(clean);
                return true;
              },
            });
          } catch (err) {
            toast(err.message || '相机扫码启动失败，请重试', 'error');
          }
        }

        function renderPayDetail() {
          const detailEl = overlay.querySelector('#pay-detail');
          if (selectedPayment === 'scan') {
            renderScanDetail();
            if (scanMode === 'qr' && qrState === 'idle') createQrSession();
            updateConfirmButton();
            return;
          }
          if (selectedPayment === 'cash') {
            const quick = buildQuickAmounts(totals.total);
            detailEl.innerHTML = `
              <div class="cash-box">
                <div class="cash-row">
                  <div class="cash-field">
                    <label for="cash-received">现金实收</label>
                    <div class="cash-input-wrap">
                      <span>¥</span>
                      <input type="text" id="cash-received" class="cash-input" inputmode="decimal" autocomplete="off"
                        value="${escapeHtml(cashReceivedInput)}" placeholder="0.00" aria-label="现金实收金额">
                    </div>
                  </div>
                  <div class="change-box" id="change-box">
                    <label>应找零</label>
                    <div class="change-box__value" id="change-value">¥0.00</div>
                  </div>
                </div>
                <div class="quick-cash" aria-label="快捷金额">
                  ${quick.map((q) => `<button type="button" class="quick-cash__chip" data-cash="${q.value}">${q.label}</button>`).join('')}
                </div>
              </div>
              <div class="pay-tip">${icon('info', 15)}<span>请核对实收金额，系统会自动计算找零；确认无误后完成收款。</span></div>`;
            updateCashSummary();
          } else {
            detailEl.innerHTML = `
              <div class="pay-tip pay-tip--lg">
                <span class="pay-option__glyph pay-option__glyph--${PAYMENTS[selectedPayment].cls}">${PAYMENTS[selectedPayment].glyph}</span>
                <span><b>${PAYMENTS[selectedPayment].label}</b><br>${PAYMENTS[selectedPayment].hint}，确认到账后点击下方按钮完成收款。</span>
              </div>`;
            updateConfirmButton();
          }
        }

        function updatePayOptions() {
          overlay.querySelectorAll('[data-pay]').forEach((btn) => {
            const active = btn.dataset.pay === selectedPayment;
            btn.classList.toggle('is-active', active);
            btn.setAttribute('aria-pressed', active ? 'true' : 'false');
          });
        }

        async function submitOrder(scanExtra = null) {
          if (isCheckoutBusy) return;
          if (!scanExtra) {
            if (selectedPayment === 'cash') {
              const received = getReceivedCents();
              if (!Number.isFinite(received)) {
                toast('请输入现金实收金额', 'error');
                return;
              }
              if (received < totals.total) {
                toast('实收金额不足，请核对后再试', 'error');
                return;
              }
            }
          } else if (scanExtra.pay_code && !/^\d{16,24}$/.test(scanExtra.pay_code)) {
            return;
          }
          isCheckoutBusy = true;
          updateConfirmButton();
          if (selectedPayment === 'scan' && scanMode === 'code') renderScanBody();

          const payload = {
            items: cartStore.items.map((it) => ({ product_id: it.product_id, qty: it.qty })),
            member_id: cartStore.memberId,
          };
          if (scanExtra && scanExtra.pay_no) {
            payload.payment_method = 'scan';
            payload.pay_no = scanExtra.pay_no;
          } else if (scanExtra && scanExtra.pay_code) {
            payload.payment_method = 'scan';
            payload.pay_code = scanExtra.pay_code;
          } else {
            payload.payment_method = selectedPayment;
            if (selectedPayment === 'cash') payload.received = getReceivedCents() / 100;
          }

          try {
            const res = await api.post('/api/orders', payload);
            isCheckoutBusy = false;
            stopScanTimers();
            close();
            if (res.order.pay_mode === 'scan') playBeep('pay');
            await handleOrderSuccess(res.order);
          } catch (err) {
            isCheckoutBusy = false;
            toast(err.message || '收款失败，请重试', 'error', 3400);
            if (scanExtra && scanExtra.pay_no) {
              qrState = 'error';
              qrError = err.message || '订单提交失败，请重新生成收款码';
            } else if (scanExtra && scanExtra.pay_code) {
              scanError = err.message || '付款码识别失败，请重新输入';
              scanCode = '';
              playBeep('error');
            }
            if (selectedPayment === 'scan') {
              renderScanDetail();
              updateConfirmButton();
            } else {
              updateConfirmButton();
            }
            if (err.status === 409 || err.status === 400 || err.status === 404) {
              // 商品、库存、价格或会员折扣可能已在其他设备上变化：重新拉取并校正购物车
              try {
                await Promise.all([reloadProducts(), reloadMembers()]);
              } catch (reloadErr) { /* 刷新失败时仍按原购物车展示 */ }
              const changed = reconcileCart({ notify: false });
              renderCategories();
              renderProductGrid();
              renderMemberBar();
              renderCart();
              // 弹窗内的应收金额/件数是打开时计算的快照；若与最新购物车不一致，继续留在弹窗只会反复失败
              const latestTotals = computeTotals();
              const stale = latestTotals.total !== totals.total
                || latestTotals.subtotal !== totals.subtotal
                || latestTotals.count !== totals.count;
              if (changed || stale) {
                stopScanTimers();
                toast(
                  changed
                    ? '商品库存已更新，已为你同步调整订单，请核对后重新收款'
                    : '商品价格或会员折扣已更新，请核对金额后重新收款',
                  'info', 3600
                );
                close();
              } else if (selectedPayment === 'scan') {
                renderScanDetail();
                updateConfirmButton();
              }
            } else {
              updateConfirmButton();
            }
          }
        }

        overlay.addEventListener('click', (event) => {
          const scanTab = event.target.closest('[data-scan-mode]');
          if (scanTab) {
            switchScanMode(scanTab.dataset.scanMode);
            return;
          }
          if (event.target.closest('#scan-pay-clear')) {
            if (isCheckoutBusy) return;
            scanCode = '';
            scanError = '';
            renderScanBody();
            return;
          }
          if (event.target.closest('#scan-pay-camera')) {
            if (!isCheckoutBusy) openPayCodeCameraScan();
            return;
          }
          const demoCode = event.target.closest('[data-demo-code]');
          if (demoCode && !isCheckoutBusy) {
            const code = demoPayCode(demoCode.dataset.demoCode);
            scanCode = code;
            submitScanCode(code);
            return;
          }
          const demoConfirm = event.target.closest('[data-demo-confirm]');
          if (demoConfirm && !isCheckoutBusy) {
            demoConfirmQr(demoConfirm.dataset.demoConfirm);
            return;
          }
          if (event.target.closest('[data-qr-refresh]')) {
            if (!isCheckoutBusy) createQrSession();
            return;
          }
          if (event.target.closest('[data-qr-cancel]')) {
            cancelCurrentQr();
            return;
          }
          const payBtn = event.target.closest('[data-pay]');
          if (payBtn && !isCheckoutBusy) {
            const next = payBtn.dataset.pay;
            if (!PAYMENTS[next] || next === selectedPayment) return;
            if (selectedPayment === 'scan') leaveScanMode();
            selectedPayment = next;
            if (selectedPayment === 'cash' && !cashReceivedInput) {
              cashReceivedInput = centsToYuanInput(totals.total);
            }
            updatePayOptions();
            renderPayDetail();
            return;
          }
          const quickBtn = event.target.closest('[data-cash]');
          if (quickBtn && !isCheckoutBusy) {
            cashReceivedInput = centsToYuanInput(Number(quickBtn.dataset.cash));
            const input = overlay.querySelector('#cash-received');
            if (input) {
              input.value = cashReceivedInput;
              input.focus();
            }
            updateCashSummary();
            return;
          }
          if (event.target.closest('[data-checkout-cancel]')) {
            if (!isCheckoutBusy) close();
            return;
          }
          if (event.target.closest('#confirm-pay')) {
            if (selectedPayment === 'scan') {
              const input = overlay.querySelector('#scan-pay-input');
              submitScanCode(input ? input.value : scanCode);
              return;
            }
            submitOrder();
          }
        });

        overlay.addEventListener('input', (event) => {
          if (event.target.id === 'cash-received') {
            cashReceivedInput = event.target.value;
            updateCashSummary();
            return;
          }
          if (event.target.id === 'scan-pay-input') {
            const cleaned = event.target.value.replace(/[^\d]/g, '').slice(0, 24);
            if (cleaned !== event.target.value) event.target.value = cleaned;
            scanCode = cleaned;
            if (scanError) {
              scanError = '';
              const errEl = overlay.querySelector('#scan-pay-error');
              const field = overlay.querySelector('.scan-code__field');
              if (field) field.classList.remove('is-error');
              if (errEl) {
                const hint = document.createElement('div');
                hint.className = 'scan-code__hint';
                hint.innerHTML = `${icon('info', 13)}<span>支持微信、支付宝付款码（16-24 位数字）：可用扫码枪扫描、点右侧相机用摄像头扫，扫描后按回车完成扣款。</span>`;
                errEl.replaceWith(hint);
              }
            }
            const clearBtn = overlay.querySelector('#scan-pay-clear');
            if (clearBtn) clearBtn.hidden = !cleaned;
          }
        });

        overlay.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          if (event.target.id === 'cash-received') {
            event.preventDefault();
            submitOrder();
            return;
          }
          if (event.target.id === 'scan-pay-input') {
            event.preventDefault();
            event.stopPropagation();
            if (!isCheckoutBusy) submitScanCode(event.target.value);
          }
        });

        renderPayDetail();
      },
    });
  }

  async function handleOrderSuccess(order) {
    cartStore.clear();
    closeMobileCart();
    renderMemberBar();
    renderCart();
    try {
      await Promise.all([reloadProducts(), reloadMembers()]);
    } catch (err) {
      /* 商品列表稍后仍可通过切换页面刷新 */
    }
    reconcileCart();
    renderCategories();
    renderProductGrid();
    renderMemberBar();
    renderCart();
    ctx.refreshShell();
    showSuccessModal(order);
  }

  function showSuccessModal(order) {
    const pay = PAYMENTS[order.payment_method] || PAYMENTS.wechat;
    const isCash = order.payment_method === 'cash';
    const isScan = order.pay_mode === 'scan';
    const payTitle = isScan ? `扫码支付 · ${pay.label}` : pay.label;
    const scanDetail = isScan
      ? (order.pay_tail ? `付款码尾号 ${escapeHtml(order.pay_tail)} · 已自动扣款` : `收款单 ${escapeHtml(order.pay_no || '')} · 已到账`)
      : `${pay.label}已收款，无需找零`;
    openModal({
      title: '',
      showClose: true,
      size: 'sm',
      className: 'success-modal',
      content: `
        <div class="success">
          <div class="success__icon">${icon('check', 36)}</div>
          <h3 class="success__title">收款成功</h3>
          <div class="success__amount"><small>¥</small>${fmtMoney(order.total_cents, { symbol: false })}</div>
          <div class="success__sub">${escapeHtml(payTitle)} · 订单 ${escapeHtml(order.order_no)}</div>
          ${isCash ? `
            <div class="success__change">
              <span>实收 <b>${fmtMoney(order.received_cents)}</b></span>
              <span class="success__change-sep"></span>
              <span>找零 <b>${fmtMoney(order.change_cents)}</b></span>
            </div>` : `
            <div class="success__change success__change--plain">
              <span>${icon('check-circle', 15)} ${scanDetail}</span>
            </div>`}
          <div class="success__meta">
            <div><small>下单时间</small><span>${fmtDateTimeFull(order.created_at).slice(0, 16)}</span></div>
            <div><small>会员</small><span>${order.member_name ? `${escapeHtml(order.member_name)}${order.member_level ? ` · ${escapeHtml(order.member_level)}` : ''}` : '散客'}</span></div>
            <div><small>商品件数</small><span>${order.items.reduce((s, it) => s + it.qty, 0)} 件</span></div>
            <div><small>本单积分</small><span>${order.member_name ? `+${order.points_earned} 分（当前 ${order.member_points ?? '—'} 分）` : '未累计'}</span></div>
          </div>
          <div class="success__actions">
            <button type="button" class="btn btn--ghost" id="print-receipt-btn">${icon('printer', 16)}打印小票</button>
            <button type="button" class="btn btn--primary" id="next-order-btn">继续收银 ${icon('arrow-right', 16)}</button>
          </div>
        </div>`,
      onMount: ({ overlay, close }) => {
        overlay.querySelector('#print-receipt-btn').addEventListener('click', () => {
          printReceipt(order);
        });
        overlay.querySelector('#next-order-btn').addEventListener('click', () => {
          close();
          setTimeout(() => {
            if (window.innerWidth > 900) searchInput.focus();
          }, 220);
        });
      },
    });
  }

  /* ---------------- 事件委托 ---------------- */
  function handleClick(event) {
    if (event.target.closest('#member-bar')) {
      openMemberModal();
      return;
    }
    if (event.target.closest('#hold-list-btn')) {
      openHeldModal();
      return;
    }
    if (event.target.closest('#clear-cart')) {
      clearCurrentOrder();
      return;
    }
    if (event.target.closest('#scan-status-btn')) {
      openScannerSimulator();
      return;
    }
    if (event.target.closest('#camera-scan-btn')) {
      openProductCameraScan();
      return;
    }
    if (event.target.closest('#checkout-btn')) {
      openCheckout();
      return;
    }
    if (event.target.closest('#hold-order-btn')) {
      holdCurrentOrder();
      return;
    }
    if (event.target.closest('#cart-mobile-bar')) {
      openMobileCart();
      return;
    }
    if (event.target.closest('#cart-backdrop') || event.target.closest('#cart-mobile-close') || event.target.closest('#cart-close-btn')) {
      closeMobileCart();
      return;
    }
    if (event.target.closest('#pos-search-clear')) {
      searchTerm = '';
      searchInput.value = '';
      searchClear.hidden = true;
      renderProductGrid();
      searchInput.focus();
      return;
    }
    if (event.target.closest('#pos-clear-filters')) {
      activeCategory = 'all';
      searchTerm = '';
      searchInput.value = '';
      searchClear.hidden = true;
      renderCategories();
      renderProductGrid();
      searchInput.focus();
      return;
    }
    const catBtn = event.target.closest('[data-cat]');
    if (catBtn) {
      activeCategory = catBtn.dataset.cat;
      renderCategories();
      renderProductGrid();
      return;
    }
    const quickAdd = event.target.closest('[data-quick-add]');
    if (quickAdd) {
      addToCart(Number(quickAdd.dataset.quickAdd));
      return;
    }
    const cartAct = event.target.closest('[data-cart-act]');
    if (cartAct) {
      const id = Number(cartAct.dataset.id);
      const act = cartAct.dataset.cartAct;
      if (act === 'inc') changeCartQty(id, 1);
      else if (act === 'dec') changeCartQty(id, -1);
      else if (act === 'remove') removeCartItem(id);
      return;
    }
    const card = event.target.closest('[data-product-id]');
    if (card && !card.disabled) {
      addToCart(Number(card.dataset.productId));
    }
  }

  function handleInput(event) {
    if (event.target.id === 'pos-search') {
      searchTerm = event.target.value;
      searchClear.hidden = !searchTerm;
      renderProductGrid();
    }
  }

  function handleSearchKeydown(event) {
    if (event.target.id !== 'pos-search' || event.key !== 'Enter') return;
    event.preventDefault();
    const q = searchTerm.trim();
    if (!q) return;
    // 纯数字且不匹配商品名：按商品条码处理（扫码枪输入后回车、手动输入条码均可）
    if (/^\d{6,24}$/.test(q) && !products.some((p) => p.name.includes(q))) {
      searchTerm = '';
      searchInput.value = '';
      searchClear.hidden = true;
      renderProductGrid();
      handleBarcodeScan(q, { source: 'search' });
      return;
    }
    const first = getFilteredProducts().find((p) => p.stock > 0);
    if (!first) {
      toast('没有找到可售商品，请调整搜索条件', 'info');
      return;
    }
    if (addToCart(first.id)) {
      searchTerm = '';
      searchInput.value = '';
      searchClear.hidden = true;
      renderProductGrid();
    }
  }

  function handleGlobalKeydown(event) {
    if (!document.body.contains(container)) return;
    if (document.querySelector('.modal-overlay')) return;
    if (event.key === 'F2') {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    } else if (event.key === 'F9') {
      event.preventDefault();
      openCheckout();
    } else if (event.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) {
      event.preventDefault();
      searchInput.focus();
    }
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  container.addEventListener('keydown', handleSearchKeydown);
  document.addEventListener('keydown', handleGlobalKeydown);
  document.addEventListener('keydown', handleScannerKeydown);

  /* ---------------- 初始化 ---------------- */
  reconcileCart({ notify: true });
  renderCategories();
  renderProductGrid();
  renderMemberBar();
  renderCart();
  updateHoldBadge();
  if (window.innerWidth > 900) {
    setTimeout(() => searchInput.focus({ preventScroll: true }), 80);
  }

  return function cleanup() {
    container.removeEventListener('click', handleClick);
    container.removeEventListener('input', handleInput);
    container.removeEventListener('keydown', handleSearchKeydown);
    document.removeEventListener('keydown', handleGlobalKeydown);
    document.removeEventListener('keydown', handleScannerKeydown);
    if (scanFlashHideTimer) {
      clearTimeout(scanFlashHideTimer);
      scanFlashHideTimer = null;
    }
    if (audioCtx) {
      try { audioCtx.close(); } catch (err) { /* ignore */ }
      audioCtx = null;
    }
  };
}
