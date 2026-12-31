/**
 * 登录页（#/login）
 * 电脑与手机共用同一套账号：登录后手机也能完成收银、相机扫码与收款。
 */
import { api, ApiError, setToken } from '../api.js';
import { icon } from '../icons.js';
import { escapeHtml } from '../utils.js';

const REMEMBER_KEY = 'xiaoman_last_username';

export async function render(container, ctx) {
  const store = ctx.meta?.store || { name: '巷口小卖部', system: '小满零售' };
  let remembered = '';
  try { remembered = localStorage.getItem(REMEMBER_KEY) || ''; } catch (err) { remembered = ''; }

  container.innerHTML = `
    <div class="loginpage">
      <div class="loginpage__card">
        <div class="loginpage__brand">
          <span class="loginpage__mark">
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" aria-hidden="true">
              <path d="M7 11h18l2 15H5L7 11Z" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round"/>
              <path d="M11 11a5 5 0 0 1 10 0" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>
              <circle cx="16" cy="18.5" r="2" fill="currentColor"/>
            </svg>
          </span>
          <span class="loginpage__brand-text">
            <b>${escapeHtml(store.system || '小满零售')}</b>
            <small>${escapeHtml(store.name)} · 收银与零售管理系统</small>
          </span>
        </div>

        <h1 class="loginpage__title">登录收银台</h1>
        <p class="loginpage__sub">电脑、手机使用同一账号，登录后即可扫码加购、收款与查账</p>

        <form class="login-form" id="login-form" novalidate>
          <label class="login-field" for="login-username">
            <span class="login-field__label">账号</span>
            <span class="login-input">
              <span class="login-input__icon">${icon('user', 18)}</span>
              <input type="text" id="login-username" name="username" class="login-input__el" placeholder="请输入账号"
                autocomplete="username" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="32" value="${escapeHtml(remembered)}" autofocus>
            </span>
          </label>
          <label class="login-field" for="login-password">
            <span class="login-field__label">密码</span>
            <span class="login-input">
              <span class="login-input__icon">${icon('lock', 18)}</span>
              <input type="password" id="login-password" name="password" class="login-input__el" placeholder="请输入密码"
                autocomplete="current-password" maxlength="32">
              <button type="button" class="login-eye" id="login-eye" aria-label="显示或隐藏密码" title="显示密码">${icon('eye', 18)}</button>
            </span>
          </label>
          <div class="login-error" id="login-error" role="alert" hidden></div>
          <button type="submit" class="btn btn--primary login-submit" id="login-submit">
            <span class="login-submit__text">登录收银台</span>${icon('arrow-right', 17)}
          </button>
        </form>

        <div class="loginpage__points">
          <div class="loginpoint">
            <span class="loginpoint__icon">${icon('smartphone', 17)}</span>
            <span><b>手机也能收银</b><small>登录后用相机扫描商品条码与顾客付款码，出示收款码</small></span>
          </div>
          <div class="loginpoint">
            <span class="loginpoint__icon">${icon('store', 17)}</span>
            <span><b>多端实时同步</b><small>电脑、手机共用同一套商品、库存与订单数据</small></span>
          </div>
        </div>

        <div class="loginpage__demo">
          <div class="loginpage__demo-title">${icon('info', 14)} 演示账号（首次登录后请修改密码）</div>
          <div class="loginpage__demo-row">
            <span>店长</span><code>xiaoman</code><i>/</i><code>xiaoman888</code>
            <button type="button" data-fill-user="xiaoman" data-fill-pass="xiaoman888">填入</button>
          </div>
          <div class="loginpage__demo-row">
            <span>店员</span><code>clerk</code><i>/</i><code>clerk888</code>
            <button type="button" data-fill-user="clerk" data-fill-pass="clerk888">填入</button>
          </div>
        </div>
      </div>
      <div class="loginpage__foot">小满零售 · 让每一笔小生意都清清楚楚</div>
    </div>`;

  const $ = (sel) => container.querySelector(sel);
  const form = $('#login-form');
  const userInput = $('#login-username');
  const passInput = $('#login-password');
  const errorEl = $('#login-error');
  const submitBtn = $('#login-submit');
  const eyeBtn = $('#login-eye');
  let busy = false;

  function showError(message) {
    errorEl.hidden = false;
    errorEl.innerHTML = `${icon('alert', 15)}<span>${escapeHtml(message)}</span>`;
    const card = $('.loginpage__card');
    card.classList.remove('is-shake');
    void card.offsetWidth;
    card.classList.add('is-shake');
  }

  function hideError() {
    errorEl.hidden = true;
    errorEl.textContent = '';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const username = userInput.value.trim();
    const password = passInput.value;
    if (!username) {
      showError('请输入账号');
      userInput.focus();
      return;
    }
    if (!password) {
      showError('请输入密码');
      passInput.focus();
      return;
    }
    hideError();
    busy = true;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="btn-spinner"></span>正在登录…';
    try {
      const res = await api.post('/api/auth/login', { username, password });
      setToken(res.token);
      try { localStorage.setItem(REMEMBER_KEY, username.toLowerCase()); } catch (err) { /* ignore */ }
      busy = false;
      ctx.onSuccess(res.user);
    } catch (err) {
      busy = false;
      submitBtn.disabled = false;
      submitBtn.innerHTML = `<span class="login-submit__text">登录收银台</span>${icon('arrow-right', 17)}`;
      const message = err instanceof ApiError && err.status === 401
        ? '账号或密码不正确，请重新输入'
        : (err.message || '登录失败，请稍后重试');
      showError(message);
      passInput.select();
      passInput.focus();
    }
  });

  [userInput, passInput].forEach((input) => {
    input.addEventListener('input', hideError);
  });

  eyeBtn.addEventListener('click', () => {
    const showing = passInput.type === 'text';
    passInput.type = showing ? 'password' : 'text';
    eyeBtn.classList.toggle('is-on', !showing);
    eyeBtn.setAttribute('aria-label', showing ? '显示密码' : '隐藏密码');
    passInput.focus();
  });

  container.addEventListener('click', (event) => {
    const fill = event.target.closest('[data-fill-user]');
    if (!fill) return;
    userInput.value = fill.dataset.fillUser;
    passInput.value = fill.dataset.fillPass;
    hideError();
    submitBtn.focus();
  });

  setTimeout(() => {
    if (!userInput.value) userInput.focus();
    else passInput.focus();
  }, 80);

  return function cleanup() {
    busy = true;
  };
}
