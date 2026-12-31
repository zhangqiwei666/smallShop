/**
 * 小满零售 · 后端接口冒烟测试
 *
 * 运行：npm test
 * 说明：脚本会用独立的临时数据库（不碰 data/retail.db）在随机端口启动一个服务实例，
 *       按真实收银顺序串行走一遍：基础信息 → 商品 → 会员 → 下单 → 退款 → 库存 → 挂单 → 看板，
 *       结束后自动关闭服务并清理临时文件。
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DB_FILE = path.join(os.tmpdir(), `xiaoman-smoke-${process.pid}.db`);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function removeDbFiles() {
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.unlinkSync(DB_FILE + suffix); } catch (err) { /* ignore */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startServer(port) {
  const child = spawn(
    process.execPath,
    ['--disable-warning=ExperimentalWarning', path.join(ROOT, 'server', 'index.js')],
    {
      cwd: ROOT,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', XIAOMAN_DB: DB_FILE, XIAOMAN_PAY_TTL: '6' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );
  let stderr = '';
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.stdout.on('data', () => { /* 启动日志不参与断言 */ });

  const base = `http://127.0.0.1:${port}`;
  const deadline = Date.now() + 15000;
  let exited = false;
  child.on('exit', (code) => { exited = true; if (code) stderr += `\n[server exited with code ${code}]`; });

  while (Date.now() < deadline) {
    if (exited) throw new Error(`服务启动失败：\n${stderr}`);
    try {
      const res = await fetch(`${base}/api/meta`);
      if (res.ok) return { child, base };
    } catch (err) { /* 还没起来，继续等 */ }
    await sleep(150);
  }
  child.kill();
  throw new Error(`等待服务启动超时（${base}）：\n${stderr}`);
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) return resolve();
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch (err) { /* ignore */ }
      resolve();
    }, 3000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
    try { child.kill(); } catch (err) { clearTimeout(timer); resolve(); }
  });
}

// ---------------------------------------------------------------------------
// 测试运行器
// ---------------------------------------------------------------------------
let passed = 0;
let failed = 0;
const failures = [];

async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}`);
  } catch (err) {
    failed += 1;
    failures.push({ name, message: err.message });
    console.log(`  \x1b[31m✗ ${name}\x1b[0m`);
    console.log(`      ${String(err.message).split('\n').join('\n      ')}`);
  }
}

function group(title) {
  console.log(`\n\x1b[36m▸ ${title}\x1b[0m`);
}

function expect(cond, message) {
  assert.ok(cond, message);
}

function expectStatus(res, expected, label = '请求') {
  if (res.status !== expected) {
    throw new Error(`${label} 期望状态码 ${expected}，实际 ${res.status}；响应：${res.text.slice(0, 240)}`);
  }
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------
const port = await getFreePort();
removeDbFiles();
let server;
let base = '';
const api = {};
let authToken = '';

async function request(pathname, { method = 'GET', body, raw, noAuth = false } = {}) {
  const headers = {};
  if (authToken && !noAuth) headers.Authorization = `Bearer ${authToken}`;
  let payload;
  if (raw !== undefined) {
    payload = raw;
    headers['Content-Type'] = 'application/json';
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(base + pathname, { method, headers, body: payload });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (err) { data = null; }
  return { status: res.status, data, text, headers: res.headers };
}

try {
  const started = await startServer(port);
  server = started.child;
  base = started.base;

  console.log('\n\x1b[1m小满零售 · 接口冒烟测试\x1b[0m');
  console.log(`  服务地址：${base}`);
  console.log(`  临时数据：${DB_FILE}`);

  // -------------------------------------------------------------------------
  group('一、静态资源与基础信息');

  await test('首页与前端资源可访问', async () => {
    const home = await request('/');
    expectStatus(home, 200, 'GET /');
    expect(home.headers.get('content-type').includes('text/html'), '首页 Content-Type 应为 HTML');
    expect(home.text.includes('小满零售') && home.text.includes('js/app.js'), '首页应包含应用名称与入口脚本');

    const app = await request('/js/app.js');
    expectStatus(app, 200, 'GET /js/app.js');
    expect(app.headers.get('content-type').includes('javascript'), 'app.js Content-Type 应为 JavaScript');

    const css = await request('/styles.css');
    expectStatus(css, 200, 'GET /styles.css');
  });

  await test('路径穿越与未知接口被拦截', async () => {
    const traversal = await request('/..%2f..%2fserver/api.js');
    expect([403, 404].includes(traversal.status), `路径穿越应被拒绝，实际 ${traversal.status}`);
    expect(!traversal.text.includes('createApi'), '不应返回服务端源码');

    const missing = await request('/api/not-exist');
    expect([401, 404].includes(missing.status), `未登录访问未知接口应被拒绝（401）或提示不存在（404），实际 ${missing.status}`);
    expect(missing.data && typeof missing.data.error === 'string', '未知接口应返回 JSON 错误');
  });

  await test('GET /api/meta 返回门店、分类、等级与收款方式', async () => {
    const res = await request('/api/meta');
    expectStatus(res, 200);
    expect(res.data.store.name === '巷口小卖部', '门店名称应为「巷口小卖部」');
    expect(res.data.categories.length === 7, '应有 7 个商品分类');
    expect(res.data.member_levels.length === 3, '应有 3 个会员等级');
    expect(
      res.data.payment_methods.map((p) => p.key).join(',') === 'wechat,alipay,cash,card',
      '收款方式应为 wechat/alipay/cash/card'
    );
  });

  // -------------------------------------------------------------------------
  group('二、登录与访问控制');

  await test('未登录访问业务接口返回 401，公开接口仍可访问', async () => {
    const guarded = [
      ['GET', '/api/summary'],
      ['GET', '/api/products'],
      ['GET', '/api/orders?range=today'],
      ['GET', '/api/held-orders'],
      ['POST', '/api/orders', { items: [], payment_method: 'cash' }],
      ['POST', '/api/payments', { amount_cents: 100 }],
    ];
    for (const [method, path, body] of guarded) {
      const res = await request(path, { method, body, noAuth: true });
      expectStatus(res, 401, `${method} ${path}`);
      expect(res.data.error.includes('登录'), `${method} ${path} 应提示先登录，实际：${res.data.error}`);
    }
    const home = await request('/', { noAuth: true });
    expectStatus(home, 200, 'GET / 静态首页公开');
    const meta = await request('/api/meta', { noAuth: true });
    expectStatus(meta, 200, 'GET /api/meta 公开');
  });

  await test('登录校验：空参数 400，错误密码与不存在账号统一返回 401', async () => {
    const empty = await request('/api/auth/login', { method: 'POST', body: { username: '', password: '' }, noAuth: true });
    expectStatus(empty, 400, '空账号密码');
    expect(empty.data.error.includes('请输入'), '应提示输入账号密码');

    const wrong = await request('/api/auth/login', { method: 'POST', body: { username: 'xiaoman', password: 'nope' }, noAuth: true });
    expectStatus(wrong, 401, '错误密码');
    expect(wrong.data.error === '账号或密码不正确', `错误提示应为「账号或密码不正确」，实际：${wrong.data.error}`);

    const ghost = await request('/api/auth/login', { method: 'POST', body: { username: 'ghost', password: 'whatever' }, noAuth: true });
    expectStatus(ghost, 401, '不存在账号');
    expect(ghost.data.error === '账号或密码不正确', '不存在账号与密码错误应返回相同提示，避免枚举账号');

    const forged = await fetch(`${base}/api/summary`, { headers: { Authorization: 'Bearer 0000000000000000000000000000000000000000000000000000000000000000' } });
    expect(forged.status === 401, `伪造令牌应返回 401，实际 ${forged.status}`);
  });

  await test('店长账号登录成功，携带令牌可访问全部业务接口', async () => {
    const res = await request('/api/auth/login', { method: 'POST', body: { username: 'xiaoman', password: 'xiaoman888', device: 'smoke-test' }, noAuth: true });
    expectStatus(res, 200, '登录');
    expect(/^[a-f0-9]{64}$/.test(res.data.token), '登录令牌应为 64 位十六进制字符串');
    expect(res.data.user.username === 'xiaoman' && res.data.user.name === '林小满' && res.data.user.role === '店长', '应返回当前登录用户信息');
    expect(!('password_hash' in res.data.user), '不应返回密码字段');
    authToken = res.data.token;

    const me = await request('/api/auth/me');
    expectStatus(me, 200, '获取当前用户');
    expect(me.data.user.username === 'xiaoman' && me.data.user.role === '店长', 'me 应返回当前登录用户');

    const summary = await request('/api/summary');
    expectStatus(summary, 200, '携带令牌访问 summary');
    expect(summary.data.today.orders === 10, '登录后应能正常读取今日统计');

    const unknown = await request('/api/not-exist');
    expectStatus(unknown, 404, '登录后访问未知接口');
    expect(unknown.data.error.includes('接口不存在'), '未知接口应提示接口不存在');
  });

  await test('店员账号可登录且角色为店员（账号大小写不敏感）', async () => {
    const res = await request('/api/auth/login', { method: 'POST', body: { username: 'CLERK', password: 'clerk888' }, noAuth: true });
    expectStatus(res, 200, '店员登录');
    expect(res.data.user.username === 'clerk' && res.data.user.role === '店员' && res.data.user.name === '周小满', '店员信息应正确');
  });

  await test('修改密码：校验当前密码与长度，其他设备会话被踢出，旧密码失效，登出后令牌立即失效', async () => {
    const loginA = await request('/api/auth/login', { method: 'POST', body: { username: 'clerk', password: 'clerk888', device: 'A' }, noAuth: true });
    const loginB = await request('/api/auth/login', { method: 'POST', body: { username: 'clerk', password: 'clerk888', device: 'B' }, noAuth: true });
    const tokenA = loginA.data.token;
    const tokenB = loginB.data.token;
    expect(tokenA && tokenB && tokenA !== tokenB, '两次登录应得到不同令牌');

    const saved = authToken;
    const asToken = async (token, path, opts = {}) => {
      const prev = authToken;
      authToken = token;
      try { return await request(path, opts); } finally { authToken = prev; }
    };

    const wrongCurrent = await asToken(tokenA, '/api/auth/password', { method: 'POST', body: { current_password: 'bad', new_password: 'newpass888' } });
    expectStatus(wrongCurrent, 400, '当前密码错误');
    expect(wrongCurrent.data.error.includes('当前密码'), '应提示当前密码不正确');

    const tooShort = await asToken(tokenA, '/api/auth/password', { method: 'POST', body: { current_password: 'clerk888', new_password: '123' } });
    expectStatus(tooShort, 400, '新密码过短');

    const same = await asToken(tokenA, '/api/auth/password', { method: 'POST', body: { current_password: 'clerk888', new_password: 'clerk888' } });
    expectStatus(same, 400, '新旧密码相同');

    const changed = await asToken(tokenA, '/api/auth/password', { method: 'POST', body: { current_password: 'clerk888', new_password: 'clerk-new-888' } });
    expectStatus(changed, 200, '修改密码');
    expect(changed.data.ok === true, '修改成功应返回 ok');

    expectStatus(await asToken(tokenA, '/api/auth/me'), 200, '当前设备会话保留');
    expectStatus(await asToken(tokenB, '/api/auth/me'), 401, '其他设备会话应失效');

    const oldLogin = await request('/api/auth/login', { method: 'POST', body: { username: 'clerk', password: 'clerk888' }, noAuth: true });
    expectStatus(oldLogin, 401, '旧密码登录被拒绝');
    const newLogin = await request('/api/auth/login', { method: 'POST', body: { username: 'clerk', password: 'clerk-new-888' }, noAuth: true });
    expectStatus(newLogin, 200, '新密码登录成功');

    // 改回初始密码，保证演示账号与后续测试一致
    const restored = await asToken(tokenA, '/api/auth/password', { method: 'POST', body: { current_password: 'clerk-new-888', new_password: 'clerk888' } });
    expectStatus(restored, 200, '恢复初始密码');

    const logout = await asToken(tokenA, '/api/auth/logout', { method: 'POST' });
    expectStatus(logout, 200, '退出登录');
    expectStatus(await asToken(tokenA, '/api/auth/me'), 401, '登出后令牌失效');
    expectStatus(await asToken(tokenA, '/api/auth/logout', { method: 'POST' }), 401, '已失效令牌再次登出');
    authToken = saved;
  });

  // -------------------------------------------------------------------------
  group('三、初始数据与经营看板');

  let initialToday = null;

  await test('GET /api/summary 返回今日统计、目标进度与挂单数', async () => {
    const res = await request('/api/summary');
    expectStatus(res, 200);
    const d = res.data;
    expect(d.today.orders === 10, `今日种子订单应为 10 单，实际 ${d.today.orders}`);
    expect(d.today.revenue_cents > 0, '今日营收应大于 0');
    expect(d.today.items > 0, '今日销量应大于 0');
    expect(d.goal_cents === 50000, '今日营收目标应为 500 元');
    expect(d.goal_pct >= 0 && d.goal_pct <= 100, '目标进度应在 0-100 之间');
    expect(d.held_count === 1, '初始应预置 1 笔挂单');
    expect(d.low_stock_count >= 1 && d.low_stock.length >= 1, '应存在库存预警商品');
    initialToday = d.today;
  });

  await test('GET /api/dashboard?range=7 趋势、收款构成、TOP 商品自洽', async () => {
    const res = await request('/api/dashboard?range=7');
    expectStatus(res, 200);
    const d = res.data;
    expect(d.range_days === 7, 'range_days 应为 7');
    expect(d.range.series.length === 7, '趋势序列应有 7 个点');
    const last = d.range.series[6];
    expect(last.orders === initialToday.orders, '趋势最后一天订单数应等于今日订单数');
    expect(last.revenue_cents === initialToday.revenue_cents, '趋势最后一天营收应等于今日营收');
    expect(d.range.payments.length === 4, '收款构成应有 4 种方式');
    const paySum = d.range.payments.reduce((s, p) => s + p.amount_cents, 0);
    expect(paySum === d.range.revenue_cents, `收款构成合计 ${paySum} 应等于区间营收 ${d.range.revenue_cents}`);
    expect(d.range.top_products.length === 5, '热销榜应返回 5 条');
    expect(d.recent_orders.length === 6, '最近订单应返回 6 条');
    expect(d.today.yesterday && d.today.vs_yesterday, '应包含昨日对比数据');
    expect(Array.isArray(d.range.series) && d.range.from <= d.range.to, '区间起止日期应有效');
  });

  await test('GET /api/dashboard?range=30 返回 30 天且非法值回退 7 天', async () => {
    const r30 = await request('/api/dashboard?range=30');
    expectStatus(r30, 200);
    expect(r30.data.range_days === 30 && r30.data.range.series.length === 30, '30 天视图应返回 30 个点');

    const bad = await request('/api/dashboard?range=99');
    expectStatus(bad, 200);
    expect(bad.data.range_days === 7 && bad.data.range.series.length === 7, '非法 range 应回退为 7 天');
  });

  // -------------------------------------------------------------------------
  group('四、商品管理');

  let testProduct = null;

  await test('GET /api/products 返回 31 个种子商品', async () => {
    const res = await request('/api/products');
    expectStatus(res, 200);
    expect(res.data.products.length === 31, `应有 31 个商品，实际 ${res.data.products.length}`);
    const first = res.data.products.find((p) => p.barcode === '6921168509256');
    expect(first && first.price_cents === 200 && first.stock === 46, '农夫山泉种子数据应为 ¥2.00 / 库存 46');
  });

  await test('POST /api/products 新增商品并自动生成条码、写入期初入库流水', async () => {
    const res = await request('/api/products', {
      method: 'POST',
      body: {
        name: '测试苏打水', barcode: '', category_id: 1, spec: '330ml', unit: '罐',
        price: 3, cost: 1.5, stock: 10, low_stock: 4, emoji: '🥤', color: '#E3F2FD',
      },
    });
    expectStatus(res, 201);
    testProduct = res.data.product;
    expect(/^69\d{11}$/.test(testProduct.barcode), `自动条码应为 69 开头的 13 位数字，实际 ${testProduct.barcode}`);
    expect(testProduct.price_cents === 300 && testProduct.cost_cents === 150, '价格/成本应按分存储');
    expect(testProduct.stock === 10 && testProduct.low_stock === 4, '库存与预警线应正确');
    expect(testProduct.is_active === true, '新商品默认上架');
    expect(testProduct.category_name === '饮料', '应带出分类名称');

    const logs = await request('/api/inventory/logs?limit=5');
    expectStatus(logs, 200);
    const init = logs.data.logs.find((l) => l.product_id === testProduct.id && l.type === 'init');
    expect(init && init.change_qty === 10 && init.after_qty === 10, '应写入一条数量为 10 的 init 流水');
  });

  await test('POST /api/products 校验重复条码、必填项与分类', async () => {
    const dup = await request('/api/products', {
      method: 'POST',
      body: { name: '重复条码商品', barcode: '6921168509256', category_id: 1, price: 1, cost: 0.5 },
    });
    expectStatus(dup, 409, '重复条码');
    expect(dup.data.error.includes('条码'), '错误信息应说明条码冲突');

    const noName = await request('/api/products', { method: 'POST', body: { name: '  ', category_id: 1, price: 1, cost: 1 } });
    expectStatus(noName, 400, '空名称');

    const badBarcode = await request('/api/products', {
      method: 'POST', body: { name: '坏条码', barcode: 'abc', category_id: 1, price: 1, cost: 1 },
    });
    expectStatus(badBarcode, 400, '非法条码');

    const badCat = await request('/api/products', {
      method: 'POST', body: { name: '坏分类', category_id: 999, price: 1, cost: 1 },
    });
    expectStatus(badCat, 400, '不存在的分类');

    const badPrice = await request('/api/products', {
      method: 'POST', body: { name: '坏价格', category_id: 1, price: -1, cost: 1 },
    });
    expectStatus(badPrice, 400, '负价格');
  });

  await test('PUT /api/products/:id 修改资料不改动库存', async () => {
    const res = await request(`/api/products/${testProduct.id}`, {
      method: 'PUT',
      body: {
        name: '测试苏打水', barcode: testProduct.barcode, category_id: 1, spec: '330ml', unit: '罐',
        price: 3.5, cost: 1.6, low_stock: 5, emoji: '🥤', color: '#E3F2FD', stock: 999,
      },
    });
    expectStatus(res, 200);
    expect(res.data.product.price_cents === 350 && res.data.product.cost_cents === 160, '售价/成本应已更新');
    expect(res.data.product.stock === 10, '编辑资料不应改变库存');
    expect(res.data.product.low_stock === 5, '预警线应更新为 5');

    const notFound = await request('/api/products/99999', {
      method: 'PUT', body: { name: '不存在', barcode: '6900000000001', category_id: 1, price: 1, cost: 1 },
    });
    expectStatus(notFound, 404, '不存在的商品');
  });

  await test('PATCH /api/products/:id 下架后不可销售，可重新上架', async () => {
    const off = await request(`/api/products/${testProduct.id}`, { method: 'PATCH', body: { is_active: false } });
    expectStatus(off, 200);
    expect(off.data.product.is_active === false, '应已下架');

    const blocked = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: testProduct.id, qty: 1 }], payment_method: 'wechat' },
    });
    expectStatus(blocked, 400, '下架商品下单');
    expect(blocked.data.error.includes('下架'), '错误信息应提示商品已下架');

    const on = await request(`/api/products/${testProduct.id}`, { method: 'PATCH', body: { is_active: true } });
    expectStatus(on, 200);
    expect(on.data.product.is_active === true, '应已重新上架');
  });

  // -------------------------------------------------------------------------
  group('五、会员管理');

  let testMember = null;
  const MEMBER_PHONE = '13512345678';

  await test('GET /api/members 返回 7 个种子会员', async () => {
    const res = await request('/api/members');
    expectStatus(res, 200);
    expect(res.data.members.length === 7, `应有 7 个会员，实际 ${res.data.members.length}`);
  });

  await test('POST /api/members 新增会员、校验手机号与重复注册', async () => {
    const res = await request('/api/members', {
      method: 'POST',
      body: { name: '测试会员', phone: MEMBER_PHONE, level: '银卡会员', note: '自动化测试' },
    });
    expectStatus(res, 201);
    testMember = res.data.member;
    expect(testMember.discount_rate === 0.95, '银卡会员折扣应为 0.95');
    expect(testMember.points === 0, '新会员积分应为 0');

    const dup = await request('/api/members', { method: 'POST', body: { name: '重复', phone: MEMBER_PHONE, level: '普通会员' } });
    expectStatus(dup, 409, '重复手机号');
    expect(dup.data.error.includes('手机号'), '错误信息应说明手机号已注册');

    const badPhone = await request('/api/members', { method: 'POST', body: { name: '坏手机号', phone: '12345', level: '普通会员' } });
    expectStatus(badPhone, 400, '非法手机号');

    const badLevel = await request('/api/members', { method: 'POST', body: { name: '坏等级', phone: '13512345679', level: '钻石会员' } });
    expectStatus(badLevel, 400, '非法等级');
  });

  await test('PUT /api/members/:id 升级为金卡并可按手机号搜索', async () => {
    const res = await request(`/api/members/${testMember.id}`, {
      method: 'PUT',
      body: { name: '测试会员', phone: MEMBER_PHONE, level: '金卡会员', note: '已升级' },
    });
    expectStatus(res, 200);
    expect(res.data.member.discount_rate === 0.92 && res.data.member.level === '金卡会员', '应升级为金卡 0.92 折扣');

    const search = await request(`/api/members?q=${MEMBER_PHONE}`);
    expectStatus(search, 200);
    expect(search.data.members.length === 1 && search.data.members[0].id === testMember.id, '按手机号应能搜到该会员');
    testMember = res.data.member;
  });

  // -------------------------------------------------------------------------
  group('六、收银下单（会员折扣 · 积分 · 库存 · 流水）');

  let orderA = null;
  const PRODUCT1_ID = 1;

  await test('POST /api/orders 金卡会员 + 现金找零，金额/库存/积分/流水全部正确', async () => {
    const res = await request('/api/orders', {
      method: 'POST',
      body: {
        items: [{ product_id: testProduct.id, qty: 2 }, { product_id: PRODUCT1_ID, qty: 1 }],
        member_id: testMember.id,
        payment_method: 'cash',
        received: 20,
        note: '冒烟测试',
      },
    });
    expectStatus(res, 201);
    orderA = res.data.order;
    expect(/^XS\d{8}-\d{4}$/.test(orderA.order_no), `订单号格式应为 XSyyyymmdd-0001，实际 ${orderA.order_no}`);
    expect(orderA.subtotal_cents === 900, `小计应为 900 分，实际 ${orderA.subtotal_cents}`);
    expect(orderA.discount_cents === 72, `金卡 92 折优惠应为 72 分，实际 ${orderA.discount_cents}`);
    expect(orderA.total_cents === 828, `应收应为 828 分，实际 ${orderA.total_cents}`);
    expect(orderA.cost_cents === 350 * 0 + 160 * 2 + 120 * 1, '成本合计应为 440 分');
    expect(orderA.received_cents === 2000 && orderA.change_cents === 1172, '实收 2000 / 找零 1172');
    expect(orderA.points_earned === 8, `积分应为 floor(828/100)=8，实际 ${orderA.points_earned}`);
    expect(orderA.status === 'completed' && orderA.member_name === '测试会员', '订单状态与会员名应正确');
    expect(orderA.cashier_name === '林小满', `订单应记录收银员姓名，实际 ${orderA.cashier_name}`);
    expect(orderA.items.length === 2, '订单应包含 2 行商品');
    const line = orderA.items.find((it) => it.product_id === testProduct.id);
    expect(line.qty === 2 && line.unit_price_cents === 350 && line.line_total_cents === 700, '商品行金额应为 350×2=700');

    const products = (await request('/api/products')).data.products;
    const cp = products.find((p) => p.id === testProduct.id);
    const p1 = products.find((p) => p.id === PRODUCT1_ID);
    expect(cp.stock === 8, `测试商品库存应扣减为 8，实际 ${cp.stock}`);
    expect(p1.stock === 45, `农夫山泉库存应扣减为 45，实际 ${p1.stock}`);

    const member = (await request(`/api/members?q=${MEMBER_PHONE}`)).data.members[0];
    expect(member.points === 8 && member.total_spent_cents === 828 && member.visits === 1, '会员积分/累计消费/到店次数应同步累加');

    const logs = (await request('/api/inventory/logs?limit=6')).data.logs;
    const saleLogs = logs.filter((l) => l.order_no === orderA.order_no && l.type === 'sale');
    expect(saleLogs.length === 2, '两行商品应各写一条 sale 流水');
    const cpLog = saleLogs.find((l) => l.product_id === testProduct.id);
    expect(cpLog.change_qty === -2 && cpLog.before_qty === 10 && cpLog.after_qty === 8, '销售流水应记录 10 → 8');
  });

  await test('库存不足时整单拒绝（409）且库存不变', async () => {
    const before = (await request('/api/orders?range=all')).data.orders.length;
    const res = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: testProduct.id, qty: 9 }], payment_method: 'wechat' },
    });
    expectStatus(res, 409, '库存不足');
    expect(res.data.error.includes('库存不足'), `错误信息应提示库存不足：${res.data.error}`);
    const after = (await request('/api/orders?range=all')).data.orders.length;
    expect(after === before, '失败的下单不应产生订单记录');
    const cp = (await request('/api/products')).data.products.find((p) => p.id === testProduct.id);
    expect(cp.stock === 8, '库存不应被扣减');
  });

  await test('现金实收不足（400）不产生订单', async () => {
    const before = (await request('/api/orders?range=all')).data.orders.length;
    const res = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'cash', received: 1 },
    });
    expectStatus(res, 400, '实收不足');
    expect(res.data.error.includes('实收金额不足'), `错误信息应提示实收不足：${res.data.error}`);
    const after = (await request('/api/orders?range=all')).data.orders.length;
    expect(after === before, '校验失败不应产生订单');
  });

  await test('非法参数校验：收款方式 / 空购物车 / 数量为 0 / 会员不存在', async () => {
    const badPay = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'bitcoin' },
    });
    expectStatus(badPay, 400, '非法收款方式');

    const empty = await request('/api/orders', { method: 'POST', body: { items: [], payment_method: 'wechat' } });
    expectStatus(empty, 400, '空购物车');

    const zeroQty = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 0 }], payment_method: 'wechat' },
    });
    expectStatus(zeroQty, 400, '数量为 0');

    const badMember = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'wechat', member_id: 99999 },
    });
    expectStatus(badMember, 400, '会员不存在');
  });

  let orderB = null;
  let orderC = null;

  await test('现金不填实收按应收全额收款；散客订单不打折、不积分', async () => {
    const cash = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'cash' },
    });
    expectStatus(cash, 201, '现金全额');
    orderB = cash.data.order;
    expect(orderB.total_cents === 200 && orderB.received_cents === 200 && orderB.change_cents === 0, '未填实收时应按应收收款、找零为 0');
    expect(orderB.discount_cents === 0 && orderB.points_earned === 0, '散客不应有折扣与积分');

    const guest = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'wechat' },
    });
    expectStatus(guest, 201, '散客微信');
    orderC = guest.data.order;
    expect(orderC.member_id === null && orderC.member_name === '', '散客订单不应绑定会员');
    expect(orderC.subtotal_cents === 200 && orderC.total_cents === 200, '散客订单应收 200 分');
    expect(orderC.received_cents === 200 && orderC.change_cents === 0, '非现金收款实收应等于应收');
    expect(orderC.payment_method === 'wechat', '收款方式应为微信');
  });

  await test('订单列表支持状态/时间/关键词筛选，且带出商品摘要', async () => {
    const today = await request('/api/orders?range=today');
    expectStatus(today, 200);
    expect(today.data.orders.some((o) => o.id === orderA.id), '今日订单应包含新下的订单');
    const row = today.data.orders.find((o) => o.id === orderA.id);
    expect(row.item_count === 3, `订单商品件数应为 3，实际 ${row.item_count}`);
    expect(Array.isArray(row.item_names) && row.item_names.length === 2, 'item_names 应为商品名称数组');

    const refunded = await request('/api/orders?status=refunded&range=all');
    expectStatus(refunded, 200);
    expect(refunded.data.orders.length >= 1, '应存在种子退款订单');
    expect(refunded.data.orders.every((o) => o.status === 'refunded'), '按已退款筛选应只返回退款订单');

    const search = await request(`/api/orders?range=all&q=${encodeURIComponent(orderA.order_no)}`);
    expectStatus(search, 200);
    expect(search.data.orders.length === 1 && search.data.orders[0].id === orderA.id, '按订单号应能精确搜到');
  });

  await test('GET /api/orders/:id 返回会员联系方式与明细', async () => {
    const res = await request(`/api/orders/${orderA.id}`);
    expectStatus(res, 200);
    expect(res.data.order.member_phone === MEMBER_PHONE && res.data.order.member_level === '金卡会员', '详情应联出会员手机号与等级');
    expect(res.data.order.items.length === 2, '详情应包含 2 行商品');

    const missing = await request('/api/orders/999999');
    expectStatus(missing, 404, '不存在的订单');
  });

  // -------------------------------------------------------------------------
  group('七、整单退款');

  await test('POST /api/orders/:id/refund 退回库存、扣回积分并写退款流水', async () => {
    const res = await request(`/api/orders/${orderA.id}/refund`, { method: 'POST' });
    expectStatus(res, 200);
    expect(res.data.order.status === 'refunded' && !!res.data.order.refunded_at, '订单应置为已退款并记录时间');

    const products = (await request('/api/products')).data.products;
    const cp = products.find((p) => p.id === testProduct.id);
    const p1 = products.find((p) => p.id === PRODUCT1_ID);
    expect(cp.stock === 10, `测试商品库存应回补为 10，实际 ${cp.stock}`);
    expect(p1.stock === 44, `农夫山泉库存应回补为 44，实际 ${p1.stock}`);

    const member = (await request(`/api/members?q=${MEMBER_PHONE}`)).data.members[0];
    expect(member.points === 0 && member.total_spent_cents === 0 && member.visits === 0, '会员积分/累计消费/到店次数应回退');

    const logs = (await request('/api/inventory/logs?limit=8')).data.logs;
    const refundLogs = logs.filter((l) => l.order_no === orderA.order_no && l.type === 'refund');
    expect(refundLogs.length === 2, '两行商品应各写一条 refund 流水');
    expect(refundLogs.some((l) => l.product_id === testProduct.id && l.change_qty === 2), '应有一条 +2 的退款回补流水');
  });

  await test('重复退款返回 409，不存在的订单返回 404', async () => {
    const again = await request(`/api/orders/${orderA.id}/refund`, { method: 'POST' });
    expectStatus(again, 409, '重复退款');
    expect(again.data.error.includes('已退款'), '错误信息应提示已退款');

    const missing = await request('/api/orders/999999/refund', { method: 'POST' });
    expectStatus(missing, 404, '不存在的订单退款');
  });

  await test('退款其余两笔后数据完全复原（库存 46 / 今日 10 单）', async () => {
    expectStatus(await request(`/api/orders/${orderB.id}/refund`, { method: 'POST' }), 200, '退款现金单');
    expectStatus(await request(`/api/orders/${orderC.id}/refund`, { method: 'POST' }), 200, '退款散客单');

    const p1 = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(p1.stock === 46, `农夫山泉库存应复原为 46，实际 ${p1.stock}`);

    const summary = (await request('/api/summary')).data;
    expect(summary.today.orders === 10, `退款后今日有效订单应回到 10，实际 ${summary.today.orders}`);
    expect(summary.today.revenue_cents === initialToday.revenue_cents, '退款后今日营收应与初始一致');
  });

  // -------------------------------------------------------------------------
  group('八、库存调整与流水');

  await test('入库 / 出库 / 盘点三种调整及流水记录', async () => {
    const inRes = await request('/api/inventory/adjust', {
      method: 'POST', body: { product_id: testProduct.id, type: 'in', quantity: 5, note: '补货' },
    });
    expectStatus(inRes, 200, '入库');
    expect(inRes.data.product.stock === 15, `入库后应为 15，实际 ${inRes.data.product.stock}`);
    expect(inRes.data.log.type === 'in' && inRes.data.log.change_qty === 5 && inRes.data.log.before_qty === 10 && inRes.data.log.after_qty === 15, '入库流水应为 10 → 15');

    const outRes = await request('/api/inventory/adjust', {
      method: 'POST', body: { product_id: testProduct.id, type: 'out', quantity: 3 },
    });
    expectStatus(outRes, 200, '出库');
    expect(outRes.data.product.stock === 12, `出库后应为 12，实际 ${outRes.data.product.stock}`);
    expect(outRes.data.log.change_qty === -3 && outRes.data.log.note === '手动出库', '出库流水与默认备注应正确');

    const adjustRes = await request('/api/inventory/adjust', {
      method: 'POST', body: { product_id: testProduct.id, type: 'adjust', quantity: 7, note: '月盘' },
    });
    expectStatus(adjustRes, 200, '盘点');
    expect(adjustRes.data.product.stock === 7, `盘点后应为 7，实际 ${adjustRes.data.product.stock}`);
    expect(adjustRes.data.log.type === 'adjust' && adjustRes.data.log.change_qty === -5, '盘点流水差额应为 -5');
  });

  await test('库存调整边界：超量出库 409、盘点同值 400、非法数量与类型 400', async () => {
    const over = await request('/api/inventory/adjust', {
      method: 'POST', body: { product_id: testProduct.id, type: 'out', quantity: 99 },
    });
    expectStatus(over, 409, '超量出库');
    expect(over.data.error.includes('库存不足'), '错误信息应提示库存不足');
    const after = (await request('/api/products')).data.products.find((p) => p.id === testProduct.id);
    expect(after.stock === 7, '超量出库失败后库存不应变化');

    const same = await request('/api/inventory/adjust', {
      method: 'POST', body: { product_id: testProduct.id, type: 'adjust', quantity: 7 },
    });
    expectStatus(same, 400, '盘点数量一致');
    expect(same.data.error.includes('一致'), '错误信息应提示无需调整');

    expectStatus(await request('/api/inventory/adjust', { method: 'POST', body: { product_id: testProduct.id, type: 'in', quantity: 0 } }), 400, '入库 0');
    expectStatus(await request('/api/inventory/adjust', { method: 'POST', body: { product_id: testProduct.id, type: 'out', quantity: -1 } }), 400, '出库负数');
    expectStatus(await request('/api/inventory/adjust', { method: 'POST', body: { product_id: testProduct.id, type: 'adjust', quantity: -2 } }), 400, '盘点负数');
    expectStatus(await request('/api/inventory/adjust', { method: 'POST', body: { product_id: testProduct.id, type: 'sell', quantity: 1 } }), 400, '非法类型');
    expectStatus(await request('/api/inventory/adjust', { method: 'POST', body: { product_id: 99999, type: 'in', quantity: 1 } }), 404, '不存在的商品');
  });

  // -------------------------------------------------------------------------
  group('九、挂单');

  let holdId = null;

  await test('POST /api/held-orders 生成挂单号并计算会员折扣', async () => {
    const res = await request('/api/held-orders', {
      method: 'POST',
      body: {
        items: [{ product_id: testProduct.id, qty: 2 }, { product_id: PRODUCT1_ID, qty: 1 }],
        member_id: testMember.id,
        note: '稍后回来取',
      },
    });
    expectStatus(res, 201);
    const hold = res.data.hold;
    holdId = hold.id;
    expect(/^GD\d{8}-\d{4}$/.test(hold.hold_no), `挂单号格式应为 GDyyyymmdd-0001，实际 ${hold.hold_no}`);
    expect(hold.item_count === 3 && hold.items.length === 2, '挂单件数与行数应正确');
    expect(hold.subtotal_cents === 900 && hold.discount_cents === 72 && hold.total_cents === 828, '挂单金额应按金卡折扣试算');
    expect(hold.member_name === '测试会员' && hold.note === '稍后回来取', '应带出会员名与备注');
    expect(hold.items[0].stock === 7, '挂单商品应带出实时库存供取回时校验');

    const p1 = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(p1.stock === 46, '挂单不应扣减库存');
  });

  await test('GET /api/held-orders 列出挂单，DELETE 取回后移除', async () => {
    const list = await request('/api/held-orders');
    expectStatus(list, 200);
    expect(list.data.holds.length === 2, `应有 2 笔挂单（1 笔种子 + 1 笔新增），实际 ${list.data.holds.length}`);
    expect(list.data.holds[0].id === holdId, '新挂单应排在最前');

    const del = await request(`/api/held-orders/${holdId}`, { method: 'DELETE' });
    expectStatus(del, 200);
    expect(del.data.ok === true && del.data.hold.id === holdId, '取回应返回被移除的挂单');

    const after = await request('/api/held-orders');
    expect(after.data.holds.length === 1 && after.data.holds[0].id !== holdId, '取回后挂单应从列表移除');

    expectStatus(await request(`/api/held-orders/${holdId}`, { method: 'DELETE' }), 404, '重复取回');

    const empty = await request('/api/held-orders', { method: 'POST', body: { items: [] } });
    expectStatus(empty, 400, '空挂单');
  });

  // -------------------------------------------------------------------------
  group('十、汇总联动与异常兜底');

  await test('挂单与销售数据回写 summary / dashboard', async () => {
    const summary = (await request('/api/summary')).data;
    expect(summary.held_count === 1, '取回后挂单数应回到 1');
    expect(summary.today.orders === 10, '今日有效订单仍为 10');

    const dash = (await request('/api/dashboard?range=7')).data;
    expect(dash.today.revenue_cents === initialToday.revenue_cents, '看板今日营收应与初始一致');
    expect(dash.range.payments.reduce((s, p) => s + p.amount_cents, 0) === dash.range.revenue_cents, '收款构成合计应等于区间营收');
    expect(dash.low_stock.every((p) => p.stock <= p.low_stock), '库存预警列表应全部满足 stock ≤ low_stock');
  });

  await test('非法 JSON 请求体返回 400 且服务保持可用', async () => {
    const res = await request('/api/orders', { method: 'POST', raw: '{"items": [bad json' });
    expectStatus(res, 400, '非法 JSON');
    expect(res.data && typeof res.data.error === 'string', '应返回 JSON 格式的错误信息');

    const big = await request('/api/products', { method: 'POST', body: { name: 'x'.repeat(2000), category_id: 1, price: 1, cost: 1 } });
    expect([201, 400].includes(big.status), `超长名称应被截断或拒绝，实际 ${big.status}`);

    const stillAlive = await request('/api/meta');
    expectStatus(stillAlive, 200, '异常后服务仍可用');
  });

  // -------------------------------------------------------------------------
  group('十一、扫码支付（被扫付款码 / 主扫收款码）');

  const WECHAT_CODE = '134567890123456789'; // 18 位，1 开头 → 微信支付
  const ALIPAY_CODE = '280123456789012345'; // 18 位，28 开头 → 支付宝

  await test('被扫：扫描顾客微信付款码，自动识别渠道并完成收款', async () => {
    const res = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_code: WECHAT_CODE },
    });
    expectStatus(res, 201, '微信付款码下单');
    const order = res.data.order;
    expect(order.payment_method === 'wechat', `渠道应为微信支付，实际 ${order.payment_method}`);
    expect(order.pay_mode === 'scan' && order.pay_channel === 'wechat', '应标记为扫码支付 + 微信渠道');
    expect(order.pay_tail === '6789', `应记录付款码尾号 6789，实际 ${order.pay_tail}`);
    expect(/^PAY\d{8}-\d{4}$/.test(order.pay_no), `应生成收款单号 PAYyyyymmdd-0001，实际 ${order.pay_no}`);
    expect(order.total_cents === 200 && order.received_cents === 200 && order.change_cents === 0, '扫码支付按应收全额收款、无找零');
    expect(order.points_earned === 0, '散客扫码不积分');

    const p1 = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(p1.stock === 45, `库存应扣减为 45，实际 ${p1.stock}`);

    const logs = (await request('/api/inventory/logs?limit=5')).data.logs;
    expect(logs.some((l) => l.order_no === order.order_no && l.type === 'sale' && l.change_qty === -1), '应写入销售出库流水');

    const pay = await request(`/api/payments/${order.pay_no}`);
    expectStatus(pay, 200, '查询收款单');
    expect(pay.data.payment.status === 'consumed' && pay.data.payment.mode === 'code', '被扫收款单应为 consumed / code');
    expect(pay.data.payment.order_no === order.order_no && pay.data.payment.channel === 'wechat' && pay.data.payment.auth_tail === '6789', '收款单应关联订单与渠道、尾号');

    const refund = await request(`/api/orders/${order.id}/refund`, { method: 'POST' });
    expectStatus(refund, 200, '退款');
    const back = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(back.stock === 46, `退款后库存应回到 46，实际 ${back.stock}`);
    const refundedPay = await request(`/api/payments/${order.pay_no}`);
    expect(refundedPay.data.payment.status === 'refunded', `退款后收款单应标记为已退回，实际 ${refundedPay.data.payment.status}`);
  });

  await test('被扫：28 开头付款码识别为支付宝', async () => {
    const res = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_code: ALIPAY_CODE },
    });
    expectStatus(res, 201, '支付宝付款码下单');
    const order = res.data.order;
    expect(order.payment_method === 'alipay' && order.pay_channel === 'alipay', `渠道应为支付宝，实际 ${order.payment_method}`);
    expect(order.pay_tail === '2345', '应记录付款码尾号 2345');
    expectStatus(await request(`/api/orders/${order.id}/refund`, { method: 'POST' }), 200, '退款');
    const p1 = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(p1.stock === 46, '库存应复原为 46');
  });

  await test('被扫：付款码格式错误或缺失返回 400，不产生订单', async () => {
    const before = (await request('/api/orders?range=all')).data.orders.length;
    const short = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_code: '12345' },
    });
    expectStatus(short, 400, '过短付款码');
    expect(short.data.error.includes('付款码'), '错误信息应提示付款码格式');

    const letters = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_code: 'ABCDEFGHIJKLMNOP' },
    });
    expectStatus(letters, 400, '含字母付款码');

    const missing = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan' },
    });
    expectStatus(missing, 400, '缺少付款码');
    expect(missing.data.error.includes('付款码') || missing.data.error.includes('收款码'), '错误信息应提示如何扫码');

    const after = (await request('/api/orders?range=all')).data.orders.length;
    expect(after === before, '校验失败不应产生订单');
  });

  await test('主扫：生成收款单 → 未支付不可下单 → 确认支付 → 核销下单', async () => {
    const created = await request('/api/payments', { method: 'POST', body: { amount_cents: 828 } });
    expectStatus(created, 201, '创建收款单');
    const pay = created.data.payment;
    expect(/^PAY\d{8}-\d{4}$/.test(pay.pay_no), `收款单号格式应为 PAYyyyymmdd-0001，实际 ${pay.pay_no}`);
    expect(pay.status === 'pending' && pay.mode === 'qr' && pay.amount_cents === 828, '新收款单应为待支付 828 分');
    expect(pay.expires_in > 0 && pay.expires_in <= 6, `有效期应不超过配置的 6 秒，实际 ${pay.expires_in}`);
    const payUrl = new URL(pay.pay_url);
    expect(payUrl.origin === base, `付款页地址应指向当前站点，实际 ${pay.pay_url}`);
    expect(payUrl.hash.startsWith(`#/pay/${pay.pay_no}?k=`), `付款页地址应为 /#/pay/单号?k=密钥，实际 ${pay.pay_url}`);
    const paySecret = new URLSearchParams(payUrl.hash.split('?')[1]).get('k') || '';
    expect(/^[a-f0-9]{16}$/.test(paySecret), `付款链接应携带 16 位密钥，实际 ${paySecret}`);
    expect(!('pay_secret' in pay), '接口不应单独暴露收款密钥字段');
    expect(pay.qr_text === pay.pay_url, '二维码内容应为付款页地址');

    const fetched = await request(`/api/payments/${pay.pay_no}`);
    expectStatus(fetched, 200, '查询收款单');
    expect(fetched.data.payment.status === 'pending', '查询应仍为待支付');

    const early = await request('/api/orders', {
      method: 'POST',
      body: {
        items: [{ product_id: testProduct.id, qty: 2 }, { product_id: PRODUCT1_ID, qty: 1 }],
        member_id: testMember.id, payment_method: 'scan', pay_no: pay.pay_no,
      },
    });
    expectStatus(early, 409, '未支付即下单');
    expect(early.data.error.includes('尚未收到'), '错误信息应提示等待顾客付款');
    const cpBefore = (await request('/api/products')).data.products.find((p) => p.id === testProduct.id);
    expect(cpBefore.stock === 7, '未支付时不应扣减库存');

    const confirmed = await request(`/api/payments/${pay.pay_no}/confirm`, { method: 'POST', body: { channel: 'wechat' } });
    expectStatus(confirmed, 200, '确认支付');
    expect(confirmed.data.payment.status === 'paid' && confirmed.data.payment.channel === 'wechat' && !!confirmed.data.payment.paid_at, '确认后应为已支付并记录渠道与时间');

    const again = await request(`/api/payments/${pay.pay_no}/confirm`, { method: 'POST', body: { channel: 'wechat' } });
    expectStatus(again, 200, '重复确认（幂等）');
    expect(again.data.payment.status === 'paid', '重复确认应保持已支付');

    // 金额不一致：订单应收 400 分，实付 828 分
    const mismatch = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 2 }], payment_method: 'scan', pay_no: pay.pay_no },
    });
    expectStatus(mismatch, 409, '金额不一致');
    expect(mismatch.data.error.includes('不一致'), '错误信息应提示金额不一致');
    const stillPaid = await request(`/api/payments/${pay.pay_no}`);
    expect(stillPaid.data.payment.status === 'paid', '金额不一致时收款单应保持已支付，便于重新正确下单');

    // 正确下单：金卡会员 900 - 72 = 828
    const ordered = await request('/api/orders', {
      method: 'POST',
      body: {
        items: [{ product_id: testProduct.id, qty: 2 }, { product_id: PRODUCT1_ID, qty: 1 }],
        member_id: testMember.id, payment_method: 'scan', pay_no: pay.pay_no,
      },
    });
    expectStatus(ordered, 201, '主扫已支付下单');
    const order = ordered.data.order;
    expect(order.total_cents === 828 && order.discount_cents === 72, '订单应收应与实付一致（828 分）');
    expect(order.payment_method === 'wechat' && order.pay_mode === 'scan' && order.pay_channel === 'wechat', '订单应记为扫码支付 · 微信');
    expect(order.pay_no === pay.pay_no && order.pay_tail === '', '订单应记录收款单号');
    expect(order.points_earned === 8, '会员应积分 8 分');

    const member = (await request(`/api/members?q=${MEMBER_PHONE}`)).data.members[0];
    expect(member.points === 8 && member.visits === 1 && member.total_spent_cents === 828, '会员积分与累计消费应累加');

    const consumed = await request(`/api/payments/${pay.pay_no}`);
    expect(consumed.data.payment.status === 'consumed' && consumed.data.payment.order_no === order.order_no, '收款单应核销并关联订单');

    const reuse = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_no: pay.pay_no },
    });
    expectStatus(reuse, 409, '重复核销');
    expect(reuse.data.error.includes('已使用'), '错误信息应提示收款已使用');

    // 收尾：退款并核对库存、会员与收款单状态复原
    expectStatus(await request(`/api/orders/${order.id}/refund`, { method: 'POST' }), 200, '退款');
    const products = (await request('/api/products')).data.products;
    expect(products.find((p) => p.id === testProduct.id).stock === 7, '测试商品库存应复原为 7');
    expect(products.find((p) => p.id === PRODUCT1_ID).stock === 46, '农夫山泉库存应复原为 46');
    const memberBack = (await request(`/api/members?q=${MEMBER_PHONE}`)).data.members[0];
    expect(memberBack.points === 0 && memberBack.visits === 0 && memberBack.total_spent_cents === 0, '退款后会员积分应回退');
    const refundedPay = await request(`/api/payments/${pay.pay_no}`);
    expect(refundedPay.data.payment.status === 'refunded', `订单退款后收款单应标记为已退回，实际 ${refundedPay.data.payment.status}`);
    const reuseRefunded = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 2 }], payment_method: 'scan', pay_no: pay.pay_no },
    });
    expectStatus(reuseRefunded, 409, '已退款收款单不可再次核销');
    expect(reuseRefunded.data.error.includes('已退款'), `错误信息应提示已退款，实际 ${reuseRefunded.data.error}`);
    const cancelRefunded = await request(`/api/payments/${pay.pay_no}/cancel`, { method: 'POST' });
    expectStatus(cancelRefunded, 409, '已退款收款单不可取消');
  });

  await test('顾客付款页：凭链接密钥可免登录查询与确认，无密钥或错误密钥被拒绝', async () => {
    const created = await request('/api/payments', { method: 'POST', body: { amount_cents: 200 } });
    expectStatus(created, 201, '创建收款单');
    const pay = created.data.payment;
    const secret = new URLSearchParams(new URL(pay.pay_url).hash.split('?')[1]).get('k');

    const noKey = await request(`/api/payments/${pay.pay_no}`, { noAuth: true });
    expectStatus(noKey, 401, '无密钥查询');
    const badKey = await request(`/api/payments/${pay.pay_no}?k=0000000000000000`, { noAuth: true });
    expectStatus(badKey, 401, '错误密钥查询');
    const noKeyConfirm = await request(`/api/payments/${pay.pay_no}/confirm`, { method: 'POST', body: { channel: 'wechat' }, noAuth: true });
    expectStatus(noKeyConfirm, 401, '无密钥确认支付');
    const noKeyCancel = await request(`/api/payments/${pay.pay_no}/cancel`, { method: 'POST', noAuth: true });
    expectStatus(noKeyCancel, 401, '未登录取消收款单');

    const view = await request(`/api/payments/${pay.pay_no}?k=${secret}`, { noAuth: true });
    expectStatus(view, 200, '凭密钥查询');
    expect(view.data.payment.status === 'pending' && view.data.payment.amount_cents === 200, '应返回待支付收款单');
    const paid = await request(`/api/payments/${pay.pay_no}/confirm`, { method: 'POST', body: { channel: 'wechat', k: secret }, noAuth: true });
    expectStatus(paid, 200, '凭密钥确认支付');
    expect(paid.data.payment.status === 'paid' && paid.data.payment.channel === 'wechat', '支付后应为已支付');

    const ordered = await request('/api/orders', {
      method: 'POST',
      body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_no: pay.pay_no },
    });
    expectStatus(ordered, 201, '收银台核销下单');
    expect(ordered.data.order.total_cents === 200 && ordered.data.order.pay_no === pay.pay_no, '订单应按实付金额核销');
    expectStatus(await request(`/api/orders/${ordered.data.order.id}/refund`, { method: 'POST' }), 200, '退款复原');
    const p1 = (await request('/api/products')).data.products.find((p) => p.id === PRODUCT1_ID);
    expect(p1.stock === 46, `退款后库存应复原为 46，实际 ${p1.stock}`);

    const afterPaid = await request(`/api/payments/${pay.pay_no}?k=${secret}`, { noAuth: true });
    expect(afterPaid.data.payment.status === 'refunded', `订单退款后收款单应标记为 refunded，实际 ${afterPaid.data.payment.status}`);

    const another = await request('/api/payments', { method: 'POST', body: { amount_cents: 300 } });
    expectStatus(await request(`/api/payments/${another.data.payment.pay_no}/cancel`, { method: 'POST' }), 200, '已登录取消收款单');
  });

  await test('主扫：取消收款单、重复取消与取消后支付/下单均被拒绝', async () => {
    const created = await request('/api/payments', { method: 'POST', body: { amount_cents: 500 } });
    const pay = created.data.payment;
    const cancelled = await request(`/api/payments/${pay.pay_no}/cancel`, { method: 'POST' });
    expectStatus(cancelled, 200, '取消收款单');
    expect(cancelled.data.payment.status === 'cancelled', '状态应为已取消');

    const cancelAgain = await request(`/api/payments/${pay.pay_no}/cancel`, { method: 'POST' });
    expectStatus(cancelAgain, 200, '重复取消（幂等）');

    const confirm = await request(`/api/payments/${pay.pay_no}/confirm`, { method: 'POST', body: { channel: 'wechat' } });
    expectStatus(confirm, 409, '取消后支付');
    expect(confirm.data.error.includes('取消'), '错误信息应提示已取消');

    const order = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_no: pay.pay_no },
    });
    expectStatus(order, 409, '取消后下单');
    expect(order.data.error.includes('取消'), '错误信息应提示收款码已取消');
  });

  await test('主扫：收款码超时自动过期，过期后不可支付或下单', async () => {
    const created = await request('/api/payments', { method: 'POST', body: { amount_cents: 300 } });
    expectStatus(created, 201, '创建收款单');
    const payNo = created.data.payment.pay_no;
    await sleep(6300); // 超过 XIAOMAN_PAY_TTL=6 秒

    const expired = await request(`/api/payments/${payNo}`);
    expectStatus(expired, 200, '查询过期收款单');
    expect(expired.data.payment.status === 'expired' && expired.data.payment.expires_in === 0, '超时后状态应为 expired 且剩余时间为 0');

    const confirm = await request(`/api/payments/${payNo}/confirm`, { method: 'POST', body: { channel: 'alipay' } });
    expectStatus(confirm, 409, '过期后支付');
    expect(confirm.data.error.includes('过期'), '错误信息应提示已过期');

    const order = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_no: payNo },
    });
    expectStatus(order, 409, '过期后下单');
    expect(order.data.error.includes('过期'), '错误信息应提示收款码已过期');
  });

  await test('扫码支付参数校验与不存在的收款单', async () => {
    expectStatus(await request('/api/payments', { method: 'POST', body: { amount_cents: 0 } }), 400, '金额为 0');
    expectStatus(await request('/api/payments', { method: 'POST', body: { amount_cents: -5 } }), 400, '金额为负');
    expectStatus(await request('/api/payments', { method: 'POST', body: { amount_cents: 'abc' } }), 400, '金额非法');
    expectStatus(await request('/api/payments', { method: 'POST', body: {} }), 400, '缺少金额');

    expectStatus(await request('/api/payments/PAY00000000-0001'), 404, '查询不存在收款单');
    expectStatus(await request('/api/payments/PAY00000000-0001/confirm', { method: 'POST', body: { channel: 'wechat' } }), 404, '确认不存在收款单');
    expectStatus(await request('/api/payments/PAY00000000-0001/cancel', { method: 'POST' }), 404, '取消不存在收款单');

    const unknown = await request('/api/orders', {
      method: 'POST', body: { items: [{ product_id: PRODUCT1_ID, qty: 1 }], payment_method: 'scan', pay_no: 'PAY00000000-0001' },
    });
    expectStatus(unknown, 404, '不存在的收款单下单');
    expect(unknown.data.error.includes('收款单'), '错误信息应提示收款单不存在');

    const created = await request('/api/payments', { method: 'POST', body: { amount_cents: 100 } });
    const badChannel = await request(`/api/payments/${created.data.payment.pay_no}/confirm`, { method: 'POST', body: { channel: 'paypal' } });
    expectStatus(badChannel, 400, '非法渠道');
    expectStatus(await request(`/api/payments/${created.data.payment.pay_no}/cancel`, { method: 'POST' }), 200, '清理测试收款单');
  });

  await test('扫码订单纳入今日统计，数据与初始一致', async () => {
    const summary = (await request('/api/summary')).data;
    expect(summary.today.orders === 10, `所有扫码订单已退款，今日有效订单应仍为 10，实际 ${summary.today.orders}`);
    expect(summary.today.revenue_cents === initialToday.revenue_cents, '今日营收应与初始一致');
    const dash = (await request('/api/dashboard?range=7')).data;
    expect(dash.range.payments.reduce((s, p) => s + p.amount_cents, 0) === dash.range.revenue_cents, '收款构成合计应等于区间营收');
  });

  // -------------------------------------------------------------------------
  group('十二、二维码编码器往返校验');

  await test('encodeQr 生成的二维码可被真实解码器还原（版本 1-6）', async () => {
    const qrSource = fs.readFileSync(path.join(ROOT, 'public', 'js', 'qrcode.js'), 'utf8');
    const { encodeQr, qrSvg } = await import(`data:text/javascript;base64,${Buffer.from(qrSource).toString('base64')}`);

    const samples = [
      { text: 'HELLO', version: 1 },
      { text: 'XMPAY|PAY20261231-0001|828', version: 2 },
      { text: 'XMPAY|PAY20261231-0001|82800', version: 3 },
      { text: 'http://127.0.0.1:3000/#/pay/PAY20261231-0012', version: 4 },
      { text: `http://192.168.100.200:3000/#/pay/PAY20261231-0012?from=${'x'.repeat(10)}`, version: 5 },
      { text: 'D'.repeat(100), version: 6 },
    ];

    let jsQR = null;
    try {
      jsQR = (await import('jsqr')).default;
    } catch (err) {
      jsQR = null;
    }

    const rasterize = (matrix, scale = 4, margin = 4) => {
      const n = matrix.length;
      const dim = (n + margin * 2) * scale;
      const data = new Uint8ClampedArray(dim * dim * 4).fill(255);
      for (let y = 0; y < n; y += 1) {
        for (let x = 0; x < n; x += 1) {
          if (!matrix[y][x]) continue;
          for (let dy = 0; dy < scale; dy += 1) {
            for (let dx = 0; dx < scale; dx += 1) {
              const px = ((y + margin) * scale + dy) * dim + ((x + margin) * scale + dx);
              data[px * 4] = 0;
              data[px * 4 + 1] = 0;
              data[px * 4 + 2] = 0;
            }
          }
        }
      }
      return { data, width: dim, height: dim };
    };

    for (const { text, version } of samples) {
      const qr = encodeQr(text);
      expect(qr.version === version, `「${text.slice(0, 24)}…」应使用版本 ${version}，实际 v${qr.version}`);
      expect(qr.size === version * 4 + 17, `版本 ${version} 的尺寸应为 ${version * 4 + 17}`);
      if (jsQR) {
        const img = rasterize(qr.modules);
        const decoded = jsQR(img.data, img.width, img.height);
        expect(decoded && decoded.data === text, `版本 ${version} 解码结果应与原文一致`);
      }
    }

    const svg = qrSvg('http://localhost:3000/#/pay/PAY20261231-0001', { size: 180, dark: '#123456' });
    expect(svg.startsWith('<svg') && svg.includes('<path d="M') && svg.includes('fill="#123456"'), 'qrSvg 应输出可渲染的 SVG 路径');
    expect(svg.includes('width="180"'), 'qrSvg 应尊重 size 参数');

    let tooLong = false;
    try { encodeQr('E'.repeat(107)); } catch (err) { tooLong = true; }
    expect(tooLong, '超出容量（>106 字节）应抛出明确错误');
  });

  group('十三、收银员归属与退款联动');

  await test('店员下单记录实际收银员，退款后库存复原', async () => {
    const login = await request('/api/auth/login', { method: 'POST', body: { username: 'clerk', password: 'clerk888' }, noAuth: true });
    expectStatus(login, 200, '店员登录');
    const saved = authToken;
    authToken = login.data.token;
    try {
      const res = await request('/api/orders', {
        method: 'POST',
        body: { items: [{ product_id: 1, qty: 1 }], payment_method: 'cash' },
      });
      expectStatus(res, 201, '店员现金下单');
      const order = res.data.order;
      expect(order.cashier_name === '周小满', `收银员应为当前登录店员「周小满」，实际 ${order.cashier_name}`);
      const detail = await request(`/api/orders/${order.id}`);
      expect(detail.data.order.cashier_name === '周小满', '订单详情应返回收银员姓名');
      expectStatus(await request(`/api/orders/${order.id}/refund`, { method: 'POST', body: {} }), 200, '退款复原');
      const p1 = (await request('/api/products')).data.products.find((p) => p.id === 1);
      expect(p1.stock === 46, `退款后农夫山泉库存应复原为 46，实际 ${p1.stock}`);
    } finally {
      authToken = saved;
    }
  });

} catch (err) {
  failed += 1;
  failures.push({ name: '测试环境启动/执行', message: err.stack || String(err) });
  console.error('\n\x1b[31m测试执行中断：\x1b[0m', err.message || err);
} finally {
  await stopServer(server);
  removeDbFiles();
}

// ---------------------------------------------------------------------------
// 结果汇总
// ---------------------------------------------------------------------------
console.log('\n' + '─'.repeat(52));
if (failed === 0) {
  console.log(`\x1b[32m  全部通过：${passed} 项检查\x1b[0m`);
} else {
  console.log(`\x1b[31m  通过 ${passed} 项，失败 ${failed} 项\x1b[0m`);
  for (const f of failures) {
    console.log(`  \x1b[31m✗\x1b[0m ${f.name}`);
    console.log(`      ${String(f.message).split('\n')[0]}`);
  }
}
console.log('─'.repeat(52) + '\n');
process.exit(failed === 0 ? 0 : 1);
