'use strict';

/**
 * 数据备份：利用 SQLite 的 VACUUM INTO 生成一致性快照到 backups/ 目录。
 * 可在服务运行中执行（WAL 模式下不会读到半写数据），适合定时任务调用。
 */
const fs = require('node:fs');
const path = require('node:path');
const { openDatabase, DB_FILE } = require('./db');
const { compactDate } = require('./helpers');

const dir = process.env.XIAOMAN_BACKUP_DIR || path.join(__dirname, '..', 'backups');
fs.mkdirSync(dir, { recursive: true });

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const stamp = `${compactDate(now)}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const target = path.join(dir, `retail-${stamp}.db`);

const db = openDatabase();
try {
  db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
} finally {
  db.close();
}

const size = fs.statSync(target).size;
console.log(`备份完成：${target}（${(size / 1024).toFixed(1)} KB，来源 ${DB_FILE}）`);
