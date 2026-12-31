import { api, getToken, clearToken } from './api.js';
import { icon } from './icons.js';
import { cartStore } from './state.js';
import {
  escapeHtml, fmtMoney, fmtDateFull, greetingByHour, payLabel, closeAllModals, toast, openModal, confirmDialog,
} from './utils.js';
import * as posView from './views/pos.js';
import * as dashboardView from './views/dashboard.js';
import * as ordersView from './views/orders.js';
import * as productsView from './views/products.js';
import * as inventoryView from './views/inventory.js';
import * as membersView from './views/members.js';
import * as payView from './views/pay.js';
import * as loginView from './views/login.js';

const ROUTES = {
  pos: {
    title: '收银工作台',
    icon: 'pos',
    fixed: true,
    subtitle: () => `${greetingByHour()}，${displayUser().name}。扫码、点单、收款，一气呵成。`,
    view: posView,
  },
  dashboard: {
    title: '经营看板',
    icon: 'dashboard',
    subtitle: () => '一眼看清小店今天的生意怎么样。',
    view: dashboardView,
  },
  orders: {
    title: '订单记录',
    icon: 'orders',
    subtitle: () => '每一笔交易都有迹可循，售后退款也能轻松处理。',
    view: ordersView,
  },
  products: {
    title: '商品管理',
    icon: 'products',
    subtitle: () => '维护商品资料、价格与上下架状态。',
    view: productsView,
  },
  inventory: {
    title: '库存管理',
    icon: 'inventory',
    subtitle: () => '掌握库存水位，及时补货，减少临期损耗。',
    view: inventoryView,
  },
  members: {
    title: '会员管理',
    icon: 'members',
    subtitle: () => '记住每一位街坊的偏好，让复购更自然。',
    view: membersView,
  },
};

const NAV_ORDER = ['pos', 'dashboard', 'orders', 'products', 'inventory', 'members'];

let appMeta = null;
let shellSummary = null;
let currentUser = null;
let currentRouteKey = null;
let routeCleanup = null;
let renderToken = 0;

const sidebarEl = document.getElementById('sidebar');
const topbarEl = document.getElementById('topbar');
const viewEl = document.getElementById('view');

function displayUser() {
  if (currentUser) return currentUser;
  return {
    name: appMeta?.store?.cashier || '林小满',
    role: appMeta?.store?.cashier_role || '店长',
    username: '',
  };
}

function navigate(key) {
  if (!ROUTES[key]) key = 'pos';
  const target = `#/${key}`;
  if (location.hash === target) {
    renderRoute();
  } else {
    location.hash = target;
  }
}

/* ---------------- 侧栏 / 顶栏 ---------------- */
function buildSidebar() {
  const store = appMeta.store;
  const user = displayUser();
  sidebarEl.innerHTML = `
    <a class="brand" href="#/pos" aria-label="小满零售首页">
      <span class="brand__mark">
        <svg width="26" height="26" viewBox="0 0 32 32" fill="none" aria-hidden="true">
          <path d="M7 11h18l2 15H5L7 11Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
          <path d="M11 11a5 5 0 0 1 10 0" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
          <circle cx="16" cy="18.5" r="2" fill="currentColor"/>
        </svg>
      </span>
      <span class="brand__text">
        <strong>小满零售</strong>
        <span>XIAOMAN RETAIL</span>
      </span>
    </a>

    <div class="store-card">
      <span class="store-card__icon">${icon('store', 18)}</span>
      <div class="store-card__info">
        <strong>${escapeHtml(store.name)}</strong>
        <span><i class="status-dot"></i>${escapeHtml(store.station)} · 营业中</span>
      </div>
    </div>

    <nav class="nav" aria-label="功能导航">
      <div class="nav__label">日常经营</div>
      ${NAV_ORDER.map((key) => {
        const route = ROUTES[key];
        return `
          <a class="nav__item" href="#/${key}" data-route="${key}">
            <span class="nav__icon">${icon(route.icon, 19)}</span>
            <span class="nav__text">${route.title}</span>
            <span class="nav__badge" data-badge="${key}" hidden></span>
          </a>`;
      }).join('')}
    </nav>

    <div class="sidebar__spacer"></div>

    <button type="button" class="goal-card" data-route="dashboard" id="goal-card" title="查看经营看板">
      <div class="goal-card__top">
        <span class="goal-card__label">今日营收目标</span>
        <span class="goal-card__pct" id="goal-pct">0%</span>
      </div>
      <div class="goal-card__amount" id="goal-amount">¥0.00 <small>/ ¥500.00</small></div>
      <div class="goal-card__bar"><span id="goal-bar" style="width:0%"></span></div>
      <div class="goal-card__hint" id="goal-hint">正在读取今日经营数据…</div>
    </button>

    <button type="button" class="sidebar__profile" id="account-btn" title="账号设置、修改密码与退出登录">
      <span class="avatar avatar--cream">${escapeHtml(String(user.name || '满').slice(0, 1))}</span>
      <div class="sidebar__profile-info">
        <strong>${escapeHtml(user.name)}</strong>
        <span>${escapeHtml(user.role)} · ${escapeHtml(store.station)}</span>
      </div>
      <span class="shift-pill"><i class="status-dot"></i>当班</span>
    </button>
  `;
}

function buildTopbar() {
  const user = displayUser();
  topbarEl.innerHTML = `
    <div class="topbar__heading">
      <div class="topbar__eyebrow">小满零售 <span>/</span> <span id="top-crumb">收银工作台</span></div>
      <div class="topbar__title-row">
        <h1 id="page-title">收银工作台</h1>
        <p id="page-subtitle"></p>
      </div>
    </div>
    <div class="topbar__right">
      <div class="clock-chip" title="当前时间">
        ${icon('calendar', 16)}
        <span id="top-date">—</span>
        <span class="clock-chip__sep">·</span>
        <span id="top-time">--:--:--</span>
      </div>
      <div class="bell-wrap" id="bell-wrap">
        <button type="button" class="icon-btn icon-btn--topbar" id="bell-btn" aria-label="库存预警通知" aria-haspopup="true">
          ${icon('bell', 19)}
          <span class="bell-dot" id="bell-dot" hidden></span>
        </button>
        <div class="notif-popover" id="notif-popover" role="menu" aria-label="库存预警"></div>
      </div>
      <button type="button" class="topbar__user" id="topbar-user-btn" title="账号设置与退出登录">
        <span class="avatar avatar--brand">${escapeHtml(String(user.name || '满').slice(0, 1))}</span>
        <span class="topbar__user-info">
          <strong>${escapeHtml(user.name)}</strong>
          <span>${escapeHtml(user.role)}</span>
        </span>
      </button>
    </div>
  `;
}

function updateClock() {
  const now = new Date();
  const dateEl = document.getElementById('top-date');
  const timeEl = document.getElementById('top-time');
  if (!dateEl || !timeEl) return;
  const week = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][now.getDay()];
  dateEl.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${week}`;
  timeEl.textContent = [now.getHours(), now.getMinutes(), now.getSeconds()].map((v) => String(v).padStart(2, '0')).join(':');
}

function renderNotifPopover() {
  const popover = document.getElementById('notif-popover');
  if (!popover || !shellSummary) return;
  const low = shellSummary.low_stock || [];
  const count = shellSummary.low_stock_count || 0;
  popover.innerHTML = `
    <div class="notif__head">
      <div>
        <strong>库存预警</strong>
        <span>${count > 0 ? `${count} 款商品需要补货` : '库存状态良好'}</span>
      </div>
      <span class="notif__count">${count}</span>
    </div>
    <div class="notif__list">
      ${low.length === 0 ? `
        <div class="notif__empty">${icon('check-circle', 22)}<span>所有商品库存充足</span></div>
      ` : low.map((item) => `
        <button type="button" class="notif__item" data-go="inventory">
          <span class="mini-tile" style="background:${escapeHtml(item.color)}">${escapeHtml(item.emoji)}</span>
          <span class="notif__item-main">
            <b>${escapeHtml(item.name)}</b>
            <small>${item.spec ? `${escapeHtml(item.spec)} · ` : ''}预警线 ${item.low_stock} ${escapeHtml(item.unit)}</small>
          </span>
          <span class="notif__stock ${item.stock === 0 ? 'is-out' : ''}">${item.stock === 0 ? '已售罄' : `仅剩 ${item.stock}`}</span>
        </button>
      `).join('')}
    </div>
    <button type="button" class="notif__foot" data-go="inventory">查看库存管理 ${icon('arrow-right', 14)}</button>
  `;
}

function updateShellUI() {
  if (!shellSummary) return;
  const s = shellSummary;
  const goalPct = document.getElementById('goal-pct');
  const goalAmount = document.getElementById('goal-amount');
  const goalBar = document.getElementById('goal-bar');
  const goalHint = document.getElementById('goal-hint');
  if (goalPct) goalPct.textContent = `${s.goal_pct}%`;
  if (goalAmount) goalAmount.innerHTML = `${fmtMoney(s.today.revenue_cents)} <small>/ ${fmtMoney(s.goal_cents)}</small>`;
  if (goalBar) goalBar.style.width = `${s.goal_pct}%`;
  if (goalHint) {
    const remain = Math.max(0, s.goal_cents - s.today.revenue_cents);
    goalHint.textContent = remain > 0
      ? `今日已接待 ${s.today.orders} 位顾客，还差 ${fmtMoney(remain)} 达成目标`
      : `今日目标已达成，已接待 ${s.today.orders} 位顾客 🎉`;
  }

  const posBadge = document.querySelector('[data-badge="pos"]');
  if (posBadge) {
    const count = cartStore.count();
    posBadge.hidden = count === 0;
    posBadge.textContent = count > 99 ? '99+' : String(count);
    posBadge.className = 'nav__badge nav__badge--cart';
  }
  const invBadge = document.querySelector('[data-badge="inventory"]');
  if (invBadge) {
    invBadge.hidden = !s.low_stock_count;
    invBadge.textContent = String(s.low_stock_count);
    invBadge.className = 'nav__badge nav__badge--warn';
  }
  const bellDot = document.getElementById('bell-dot');
  if (bellDot) bellDot.hidden = !s.low_stock_count;
  renderNotifPopover();
}

async function refreshShell() {
  if (!currentUser) return shellSummary;
  try {
    shellSummary = await api.get('/api/summary');
    updateShellUI();
    return shellSummary;
  } catch (err) {
    return shellSummary;
  }
}

/* ---------------- 账号与退出 ---------------- */
function openAccountModal() {
  const user = displayUser();
  openModal({
    title: '账号与安全',
    subtitle: '手机、电脑共用同一账号；改密后其他设备需重新登录',
    size: 'sm',
    className: 'account-modal',
    content: `
      <div class="account">
        <div class="account__head">
          <span class="avatar avatar--brand account__avatar">${escapeHtml(String(user.name || '满').slice(0, 1))}</span>
          <div class="account__who">
            <b>${escapeHtml(user.name)} <span class="account__role">${escapeHtml(user.role)}</span></b>
            <small>登录账号 ${escapeHtml(user.username || '—')} · ${fmtDateFull(new Date())}</small>
          </div>
        </div>
        <form class="account__form" id="password-form" novalidate>
          <div class="account__section-title">修改登录密码</div>
          <label class="account__field">
            <span>当前密码</span>
            <input type="password" id="pw-current" class="input" autocomplete="current-password" maxlength="32" placeholder="请输入当前密码">
          </label>
          <div class="account__grid">
            <label class="account__field">
              <span>新密码</span>
              <input type="password" id="pw-new" class="input" autocomplete="new-password" maxlength="32" placeholder="6-32 位">
            </label>
            <label class="account__field">
              <span>确认新密码</span>
              <input type="password" id="pw-confirm" class="input" autocomplete="new-password" maxlength="32" placeholder="再次输入新密码">
            </label>
          </div>
          <div class="account__error" id="pw-error" role="alert" hidden></div>
          <button type="submit" class="btn btn--primary account__submit" id="pw-submit">保存新密码</button>
        </form>
        <div class="account__foot">
          <button type="button" class="btn btn--danger-soft account__logout" id="logout-btn">${icon('logout', 16)}退出登录</button>
          <p class="account__hint">${icon('info', 13)} 退出后本机需重新输入账号密码；电脑死机或下班后，可直接用手机登录同一账号继续收银。</p>
        </div>
      </div>`,
    onMount: ({ overlay, close }) => {
      const form = overlay.querySelector('#password-form');
      const errEl = overlay.querySelector('#pw-error');
      const submitBtn = overlay.querySelector('#pw-submit');
      const showErr = (message) => {
        errEl.hidden = false;
        errEl.innerHTML = `${icon('alert', 14)}<span>${escapeHtml(message)}</span>`;
      };
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!currentUser) return;
        const current = overlay.querySelector('#pw-current').value;
        const next = overlay.querySelector('#pw-new').value;
        const confirm = overlay.querySelector('#pw-confirm').value;
        if (!current) return showErr('请输入当前密码');
        if (next.length < 6 || next.length > 32) return showErr('新密码长度需为 6-32 位');
        if (next !== confirm) return showErr('两次输入的新密码不一致');
        if (next === current) return showErr('新密码不能与当前密码相同');
        submitBtn.disabled = true;
        submitBtn.innerHTML = '<span class="btn-spinner"></span>正在保存…';
        try {
          await api.post('/api/auth/password', { current_password: current, new_password: next });
          close();
          toast('密码已更新，其他设备需重新登录', 'success', 2800);
        } catch (err) {
          submitBtn.disabled = false;
          submitBtn.textContent = '保存新密码';
          showErr(err.message || '修改失败，请重试');
        }
      });
      overlay.querySelector('#logout-btn').addEventListener('click', async () => {
        const ok = await confirmDialog({
          title: '退出登录？',
          message: '退出后本机需要重新输入账号密码才能继续收银。',
          confirmText: '退出登录',
          cancelText: '取消',
          iconName: 'logout',
        });
        if (!ok) return;
        try { await api.post('/api/auth/logout'); } catch (err) { /* 令牌可能已失效，忽略 */ }
        close();
        logoutLocal('已退出登录');
      });
    },
  });
}

function logoutLocal(message = '') {
  clearToken();
  currentUser = null;
  shellSummary = null;
  if (typeof routeCleanup === 'function') {
    try { routeCleanup(); } catch (err) { /* ignore */ }
    routeCleanup = null;
  }
  closeAllModals();
  buildSidebar();
  buildTopbar();
  if (location.hash === '#/login') renderRoute();
  else location.hash = '#/login';
  if (message) toast(message, 'info', 2200);
}

function handleLoginSuccess(user) {
  currentUser = user;
  document.body.classList.remove('is-login-page');
  shellSummary = null;
  buildSidebar();
  buildTopbar();
  refreshShell();
  toast(`欢迎回来，${user.name}`, 'success', 2200);
  if (location.hash === '#/pos') renderRoute();
  else location.hash = '#/pos';
}

/* ---------------- 路由渲染 ---------------- */
function setRouteHeader(key) {
  document.title = `${ROUTES[key].title} · 小满零售`;
  const crumb = document.getElementById('top-crumb');
  const title = document.getElementById('page-title');
  const subtitle = document.getElementById('page-subtitle');
  if (crumb) crumb.textContent = ROUTES[key].title;
  if (title) title.textContent = ROUTES[key].title;
  if (subtitle) subtitle.textContent = ROUTES[key].subtitle();
  document.querySelectorAll('.nav__item').forEach((el) => {
    const active = el.dataset.route === key;
    el.classList.toggle('is-active', active);
    if (active) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  });
}

function loadingMarkup() {
  return `
    <div class="view-loading">
      <span class="spinner"></span>
      <span>正在准备收银台…</span>
    </div>`;
}

function errorMarkup(message) {
  return `
    <div class="view-error">
      <div class="view-error__icon">${icon('alert', 26)}</div>
      <h3>页面加载遇到一点问题</h3>
      <p>${escapeHtml(message || '请稍后重试')}</p>
      <button type="button" class="btn btn--primary" id="retry-btn">${icon('refresh', 16)}重新加载</button>
    </div>`;
}

/** 顾客扫收款码后打开的付款页（#/pay/PAY...?k=...），不套用收银台侧栏与顶栏，也无需登录 */
async function renderPayRoute(payNo, secret = '') {
  if (typeof routeCleanup === 'function') {
    try { routeCleanup(); } catch (err) { /* ignore */ }
    routeCleanup = null;
  }
  closeAllModals();
  currentRouteKey = null;
  const token = ++renderToken;
  document.body.classList.remove('is-login-page');
  document.body.classList.add('is-pay-page');
  document.title = '扫码付款 · 小满零售';
  document.getElementById('notif-popover')?.classList.remove('is-open');
  viewEl.className = 'view view--pay';
  viewEl.scrollTop = 0;
  viewEl.innerHTML = `
    <div class="view-loading">
      <span class="spinner"></span>
      <span>正在打开付款页面…</span>
    </div>`;
  try {
    const cleanup = await payView.render(viewEl, { payNo, secret, meta: appMeta });
    if (token !== renderToken) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    routeCleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (err) {
    if (token !== renderToken) return;
    console.error(err);
    viewEl.innerHTML = errorMarkup(err?.message);
    const retry = document.getElementById('retry-btn');
    if (retry) retry.addEventListener('click', () => renderRoute());
  }
}

async function renderLoginRoute() {
  if (typeof routeCleanup === 'function') {
    try { routeCleanup(); } catch (err) { /* ignore */ }
    routeCleanup = null;
  }
  closeAllModals();
  currentRouteKey = null;
  const token = ++renderToken;
  document.body.classList.remove('is-pay-page');
  document.body.classList.add('is-login-page');
  document.title = '登录 · 小满零售';
  document.getElementById('notif-popover')?.classList.remove('is-open');
  viewEl.className = 'view view--login';
  viewEl.scrollTop = 0;
  try {
    const cleanup = await loginView.render(viewEl, { meta: appMeta, onSuccess: handleLoginSuccess });
    if (token !== renderToken) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    routeCleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (err) {
    if (token !== renderToken) return;
    console.error(err);
    viewEl.innerHTML = errorMarkup(err?.message);
    const retry = document.getElementById('retry-btn');
    if (retry) retry.addEventListener('click', () => renderRoute());
  }
}

async function renderRoute() {
  const rawHash = location.hash.replace(/^#\/?/, '');
  const payMatch = rawHash.match(/^pay\/([A-Za-z0-9-]+)/);
  if (payMatch) {
    const qIndex = rawHash.indexOf('?');
    const secret = qIndex >= 0 ? (new URLSearchParams(rawHash.slice(qIndex + 1)).get('k') || '') : '';
    await renderPayRoute(payMatch[1], secret);
    return;
  }
  document.body.classList.remove('is-pay-page');

  if (/^login(\?|$)/.test(rawHash)) {
    if (currentUser) {
      location.hash = '#/pos';
      return;
    }
    await renderLoginRoute();
    return;
  }
  document.body.classList.remove('is-login-page');

  // 除付款页与登录页外，其余页面都需要登录
  if (!currentUser) {
    if (!getToken()) {
      location.hash = '#/login';
      return;
    }
    try {
      const res = await api.get('/api/auth/me');
      currentUser = res.user;
      buildSidebar();
      buildTopbar();
      refreshShell();
    } catch (err) {
      clearToken();
      if (!location.hash.startsWith('#/login')) location.hash = '#/login';
      return;
    }
  }

  const key = ROUTES[rawHash.split('?')[0]] ? rawHash.split('?')[0] : 'pos';
  if (key !== currentRouteKey) {
    closeAllModals();
    document.getElementById('notif-popover')?.classList.remove('is-open');
  }
  currentRouteKey = key;
  if (!shellSummary) refreshShell(); // 登录后或刷新页面时立即拉取侧栏数据（今日营收目标、预警角标）
  const route = ROUTES[key];
  const token = ++renderToken;

  if (typeof routeCleanup === 'function') {
    try { routeCleanup(); } catch (err) { /* ignore */ }
    routeCleanup = null;
  }

  setRouteHeader(key);
  viewEl.className = `view ${route.fixed && key === 'pos' ? 'view--pos' : 'view--scroll'}`;
  viewEl.scrollTop = 0;
  viewEl.innerHTML = loadingMarkup();

  try {
    const cleanup = await route.view.render(viewEl, {
      meta: appMeta,
      navigate,
      refreshShell,
      getSummary: () => shellSummary,
      user: currentUser,
    });
    if (token !== renderToken) {
      if (typeof cleanup === 'function') cleanup();
      return;
    }
    routeCleanup = typeof cleanup === 'function' ? cleanup : null;
  } catch (err) {
    if (token !== renderToken) return;
    console.error(err);
    viewEl.innerHTML = errorMarkup(err?.message);
    const retry = document.getElementById('retry-btn');
    if (retry) retry.addEventListener('click', () => renderRoute());
  }
}

/* ---------------- 全局事件（只注册一次） ---------------- */
sidebarEl.addEventListener('click', (event) => {
  if (event.target.closest('#account-btn')) {
    openAccountModal();
    return;
  }
  const target = event.target.closest('[data-route]');
  if (!target) return;
  event.preventDefault();
  navigate(target.dataset.route);
});

topbarEl.addEventListener('click', (event) => {
  if (event.target.closest('#topbar-user-btn')) {
    openAccountModal();
    return;
  }
  if (event.target.closest('#bell-btn')) {
    event.stopPropagation();
    const popover = document.getElementById('notif-popover');
    if (!popover) return;
    const open = popover.classList.toggle('is-open');
    document.getElementById('bell-btn')?.setAttribute('aria-expanded', open ? 'true' : 'false');
    return;
  }
  const link = event.target.closest('[data-go]');
  if (link) {
    document.getElementById('notif-popover')?.classList.remove('is-open');
    navigate(link.dataset.go);
  }
});

document.addEventListener('click', (event) => {
  if (!event.target.closest('#bell-wrap')) {
    document.getElementById('notif-popover')?.classList.remove('is-open');
    document.getElementById('bell-btn')?.setAttribute('aria-expanded', 'false');
  }
});

window.addEventListener('xm:cart-change', () => {
  updateShellUI();
});

window.addEventListener('xm:unauthorized', () => {
  if (/^#\/pay\//.test(location.hash)) return;
  const wasLogged = Boolean(currentUser);
  currentUser = null;
  shellSummary = null;
  if (/^#\/login/.test(location.hash)) return;
  if (typeof routeCleanup === 'function') {
    try { routeCleanup(); } catch (err) { /* ignore */ }
    routeCleanup = null;
  }
  closeAllModals();
  buildSidebar();
  buildTopbar();
  if (wasLogged) toast('登录已过期，请重新登录', 'info', 2600);
  location.hash = '#/login';
});

window.addEventListener('hashchange', () => {
  renderRoute();
});

/* ---------------- 启动 ---------------- */
async function bootstrap() {
  try {
    appMeta = await api.get('/api/meta');
  } catch (err) {
    document.getElementById('app').innerHTML = `
      <div class="boot-error">
        <div class="boot-error__card">
          <div class="view-error__icon">${icon('alert', 28)}</div>
          <h2>无法连接到小满零售服务</h2>
          <p>${escapeHtml(err.message)}。请确认已在项目目录执行 <code>npm start</code>，然后刷新页面。</p>
          <button type="button" class="btn btn--primary" onclick="location.reload()">${icon('refresh', 16)}重新连接</button>
        </div>
      </div>`;
    return;
  }

  buildSidebar();
  buildTopbar();
  updateClock();
  setInterval(updateClock, 1000);
  setInterval(() => { if (currentUser) refreshShell(); }, 60000);
  await renderRoute();
}

bootstrap();
