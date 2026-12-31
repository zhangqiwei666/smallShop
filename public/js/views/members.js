import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  escapeHtml, fmtMoney, fmtNumber, fmtDate, maskPhone, levelClass, discountLabel, openModal, toast,
} from '../utils.js';

const LEVELS = [
  { name: '普通会员', rate: 0.98, desc: '98 折 · 消费 1 元积 1 分' },
  { name: '银卡会员', rate: 0.95, desc: '95 折 · 消费 1 元积 1 分' },
  { name: '金卡会员', rate: 0.92, desc: '92 折 · 消费 1 元积 1 分' },
];

export async function render(container, ctx) {
  const res = await api.get('/api/members');
  let members = res.members;
  let keyword = '';

  container.innerHTML = `
    <div class="page-stack">
      <div class="page-toolbar">
        <div class="toolbar__group">
          <div class="search-field">
            <span class="search-field__icon">${icon('search', 16)}</span>
            <input type="text" id="member-list-search" class="search-field__input" placeholder="搜索会员姓名、手机号或备注…" autocomplete="off" aria-label="搜索会员">
          </div>
        </div>
        <div class="toolbar__group toolbar__group--right">
          <span class="toolbar__count" id="member-count"></span>
          <button type="button" class="btn btn--primary" id="add-member-btn">${icon('user-plus', 17)}新增会员</button>
        </div>
      </div>

      <div class="member-grid" id="member-grid"></div>
    </div>`;

  const gridEl = container.querySelector('#member-grid');
  const countEl = container.querySelector('#member-count');

  function getFiltered() {
    const q = keyword.trim().toLowerCase();
    return members.filter((m) => {
      if (!q) return true;
      return [m.name, m.phone, m.note, m.level].some((v) => String(v || '').toLowerCase().includes(q));
    });
  }

  function cardHtml(m) {
    const lv = levelClass(m.level);
    const cardTone = lv === 'lv-gold' ? 'gold' : lv === 'lv-silver' ? 'silver' : 'normal';
    return `
      <article class="member-card member-card--${cardTone}">
        <div class="member-card__head">
          <span class="avatar avatar--member avatar--lg ${lv}">${escapeHtml(m.name.slice(0, 1))}</span>
          <div class="member-card__id">
            <div class="member-card__name">${escapeHtml(m.name)} <span class="level-badge ${lv}">${escapeHtml(m.level)}</span></div>
            <div class="member-card__phone">${icon('phone', 13)} ${maskPhone(m.phone)}</div>
          </div>
          <div class="discount-bubble">
            <b>${discountLabel(m.discount_rate).replace(' 折', '')}<small>折</small></b>
            <span>会员专享</span>
          </div>
        </div>
        <div class="member-card__stats">
          <div><span>积分</span><b class="num">${fmtNumber(m.points)}</b></div>
          <div><span>累计消费</span><b class="num">${fmtMoney(m.total_spent_cents)}</b></div>
          <div><span>到店次数</span><b class="num">${fmtNumber(m.visits)} <small>次</small></b></div>
        </div>
        <div class="member-card__note">
          ${m.note ? `${icon('sparkles', 13)}<span>${escapeHtml(m.note)}</span>` : '<span class="muted">还没有添加偏好备注</span>'}
        </div>
        <div class="member-card__foot">
          <span>入会于 ${fmtDate(m.joined_at)}</span>
          <button type="button" class="link-btn" data-edit-member="${m.id}">${icon('edit', 13)}编辑资料</button>
        </div>
      </article>`;
  }

  function renderGrid() {
    const list = getFiltered();
    const totalSpent = members.reduce((s, m) => s + m.total_spent_cents, 0);
    countEl.innerHTML = `共 <b>${members.length}</b> 位会员 · 累计会员消费 <b>${fmtMoney(totalSpent)}</b>`;
    if (list.length === 0) {
      gridEl.innerHTML = `
        <div class="empty member-empty">
          <div class="empty__icon">${icon('members', 28)}</div>
          <h4>${members.length === 0 ? '还没有会员' : '没有找到匹配的会员'}</h4>
          <p>${members.length === 0 ? '添加第一位街坊会员，消费即可享受专属折扣并累计积分。' : '换个姓名、手机号或备注关键词试试。'}</p>
          ${members.length === 0 ? `<button type="button" class="btn btn--primary btn--sm" data-add-member>${icon('user-plus', 15)}新增会员</button>` : ''}
        </div>`;
      return;
    }
    gridEl.innerHTML = list.map(cardHtml).join('');
  }

  async function reload() {
    const fresh = await api.get('/api/members');
    members = fresh.members;
    renderGrid();
  }

  function openMemberForm(member = null) {
    const isEdit = Boolean(member);
    let selectedLevel = member?.level || '普通会员';
    let submitting = false;

    const content = `
      <form id="member-form" class="form-grid" novalidate>
        <div class="form-field">
          <label for="mf-name">会员姓名 <em>*</em></label>
          <input type="text" id="mf-name" class="input" maxlength="20" autocomplete="off" autofocus
            value="${escapeHtml(member?.name || '')}" placeholder="例如：陈阿姨">
        </div>
        <div class="form-field">
          <label for="mf-phone">手机号码 <em>*</em></label>
          <input type="text" id="mf-phone" class="input num" inputmode="numeric" maxlength="11" autocomplete="off"
            value="${escapeHtml(member?.phone || '')}" placeholder="11 位手机号">
        </div>

        <div class="form-field form-field--full">
          <label>会员等级</label>
          <div class="level-options" id="level-options" role="group" aria-label="会员等级">
            ${LEVELS.map((lv) => `
              <button type="button" class="level-option ${lv.name === selectedLevel ? 'is-active' : ''}" data-level="${lv.name}" aria-pressed="${lv.name === selectedLevel}">
                <span class="level-option__check">${icon('check', 12)}</span>
                <span class="level-badge ${levelClass(lv.name)}">${lv.name}</span>
                <b>${discountLabel(lv.rate)}</b>
                <small>${lv.desc.split(' · ')[1]}</small>
              </button>`).join('')}
          </div>
          <small class="form-hint">${isEdit ? '调整等级后，新的会员折扣将在下一笔订单生效，历史订单不受影响。' : '新会员首单即可享受对应折扣并累计积分，消费每满 1 元积 1 分。'}</small>
        </div>

        <div class="form-field form-field--full">
          <label for="mf-note">偏好备注</label>
          <input type="text" id="mf-note" class="input" maxlength="60" autocomplete="off"
            value="${escapeHtml(member?.note || '')}" placeholder="例如：爱买无糖茶饮 / 常买面包">
        </div>

        <div class="form-field form-field--full">
          <div class="form-error" id="mf-error" hidden></div>
        </div>

        <div class="form-actions form-field--full">
          <button type="button" class="btn btn--ghost" data-form-cancel>取消</button>
          <button type="submit" class="btn btn--primary" id="mf-submit">${isEdit ? '保存修改' : '添加会员'}</button>
        </div>
      </form>`;

    openModal({
      title: isEdit ? '编辑会员' : '新增会员',
      subtitle: isEdit ? `正在编辑「${member.name}」的会员资料` : '登记成为会员，即可享受专属折扣与积分累计',
      size: 'md',
      className: 'member-form-modal',
      content,
      onMount: ({ overlay, close }) => {
        const form = overlay.querySelector('#member-form');
        const errEl = overlay.querySelector('#mf-error');
        const nameInput = overlay.querySelector('#mf-name');
        const phoneInput = overlay.querySelector('#mf-phone');
        const noteInput = overlay.querySelector('#mf-note');
        const submitBtn = overlay.querySelector('#mf-submit');

        function clearError() {
          errEl.hidden = true;
          errEl.innerHTML = '';
          form.querySelectorAll('.is-invalid').forEach((el) => el.classList.remove('is-invalid'));
        }

        function showError(message, field) {
          errEl.hidden = false;
          errEl.innerHTML = `${icon('alert', 15)}<span>${escapeHtml(message)}</span>`;
          if (field) {
            field.classList.add('is-invalid');
            field.focus();
          }
        }

        overlay.querySelectorAll('[data-level]').forEach((btn) => {
          btn.addEventListener('click', () => {
            selectedLevel = btn.dataset.level;
            overlay.querySelectorAll('[data-level]').forEach((b) => {
              const active = b.dataset.level === selectedLevel;
              b.classList.toggle('is-active', active);
              b.setAttribute('aria-pressed', active ? 'true' : 'false');
            });
          });
        });

        form.addEventListener('input', (event) => {
          if (event.target.classList.contains('is-invalid')) event.target.classList.remove('is-invalid');
          if (!errEl.hidden) clearError();
        });

        overlay.querySelector('[data-form-cancel]').addEventListener('click', () => {
          if (!submitting) close();
        });

        form.addEventListener('submit', async (event) => {
          event.preventDefault();
          if (submitting) return;
          clearError();
          const name = nameInput.value.trim();
          const phone = phoneInput.value.trim();
          if (!name) return showError('请输入会员姓名', nameInput);
          if (!/^1\d{10}$/.test(phone)) return showError('请输入正确的 11 位手机号码', phoneInput);

          const payload = { name, phone, level: selectedLevel, note: noteInput.value.trim() };
          submitting = true;
          submitBtn.disabled = true;
          submitBtn.innerHTML = '<span class="btn-spinner"></span>正在保存…';
          try {
            if (isEdit) await api.put(`/api/members/${member.id}`, payload);
            else await api.post('/api/members', payload);
            submitting = false;
            close();
            await reload();
            toast(isEdit ? `「${name}」的会员资料已更新` : `欢迎新会员「${name}」，已加入小满大家庭`, 'success', 2800);
          } catch (err) {
            submitting = false;
            submitBtn.disabled = false;
            submitBtn.textContent = isEdit ? '保存修改' : '添加会员';
            showError(err.message || '保存失败，请稍后重试');
          }
        });
      },
    });
  }

  function handleClick(event) {
    if (event.target.closest('#add-member-btn') || event.target.closest('[data-add-member]')) {
      openMemberForm(null);
      return;
    }
    const editBtn = event.target.closest('[data-edit-member]');
    if (editBtn) {
      const member = members.find((m) => m.id === Number(editBtn.dataset.editMember));
      if (member) openMemberForm(member);
    }
  }

  function handleInput(event) {
    if (event.target.id === 'member-list-search') {
      keyword = event.target.value;
      renderGrid();
    }
  }

  container.addEventListener('click', handleClick);
  container.addEventListener('input', handleInput);
  renderGrid();

  return function cleanup() {
    container.removeEventListener('click', handleClick);
    container.removeEventListener('input', handleInput);
  };
}
