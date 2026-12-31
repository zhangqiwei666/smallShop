const TOKEN_KEY = 'xiaoman_token_v1';

export class ApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

let authToken = '';
try {
  authToken = localStorage.getItem(TOKEN_KEY) || '';
} catch (err) {
  authToken = '';
}

export function getToken() {
  return authToken;
}

export function setToken(token) {
  authToken = token || '';
  try {
    if (authToken) localStorage.setItem(TOKEN_KEY, authToken);
    else localStorage.removeItem(TOKEN_KEY);
  } catch (err) { /* 隐私模式等场景忽略存储失败 */ }
}

export function clearToken() {
  setToken('');
}

async function request(method, path, body) {
  const options = { method, headers: { Accept: 'application/json' } };
  if (authToken) options.headers.Authorization = `Bearer ${authToken}`;
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, options);
  } catch (err) {
    throw new ApiError('无法连接到服务，请确认后台服务正在运行', 0);
  }
  let data = null;
  const text = await response.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch (err) {
      data = null;
    }
  }
  if (!response.ok) {
    // 登录态失效：清除本地令牌并通知应用回到登录页（登录/账号接口自身的 401 不触发；
    // 顾客付款页 #/pay/... 的 401 是收款链接无效，不应把同一浏览器上的收银员登录态清掉）
    if (response.status === 401 && !path.startsWith('/api/auth/') && authToken && !/^#\/pay\//.test(location.hash)) {
      const stale = authToken;
      clearToken();
      window.dispatchEvent(new CustomEvent('xm:unauthorized', { detail: { stale } }));
    }
    throw new ApiError((data && data.error) || `请求失败（${response.status}）`, response.status);
  }
  return data;
}

export const api = {
  get: (path) => request('GET', path),
  post: (path, body = {}) => request('POST', path, body),
  put: (path, body = {}) => request('PUT', path, body),
  patch: (path, body = {}) => request('PATCH', path, body),
  del: (path, body = {}) => request('DELETE', path, body),
};
