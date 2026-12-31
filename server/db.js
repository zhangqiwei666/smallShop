'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = process.env.XIAOMAN_DB || path.join(DATA_DIR, 'retail.db');

function openDatabase() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 4000;');
  initSchema(db);
  return db;
}

function initSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      emoji TEXT NOT NULL DEFAULT '🏷️',
      color TEXT NOT NULL DEFAULT '#FFE8D6',
      sort_order INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      barcode TEXT NOT NULL UNIQUE,
      category_id INTEGER NOT NULL REFERENCES categories(id),
      spec TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '件',
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),
      cost_cents INTEGER NOT NULL DEFAULT 0 CHECK (cost_cents >= 0),
      stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      low_stock INTEGER NOT NULL DEFAULT 8 CHECK (low_stock >= 0),
      emoji TEXT NOT NULL DEFAULT '📦',
      color TEXT NOT NULL DEFAULT '#F3EEE6',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS members (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL UNIQUE,
      level TEXT NOT NULL DEFAULT '普通会员',
      discount_rate REAL NOT NULL DEFAULT 0.98,
      points INTEGER NOT NULL DEFAULT 0,
      total_spent_cents INTEGER NOT NULL DEFAULT 0,
      visits INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      joined_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_no TEXT NOT NULL UNIQUE,
      member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      member_name TEXT NOT NULL DEFAULT '',
      cashier_name TEXT NOT NULL DEFAULT '',
      subtotal_cents INTEGER NOT NULL,
      discount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL,
      cost_cents INTEGER NOT NULL DEFAULT 0,
      payment_method TEXT NOT NULL,
      pay_mode TEXT NOT NULL DEFAULT '',
      pay_channel TEXT NOT NULL DEFAULT '',
      pay_no TEXT NOT NULL DEFAULT '',
      pay_tail TEXT NOT NULL DEFAULT '',
      received_cents INTEGER NOT NULL,
      change_cents INTEGER NOT NULL DEFAULT 0,
      points_earned INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'completed',
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      refunded_at TEXT
    );

    CREATE TABLE IF NOT EXISTS order_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      product_emoji TEXT NOT NULL DEFAULT '📦',
      product_color TEXT NOT NULL DEFAULT '#F3EEE6',
      spec TEXT NOT NULL DEFAULT '',
      unit TEXT NOT NULL DEFAULT '件',
      unit_price_cents INTEGER NOT NULL,
      cost_cents INTEGER NOT NULL DEFAULT 0,
      qty INTEGER NOT NULL CHECK (qty > 0),
      line_total_cents INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS inventory_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      type TEXT NOT NULL,
      change_qty INTEGER NOT NULL,
      before_qty INTEGER NOT NULL,
      after_qty INTEGER NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      order_no TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS held_orders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      hold_no TEXT NOT NULL UNIQUE,
      member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
      items_json TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    -- 扫码支付收款单：mode = qr（顾客扫商户收款码）/ code（收银员扫顾客付款码）
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pay_no TEXT NOT NULL UNIQUE,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      mode TEXT NOT NULL DEFAULT 'qr',
      channel TEXT NOT NULL DEFAULT '',
      auth_tail TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      order_id INTEGER REFERENCES orders(id) ON DELETE SET NULL,
      order_no TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      paid_at TEXT,
      expires_at TEXT NOT NULL,
      pay_secret TEXT NOT NULL DEFAULT ''
    );

    -- 收银账号（电脑与手机共用同一套账号，可同时登录）
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT '店员',
      password_hash TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      last_login_at TEXT
    );

    -- 登录会话：只保存令牌哈希，客户端持有明文令牌
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      device TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_products_category ON products(category_id);
    CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE INDEX IF NOT EXISTS idx_order_items_order ON order_items(order_id);
    CREATE INDEX IF NOT EXISTS idx_inventory_logs_created ON inventory_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_payments_created ON payments(created_at);
    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  `);

  // 旧版本数据库平滑升级：补齐扫码支付相关字段
  ensureColumn(db, 'orders', 'cashier_name', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'orders', 'pay_mode', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'orders', 'pay_channel', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'orders', 'pay_no', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'orders', 'pay_tail', "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, 'payments', 'pay_secret', "TEXT NOT NULL DEFAULT ''");
}

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!columns.some((col) => col.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

module.exports = { openDatabase, DB_FILE };
