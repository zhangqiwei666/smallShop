/** 店员收银小票/详情归属 + 付款页 401 不影响收银员登录态（临时脚本） */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 3800 + Math.floor(Math.random() * 150);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaoman-clerk-'));
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  :: ' + extra : ''}`); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;

async function start() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', XIAOMAN_DB: path.join(TMP, 'audit.db') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(`${BASE}/api/meta`)).ok) return; } catch (e) { /* wait */ }
    await sleep(150);
  }
  throw new Error('服务启动失败');
}

async function main() {
  await start();
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/status of (400|401|404|409)\b/.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));

  await page.goto(`${BASE}/#/login`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.loginpage');
  await page.click('[data-fill-user="clerk"]');
  await page.click('#login-submit');
  await page.waitForSelector('.pos', { timeout: 10000 });
  await page.waitForTimeout(500);

  await page.locator('#product-grid .product-card:not([disabled])').first().click();
  await page.waitForTimeout(150);
  await page.click('#checkout-btn');
  await page.waitForSelector('.checkout-modal');
  await page.waitForTimeout(250);
  await page.click('.pay-option[data-pay="cash"]');
  await page.waitForTimeout(200);
  await page.locator('.quick-cash__chip', { hasText: '刚好' }).click();
  await page.waitForTimeout(150);
  await page.click('#confirm-pay');
  await page.waitForSelector('.success-modal', { timeout: 9000 });
  await page.waitForTimeout(250);
  const successText = await page.locator('.success-modal').innerText();
  const orderNo = (successText.match(/XS\d{8}-\d{4}/) || [''])[0];
  check('店员完成现金收款', Boolean(orderNo), orderNo);
  await page.click('#print-receipt-btn');
  await page.waitForTimeout(500);
  const receipt = await page.evaluate(() => {
    const iframe = document.querySelector('iframe[aria-hidden="true"]');
    return iframe && iframe.contentDocument ? iframe.contentDocument.body.innerText : '';
  });
  check('店员收款小票显示收银员「周小满」', receipt.includes('收银员') && receipt.includes('周小满') && !receipt.includes('林小满'), receipt.split('\n').slice(0, 10).join(' / '));
  await page.click('#next-order-btn');
  await page.waitForTimeout(350);

  await page.click('.nav__item[data-route="orders"]');
  await page.waitForSelector('#orders-tbody .order-row', { timeout: 8000 });
  await page.waitForTimeout(350);
  await page.locator('#orders-tbody .order-row').first().locator('[data-order-id]').click();
  await page.waitForSelector('.order-detail-modal');
  await page.waitForTimeout(250);
  const detail = await page.locator('.order-detail-modal').innerText();
  check('店员订单详情显示收银员「周小满」', detail.includes('周小满') && !detail.includes('林小满'));
  await page.locator('.order-detail-modal .modal__close').click();
  await page.waitForTimeout(250);

  // 登录态下打开无效付款链接：401 不应清掉收银员登录令牌
  const tokenBefore = await page.evaluate(() => localStorage.getItem('xiaoman_token_v1'));
  await page.goto(`${BASE}/#/pay/PAY00000000-9999?k=0000000000000000`);
  await page.waitForTimeout(900);
  const payText = await page.locator('#paypage').innerText().catch(() => '');
  check('无效付款链接展示无法查看提示', payText.includes('无法查看收款单'), payText.replace(/\n/g, ' / ').slice(0, 60));
  const tokenAfter = await page.evaluate(() => localStorage.getItem('xiaoman_token_v1'));
  check('打开无效付款链接不清除收银员登录令牌', Boolean(tokenBefore) && tokenAfter === tokenBefore);
  await page.goto(`${BASE}/#/pos`);
  await page.waitForSelector('.pos', { timeout: 8000 });
  await page.waitForTimeout(350);
  check('返回收银台仍保持登录', !page.url().includes('#/login') && await page.locator('.sidebar__profile').innerText().then((t) => t.includes('店员')));
  check('无 console/page 错误', errors.length === 0, errors.join(' || '));

  await browser.close();
}

main().catch((err) => check('脚本异常', false, err.stack || String(err))).finally(() => {
  if (server) server.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
});
