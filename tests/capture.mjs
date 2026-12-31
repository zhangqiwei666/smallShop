import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';

/**
 * 页面截图脚本：npm run capture（需先 npm start）
 * 输出到 docs/screenshots/：登录页、六个主页面、账号弹窗、扫码枪与扫码支付流程、手机端相机扫码。
 * 注意：流程中「模拟顾客支付」会真实创建一笔扫码支付订单，截图完成后可执行 npm run reset 恢复演示数据。
 */
const BASE = process.env.BASE_URL || 'http://127.0.0.1:3000';
const OUT = path.resolve('docs/screenshots');
fs.mkdirSync(OUT, { recursive: true });

const chromePath = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const browser = await chromium.launch({ executablePath: chromePath, headless: true });

const errors = [];
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`[console] ${msg.text()}`); });
page.on('pageerror', (err) => errors.push(`[pageerror] ${err.message}`));

// ---------------------------------------------------------------------------
// 登录页 → 登录
// ---------------------------------------------------------------------------
await page.goto(`${BASE}/#/pos`, { waitUntil: 'networkidle' });
await page.waitForSelector('.loginpage', { timeout: 8000 });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'login.png') });
console.log('captured login');

await page.click('[data-fill-user="xiaoman"]');
await page.click('#login-submit');
await page.waitForSelector('.pos', { timeout: 10000 });
await page.waitForFunction(() => {
  const el = document.querySelector('#goal-hint');
  return el && !el.textContent.includes('正在读取');
}, null, { timeout: 8000 }).catch(() => {});
await page.waitForTimeout(2600); // 等登录欢迎提示消失、侧栏数据就绪

// ---------------------------------------------------------------------------
// 主页面
// ---------------------------------------------------------------------------
const routes = ['pos', 'dashboard', 'orders', 'products', 'inventory', 'members'];
for (const route of routes) {
  await page.goto(`${BASE}/#/${route}`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  await page.screenshot({ path: path.join(OUT, `${route}.png`) });
  console.log(`captured ${route}`);
}

// 账号弹窗
await page.click('#account-btn');
await page.waitForSelector('.account-modal', { state: 'visible' });
await page.waitForTimeout(450);
await page.screenshot({ path: path.join(OUT, 'account.png') });
console.log('captured account');
await page.click('.account-modal .modal__close');
await page.waitForTimeout(350);

// ---------------------------------------------------------------------------
// 扫码枪与扫码支付流程（桌面）
// ---------------------------------------------------------------------------
await page.goto(`${BASE}/#/pos`, { waitUntil: 'networkidle' });
await page.waitForTimeout(800);

await page.click('#scan-status-btn');
await page.waitForSelector('.scan-sim-modal', { state: 'visible' });
await page.waitForTimeout(300);
await page.locator('.sim-code-chip').first().click();
await page.waitForTimeout(750);
await page.screenshot({ path: path.join(OUT, 'scan-simulator.png') });
console.log('captured scan-simulator');
await page.click('.modal__close');
await page.waitForTimeout(300);

await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
await page.keyboard.type('6928804011159', { delay: 8 });
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
await page.screenshot({ path: path.join(OUT, 'scan-flash.png') });
console.log('captured scan-flash');
await page.waitForTimeout(2400);

await page.click('#checkout-btn');
await page.waitForSelector('.checkout-modal', { state: 'visible' });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'scan-pay-code.png') });
console.log('captured scan-pay-code');

await page.click('[data-scan-mode="qr"]');
await page.waitForSelector('.scan-qr__code svg', { timeout: 6000 });
await page.waitForTimeout(600);
await page.screenshot({ path: path.join(OUT, 'scan-pay-qr.png') });
console.log('captured scan-pay-qr');

// 顾客付款页（移动端视口，凭链接中的密钥免登录访问）
const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
const mpage = await mobile.newPage();
mpage.on('console', (msg) => { if (msg.type() === 'error') errors.push(`[mobile console] ${msg.text()}`); });
mpage.on('pageerror', (err) => errors.push(`[mobile pageerror] ${err.message}`));

await mpage.goto(`${BASE}/#/login`, { waitUntil: 'networkidle' });
await mpage.waitForSelector('.loginpage', { timeout: 8000 });
await mpage.waitForTimeout(500);
await mpage.screenshot({ path: path.join(OUT, 'login-mobile.png') });
console.log('captured login-mobile');

const payUrl = await page.locator('.scan-qr__link').getAttribute('href');
await mpage.goto(payUrl, { waitUntil: 'networkidle' });
await mpage.waitForSelector('.paypage__pay', { timeout: 6000 });
await mpage.waitForTimeout(600);
await mpage.screenshot({ path: path.join(OUT, 'paypage.png') });
console.log('captured paypage');

await page.locator('[data-demo-confirm="wechat"]').click();
await page.waitForSelector('.success-modal', { state: 'visible', timeout: 9000 });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(OUT, 'scan-pay-success.png') });
console.log('captured scan-pay-success');

await mpage.waitForFunction(() => {
  const el = document.querySelector('.paypage');
  return el && el.textContent.includes('已完成');
}, null, { timeout: 9000 }).catch(() => {});
await mpage.waitForTimeout(500);
await mpage.screenshot({ path: path.join(OUT, 'paypage-success.png') });
console.log('captured paypage-success');

await page.click('#next-order-btn');
await page.waitForTimeout(500);

// ---------------------------------------------------------------------------
// 手机端：登录后的收银台 + 相机扫码取景界面
// ---------------------------------------------------------------------------
await mpage.goto(`${BASE}/#/login`, { waitUntil: 'networkidle' });
await mpage.waitForSelector('.loginpage', { timeout: 8000 });
await mpage.click('[data-fill-user="clerk"]');
await mpage.click('#login-submit');
await mpage.waitForSelector('.pos', { timeout: 10000 });
await mpage.waitForTimeout(2400); // 等欢迎提示消失
await mpage.screenshot({ path: path.join(OUT, 'pos-mobile.png') });
console.log('captured pos-mobile');

// 用 canvas 模拟摄像头画面（空白画面，仅展示取景 UI）
await mpage.evaluate(() => {
  const canvas = document.createElement('canvas');
  canvas.width = 640;
  canvas.height = 480;
  const g = canvas.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 640, 480);
  grad.addColorStop(0, '#d8d2c6');
  grad.addColorStop(1, '#b9b2a4');
  g.fillStyle = grad;
  g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#f7f3ec';
  g.fillRect(120, 150, 400, 180);
  const stream = canvas.captureStream(8);
  window.__lastStream = stream;
  Object.defineProperty(navigator.mediaDevices, 'getUserMedia', { configurable: true, value: async () => stream });
});
await mpage.tap('#camera-scan-btn');
await mpage.waitForSelector('.camera-modal', { state: 'visible', timeout: 6000 });
await mpage.waitForTimeout(1300);
await mpage.screenshot({ path: path.join(OUT, 'camera-scan-mobile.png') });
console.log('captured camera-scan-mobile');
await mpage.tap('.camera-modal .modal__close');
await mpage.waitForTimeout(400);

await mobile.close();
await browser.close();

if (errors.length) {
  console.error('ERRORS:\n' + errors.join('\n'));
  process.exitCode = 1;
} else {
  console.log('No console/page errors.');
}
