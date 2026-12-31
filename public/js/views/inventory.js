import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  escapeHtml, fmtMoney, fmtNumber, fmtDateTime, openModal, toast,
} from '../utils.js';

const LOG_TYPES = {
  in: { label: '入库', cls: 'badge--green' },
  out: { label: '出库', cls: 'badge--amber' },
  adjust: { label: '盘点', cls: 'badge--blue' },
  sale: { label: '销售出库', cls: 'badge--gray' },
  refund: { label: '退款回补', cls: 'badge--purple' },
  init: { label: '期初入库', cls: 'badge--brand' },
};

const FILTER_TABS = [
  { key: 'all', label: '全部商品' },
  { key: 'low', label: '库存预警' },
  { key: 'out', label: '已售罄' },
];

export async function render(container, ctx) {
  const [productRes, logRes] = await Promise.all([
    api.get('/api/products'),
    api.get('/api/inventory/logs?limit=40'),
  ]);
  let products = productRes.products;
  let logs = logRes.logs;
  const filters = { tab: 'all', q: '' };
  let logSeq = 0;

  container.innerHTML = `
    <div class="page-stack">
      <section class="inv-stats" id="inv-stats" aria-label="库存概览"></section>

      <div class="table-card">
        <div class="table-card__head table-card__head--wrap">
          <div>
            <div class="table-card__title">库存商品</div>
            <div class="table-card__summary" id="inv-summary"></div>
          </div>
          <div class="toolbar__group toolbar__group--right">
            <div class="segmented" id="inv-filter-tabs" role="tablist" aria-label="库存筛选">
              ${FILTER_TABS.map((t) => `<button type="button" class="${t.key === filters.tab ? 'is-active' : ''}" data-itab="${t.key}">${t.label}</button>`).join('')}
            </div>
            <div class="search-field search-field--sm">
              <span class="search-field__icon">${icon('search', 15)}</span>
              <input type="text" id="inv-search" class="search-field__input" placeholder="搜索商品或条码…" autocomplete="off" aria-label="搜索库存商品">
            </div>
          </div>
        </div>
        <div class="table-wrap">
          <table class="data-table inventory-table">
            <thead>
              <tr>
                <th>商品</th>
                <th>当前库存</th>
                <th>库存状态</th>
                <th class="text-right">库存成本</th>
                <th class="text-right">零售市值</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody id="inv-tbody"></tbody>
          </table>
        </div>
      </div>

      <div class="table-card">
        <div class="table-card__head">
          <div>
            <div class="table-card__title">库存变动流水</div>
            <div class="table-card__summary" id="logs-summary">最近的入库、出库、盘点与销售回补记录</div>
          </div>
          <button type="button" class="icon-btn icon-btn--bordered" id="refresh-logs" aria-label="刷新库存流水" title="刷新库存流水">${icon('refresh', 17)}</button>
        </div>
        <div class="table-wrap">
          <table class="data-table logs-table">
            <thead>
              <tr>
                <th>时间</th>
                <th>商品</th>
                <th>类型</th>
                <th class="text-right">变动数量</th>
                <th>库存变化</th>
                <th>备注</th>
              </tr>
            </thead>
            <tbody id="logs-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>`;

  const statsEl = container.querySelector('#inv-stats');
  const tbody = container.querySelector('#inv-tbody');
  const summaryEl = container.querySelector('#inv-summary');
  const logsTbody = container.querySelector('#logs-tbody');
  const logsSummaryEl = container.querySelector('#logs-summary');

  function lowList() {
    return products.filter((p) => p.is_active && p.stock <= p.low_stock);
  }

  function renderStats() {
    const totalQty = products.reduce((s, p) => s + p.stock, 0);
    const costValue = products.reduce((s, p) => s + p.stock * p.cost_cents, 0);
    const retailValue = products.reduce((s, p) => s + p.stock * p.price_cents, 0);
    const low = lowList();
    const out = low.filter((p) => p.stock === 0);
    const activeCount = products.filter((p) => p.is_active).length;
    statsEl.innerHTML = `
      <article class="inv-stat">
        <span class="inv-stat__icon inv-stat__icon--green">${icon('inventory', 20)}</span>
        <div class="inv-stat__main">
          <span class="inv-stat__label">库存总量</span>
          <b class="inv-stat__value">${fmtNumber(totalQty)} <small>件</small></b>
          <span class="inv-stat__sub">${activeCount} 款在售商品</span>
        </div>
      </article>
      <article class="inv-stat">
        <span class="inv-stat__icon inv-stat__icon--blue">${icon('wallet', 20)}</span>
        <div class="inv-stat__main">
          <span class="inv-stat__label">库存成本</span>
          <b class="inv-stat__value">${fmtMoney(costValue)}</b>
          <span class="inv-stat__sub">按成本价估算占用资金</span>
        </div>
      </article>
      <article class="inv-stat">
        <span class="inv-stat__icon inv-stat__icon--brand">${icon('tag', 20)}</span>
        <div class="inv-stat__main">
          <span class="inv-stat__label">零售市值</span>
          <b class="inv-stat__value">${fmtMoney(retailValue)}</b>
          <span class="inv-stat__sub">全部售出预计回款</span>
        </div>
      </article>
      <article class="inv-stat ${low.length ? 'is-warn' : ''}">
        <span class="inv-stat__icon inv-stat__icon--amber">${icon('alert', 20)}</span>
        <div class="inv-stat__main">
          <span class="inv-stat__label">库存预警</span>
          <b class="inv-stat__value">${low.length} <small>款</small></b>
          <span class="inv-stat__sub">${low.length ? `${out.length} 款已售罄，建议尽快补货` : '库存水位健康，暂无预警'}</span>
        </div>
      </article>`;
  }

  function stockStatus(p) {
    if (!p.is_active) return { label: '已下架', cls: 'is-off' };
    if (p.stock === 0) return { label: '已售罄', cls: 'is-out' };
    if (p.stock <= p.low_stock) return { label: '库存偏低', cls: 'is-low' };
    return { label: '库存充足', cls: 'is-ok' };
  }

  function rowHtml(p) {
    const status = stockStatus(p);
    const stockCls = status.cls === 'is-ok' ? 'is-ok' : status.cls === 'is-off' ? 'is-off' : status.cls;
    return `
      <tr class="${p.is_active ? '' : 'is-off'}">
        <td>
          <div class="cell-main">
            <span class="mini-tile mini-tile--lg" style="background:${escapeHtml(p.color)}">${escapeHtml(p.emoji)}</span>
            <div class="cell-main__text">
              <div class="cell-title">${escapeHtml(p.name)} ${p.is_active ? '' : '<span class="badge badge--gray">已下架</span>'}</div>
              <div class="cell-sub">${escapeHtml(p.spec || '—')} · ${escapeHtml(p.category_name)}</div>
            </div>
          </div>
        </td>
        <td>
          <div class="stock-cell">
            <span class="stock-pill ${stockCls}"><i></i>${p.stock} ${escapeHtml(p.unit)}</span>
            <small>预警线 ${p.low_stock} ${escapeHtml(p.unit)}</small>
          </div>
        </td>
        <td><span class="stock-state stock-state--${status.cls.replace('is-', '')}">${status.label}</span></td>
        <td class="num text-right">${p.stock > 0 ? fmtMoney(p.stock * p.cost_cents) : '<span class="muted">—</span>'}</td>
        <td class="num text-right">${p.stock > 0 ? fmtMoney(p.stock * p.price_cents) : '<span class="muted">—</span>'}</td>
        <td class="text-right"><button type="button" class="btn btn--soft btn--sm" data-adjust="${p.id}">${icon('layers', 14)}库存调整</button></td>
      </tr>`;
  }

  function getFiltered() {
    const q = filters.q.trim().toLowerCase();
    return products.filter((p) => {
      if (filters.tab === 'low' && !(p.is_active && p.stock <= p.low_stock)) return false;
      if (filters.tab === 'out' && !(p.is_active && p.stock === 0)) return false;
      if (!q) return true;
      return [p.name, p.barcode, p.spec, p.category_name].some((v) => String(v || '').toLowerCase().includes(q));
    }).sort((a, b) => {
      const aLow = a.is_active && a.stock <= a.low_stock ? 0 : 1;
      const bLow = b.is_active && b.stock <= b.low_stock ? 0 : 1;
      if (aLow !== bLow) return aLow - bLow;
      return a.stock - b.stock;
    });
  }

  function renderTable() {
    const list = getFiltered();
    const low = lowList();
    const out = low.filter((p) => p.stock === 0);
    summaryEl.innerHTML = `共 <b>${products.length}</b> 款商品 · 库存预警 <b>${low.length}</b> 款 · 已售罄 <b>${out.length}</b> 款${list.length !== products.length ? ` · 当前筛选 <b>${list.length}</b> 款` : ''}`;
    if (list.length === 0) {
      tbody.innerHTML = `
        <tr><td colspan="6">
          <div class="empty empty--compact">
            <div class="empty__icon">${icon('inventory', 26)}</div>
            <h4>没有找到符合条件的商品</h4>
            <p>换个关键词或筛选条件试试。</p>
          </div>
        </td></tr>`;
      return;
    }
    tbody.innerHTML = list.map(rowHtml).join('');
  }

  function logRowHtml(log) {
    const meta = LOG_TYPES[log.type] || { label: log.type, cls: 'badge--gray' };
    const positive = log.change_qty > 0;
    const changeText = log.change_qty === 0 ? '0' : `${positive ? '+' : ''}${log.change_qty}`;
    return `
      <tr>
        <td class="muted nowrap">${fmtDateTime(log.created_at)}</td>
        <td><span class="log-product">${escapeHtml(log.product_name)}</span></td>
        <td><span class="badge ${meta.cls}">${meta.label}</span></td>
        <td class="num text-right"><b class="${positive ? 'is-plus' : 'is-minus'}">${changeText}</b></td>
        <td><span class="log-stock-change num">${log.before_qty} <i>→</i> ${log.after_qty}</span></td>
        <td>
          <div class="log-note">${escapeHtml(log.note || '—')}</div>
          ${log.order_no ? `<div class="log-order">订单 ${escapeHtml(log.order_no)}</div>` : ''}
        </td>
      </tr>`;
  }

  function renderLogs() {
    logsSummaryEl.textContent = `最近 ${logs.length} 条库存变动记录 · 包含入库、出库、盘点、销售与退款回补`;
    logsTbody.innerHTML = logs.length
      ? logs.map(logRowHtml).join('')
      : `<tr><td colspan="6"><div class="mini-empty">暂无库存变动记录</div></td></tr>`;
  }

  async function reloadAll() {
    const [productRes2, logRes2] = await Promise.all([
      api.get('/api/products'),
      api.get('/api/inventory/logs?limit=40'),
    ]);
    products = productRes2.products;
    logs = logRes2.logs;
    renderStats();
    renderTable();
    renderLogs();
  }

  async function loadLogs() {
    const seq = ++logSeq;
    logsTbody.classList.add('is-loading');
    try {
      const res = await api.get('/api/inventory/logs?limit=40');
      if (seq !== logSeq) return;
      logs = res.logs;
      renderLogs();
      toast('库存流水已刷新', 'info', 1600);
    } catch (err) {
      toast(err.message || '流水刷新失败', 'error');
    } finally {
      if (seq === logSeq) logsTbody.classList.remove('is-loading');
    }
  }

  function openAdjustModal(product) {
    let type = 'in';
    let submitting = false;

    const content = `
      <div class="adjust" id="adjust-root">
        <div class="adjust-product">
          <span class="mini-tile mini-tile--lg" style="background:${escapeHtml(product.color)}">${escapeHtml(product.emoji)}</span>
          <div class="adjust-product__info">
            <b>${escapeHtml(product.name)}</b>
            <small>${escapeHtml(product.spec || '')} · 条码 ${escapeHtml(product.barcode)}</small>
          </div>
          <div class="adjust-current"><small>当前库存</small><span><b>${product.stock}</b> ${escapeHtml(product.unit)}</span></div>
        </div>

        <div class="segmented segmented--full adjust-types" role="tablist" aria-label="调整类型">
          <button type="button" class="is-active" data-adjust-type="in">${icon('plus', 15)}入库</button>
          <button type="button" data-adjust-type="out">${icon('minus', 15)}出库</button>
          <button type="button" data-adjust-type="adjust">${icon('edit', 14)}盘点</button>
        </div>

        <div class="form-field">
          <label for="adjust-qty" id="adjust-qty-label">入库数量</label>
          <div class="qty-input-row">
            <button type="button" data-step="-1" aria-label="减少">${icon('minus', 16)}</button>
            <input type="number" id="adjust-qty" class="input num" min="0" step="1" value="1" inputmode="numeric">
            <button type="button" data-step="1" aria-label="增加">${icon('plus', 16)}</button>
          </div>
          <div class="quick-qty" id="quick-qty"></div>
        </div>

        <div class="form-field">
          <label for="adjust-note">备注</label>
          <input type="text" id="adjust-note" class="input" maxlength="80" autocomplete="off" placeholder="例如：供应商日常补货">
        </div>

        <div class="adjust-preview" id="adjust-preview"></div>
        <div class="form-error" id="adjust-error" hidden></div>

        <div class="form-actions">
          <button type="button" class="btn btn--ghost" data-adjust-cancel>取消</button>
          <button type="button" class="btn btn--primary" id="adjust-submit">确认入库</button>
        </div>
      </div>`;

    openModal({
      title: '库存调整',
      subtitle: `为「${product.name}」办理入库、出库或库存盘点`,
      size: 'md',
      className: 'adjust-modal',
      content,
      onMount: ({ overlay, close }) => {
        const qtyInput = overlay.querySelector('#adjust-qty');
        const qtyLabel = overlay.querySelector('#adjust-qty-label');
        const quickEl = overlay.querySelector('#quick-qty');
        const previewEl = overlay.querySelector('#adjust-preview');
        const errEl = overlay.querySelector('#adjust-error');
        const submitBtn = overlay.querySelector('#adjust-submit');
        const noteInput = overlay.querySelector('#adjust-note');

        const TYPE_META = {
          in: { label: '入库数量', submit: '确认入库', placeholder: '例如：供应商日常补货', quick: [1, 5, 10, 24], def: 1 },
          out: { label: '出库数量', submit: '确认出库', placeholder: '例如：临期报损 / 内部领用', quick: [1, 2, 5, 10], def: 1 },
          adjust: { label: '盘点后实际库存', submit: '完成盘点', placeholder: '例如：月末盘点', quick: [], def: product.stock },
        };

        function readQty() {
          const raw = qtyInput.value.trim();
          if (raw === '') return NaN;
          const n = Number(raw);
          return Number.isInteger(n) ? n : NaN;
        }

        function computeAfter() {
          const qty = readQty();
          if (!Number.isInteger(qty) || qty < 0) return { qty, after: NaN, change: NaN, valid: false };
          let after;
          if (type === 'in') after = product.stock + qty;
          else if (type === 'out') after = product.stock - qty;
          else after = qty;
          const validRange = type === 'adjust' ? qty >= 0 : qty > 0;
          return { qty, after, change: after - product.stock, valid: validRange && after >= 0 };
        }

        function hideError() {
          errEl.hidden = true;
          errEl.innerHTML = '';
          qtyInput.classList.remove('is-invalid');
        }

        function showError(message, focus = true) {
          errEl.hidden = false;
          errEl.innerHTML = `${icon('alert', 15)}<span>${escapeHtml(message)}</span>`;
          qtyInput.classList.add('is-invalid');
          if (focus) qtyInput.focus();
        }

        function updatePreview() {
          const { qty, after, change, valid } = computeAfter();
          let stateClass = '';
          let rightText = '调整后 —';
          if (Number.isInteger(after)) {
            rightText = `${after} ${escapeHtml(product.unit)}`;
            if (after < 0) stateClass = 'is-invalid';
            else if (type === 'adjust' && change === 0) stateClass = 'is-neutral';
            else if (change > 0) stateClass = 'is-up';
            else if (change < 0) stateClass = 'is-down';
          }
          let changeLabel = '';
          if (Number.isInteger(change) && !Number.isNaN(qty)) {
            if (after < 0) changeLabel = `库存不足，最多可出库 ${product.stock} ${escapeHtml(product.unit)}`;
            else if (change === 0) changeLabel = type === 'adjust' ? '与当前库存一致，无需调整' : '库存不变';
            else changeLabel = `${change > 0 ? '+' : ''}${change} ${escapeHtml(product.unit)}`;
          } else {
            changeLabel = '请输入整数数量';
          }
          previewEl.className = `adjust-preview ${stateClass}`;
          previewEl.innerHTML = `
            <div class="adjust-preview__flow">
              <span><small>当前库存</small><b>${product.stock} ${escapeHtml(product.unit)}</b></span>
              <i>${icon('arrow-right', 18)}</i>
              <span><small>调整后库存</small><b>${rightText}</b></span>
            </div>
            <div class="adjust-preview__change">${changeLabel}</div>`;
          submitBtn.disabled = !valid || submitting;
        }

        function renderTypeUI() {
          const meta = TYPE_META[type];
          qtyLabel.textContent = meta.label;
          noteInput.placeholder = meta.placeholder;
          submitBtn.textContent = meta.submit;
          overlay.querySelectorAll('[data-adjust-type]').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.adjustType === type));
          if (meta.quick.length) {
            quickEl.innerHTML = `<span class="quick-qty__label">快捷数量</span>${meta.quick.map((n) => `<button type="button" class="quick-qty__chip" data-qty="${n}">${n}</button>`).join('')}`;
          } else {
            quickEl.innerHTML = `<span class="quick-qty__hint">${icon('info', 13)} 输入盘点后的实际库存数量，系统会自动计算盈亏差异</span>`;
          }
          hideError();
          updatePreview();
        }

        function setType(next) {
          if (submitting || next === type) return;
          type = next;
          qtyInput.value = String(TYPE_META[type].def);
          renderTypeUI();
        }

        overlay.addEventListener('click', (event) => {
          const typeBtn = event.target.closest('[data-adjust-type]');
          if (typeBtn) { setType(typeBtn.dataset.adjustType); return; }
          const stepBtn = event.target.closest('[data-step]');
          if (stepBtn) {
            const step = Number(stepBtn.dataset.step);
            const current = Number.isInteger(readQty()) ? readQty() : 0;
            const next = Math.max(type === 'adjust' ? 0 : 1, current + step);
            qtyInput.value = String(next);
            hideError();
            updatePreview();
            return;
          }
          const qtyBtn = event.target.closest('[data-qty]');
          if (qtyBtn) {
            qtyInput.value = qtyBtn.dataset.qty;
            hideError();
            updatePreview();
            return;
          }
          if (event.target.closest('[data-adjust-cancel]')) {
            if (!submitting) close();
            return;
          }
          if (event.target.closest('#adjust-submit')) {
            submit();
          }
        });

        qtyInput.addEventListener('input', () => {
          hideError();
          updatePreview();
        });

        qtyInput.addEventListener('keydown', (event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            submit();
          }
        });

        async function submit() {
          if (submitting) return;
          hideError();
          const { qty, after, change, valid } = computeAfter();
          if (!Number.isInteger(qty)) {
            showError('请输入整数数量');
            return;
          }
          if (type === 'in' && qty <= 0) { showError('入库数量必须大于 0'); return; }
          if (type === 'out' && qty <= 0) { showError('出库数量必须大于 0'); return; }
          if (type === 'out' && after < 0) { showError(`库存不足，当前仅剩 ${product.stock} ${product.unit}，最多可出库 ${product.stock} ${product.unit}`); return; }
          if (type === 'adjust' && change === 0) { showError('盘点数量与当前库存一致，无需调整'); return; }
          if (!valid) { showError('请输入正确的数量'); return; }

          submitting = true;
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span class="btn-spinner"></span>正在保存…';
          try {
            const res = await api.post('/api/inventory/adjust', {
              product_id: product.id,
              type,
              quantity: qty,
              note: noteInput.value.trim(),
            });
            submitting = false;
            close();
            await reloadAll();
            ctx.refreshShell();
            const updated = res.product;
            if (type === 'in') toast(`已入库 ${qty} ${product.unit}「${product.name}」，当前库存 ${updated.stock} ${product.unit}`, 'success', 2800);
            else if (type === 'out') toast(`已出库 ${qty} ${product.unit}「${product.name}」，当前库存 ${updated.stock} ${product.unit}`, 'success', 2800);
            else toast(`「${product.name}」盘点完成，库存由 ${product.stock} 调整为 ${updated.stock} ${product.unit}`, 'success', 2800);
          } catch (err) {
            submitting = false;
            submitBtn.disabled = false;
            submitBtn.textContent = TYPE_META[type].submit;
            showError(err.message || '库存调整失败，请稍后重试');
          }
        }

        renderTypeUI();
        setTimeout(() => { qtyInput.focus(); qtyInput.select(); }, 80);
      },
    });
  }

  function handleClick(event) {
    const tabBtn = event.target.closest('[data-itab]');
    if (tabBtn) {
      filters.tab = tabBtn.dataset.itab;
      container.querySelectorAll('#inv-filter-tabs button').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.itab === filters.tab));
      renderTable();
      return;
    }
    if (event.target.closest('#refresh-logs')) {
      loadLogs();
      return;
    }
    const adjustBtn = event.target.closest('[data-adjust]');
    if (adjustBtn) {
      const product = products.find((p) => p.id === Number(adjustBtn.dataset.adjust));
      if (product) openAdjustModal(product);
    }
  }

  function handleInput(event) {
    if (event.target.id === 'inv-search') {
      filters.q = event.target.value;
      renderTable();
    }
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  renderStats();
  renderTable();
  renderLogs();

  return function cleanup() {
    container.removeEventListener('click', handleClick);
    container.removeEventListener('input', handleInput);
  };
}
