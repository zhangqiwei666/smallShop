'use strict';

/**
 * 重置演示数据：删除当前 SQLite 数据文件并重新生成种子数据。
 * 仅影响本项目 data/ 目录下的零售数据库。
 */
const fs = require('node:fs');
const path = require('node:path');

const dataDir = path.join(__dirname, '..', 'data');
const baseFile = process.env.XIAOMAN_DB || path.join(dataDir, 'retail.db');

if (!process.env.XIAOMAN_DB) {
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${baseFile}${suffix}`;
    if (fs.existsSync(file)) fs.rmSync(file);
  }
} else {
  console.log('已设置 XIAOMAN_DB，跳过自动删除，请手动处理目标数据库。');
  process.exit(0);
}

const { openDatabase } = require('./db');
const { ensureSeed, ensureUsers } = require('./seed');
const db = openDatabase();
const seeded = ensureSeed(db);
ensureUsers(db);
db.close();
console.log(seeded ? '演示数据已重置完成（默认账号 xiaoman / clerk，初始密码见 README）。' : '数据库已存在，未重新生成数据。');
