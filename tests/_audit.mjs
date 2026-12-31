/**
 * 全流程浏览器走查（临时审计脚本）
 * 启动独立临时数据库 + 随机端口，不影响演示数据。
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 3200 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaoman-audit-'));
const DB_FILE = path.join(TMP, 'audit.db');

const results = [];
function check(name, cond, extra = '') {
  const ok = Boolean(cond);
  results.push({ name, ok, extra });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  :: ' + extra : ''}`);
}
function note(...args) { console.log('   ', ...args); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let server;
async function startServer() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', XIAOMAN_DB: DB_FILE, XIAOMAN_PAY_TTL: '120' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (d) => { log += d; });
  server.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 80; i += 1) {
    try {
      const r = await fetch(`${BASE}/api/meta`);
      if (r.ok) return;
    } catch (e) { /* wait */ }
    await sleep(150);
  }
  throw new Error('临时服务启动失败: ' + log);
}

async function api(pathname, { method = 'GET', body, token } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(BASE + pathname, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  return { status: res.status, data };
}

async function loginApi(username, password) {
  const res = await api('/api/auth/login', { method: 'POST', body: { username, password } });
  return res.data?.token;
}

const errors = [];
function watch(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    // 登录失效、冲突、付款页无效密钥等负向用例故意触发的 4xx 会被浏览器打印为资源加载错误；
    // 仅忽略这类预期内的网络日志，脚本异常与 5xx 仍计入错误
    if (/Failed to load resource: the server responded with a status of (400|401|404|409)\b/.test(m.text())) return;
    errors.push(`[${label} console] ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`[${label} pageerror] ${e.message}`));
}
const shot = async (page, name) => { await page.screenshot({ path: path.join(TMP, name + '.png') }); };

function cacheBust() { return `_t=${Date.now()}`; }

/* ------------------------------------------------------------------ */
/* 登录与会话                                                          */
/* ------------------------------------------------------------------ */
async function groupLogin(browser) {
  console.log('\n=== 1. 登录、会话与账号 ===');
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  watch(page, 'login');

  await page.goto(`${BASE}/#/orders`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.loginpage', { timeout: 8000 });
  check('未登录访问内页跳转登录页', page.url().includes('#/login'));

  await page.fill('#login-username', 'xiaoman');
  await page.fill('#login-password', 'wrong-pass');
  await page.click('#login-submit');
  await page.waitForSelector('#login-error:not([hidden])');
  check('错误密码提示', (await page.locator('#login-error').innerText()).includes('账号或密码不正确'));
  check('错误密码后仍停留登录页', await page.locator('.loginpage').count() === 1);

  await page.fill('#login-username', '');
  await page.click('#login-submit');
  await page.waitForTimeout(120);
  check('空账号前端校验', (await page.locator('#login-error').innerText()).includes('请输入账号'));

  await page.click('[data-fill-user="xiaoman"]');
  await page.click('#login-eye');
  check('显示密码切换', await page.locator('#login-password').getAttribute('type') === 'text');
  await page.click('#login-eye');
  await page.click('#login-submit');
  await page.waitForSelector('.pos', { timeout: 10000 });
  await page.waitForTimeout(500);
  check('登录成功进入收银台', page.url().includes('#/pos'));
  check('侧栏显示店长', (await page.locator('.sidebar__profile').innerText()).includes('店长'));
  const goalText = await page.locator('#goal-hint').innerText();
  check('登录后立即刷新侧栏今日数据', !goalText.includes('正在读取') && goalText.includes('今日已接待'), goalText);
  await shot(page, 'pos');

  // 刷新保持会话
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 10000 });
  check('刷新页面保持登录', page.url().includes('#/pos'));

  // 退出登录
  await page.click('#account-btn');
  await page.waitForSelector('.account-modal');
  await page.click('#logout-btn');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="cancel"]');
  await page.waitForTimeout(250);
  check('取消退出仍保持登录', await page.locator('.account-modal').count() === 1);
  await page.click('#logout-btn');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForSelector('.loginpage', { timeout: 8000 });
  check('退出后回到登录页', page.url().includes('#/login'));
  check('退出后本地令牌清除', await page.evaluate(() => !localStorage.getItem('xiaoman_token_v1')));

  await page.goto(`${BASE}/#/dashboard`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.loginpage', { timeout: 8000 });
  check('退出后访问内页被拦截回登录页', page.url().includes('#/login'));

  // 店员登录
  await page.click('[data-fill-user="clerk"]');
  await page.click('#login-submit');
  await page.waitForSelector('.pos', { timeout: 10000 });
  await page.waitForTimeout(300);
  check('店员登录侧栏显示店员', (await page.locator('.sidebar__profile').innerText()).includes('店员'));

  // 登录失效（伪造令牌）
  await page.evaluate(() => localStorage.setItem('xiaoman_token_v1', 'f'.repeat(64)));
  await page.goto(`${BASE}/#/orders`);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.loginpage', { timeout: 8000 });
  check('令牌失效自动回登录页', page.url().includes('#/login'));

  // 以店长身份登录，供后续流程使用
  await page.click('[data-fill-user="xiaoman"]');
  await page.click('#login-submit');
  await page.waitForSelector('.pos', { timeout: 10000 });
  await page.waitForTimeout(400);

  return { ctx, page };
}

/* ------------------------------------------------------------------ */
/* 收银台基础：搜索、分类、购物车、会员、挂单、扫码枪                   */
/* ------------------------------------------------------------------ */
async function groupPosBasics(page, state) {
  console.log('\n=== 2. 收银台基础与扫码枪 ===');
  const total = await page.locator('#product-grid .product-card').count();
  check('在售商品卡片数量与种子一致', total === 31, `count=${total}`);
  check('分类 chips 数量 = 8', await page.locator('#category-row [data-cat]').count() === 8);

  await page.fill('#pos-search', '可乐');
  await page.waitForTimeout(150);
  const filtered = await page.locator('#product-grid .product-card').count();
  check('搜索关键词筛选生效', filtered > 0 && filtered < total, `filtered=${filtered}`);
  check('搜索清除按钮显形', await page.locator('#pos-search-clear').isVisible());
  await page.click('#pos-search-clear');
  check('清除搜索恢复全部', await page.locator('#product-grid .product-card').count() === total);

  await page.fill('#pos-search', '不存在的商品zzz');
  await page.waitForTimeout(150);
  check('无结果空状态展示', await page.locator('.catalog-empty').isVisible());
  await page.click('#pos-clear-filters');
  check('清除筛选按钮恢复列表', await page.locator('#product-grid .product-card').count() === total);

  // 分类筛选
  const firstCat = page.locator('#category-row [data-cat]').nth(1);
  const catLabel = await firstCat.innerText();
  await firstCat.click();
  await page.waitForTimeout(120);
  const catCount = await page.locator('#product-grid .product-card').count();
  check('分类筛选生效', catCount > 0 && catCount < total, `${catLabel.replace(/\s+/g, ' ')} => ${catCount}`);
  await page.click('#category-row [data-cat="all"]');

  // 卡片加购 / 步进 / 移除
  const card = page.locator('#product-grid .product-card:not([disabled])').first();
  const pname = (await card.locator('.product-name').innerText()).trim();
  await card.click();
  await page.waitForTimeout(120);
  check('点击商品卡片加购', await page.locator('#cart-items .cart-item').count() === 1, pname);
  await page.click('#cart-items [data-cart-act="inc"]');
  await page.waitForTimeout(100);
  check('购物车步进 +1', (await page.locator('#cart-items .cart-item .stepper span').innerText()) === '2');
  await page.click('#cart-items [data-cart-act="dec"]');
  await page.waitForTimeout(100);
  check('购物车步进 -1', (await page.locator('#cart-items .cart-item .stepper span').innerText()) === '1');
  await page.click('#cart-items [data-cart-act="remove"]');
  await page.waitForTimeout(100);
  check('移除商品后购物车为空', await page.locator('.cart-empty').isVisible());

  // 持久化
  await page.locator('#product-grid .product-card:not([disabled])').first().click();
  await page.waitForTimeout(150);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 10000 });
  await page.waitForTimeout(300);
  check('刷新后购物车持久化', await page.locator('#cart-items .cart-item').count() === 1);
  // 清空
  await page.click('#clear-cart');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(200);
  check('清空当前订单', await page.locator('.cart-empty').isVisible());

  // 键盘口扫码枪
  const productsRes = await api('/api/products?active=1', { token: state.token });
  const prods = productsRes.data.products;
  const inStock = prods.filter((p) => p.stock >= 3 && p.is_active);
  const p1 = inStock[0];
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.type(p1.barcode, { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(450);
  const flashText = await page.locator('#scan-flash').innerText();
  check('扫码枪快速输入自动加购', flashText.includes(p1.name) && await page.locator('#cart-items .cart-item').count() === 1, flashText.replace(/\n/g, ' | '));

  // 重复扫描累加
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.type(p1.barcode, { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check('重复扫码自动累加数量', (await page.locator('#cart-items .cart-item .stepper span').innerText()) === '2');

  // 人手慢速输入不触发
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.type('6900000000009', { delay: 70 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(250);
  check('慢速人手输入不误判为扫码', !(await page.locator('#scan-flash').innerText()).includes('未找到'));

  // 未建档条码
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.type('6900000000009', { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  const errFlash = await page.locator('#scan-flash').innerText();
  check('未建档条码提示错误', errFlash.includes('未找到该条码'), errFlash.replace(/\n/g, ' | '));
  check('未建档条码提供新增入口', await page.locator('#scan-flash-action').isVisible());

  // 售罄条码（种子中应有 stock=0 商品）
  const soldOut = prods.find((p) => p.stock === 0);
  if (soldOut) {
    await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
    await page.keyboard.type(soldOut.barcode, { delay: 8 });
    await page.keyboard.press('Enter');
    await page.waitForTimeout(400);
    check('售罄商品扫码给出提示', (await page.locator('#scan-flash').innerText()).includes('已售罄'));
  } else {
    note('（种子无在售且库存为 0 的商品，跳过售罄扫码）');
  }

  // 模拟扫码器
  await page.click('#scan-status-btn');
  await page.waitForSelector('.scan-sim-modal');
  await page.fill('#sim-code', 'abc');
  await page.click('#sim-emit');
  await page.waitForTimeout(120);
  check('模拟扫码器校验非法条码', (await page.locator('#sim-error').innerText()).includes('6-24 位数字'));
  const chip = page.locator('.sim-code-chip[data-sim-code]').first();
  const chipCode = await chip.getAttribute('data-sim-code');
  await chip.click();
  await page.waitForTimeout(700);
  check('模拟扫码器发射成功并记录历史', (await page.locator('#sim-history').innerText()).includes(chipCode));
  await page.locator('.scan-sim-modal .modal__close').click();
  await page.waitForTimeout(300);
  await page.click('#clear-cart');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(200);

  // 未建档条码 -> 新增商品预填
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.type('6900000000009', { delay: 8 });
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await page.click('#scan-flash-action');
  await page.waitForSelector('.product-form-modal', { timeout: 6000 });
  check('未建档条码跳转新增商品并预填条码', await page.locator('#pf-barcode').inputValue() === '6900000000009');
  await page.locator('.product-form-modal .modal__close').click();
  await page.waitForTimeout(300);
  check('新增弹窗关闭后路由回到商品页', page.url().includes('#/products') && !page.url().includes('?add'));
  await page.click('.nav__item[data-route="pos"]');
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(400);
}

/* ------------------------------------------------------------------ */
/* 会员、挂单                                                          */
/* ------------------------------------------------------------------ */
async function groupMemberHold(page, state) {
  console.log('\n=== 3. 会员选择与挂单 ===');
  // 选会员
  await page.click('#member-bar');
  await page.waitForSelector('.member-modal');
  const rows = await page.locator('#member-pick-list .pick-member').count();
  check('会员选择列表 = 散客 + 7 位会员', rows === 8, `rows=${rows}`);
  await page.fill('#member-search', '陈阿姨');
  await page.waitForTimeout(120);
  check('会员弹窗搜索生效', await page.locator('#member-pick-list .pick-member').count() === 2);
  await page.locator('#member-pick-list .pick-member', { hasText: '陈阿姨' }).click();
  await page.waitForTimeout(300);
  check('选择会员后会员条展示', (await page.locator('#member-bar').innerText()).includes('陈阿姨'));

  // 加购两件商品
  const addByName = async (name, times = 1) => {
    for (let i = 0; i < times; i += 1) {
      await page.locator('#product-grid .product-card', { hasText: name }).first().click();
      await page.waitForTimeout(90);
    }
  };
  const prodAll = state.products;
  const water = prodAll.find((p) => p.name.includes('农夫山泉'));
  const noodle = prodAll.find((p) => p.name.includes('红烧牛肉面'));
  if (water && water.stock >= 2) await addByName(water.name.split(' ')[0], 2);
  if (noodle && noodle.stock >= 1) await addByName(noodle.name.split(' ')[0], 1);
  await page.waitForTimeout(200);
  const summaryText = await page.locator('#cart-summary').innerText();
  check('会员折扣行展示', summaryText.includes('会员优惠') && summaryText.includes('9.2'));
  state.cart = await page.evaluate(() => JSON.parse(localStorage.getItem('xiaoman_cart_v1')));
  // 预期金额
  const subtotal = state.cart.items.reduce((s, it) => s + prodAll.find((p) => p.id === it.product_id).price_cents * it.qty, 0);
  const discount = Math.round(subtotal * (1 - 0.92));
  state.expectedCashTotal = subtotal - discount;
  note('购物车', JSON.stringify(state.cart.items), '小计', subtotal, '优惠', discount, '应收', state.expectedCashTotal);
  const shownTotal = (await page.locator('#sum-total-value').innerText()).replace(/[^\d.]/g, '');
  check('会员折扣后合计正确', Math.round(Number(shownTotal) * 100) === state.expectedCashTotal, `shown=${shownTotal}`);

  // 挂单：先把现有种子挂单取回测试
  await page.click('#hold-order-btn');
  await page.waitForTimeout(700);
  check('挂单后购物车清空', await page.locator('.cart-empty').isVisible());
  const holdBadge = await page.locator('#hold-count').innerText();
  check('挂单数量角标 = 2', holdBadge.trim() === '2', `badge=${holdBadge}`);
  state.holdNo = (await page.locator('.toast').last().innerText().catch(() => '')) || '';

  // 再挂一单用于删除
  await page.locator('#product-grid .product-card:not([disabled])').first().click();
  await page.waitForTimeout(120);
  await page.click('#hold-order-btn');
  await page.waitForTimeout(650);
  check('第二笔挂单后角标 = 3', (await page.locator('#hold-count').innerText()).trim() === '3');

  await page.click('#hold-list-btn');
  await page.waitForSelector('.held-modal');
  await page.waitForTimeout(250);
  check('挂单列表展示 3 笔', await page.locator('.held-modal .hold-card').count() === 3);

  // 删除最新一笔（第一张卡片）
  const firstHold = page.locator('.held-modal .hold-card').first();
  const firstHoldNo = await firstHold.locator('.hold-card__id b').innerText();
  await firstHold.locator('[data-hold-del]').click();
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(450);
  check('删除挂单生效', await page.locator('.held-modal .hold-card').count() === 2 && !(await page.locator('.held-modal .hold-list').innerText()).includes(firstHoldNo));

  // 取回刚挂的带会员挂单
  const targetCard = page.locator('.held-modal .hold-card', { hasText: '陈阿姨' }).first();
  const targetHoldNo = await targetCard.locator('.hold-card__id b').innerText();
  await targetCard.locator('[data-hold-get]').click();
  await page.waitForTimeout(500);
  check('取回挂单成功', await page.locator('.cart-item').count() >= 1 && (await page.locator('#member-bar').innerText()).includes('陈阿姨'));
  check('取回后挂单角标 = 1', (await page.locator('#hold-count').innerText()).trim() === '1');
  const restoredTotal = (await page.locator('#sum-total-value').innerText()).replace(/[^\d.]/g, '');
  check('取回挂单金额与原单一致', Math.round(Number(restoredTotal) * 100) === state.expectedCashTotal, `${restoredTotal}`);
  note('取回挂单号', targetHoldNo);

  // 取回时替换当前购物车（先保持购物车有商品，再取回种子挂单）
  await page.click('#hold-list-btn');
  await page.waitForSelector('.held-modal');
  const seedCard = page.locator('.held-modal .hold-card').first();
  await seedCard.locator('[data-hold-get]').click();
  await page.waitForSelector('.confirm-modal');
  check('购物车非空时取回触发替换确认', (await page.locator('.confirm-modal').innerText()).includes('替换'));
  await page.click('.confirm-modal [data-act="cancel"]');
  await page.waitForTimeout(250);
  await page.locator('.held-modal .modal__close').click();
  await page.waitForTimeout(300);
}

/* ------------------------------------------------------------------ */
/* 现金结算 + 小票 + 订单详情/退款                                      */
/* ------------------------------------------------------------------ */
async function groupCashOrder(browser, page, state) {
  console.log('\n=== 4. 现金结算、小票与订单退款 ===');
  const before = await api('/api/summary', { token: state.token });
  const beforeOrders = before.data.today.orders;
  const totalCents = state.expectedCashTotal;

  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(350);
  check('结算弹窗默认扫码支付', await page.locator('.pay-option[data-pay="scan"].is-active').count() === 1);
  check('结算弹窗默认聚焦付款码输入框', await page.evaluate(() => document.activeElement && document.activeElement.id === 'scan-pay-input'));
  const heroAmount = (await page.locator('.checkout__amount').innerText()).replace(/[^\d.]/g, '');
  check('结算弹窗应收金额正确', Math.round(Number(heroAmount) * 100) === totalCents, heroAmount);

  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(200);
  check('切换现金支付显示实收输入', await page.locator('#cash-received').count() === 1);
  const prefill = await page.locator('#cash-received').inputValue();
  check('现金实收默认预填应收', Math.round(Number(prefill) * 100) === totalCents, prefill);

  await page.fill('#cash-received', '1');
  await page.waitForTimeout(150);
  check('实收不足时确认按钮禁用', await page.locator('#confirm-pay').isDisabled());
  check('实收不足显示差额', (await page.locator('#change-value').innerText()).includes('还差'));

  await page.fill('#cash-received', '');
  await page.waitForTimeout(100);
  check('清空实收时禁用确认', await page.locator('#confirm-pay').isDisabled() && (await page.locator('#change-value').innerText()).includes('请输入'));

  // 快捷金额：刚好
  await page.locator('.quick-cash__chip', { hasText: '刚好' }).click();
  await page.waitForTimeout(120);
  check('刚好快捷金额找零为 0', (await page.locator('#change-value').innerText()).trim() === '¥0.00');
  check('实收足额后确认按钮可用', !(await page.locator('#confirm-pay').isDisabled()));

  // 输入更大金额，验证找零
  const over = (totalCents + 1000) / 100;
  await page.fill('#cash-received', over.toFixed(2));
  await page.waitForTimeout(120);
  check('找零计算正确', (await page.locator('#change-value').innerText()).trim() === '¥10.00', await page.locator('#change-value').innerText());
  // 再次用刚好金额结算
  await page.locator('.quick-cash__chip', { hasText: '刚好' }).click();
  await page.waitForTimeout(100);
  await page.click('#confirm-pay');
  await page.waitForSelector('.success-modal', { timeout: 9000 });
  await page.waitForTimeout(300);
  const successText = await page.locator('.success-modal').innerText();
  check('现金收款成功弹窗', successText.includes('收款成功') && successText.includes('现金') && successText.includes('实收') && successText.includes('找零'));
  const orderNoMatch = successText.match(/XS\d{8}-\d{4}/);
  check('成功弹窗展示订单号', Boolean(orderNoMatch), orderNoMatch ? orderNoMatch[0] : '');
  state.lastOrderNo = orderNoMatch ? orderNoMatch[0] : '';
  state.lastOrderTotal = totalCents;
  await shot(page, 'success-cash');

  // 打印小票
  await page.click('#print-receipt-btn');
  await page.waitForTimeout(500);
  const receipt = await page.evaluate(() => {
    const iframe = document.querySelector('iframe[aria-hidden="true"]');
    return iframe && iframe.contentDocument ? iframe.contentDocument.body.innerText : '';
  });
  check('小票内容包含订单号、商品与金额', receipt.includes(state.lastOrderNo) && receipt.includes('¥') && receipt.includes('应收合计'), receipt.slice(0, 60).replace(/\n/g, ' / '));
  await page.click('#next-order-btn');
  await page.waitForTimeout(400);
  check('继续收银后购物车已清空', await page.locator('.cart-empty').isVisible());
  check('继续收银后弹窗关闭', await page.locator('.success-modal').count() === 0);

  const after = await api('/api/summary', { token: state.token });
  check('今日订单数 +1', after.data.today.orders === beforeOrders + 1, `${beforeOrders} -> ${after.data.today.orders}`);
  check('今日营收增加本单金额', after.data.today.revenue_cents === before.data.today.revenue_cents + totalCents);

  // 订单列表与详情
  await page.click('.nav__item[data-route="orders"]');
  await page.waitForSelector('#orders-tbody .order-row', { timeout: 8000 });
  await page.waitForTimeout(350);
  const firstRow = page.locator('#orders-tbody .order-row').first();
  check('新订单排在列表首位', (await firstRow.innerText()).includes(state.lastOrderNo));
  await firstRow.locator('[data-order-id]').click();
  await page.waitForSelector('.order-detail-modal');
  await page.waitForTimeout(250);
  const detailText = await page.locator('.order-detail-modal').innerText();
  check('订单详情展示现金实收与找零', detailText.includes('现金') && detailText.includes('实收') && detailText.includes('找零'));
  check('订单详情展示会员与积分', detailText.includes('陈阿姨') && detailText.includes('本单积分'));

  // 详情内打印
  await page.click('#detail-print');
  await page.waitForTimeout(400);
  const receipt2 = await page.evaluate(() => {
    const iframe = document.querySelector('iframe[aria-hidden="true"]');
    return iframe && iframe.contentDocument ? iframe.contentDocument.body.innerText : '';
  });
  check('订单详情小票打印', receipt2.includes(state.lastOrderNo));

  // 退款：取消一次，再确认
  await page.click('#detail-refund');
  await page.waitForSelector('.confirm-modal');
  await page.waitForTimeout(150);
  const confirmText = await page.locator('.confirm-modal').innerText();
  check('退款确认弹窗展示退款金额与库存回补', confirmText.includes('退款金额') && confirmText.includes('库存回补') && confirmText.includes('积分扣回'));
  await page.click('.confirm-modal [data-act="cancel"]');
  await page.waitForTimeout(250);
  check('取消退款后订单详情仍在', await page.locator('.order-detail-modal').count() === 1);
  await page.click('#detail-refund');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(900);
  check('退款成功后详情弹窗关闭', await page.locator('.order-detail-modal').count() === 0);
  const firstRowAfter = await page.locator('#orders-tbody .order-row').first().innerText();
  check('订单列表首行显示已退款', firstRowAfter.includes('已退款'), firstRowAfter.replace(/\s+/g, ' ').slice(0, 80));
  const ordersCheck = await api('/api/orders?range=today', { token: state.token });
  const ord = ordersCheck.data.orders.find((o) => o.order_no === state.lastOrderNo);
  check('后端订单状态为已退款', ord && ord.status === 'refunded');
  const summaryAfterRefund = await api('/api/summary', { token: state.token });
  check('退款后今日营收恢复', summaryAfterRefund.data.today.revenue_cents === before.data.today.revenue_cents, `${before.data.today.revenue_cents} vs ${summaryAfterRefund.data.today.revenue_cents}`);

  // 已退款订单详情不再提供退款按钮
  await page.locator('#orders-tbody .order-row').first().locator('[data-order-id]').click();
  await page.waitForSelector('.order-detail-modal');
  await page.waitForTimeout(200);
  check('已退款详情无退款按钮', await page.locator('#detail-refund').count() === 0 && (await page.locator('.order-detail-modal').innerText()).includes('订单已退款'));
  await page.locator('.order-detail-modal .modal__close').click();
  await page.waitForTimeout(200);

  // 订单筛选与搜索
  await page.waitForTimeout(300);
  const rowCount7 = await page.locator('#orders-tbody .order-row').count();
  await page.click('#order-status-tabs [data-status="refunded"]');
  await page.waitForTimeout(450);
  const refundedRows = await page.locator('#orders-tbody .order-row').count();
  check('订单状态筛选（已退款）', refundedRows >= 2 && refundedRows < rowCount7, `${refundedRows} / ${rowCount7}`);
  await page.click('#order-status-tabs [data-status="all"]');
  await page.click('#order-range-tabs [data-range="today"]');
  await page.waitForTimeout(450);
  const todayRows = await page.locator('#orders-tbody .order-row').count();
  check('订单时间筛选（今日含已退款）', todayRows === 11, `today rows=${todayRows}`);
  await page.fill('#orders-search', state.lastOrderNo);
  await page.waitForTimeout(650);
  check('订单搜索订单号', await page.locator('#orders-tbody .order-row').count() === 1);
  await page.fill('#orders-search', '不存在的订单关键词');
  await page.waitForTimeout(650);
  check('订单搜索无结果空状态', (await page.locator('#orders-tbody').innerText()).includes('没有找到符合条件的订单'));
  await page.fill('#orders-search', '');
  await page.click('#order-range-tabs [data-range="7d"]');
  await page.waitForTimeout(450);
}

/* ------------------------------------------------------------------ */
/* 公共小工具                                                          */
/* ------------------------------------------------------------------ */
const toPos = async (page) => {
  if (!page.url().includes('#/pos')) await page.click('.nav__item[data-route="pos"]');
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(350);
};
const fetchProducts = async (token) => (await api('/api/products?active=1', { token })).data.products;
const addByCard = async (page, id, times = 1) => {
  for (let i = 0; i < times; i += 1) {
    await page.locator(`#product-grid .product-card[data-product-id="${id}"]`).click();
    await page.waitForTimeout(110);
  }
};
const readTotalCents = async (page) => Math.round(Number((await page.locator('#sum-total-value').innerText()).replace(/[^\d.]/g, '')) * 100);
const closeModalByClass = async (page, cls) => {
  const btn = page.locator(`.${cls} .modal__close`).first();
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(280); }
};
const latestToast = async (page) => {
  await page.waitForTimeout(250);
  const texts = await page.locator('.toast').allInnerTexts();
  return texts.join(' | ');
};
async function installMockCamera(page, payload) {
  return page.evaluate(async (text) => {
    if (!navigator.mediaDevices) return 'no-mediaDevices';
    const src = await (await fetch('/js/qrcode.js')).text();
    const mod = await import('data:text/javascript;base64,' + btoa(unescape(encodeURIComponent(src))));
    const qr = mod.encodeQr(text);
    const c = document.createElement('canvas');
    c.width = 800; c.height = 600;
    const g = c.getContext('2d');
    g.fillStyle = '#d8d4cc'; g.fillRect(0, 0, 800, 600);
    const n = qr.size;
    const scale = Math.max(2, Math.floor(430 / (n + 8)));
    const dim = n * scale + 8 * scale;
    const x0 = Math.round((800 - dim) / 2);
    const y0 = Math.round((600 - dim) / 2);
    g.fillStyle = '#ffffff'; g.fillRect(x0, y0, dim, dim);
    g.fillStyle = '#000000';
    const ox = x0 + 4 * scale; const oy = y0 + 4 * scale;
    for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) if (qr.modules[y][x]) g.fillRect(ox + x * scale, oy + y * scale, scale, scale);
    let frameTick = 0;
    setInterval(() => {
      frameTick = (frameTick + 1) % 2;
      g.fillStyle = frameTick ? '#d8d4cc' : '#d9d5cd';
      g.fillRect(0, 0, 2, 2);
    }, 80);
    const mk = () => { const s = c.captureStream(15); window.__lastStream = s; return s; };
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => mk() });
    return 'ok';
  }, payload);
}

/* ------------------------------------------------------------------ */
/* 扫码支付：被扫 / 主扫 / 付款页                                       */
/* ------------------------------------------------------------------ */
async function groupScanPay(browser, page, state) {
  console.log('\n=== 5. 扫码支付（被扫付款码 / 主扫收款码 / 顾客付款页） ===');
  await toPos(page);
  const prods = await fetchProducts(state.token);
  const p = prods.find((x) => x.stock >= 2);
  state.products = prods;

  // --- 被扫：模拟微信付款码 ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(300);
  const headText = await page.locator('.scan-pay').innerText();
  check('扫码支付默认页签为扫顾客付款码', headText.includes('扫顾客付款码') && headText.includes('出示收款码'));
  // 非法付款码
  await page.fill('#scan-pay-input', '12345');
  await page.locator('#scan-pay-input').press('Enter');
  await page.waitForTimeout(350);
  check('付款码位数不足给出错误提示', (await page.locator('#scan-pay-error').innerText()).includes('16-24 位'));
  check('非法付款码不产生订单', await page.locator('.checkout-modal').count() === 1 && await page.locator('.success-modal').count() === 0);
  check('错误后出现清空按钮', await page.locator('#scan-pay-clear').isVisible());
  await page.click('#scan-pay-clear');
  await page.waitForTimeout(200);
  check('清空付款码恢复默认提示', await page.locator('#scan-pay-error').count() === 0 && (await page.locator('#scan-pay-input').inputValue()) === '');

  // 输入框过滤非数字
  await page.fill('#scan-pay-input', '12ab34');
  await page.waitForTimeout(100);
  check('付款码输入框过滤非数字', (await page.locator('#scan-pay-input').inputValue()) === '1234');
  await page.click('#scan-pay-clear');
  await page.waitForTimeout(150);

  await page.click('[data-demo-code="wechat"]');
  await page.waitForSelector('.success-modal', { timeout: 10000 });
  await page.waitForTimeout(300);
  const okText = await page.locator('.success-modal').innerText();
  check('被扫（模拟微信付款码）收款成功', okText.includes('扫码支付 · 微信支付') && okText.includes('付款码尾号') && okText.includes('已自动扣款'), okText.split('\n').slice(0, 4).join(' / '));
  const orderNo1 = (okText.match(/XS\d{8}-\d{4}/) || [''])[0];
  const ord1 = (await api(`/api/orders?range=today&q=${orderNo1}`, { token: state.token })).data.orders[0];
  const ord1Detail = (await api(`/api/orders/${ord1.id}`, { token: state.token })).data.order;
  check('被扫订单记录扫码字段', ord1Detail.pay_mode === 'scan' && ord1Detail.payment_method === 'wechat' && /^\d{4}$/.test(ord1Detail.pay_tail) && /^PAY\d{8}-\d{4}$/.test(ord1Detail.pay_no), `pay_no=${ord1Detail.pay_no} tail=${ord1Detail.pay_tail}`);
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  // --- 被扫：输入支付宝付款码（28 开头） ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.fill('#scan-pay-input', '280123456789012345');
  await page.locator('#scan-pay-input').press('Enter');
  await page.waitForSelector('.success-modal', { timeout: 10000 });
  await page.waitForTimeout(250);
  const okText2 = await page.locator('.success-modal').innerText();
  check('被扫（支付宝付款码 28 开头）识别为支付宝', okText2.includes('扫码支付 · 支付宝') && okText2.includes('尾号 2345'), okText2.split('\n').slice(0, 4).join(' / '));
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  // --- 被扫：相机扫描顾客付款码 ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  const mockRes = await installMockCamera(page, '280999888777666555');
  check('注入模拟相机流成功', mockRes === 'ok', String(mockRes));
  await page.click('#scan-pay-camera');
  await page.waitForSelector('.camera-modal', { timeout: 6000 });
  await page.waitForSelector('.success-modal', { timeout: 14000 });
  await page.waitForTimeout(300);
  const okText3 = await page.locator('.success-modal').innerText();
  check('相机扫描顾客付款码完成收款', okText3.includes('扫码支付 · 支付宝') && okText3.includes('尾号 6555'), okText3.split('\n').slice(0, 4).join(' / '));
  check('相机识别成功后自动关闭', await page.locator('.camera-modal').count() === 0);
  const camStopped = await page.evaluate(() => window.__lastStream && window.__lastStream.getTracks().every((t) => t.readyState === 'ended'));
  check('相机识别后释放视频轨道', camStopped === true);
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  // --- 主扫：生成收款码 -> 顾客付款页支付 -> 收银台自动完成 ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.click('[data-scan-mode="qr"]');
  await page.waitForSelector('#scan-qr-code svg', { timeout: 8000 });
  await page.waitForTimeout(400);
  const payNo1 = await page.locator('.scan-qr__no').innerText();
  const payUrl = await page.locator('.scan-qr__link').getAttribute('href');
  const countdown = await page.locator('#scan-qr-countdown').innerText();
  check('出示收款码生成二维码与单号', /^PAY\d{8}-\d{4}$/.test(payNo1.trim()), payNo1);
  check('收款码倒计时展示', /^\d{2}:\d{2}$/.test(countdown.trim()), countdown);
  check('收款码链接携带密钥', /#\/pay\/PAY\d{8}-\d{4}\?k=[a-f0-9]{16}/.test(payUrl), payUrl);
  check('出示收款码时隐藏确认收款按钮', !(await page.locator('#confirm-pay').isVisible()));
  const qrBox = await page.locator('#scan-qr-code svg').boundingBox();
  check('收款二维码正常渲染尺寸', qrBox && qrBox.width > 120 && qrBox.height > 120, JSON.stringify(qrBox));
  const hero2 = (await page.locator('.checkout__amount').innerText()).replace(/[^\d.]/g, '');
  const payAmount = Math.round(Number(hero2) * 100);

  // 顾客付款页（未登录的新上下文）
  const payCtx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const payPage = await payCtx.newPage();
  watch(payPage, 'paypage');
  await payPage.goto(payUrl, { waitUntil: 'networkidle' });
  await payPage.waitForSelector('[data-pay-channel="wechat"]', { timeout: 8000 });
  const payPageText = await payPage.locator('#paypage').innerText();
  check('顾客付款页展示门店与应付金额', payPageText.includes('巷口小卖部') && payPageText.includes(hero2) && payPageText.includes(payNo1.trim()));
  check('顾客付款页需登录外可访问', !payPage.url().includes('#/login'));
  await payPage.screenshot({ path: path.join(TMP, 'paypage-pending.png') });
  await payPage.click('[data-pay-channel="wechat"]');
  await payPage.waitForSelector('.paypage__state-title', { timeout: 8000 });
  check('顾客付款页支付成功界面', (await payPage.locator('#paypage').innerText()).includes('支付成功'));
  // 收银台轮询后自动完成订单
  await page.waitForSelector('.success-modal', { timeout: 14000 });
  await page.waitForTimeout(300);
  const okText4 = await page.locator('.success-modal').innerText();
  check('收银台自动确认到账并完成收款', okText4.includes('扫码支付 · 微信支付') && okText4.includes(payNo1.trim()), okText4.split('\n').slice(0, 4).join(' / '));
  // 顾客付款页轮询到订单完成
  await payPage.waitForFunction(() => {
    const el = document.getElementById('paypage');
    return el && el.innerText.includes('已完成');
  }, { timeout: 8000 }).catch(() => {});
  const payDoneText = await payPage.locator('#paypage').innerText();
  check('顾客付款页显示订单已完成', payDoneText.includes('已完成') && /XS\d{8}-\d{4}/.test(payDoneText), payDoneText.replace(/\n/g, ' / ').slice(0, 140));
  await payPage.screenshot({ path: path.join(TMP, 'paypage-success.png') });
  const scanOrd = (await api(`/api/orders?range=today&q=${(okText4.match(/XS\d{8}-\d{4}/) || [''])[0]}`, { token: state.token })).data.orders[0];
  const scanOrdDetail = (await api(`/api/orders/${scanOrd.id}`, { token: state.token })).data.order;
  check('主扫订单与收款单关联', scanOrdDetail.pay_mode === 'scan' && scanOrdDetail.pay_no === payNo1.trim() && scanOrdDetail.payment_method === 'wechat' && scanOrdDetail.total_cents === payAmount);
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  // 付款页异常访问
  const payNoForCheck = payNo1.trim();
  await payPage.goto(`${BASE}/#/pay/${payNoForCheck}`, { waitUntil: 'networkidle' });
  await payPage.waitForTimeout(650);
  check('付款页缺少密钥被拒绝', (await payPage.locator('#paypage').innerText()).includes('无法查看收款单'));
  await payPage.goto(`${BASE}/#/pay/${payNoForCheck}?k=0000000000000000`, { waitUntil: 'networkidle' });
  await payPage.waitForTimeout(650);
  check('付款页错误密钥被拒绝', (await payPage.locator('#paypage').innerText()).includes('无法查看收款单'));
  await payPage.goto(`${BASE}/#/pay/PAY20260101-9999?k=0000000000000000`, { waitUntil: 'networkidle' });
  await payPage.waitForTimeout(650);
  const notFoundText = await payPage.locator('#paypage').innerText();
  check('付款页不存在的收款单提示清晰', notFoundText.includes('无法查看收款单') && notFoundText.includes('不存在'));
  await payCtx.close();

  // --- 主扫：模拟支付宝支付（演示按钮） ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.click('[data-scan-mode="qr"]');
  await page.waitForSelector('#scan-qr-code svg', { timeout: 8000 });
  await page.waitForTimeout(300);
  const payNo2 = (await page.locator('.scan-qr__no').innerText()).trim();
  await page.click('[data-demo-confirm="alipay"]');
  await page.waitForSelector('.success-modal', { timeout: 12000 });
  await page.waitForTimeout(250);
  const okText5 = await page.locator('.success-modal').innerText();
  check('主扫（模拟支付宝支付）收款成功', okText5.includes('扫码支付 · 支付宝') && okText5.includes(payNo2), okText5.split('\n').slice(0, 4).join(' / '));
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  // --- 主扫：取消后重新生成；关闭弹窗自动取消 ---
  await addByCard(page, p.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.click('[data-scan-mode="qr"]');
  await page.waitForSelector('#scan-qr-code svg', { timeout: 8000 });
  await page.waitForTimeout(300);
  const payNo3 = (await page.locator('.scan-qr__no').innerText()).trim();
  await page.click('[data-qr-cancel]');
  await page.waitForTimeout(550);
  check('取消收款后展示已取消状态', (await page.locator('#scan-pay-body').innerText()).includes('已取消'));
  const cancelled = (await api(`/api/payments/${payNo3}`, { token: state.token })).data.payment;
  check('取消后服务端收款单为已取消', cancelled.status === 'cancelled');
  await page.click('[data-qr-refresh]');
  await page.waitForSelector('#scan-qr-code svg', { timeout: 8000 });
  await page.waitForTimeout(350);
  const payNo4 = (await page.locator('.scan-qr__no').innerText()).trim();
  check('重新生成新的收款单号', payNo4 !== payNo3 && /^PAY\d{8}-\d{4}$/.test(payNo4), `${payNo3} -> ${payNo4}`);
  await page.click('[data-checkout-cancel]');
  await page.waitForTimeout(600);
  check('关闭结算弹窗自动取消待支付收款单', await page.locator('.checkout-modal').count() === 0 && (await api(`/api/payments/${payNo4}`, { token: state.token })).data.payment.status === 'cancelled');

  // --- 出示收款码后切换现金：原收款单应被取消 ---
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.click('[data-scan-mode="qr"]');
  await page.waitForSelector('#scan-qr-code svg', { timeout: 8000 });
  await page.waitForTimeout(300);
  const payNo5 = (await page.locator('.scan-qr__no').innerText()).trim();
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(550);
  const p5 = (await api(`/api/payments/${payNo5}`, { token: state.token })).data.payment;
  check('切换现金支付后待支付收款单被取消', p5.status === 'cancelled', `status=${p5.status}`);
  check('切换现金后现金输入可用', await page.locator('#cash-received').count() === 1 && await page.locator('#confirm-pay').isVisible());
  await page.click('[data-checkout-cancel]');
  await page.waitForTimeout(350);
  // 清理购物车
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(300);
  await page.click('#clear-cart');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(250);
}

/* ------------------------------------------------------------------ */
/* 其他支付方式 + 快捷键                                               */
/* ------------------------------------------------------------------ */
async function groupOtherPayments(page, state) {
  console.log('\n=== 6. 微信 / 支付宝 / 银行卡直接收款与快捷键 ===');
  await toPos(page);
  const prods = await fetchProducts(state.token);
  const p = prods.find((x) => x.stock >= 2);

  for (const [method, label] of [['wechat', '微信支付'], ['alipay', '支付宝'], ['card', '银行卡']]) {
    await addByCard(page, p.id, 1);
    await page.click('#checkout-btn');
    await page.waitForSelector('.checkout-modal');
    await page.waitForTimeout(220);
    await page.click(`.pay-option[data-pay="${method}"]`);
    await page.waitForTimeout(150);
    check(`${label}：切换后展示收款提示`, (await page.locator('#pay-detail').innerText()).includes(label));
    await page.click('#confirm-pay');
    await page.waitForSelector('.success-modal', { timeout: 9000 });
    await page.waitForTimeout(220);
    const txt = await page.locator('.success-modal').innerText();
    check(`${label}：直接收款成功`, txt.includes(`${label}已收款，无需找零`) && txt.includes(`· 订单 XS`), txt.split('\n').slice(0, 3).join(' / '));
    if (method === 'wechat') {
      const no = (txt.match(/XS\d{8}-\d{4}/) || [''])[0];
      const found = (await api(`/api/orders?range=today&q=${no}`, { token: state.token })).data.orders[0];
      const d = (await api(`/api/orders/${found.id}`, { token: state.token })).data.order;
      check('微信直接收款订单 payment_method=wechat 且非扫码', d.payment_method === 'wechat' && d.pay_mode === '');
    }
    await page.click('#next-order-btn');
    await page.waitForTimeout(300);
  }

  // 快捷键
  await page.evaluate(() => document.activeElement && document.activeElement.blur && document.activeElement.blur());
  await page.keyboard.press('F2');
  await page.waitForTimeout(150);
  check('F2 聚焦搜索框', await page.evaluate(() => document.activeElement && document.activeElement.id === 'pos-search'));
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('/');
  await page.waitForTimeout(150);
  check('/ 聚焦搜索框', await page.evaluate(() => document.activeElement && document.activeElement.id === 'pos-search'));
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('F9');
  await page.waitForTimeout(150);
  check('空购物车 F9 不打开结算', await page.locator('.checkout-modal').count() === 0 && (await latestToast(page)).includes('购物车还是空的'));

  await addByCard(page, p.id, 1);
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.press('F9');
  await page.waitForSelector('.checkout-modal', { timeout: 3000 });
  check('F9 打开结算弹窗', await page.locator('.checkout-modal').count() === 1);
  await page.keyboard.press('Escape');
  await page.waitForTimeout(350);
  check('Esc 关闭结算弹窗且购物车保留', await page.locator('.checkout-modal').count() === 0 && await page.locator('#cart-items .cart-item').count() === 1);
  // 点击遮罩关闭
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.mouse.click(20, 450);
  await page.waitForTimeout(350);
  check('点击遮罩关闭结算弹窗', await page.locator('.checkout-modal').count() === 0);

  // 清理
  await page.click('#clear-cart');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(200);
}

/* ------------------------------------------------------------------ */
/* 异常与多设备一致性                                                  */
/* ------------------------------------------------------------------ */
async function groupConsistency(page, state) {
  console.log('\n=== 7. 库存/价格/下架/会员变更等一致性场景 ===');
  await toPos(page);
  let prods = await fetchProducts(state.token);

  // a) 结算时商品被其他设备买空
  const a = prods.find((x) => x.stock >= 2 && x.stock <= 30 && x.price_cents > 0);
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(300);
  await addByCard(page, a.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(200);
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(150);
  const consumeA = await api('/api/orders', { method: 'POST', token: state.token, body: { items: [{ product_id: a.id, qty: a.stock }], payment_method: 'cash' } });
  check('（准备）API 买空商品成功', consumeA.status === 201, `status=${consumeA.status}`);
  await page.click('#confirm-pay');
  await page.waitForTimeout(1200);
  const toastA = await latestToast(page);
  check('结算时商品被买空：提示库存变化并关闭弹窗', toastA.includes('库存已更新') || toastA.includes('库存不足'), toastA);
  check('结算时商品被买空：弹窗关闭且购物车已同步移除', await page.locator('.checkout-modal').count() === 0 && (await page.locator('#cart-items .cart-item').count()) === 0);
  // 恢复
  await api(`/api/orders/${consumeA.data.order.id}/refund`, { method: 'POST', token: state.token, body: {} });

  // b) 结算时库存减少到不足
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(300);
  prods = await fetchProducts(state.token);
  const b = prods.find((x) => x.stock >= 3 && x.price_cents > 0);
  await addByCard(page, b.id, 3);
  const totalBefore = await readTotalCents(page);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(200);
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(150);
  const consumeB = await api('/api/orders', { method: 'POST', token: state.token, body: { items: [{ product_id: b.id, qty: b.stock - 2 }], payment_method: 'cash' } });
  check('（准备）API 占用部分库存成功', consumeB.status === 201);
  await page.click('#confirm-pay');
  await page.waitForTimeout(1200);
  const toastB = await latestToast(page);
  check('结算时库存减少：提示并同步数量', toastB.includes('库存已更新') || toastB.includes('同步调整'), toastB);
  const qtyAfterB = await page.locator(`#cart-items .cart-item[data-cart-id="${b.id}"] .stepper span`).innerText().catch(() => '');
  check('结算时库存减少：购物车数量裁剪为剩余库存', qtyAfterB.trim() === '2', `qty=${qtyAfterB} totalBefore=${totalBefore}`);
  check('结算时库存减少：弹窗关闭待重新收款', await page.locator('.checkout-modal').count() === 0);
  await api(`/api/orders/${consumeB.data.order.id}/refund`, { method: 'POST', token: state.token, body: {} });
  await page.click('#clear-cart');
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(250);

  // c) 结算期间商品价格被其他设备修改
  prods = await fetchProducts(state.token);
  const c = prods.find((x) => x.stock >= 2 && x.price_cents > 100);
  await addByCard(page, c.id, 1);
  const oldTotal = await readTotalCents(page);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(200);
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(150);
  const newPriceCents = c.price_cents + 100;
  const putRes = await api(`/api/products/${c.id}`, { method: 'PUT', token: state.token, body: { name: c.name, barcode: c.barcode, category_id: c.category_id, spec: c.spec, unit: c.unit, price: newPriceCents / 100, cost: c.cost_cents / 100, low_stock: c.low_stock, emoji: c.emoji, color: c.color } });
  check('（准备）API 修改商品价格成功', putRes.status === 200, `status=${putRes.status}`);
  await page.click('#confirm-pay');
  await page.waitForTimeout(1400);
  const toastC = await latestToast(page);
  const modalStillOpen = await page.locator('.checkout-modal').count() > 0;
  const amountInModal = modalStillOpen ? (await page.locator('.checkout__amount').innerText()).replace(/[^\d.]/g, '') : '';
  const closeDuringPriceChangeBug = modalStillOpen && (Math.round(Number(amountInModal) * 100) === oldTotal || !toastC.includes('价格'));
  check(
    '结算期间改价：关闭弹窗并提示价格已更新，不卡在旧金额',
    !modalStillOpen && toastC.includes('价格或会员折扣已更新'),
    `modalOpen=${modalStillOpen} shown=${amountInModal} old=${oldTotal} toast=${toastC}`
  );
  // 若弹窗仍开着，先关掉再恢复价格
  if (await page.locator('.checkout-modal').count() > 0) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
  }
  await api(`/api/products/${c.id}`, { method: 'PUT', token: state.token, body: { name: c.name, barcode: c.barcode, category_id: c.category_id, spec: c.spec, unit: c.unit, price: c.price_cents / 100, cost: c.cost_cents / 100, low_stock: c.low_stock, emoji: c.emoji, color: c.color } });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(300);
  if (await page.locator('#cart-items .cart-item').count() > 0) {
    await page.click('#clear-cart');
    await page.waitForSelector('.confirm-modal');
    await page.click('.confirm-modal [data-act="ok"]');
    await page.waitForTimeout(250);
  }

  // d) 结算期间商品被下架
  prods = await fetchProducts(state.token);
  const d = prods.find((x) => x.stock >= 1 && x.id !== c.id);
  await addByCard(page, d.id, 1);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(200);
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(150);
  await api(`/api/products/${d.id}`, { method: 'PATCH', token: state.token, body: { is_active: false } });
  await page.click('#confirm-pay');
  await page.waitForTimeout(1300);
  const toastD = await latestToast(page);
  check('结算期间商品被下架：提示并关闭弹窗', (await page.locator('.checkout-modal').count()) === 0 && (toastD.includes('下架') || toastD.includes('库存已更新')), toastD);
  check('下架商品自动从购物车移除', await page.locator('#cart-items .cart-item').count() === 0);
  await api(`/api/products/${d.id}`, { method: 'PATCH', token: state.token, body: { is_active: true } });

  // e) 挂单中的商品全部下架后取回
  const e = prods.find((x) => x.id !== d.id && x.stock >= 1);
  const holdRes = await api('/api/held-orders', { method: 'POST', token: state.token, body: { items: [{ product_id: e.id, qty: 1 }], member_id: null } });
  await api(`/api/products/${e.id}`, { method: 'PATCH', token: state.token, body: { is_active: false } });
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(350);
  await page.click('#hold-list-btn');
  await page.waitForSelector('.held-modal');
  const holdCard = page.locator('.held-modal .hold-card', { hasText: holdRes.data.hold.hold_no });
  check('挂单列表包含服务端新挂单', await holdCard.count() === 1);
  await holdCard.locator('[data-hold-get]').click();
  await page.waitForTimeout(700);
  const toastE = await latestToast(page);
  check('挂单商品全部下架后取回给出提示', toastE.includes('无法取回'), toastE);
  await holdCard.locator('[data-hold-del]').click();
  await page.waitForSelector('.confirm-modal');
  await page.click('.confirm-modal [data-act="ok"]');
  await page.waitForTimeout(450);
  await closeModalByClass(page, 'held-modal');
  await api(`/api/products/${e.id}`, { method: 'PATCH', token: state.token, body: { is_active: true } });

  // f) 会员等级变更后购物车折扣：刷新后按新折扣
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(350);
}

async function main() {
  await startServer();
  const token = await loginApi('xiaoman', 'xiaoman888');
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const state = { token };
  try {
    const { page } = await groupLogin(browser);
    const prods = await api('/api/products?active=1', { token });
    state.products = prods.data.products;
    await groupPosBasics(page, state);
    await groupMemberHold(page, state);
    await groupCashOrder(browser, page, state);
    await page.screenshot({ path: path.join(TMP, 'orders.png') });
    await groupScanPay(browser, page, state);
    await groupOtherPayments(page, state);
    await groupConsistency(page, state);
  } catch (err) {
    check('脚本异常中断', false, err.stack || String(err));
  } finally {
    await browser.close();
    if (server) server.kill();
    console.log('\n=== 控制台错误 ===');
    check('浏览器无 console/page 错误', errors.length === 0, errors.slice(0, 8).join(' || '));
    const failed = results.filter((r) => !r.ok);
    console.log(`\n结果：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
    if (failed.length) {
      console.log('失败项：');
      failed.forEach((f) => console.log(' -', f.name, f.extra || ''));
    }
    try { fs.rmSync(TMP, { recursive: true, 