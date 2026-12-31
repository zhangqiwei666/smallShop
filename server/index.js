'use strict';

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase, DB_FILE } = require('./db');
const { ensureSeed, ensureUsers } = require('./seed');
const { createApi, STORE } = require('./api');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT) || 3000;
// 可选 HTTPS：手机浏览器只在 HTTPS（或 localhost）下允许网页调用摄像头扫码
const HTTPS_KEY = process.env.HTTPS_KEY || '';
const HTTPS_CERT = process.env.HTTPS_CERT || '';
const USE_HTTPS = Boolean(HTTPS_KEY && HTTPS_CERT);
const SCHEME = USE_HTTPS ? 'https' : 'http';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const db = openDatabase();
const seeded = ensureSeed(db);
const usersSeeded = ensureUsers(db);
const apiHandler = createApi(db);

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Method Not Allowed');
    return;
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (relative === '/') relative = '/index.html';
  const filePath = path.resolve(PUBLIC_DIR, `.${relative}`);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': stat.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

function handleRequest(req, res) {
  let url;
  try {
    url = new URL(req.url, `${SCHEME}://${req.headers.host || 'localhost'}`);
  } catch (err) {
    res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Bad Request');
    return;
  }

  if (url.pathname.startsWith('/api/')) {
    apiHandler(req, res, url).catch((err) => {
      console.error('[UNHANDLED API ERROR]', err);
      if (!res.headersSent) {
        res.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
        res.end(JSON.stringify({ error: '服务器内部错误' }));
      }
    });
    return;
  }

  serveStatic(req, res, url.pathname);
}

let server;
if (USE_HTTPS) {
  try {
    server = https.createServer({
      key: fs.readFileSync(HTTPS_KEY),
      cert: fs.readFileSync(HTTPS_CERT),
    }, handleRequest);
  } catch (err) {
    console.error('HTTPS 证书读取失败，请检查 HTTPS_KEY / HTTPS_CERT：', err.message);
    process.exit(1);
  }
} else {
  server = http.createServer(handleRequest);
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  🍊  小满零售 · 收银与零售管理系统');
  console.log(`  门店：${STORE.name}（${STORE.station}）`);
  console.log(`  已启动：${SCHEME}://localhost:${PORT}`);
  if (HOST === '0.0.0.0' || HOST === '::') {
    console.log('  局域网访问：手机与电脑连接同一网络后，用本机局域网 IP 打开上面地址');
  }
  console.log(`  数据文件：${DB_FILE}${seeded ? '（已初始化演示数据）' : ''}`);
  if (usersSeeded) console.log('  已创建默认账号：店长 xiaoman / 店员 clerk（初始密码见 README）');
  if (!USE_HTTPS) console.log('  提示：手机相机扫码需 HTTPS，可用 HTTPS_KEY / HTTPS_CERT 启用或使用反向代理');
  console.log('  按 Ctrl + C 停止服务');
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`端口 ${PORT} 已被占用，请设置环境变量 PORT 后重试，例如：PORT=3100 npm start`);
    process.exit(1);
  }
  console.error('服务启动失败：', err);
  process.exit(1);
});

function shutdown() {
  server.close(() => {
    try { db.close(); } catch (err) { /* ignore */ }
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
