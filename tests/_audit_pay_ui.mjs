/**
 * 顾客付款页专项走查（临时脚本）：过期状态 + 支付 + 订单退款后的状态刷新
 */
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const PORT = 3500 + Math.floor(Math.random() * 300);
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaoman-pay-'));
const DB_FILE = path.join(TMP, 'audit.db');
const TTL = 5;
const results = [];
const check = (name, ok, extra = '') => {
  results.push({ name, ok: !!ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  :: ' + extra : ''}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;

async function start() {
  server = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', XIAOMAN_DB: DB_FILE, XIAOMAN_PAY_TTL: String(TTL) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 80; i += 1) {
    try { if ((await fetch(`${BASE}/api/meta`)).ok) return; } catch (e) { /* wait */ }
    await sleep(150);
  }
  throw new Error('服务启动失败');
}
async function api(pathname, { method = 'GET', body, token, secret } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Bearer ${token}`;
  const url = `${BASE}${pathname}${secret ? `?k=${secret}` : ''}`;
  const res = await fetch(url, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch (e) { data = null; }
  return { status: res.status, data };
}

async function main() {
  await start();
  const token = (await api('/api/auth/login', { method: 'POST', body: { username: 'xiaoman', password: 'xiaoman888' } })).data.token;
  const products = (await api('/api/products?active=1', { token })).data.products;
  const p200 = products.find((p) => p.price_cents === 200 && p.stock >= 1);

  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource: the server responded with a status of (400|401|404|409)\b/.test(m.text())) return;
    errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(e.message));

  // 1) 过期场景
  const created = (await api('/api/payments', { method: 'POST', token, body: { amount_cents: 200 } })).data.payment;
  await page.goto(created.pay_url, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-pay-channel="wechat"]', { timeout: 8000 });
  check('付款页初始为待支付', (await page.locator('#paypage').innerText()).includes('待支付'));
  const t0 = Date.now();
  await page.waitForFunction(() => document.querySelector('#paypage')?.innerText.includes('收款码已过期'), null, { timeout: TTL * 1000 + 6000 });
  const elapsed = Math.round((Date.now() - t0) / 100) / 10;
  const expiredText = await page.locator('#paypage').innerText();
  check('付款页在有效期结束后自动变为已过期', expiredText.includes('收款码已过期') && expiredText.includes('重新查询'), `耗时 ${elapsed}s`);
  const statusAfter = (await api(`/api/payments/${created.pay_no}`, { token })).data.payment.status;
  check('过期后服务端状态为 expired', statusAfter === 'expired', statusAfter);
  await page.screenshot({ path: path.join(TMP, 'pay-expired.png') });
  await page.click('[data-pay-reload]');
  await page.waitForTimeout(900);
  check('过期页点击重新查询仍正确显示已过期', (await page.locator('#paypage').innerText()).includes('收款码已过期'));

  // 2) 支付 -> 完成订单 -> 退款，付款页状态跟随
  const pay2 = (await api('/api/payments', { method: 'POST', token, body: { amount_cents: p200.price_cents } })).data.payment;
  await page.goto(pay2.pay_url, { waitUntil: 'networkidle' });
  await page.waitForSelector('[data-pay-channel="wechat"]', { timeout: 8000 });
  await page.click('[data-pay-channel="wechat"]');
  await page.waitForFunction(() => document.querySelector('#paypage')?.innerText.includes('支付成功'), null, { timeout: 6000 });
  check('付款页点击微信支付成功', true);
  const ordered = await api('/api/orders', {
    method: 'POST', token,
    body: { items: [{ product_id: p200.id, qty: 1 }], payment_method: 'scan', pay_no: pay2.pay_no },
  });
  check('收银台凭已支付收款单创建订单', ordered.status === 201, `status=${ordered.status}`);
  await page.waitForFunction(() => document.querySelector('#paypage')?.innerText.includes('已完成'), null, { timeout: 6000 });
  check('付款页轮询到订单已完成', (await page.locator('#paypage').innerText()).includes(ordered.data.order.order_no));
  const refund = await api(`/api/orders/${ordered.data.order.id}/refund`, { method: 'POST', token, body: {} });
  check('（准备）订单退款成功', refund.status === 200);
  const payRefunded = (await api(`/api/payments/${pay2.pay_no}`, { token })).data.payment.status;
  check('退款后收款单状态为 refunded', payRefunded === 'refunded', payRefunded);
  // 已完成订单后付款页停止轮询，顾客重新打开同一付款链接应看到「已退回」
  await page.reload({ waitUntil: 'networkidle' });
  await page.waitForTimeout(850);
  const refundedText = await page.locator('#paypage').innerText();
  check('退款后重新打开付款页显示已退回提示', refundedText.includes('该笔收款已退回') && refundedText.includes('原路退回'), refundedText.replace(/\n/g, ' / ').slice(0, 80));
  await page.screenshot({ path: path.join(TMP, 'pay-refunded.png') });

  check('付款页无 console/page 错误', errors.length === 0, errors.join(' || '));

  await browser.close();
  await ctx.close();
}

main().catch((err) => { check('脚本异常', false, err.stack || String(err)); }).finally(() => {
  if (server) server.kill();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n结果：${results.length - failed.length}/${results.length} 通过，失败 ${failed.length}`);
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  process.exit(failed.length ? 1 : 0);
});
