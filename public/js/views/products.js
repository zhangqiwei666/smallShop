import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  escapeHtml, fmtMoney, yuanToCents, openModal, confirmDialog, toast, fmtNumber,
} from '../utils.js';

const STATUS_TABS = [
  { key: 'all', label: '全部' },
  { key: 'onshelf', label: '在售中' },
  { key: 'offshelf', label: '已下架' },
  { key: 'low', label: '库存预警' },
];

const EMOJI_SUGGESTIONS = ['🥤', '💧', '🍵', '🍪', '🍟', '🍫', '🍜', '🍚', '🥚', '🥛', '🍞', '🥐', '🧻', '🧼', '🪥', '🔋', '🍺', '🍾', '🖊️', '📒', '📐', '📦'];

const COLOR_SWATCHES = [
  '#E3F2FD', '#FFE3E0', '#E8F7E4', '#FFF3D6', '#FFE8EF', '#E8E3FF',
  '#FFEFD8', '#E7F3EC', '#F3E8FF', '#E4F2F7', '#F1E1D5', '#FDECC8',
];

export async function render(container, ctx) {
  const res = await api.get('/api/products');
  let products = res.products;
  const categories = ctx.meta.categories;
  const categoryMap = new Map(categories.map((c) => [c.id, c]));
  const filters = { status: 'all', categoryId: 'all', q: '' };

  container.innerHTML = `
    <div class="page-stack">
      <div class="page-toolbar">
        <div class="toolbar__group">
          <div class="segmented" id="product-status-tabs" role="tablist" aria-label="商品状态筛选">
            ${STATUS_TABS.map((t) => `<button type="button" class="${t.key === filters.status ? 'is-active' : ''}" data-pstatus="${t.key}">${t.label}</button>`).join('')}
          </div>
          <select class="select select--compact" id="product-category-filter" aria-label="按分类筛选">
            <option value="all">全部分类</option>
            ${categories.map((c) => `<option value="${c.id}">${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="toolbar__group toolbar__group--right">
          <div class="search-field">
            <span class="search-field__icon">${icon('search', 16)}</span>
            <input type="text" id="products-search" class="search-field__input" placeholder="搜索商品名称、条码或规格…" autocomplete="off" aria-label="搜索商品">
          </div>
          <button type="button" class="btn btn--primary" id="add-product-btn">${icon('plus', 17)}新增商品</button>
        </div>
      </div>

      <div class="table-card">
        <div class="table-card__head">
          <div class="table-card__summary" id="products-summary"></div>
          <span class="table-card__hint">${icon('info', 14)} 下架商品不会出现在收银台，库存调整请前往「库存管理」</span>
        </div>
        <div class="table-wrap">
          <table class="data-table products-table">
            <thead>
              <tr>
                <th>商品</th>
                <th>条码</th>
                <th>分类</th>
                <th>售价</th>
                <th>成本价</th>
                <th>毛利率</th>
                <th>库存</th>
                <th>状态</th>
                <th class="text-right">操作</th>
              </tr>
            </thead>
            <tbody id="products-tbody"></tbody>
          </table>
        </div>
      </div>
    </div>`;

  const tbody = container.querySelector('#products-tbody');
  const summaryEl = container.querySelector('#products-summary');

  function marginOf(p) {
    if (p.price_cents <= 0) return 0;
    return Math.round(((p.price_cents - p.cost_cents) / p.price_cents) * 100);
  }

  function stockCell(p) {
    let cls = 'is-ok';
    let label = `${p.stock} ${p.unit}`;
    if (p.stock === 0) { cls = 'is-out'; label = '已售罄'; }
    else if (p.is_active && p.stock <= p.low_stock) { cls = 'is-low'; label = `仅剩 ${p.stock} ${p.unit}`; }
    return `
      <div class="stock-cell">
        <span class="stock-pill ${cls}"><i></i>${label}</span>
        <small>预警线 ${p.low_stock}</small>
      </div>`;
  }

  function rowHtml(p) {
    const margin = marginOf(p);
    const marginCls = margin >= 30 ? 'is-good' : margin >= 15 ? 'is-mid' : 'is-low';
    return `
      <tr class="${p.is_active ? '' : 'is-off'}">
        <td>
          <div class="cell-main">
            <span class="mini-tile mini-tile--lg" style="background:${escapeHtml(p.color)}">${escapeHtml(p.emoji)}</span>
            <div class="cell-main__text">
              <div class="cell-title">${escapeHtml(p.name)}</div>
              <div class="cell-sub">${escapeHtml(p.spec || '—')} · 按${escapeHtml(p.unit)}销售</div>
            </div>
          </div>
        </td>
        <td class="num muted">${escapeHtml(p.barcode)}</td>
        <td><span class="category-tag">${escapeHtml(p.category_emoji)} ${escapeHtml(p.category_name)}</span></td>
        <td class="num"><b>${fmtMoney(p.price_cents)}</b></td>
        <td class="num muted">${fmtMoney(p.cost_cents)}</td>
        <td><span class="margin-pill ${marginCls}">${margin}%</span></td>
        <td>${stockCell(p)}</td>
        <td>${p.is_active ? '<span class="badge badge--green">在售中</span>' : '<span class="badge badge--gray">已下架</span>'}</td>
        <td class="text-right nowrap">
          <button type="button" class="link-btn" data-edit-product="${p.id}">编辑</button>
          <button type="button" class="link-btn ${p.is_active ? 'link-btn--muted' : ''}" data-toggle-product="${p.id}">${p.is_active ? '下架' : '上架'}</button>
        </td>
      </tr>`;
  }

  function getFiltered() {
    const q = filters.q.trim().toLowerCase();
    return products.filter((p) => {
      if (filters.status === 'onshelf' && !p.is_active) return false;
      if (filters.status === 'offshelf' && p.is_active) return false;
      if (filters.status === 'low' && !(p.is_active && p.stock <= p.low_stock)) return false;
      if (filters.categoryId !== 'all' && String(p.category_id) !== String(filters.categoryId)) return false;
      if (!q) return true;
      return [p.name, p.barcode, p.spec, p.category_name].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function renderTable() {
    const list = getFiltered();
    const onShelf = products.filter((p) => p.is_active).length;
    const low = products.filter((p) => p.is_active && p.stock <= p.low_stock).length;
    summaryEl.innerHTML = `共 <b>${products.length}</b> 款商品 · 在售 <b>${onShelf}</b> 款 · 库存预警 <b>${low}</b> 款${list.length !== products.length ? ` · 当前筛选 <b>${list.length}</b> 款` : ''}`;
    if (list.length === 0) {
      tbody.innerHTML = `
        <tr><td colspan="9">
          <div class="empty empty--compact">
            <div class="empty__icon">${icon('products', 26)}</div>
            <h4>没有找到符合条件的商品</h4>
            <p>换个关键词或筛选项试试，也可以直接新增一款商品。</p>
            <button type="button" class="btn btn--ghost btn--sm" id="products-reset-filter">${icon('refresh', 14)}重置筛选</button>
          </div>
        </td></tr>`;
      return;
    }
    tbody.innerHTML = list.map(rowHtml).join('');
  }

  async function reload() {
    const fresh = await api.get('/api/products');
    products = fresh.products;
    renderTable();
  }

  function openProductForm(product = null, preset = null) {
    const isEdit = Boolean(product);
    let selectedEmoji = product?.emoji || '📦';
    let selectedColor = product?.color || COLOR_SWATCHES[0];
    const presetBarcode = product?.barcode || preset?.barcode || '';

    const content = `
      <form id="product-form" class="form-grid" novalidate>
        <div class="form-field form-field--full">
          <label for="pf-name">商品名称 <em>*</em></label>
          <input type="text" id="pf-name" class="input" maxlength="40" autocomplete="off" autofocus
            value="${escapeHtml(product?.name || '')}" placeholder="例如：农夫山泉 饮用天然水">
        </div>
        <div class="form-field">
          <label for="pf-barcode">商品条码</label>
          <input type="text" id="pf-barcode" class="input num" inputmode="numeric" maxlength="14" autocomplete="off"
            value="${escapeHtml(presetBarcode)}" placeholder="${isEdit ? '6-14 位数字' : '留空将自动生成'}">
          <small class="form-hint">${isEdit ? '条码为 6-14 位数字，需保持唯一' : '支持扫码枪录入，留空自动生成 13 位条码'}</small>
        </div>
        <div class="form-field">
          <label for="pf-category">商品分类 <em>*</em></label>
          <select id="pf-category" class="select">
            ${categories.map((c) => `<option value="${c.id}" ${String(product?.category_id) === String(c.id) ? 'selected' : ''}>${escapeHtml(c.emoji)} ${escapeHtml(c.name)}</option>`).join('')}
          </select>
        </div>
        <div class="form-field">
          <label for="pf-spec">规格</label>
          <input type="text" id="pf-spec" class="input" maxlength="30" autocomplete="off" value="${escapeHtml(product?.spec || '')}" placeholder="例如：550ml / 袋">
        </div>
        <div class="form-field">
          <label for="pf-unit">销售单位</label>
          <input type="text" id="pf-unit" class="input" maxlength="6" autocomplete="off" value="${escapeHtml(product?.unit || '件')}" placeholder="瓶 / 袋 / 件">
        </div>
        <div class="form-field">
          <label for="pf-price">售价（元） <em>*</em></label>
          <div class="input-affix"><span>¥</span><input type="text" id="pf-price" class="input num" inputmode="decimal" autocomplete="off" value="${isEdit ? (product.price_cents / 100).toFixed(2) : ''}" placeholder="0.00"></div>
        </div>
        <div class="form-field">
          <label for="pf-cost">成本价（元） <em>*</em></label>
          <div class="input-affix"><span>¥</span><input type="text" id="pf-cost" class="input num" inputmode="decimal" autocomplete="off" value="${isEdit ? (product.cost_cents / 100).toFixed(2) : ''}" placeholder="0.00"></div>
        </div>
        <div class="form-field form-field--full form-field--inline-hint">
          <div class="margin-preview" id="pf-margin">${icon('trending-up', 14)} 填写售价与成本后，会自动计算毛利空间</div>
        </div>
        ${isEdit ? `
          <div class="form-field">
            <label>当前库存</label>
            <div class="readonly-box"><b>${product.stock} ${escapeHtml(product.unit)}</b><small>请到「库存管理」调整库存</small></div>
          </div>` : `
          <div class="form-field">
            <label for="pf-stock">期初库存</label>
            <input type="number" id="pf-stock" class="input num" min="0" step="1" value="0" placeholder="0">
            <small class="form-hint">保存后会记录一笔「期初入库」流水</small>
          </div>`}
        <div class="form-field">
          <label for="pf-low">库存预警线</label>
          <input type="number" id="pf-low" class="input num" min="0" step="1" value="${product?.low_stock ?? 8}" placeholder="8">
          <small class="form-hint">库存不高于此值时提醒补货</small>
        </div>

        <div class="form-field form-field--full">
          <label>商品图标与底色</label>
          <div class="visual-editor">
            <div class="visual-preview" id="pf-preview" style="background:${escapeHtml(selectedColor)}">
              <span id="pf-preview-emoji">${escapeHtml(selectedEmoji)}</span>
            </div>
            <div class="visual-controls">
              <div class="emoji-row">
                <input type="text" id="pf-emoji" class="input emoji-input" maxlength="4" value="${escapeHtml(selectedEmoji)}" aria-label="商品图标" autocomplete="off">
                <div class="emoji-suggestions">
                  ${EMOJI_SUGGESTIONS.map((e) => `<button type="button" class="emoji-chip" data-emoji="${e}" aria-label="选择图标 ${e}">${e}</button>`).join('')}
                </div>
              </div>
              <div class="color-swatches" aria-label="选择商品底色">
                ${COLOR_SWATCHES.map((c) => `<button type="button" class="color-swatch ${c === selectedColor ? 'is-active' : ''}" data-color="${c}" style="background:${c}" aria-label="底色 ${c}"></button>`).join('')}
              </div>
            </div>
          </div>
        </div>

        <div class="form-field form-field--full">
          <div class="form-error" id="pf-error" hidden></div>
        </div>

        <div class="form-actions form-field--full">
          <button type="button" class="btn btn--ghost" data-form-cancel>取消</button>
          <button type="submit" class="btn btn--primary" id="pf-submit">${isEdit ? '保存修改' : '保存并上架'}</button>
        </div>
      </form>`;

    openModal({
      title: isEdit ? '编辑商品' : '新增商品',
      subtitle: isEdit ? `正在编辑「${product.name}」的基础资料与价格` : '填写商品资料，保存后即可在收银台售卖',
      size: 'lg',
      className: 'product-form-modal',
      content,
      onMount: ({ overlay, close }) => {
        const form = overlay.querySelector('#product-form');
        const errEl = overlay.querySelector('#pf-error');
        const submitBtn = overlay.querySelector('#pf-submit');
        const preview = overlay.querySelector('#pf-preview');
        const previewEmoji = overlay.querySelector('#pf-preview-emoji');
        const emojiInput = overlay.querySelector('#pf-emoji');
        const priceInput = overlay.querySelector('#pf-price');
        const costInput = overlay.querySelector('#pf-cost');
        const marginEl = overlay.querySelector('#pf-margin');
        let submitting = false;

        function showError(message, field) {
          errEl.hidden = false;
          errEl.innerHTML = `${icon('alert', 15)}<span>${escapeHtml(message)}</span>`;
          form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
          if (field) {
            field.classList.add('is-invalid');
            field.focus();
            field.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        }

        function clearError() {
          errEl.hidden = true;
          errEl.innerHTML = '';
          form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
        }

        function updatePreview() {
          selectedEmoji = Array.from(emojiInput.value.trim()).slice(0, 2).join('') || '📦';
          preview.style.background = selectedColor;
          previewEmoji.textContent = selectedEmoji;
        }

        function updateMargin() {
          const price = Number(priceInput.value);
          const cost = Number(costInput.value);
          if (priceInput.value.trim() === '' || costInput.value.trim() === '' || !Number.isFinite(price) || !Number.isFinite(cost) || price <= 0) {
            marginEl.className = 'margin-preview';
            marginEl.innerHTML = `${icon('trending-up', 14)} 填写售价与成本后，会自动计算毛利空间`;
            return;
          }
          const profit = price - cost;
          const pct = (profit / price) * 100;
          const cls = pct >= 30 ? 'is-good' : pct >= 15 ? 'is-mid' : 'is-low';
          marginEl.className = `margin-preview ${cls}`;
          marginEl.innerHTML = `${icon(pct >= 0 ? 'trending-up' : 'trending-down', 14)} 预计单件毛利 <b>${fmtMoney(Math.round(profit * 100))}</b>，毛利率 <b>${pct.toFixed(1)}%</b>`;
        }

        form.addEventListener('input', (event) => {
          if (event.target.classList.contains('is-invalid')) event.target.classList.remove('is-invalid');
          if (event.target === emojiInput) updatePreview();
          if (event.target === priceInput || event.target === costInput) updateMargin();
          if (!errEl.hidden) clearError();
        });

        overlay.querySelectorAll('[data-emoji]').forEach((btn) => {
          btn.addEventListener('click', () => {
            emojiInput.value = btn.dataset.emoji;
            updatePreview();
            clearError();
          });
        });

        overlay.querySelectorAll('[data-color]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedColor = btn.dataset.color;
            overlay.querySelectorAll('[data-color]').forEach((b) => b.classList.toggle('is-active', b === btn));
            preview.style.background = selectedColor;
          });
        });

        overlay.querySelector('[data-form-cancel]').addEventListener('click', () => {
          if (!submitting) close();
        });

        updatePreview();
        updateMargin();

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (submitting) return;
          clearError();

          const name = overlay.querySelector('#pf-name').value.trim();
          const barcode = overlay.querySelector('#pf-barcode').value.trim();
          const categoryId = Number(overlay.querySelector('#pf-category').value);
          const spec = overlay.querySelector('#pf-spec').value.trim();
          const unit = overlay.querySelector('#pf-unit').value.trim() || '件';
          const priceRaw = priceInput.value.trim();
          const costRaw = costInput.value.trim();
          const price = Number(priceRaw);
          const cost = Number(costRaw);
          const lowStock = Number(overlay.querySelector('#pf-low').value);
          const stock = isEdit ? null : Number(overlay.querySelector('#pf-stock').value);
          const emoji = Array.from(emojiInput.value.trim()).slice(0, 2).join('') || '📦';

          if (!name) return showError('请输入商品名称', overlay.querySelector('#pf-name'));
          if (barcode && !/^\d{6,14}$/.test(barcode)) return showError('商品条码应为 6-14 位数字，或留空自动生成', overlay.querySelector('#pf-barcode'));
          if (!categoryId) return showError('请选择商品分类', overlay.querySelector('#pf-category'));
          if (priceRaw === '' || !Number.isFinite(price) || price <= 0) return showError('请输入大于 0 的售价', priceInput);
          if (costRaw === '' || !Number.isFinite(cost) || cost < 0) return showError('请输入正确的成本价', costInput);
          if (!Number.isInteger(lowStock) || lowStock < 0) return showError('库存预警线应为不小于 0 的整数', overlay.querySelector('#pf-low'));
          if (!isEdit && (!Number.isInteger(stock) || stock < 0)) return showError('期初库存应为不小于 0 的整数', overlay.querySelector('#pf-stock'));

          const payload = {
            name, barcode, category_id: categoryId, spec, unit,
            price, cost, low_stock: lowStock, emoji, color: selectedColor,
          };
          if (!isEdit) payload.stock = stock;

          submitting = true;
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span class="btn-spinner"></span>正在保存…';
          try {
            if (isEdit) await api.put(`/api/products/${product.id}`, payload);
            else await api.post('/api/products', payload);
            submitting = false;
            close();
            await reload();
            ctx.refreshShell();
            toast(isEdit ? `「${name}」资料已更新` : `「${name}」已上架，可以开始售卖了`, 'success');
          } catch (err) {
            submitting = false;
            submitBtn.disabled = false;
            submitBtn.textContent = isEdit ? '保存修改' : '保存并上架';
            showError(err.message || '保存失败，请稍后重试');
          }
        });
      },
    });
  }

  async function toggleProduct(product) {
    const nextActive = !product.is_active;
    if (!nextActive) {
      const ok = await confirmDialog({
        title: `下架「${product.name}」？`,
        message: '下架后，收银台将不再展示和售卖该商品；历史订单与库存记录不受影响，你可以随时重新上架。',
        confirmText: '确认下架',
        cancelText: '暂不下架',
        danger: true,
        iconName: 'alert',
      });
      if (!ok) return;
    }
    try {
      await api.patch(`/api/products/${product.id}`, { is_active: nextActive });
      await reload();
      ctx.refreshShell();
      toast(nextActive ? `「${product.name}」已重新上架` : `「${product.name}」已下架`, 'success');
    } catch (err) {
      toast(err.message || '操作失败，请稍后重试', 'error');
    }
  }

  function handleClick(event) {
    const statusBtn = event.target.closest('[data-pstatus]');
    if (statusBtn) {
      filters.status = statusBtn.dataset.pstatus;
      container.querySelectorAll('#product-status-tabs button').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.pstatus === filters.status));
      renderTable();
      return;
    }
    if (event.target.closest('#add-product-btn')) {
      openProductForm(null);
      return;
    }
    if (event.target.closest('#products-reset-filter')) {
      filters.status = 'all';
      filters.categoryId = 'all';
      filters.q = '';
      const searchEl = container.querySelector('#products-search');
      if (searchEl) searchEl.value = '';
      const catEl = container.querySelector('#product-category-filter');
      if (catEl) catEl.value = 'all';
      container.querySelectorAll('#product-status-tabs button').forEach((btn) => btn.classList.toggle('is-active', btn.dataset.pstatus === 'all'));
      renderTable();
      return;
    }
    const editBtn = event.target.closest('[data-edit-product]');
    if (editBtn) {
      const product = products.find((p) => p.id === Number(editBtn.dataset.editProduct));
      if (product) openProductForm(product);
      return;
    }
    const toggleBtn = event.target.closest('[data-toggle-product]');
    if (toggleBtn) {
      const product = products.find((p) => p.id === Number(toggleBtn.dataset.toggleProduct));
      if (product) toggleProduct(product);
    }
  }

  function handleInput(event) {
    if (event.target.id === 'products-search') {
      filters.q = event.target.value;
      renderTable();
    }
  }

  function handleChange(event) {
    if (event.target.id === 'product-category-filter') {
      filters.categoryId = event.target.value;
      renderTable();
    }
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  container.addEventListener('change', handleChange);
  renderTable();

  // 收银台扫码遇到未建档条码时，会跳到 #/products?add=1&barcode=xxx 并自动打开新增表单
  if (/^#\/products\?/.test(location.hash)) {
    const params = new URLSearchParams(location.hash.split('?')[1] || '');
    if (params.get('add') === '1') {
      const barcode = (params.get('barcode') || '').replace(/[^\d]/g, '').slice(0, 14);
      try { history.replaceState(null, '', '#/products'); } catch (err) { /* ignore */ }
      setTimeout(() => openProductForm(null, barcode ? { barcode } : null), 60);
    }
  }

  return function cleanup() {
    container.removeEventListener('click', handleClick);
    container.removeEventListener('input', handleInput);
    container.removeEventListener('change', handleChange);
  };
}
