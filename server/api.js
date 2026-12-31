'use strict';

const {
  formatDateTime, formatDate, compactDate, addDays, startOfDay, nowString,
  HttpError, badRequest, toInt,
} = require('./helpers');
const { LEVEL_DISCOUNT } = require('./seed');
const { hashPassword, verifyPassword, newToken, hashToken, newPaySecret, safeEqual } = require('./auth');

const STORE = {
  name: '巷口小卖部',
  system: '小满零售',
  station: '收银台 01',
  cashier: '林小满',
  cashier_role: '店长',
  goal_cents: 50000,
};

const PAYMENT_METHODS = ['wechat', 'alipay', 'cash', 'card'];
const PAYMENT_LABELS = { wechat: '微信支付', alipay: '支付宝', cash: '现金', card: '银行卡' };
// 收款码有效期（秒），可用环境变量 XIAOMAN_PAY_TTL 覆盖（默认 120 秒）
const PAY_TTL_SECONDS = Math.max(1, Number(process.env.XIAOMAN_PAY_TTL) || 120);
const PAY_MODE_QR = 'qr';   // 主扫：顾客扫描收银台出示的收款码
const PAY_MODE_CODE = 'code'; // 被扫：收银员用扫码枪扫描顾客的付款码
const SESSION_TTL_DAYS = 7; // 登录会话有效期（天）
const SESSION_TOUCH_MS = 10 * 60 * 1000; // 会话活跃时间回写节流

function sendJson(res, status, data) {
  const payload = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > 1024 * 1024) {
        reject(new HttpError(413, '请求内容过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        const data = JSON.parse(text);
        if (data === null || typeof data !== 'object' || Array.isArray(data)) {
          return reject(badRequest('请求数据格式不正确'));
        }
        resolve(data);
      } catch (err) {
        reject(badRequest('请求数据格式不正确'));
      }
    });
    req.on('error', reject);
  });
}

function cleanText(value, max = 80) {
  return String(value ?? '').trim().slice(0, max);
}

function parseMoneyToCents(value, label) {
  if (value === null || value === undefined || value === '') {
    throw badRequest(`${label}不能为空`);
  }
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) throw badRequest(`${label}格式不正确`);
  const cents = Math.round(n * 100);
  if (cents > 99999999) throw badRequest(`${label}超出允许范围`);
  return cents;
}

function createApi(db) {
  const PRODUCT_SELECT = `
    SELECT p.*, c.name AS category_name, c.emoji AS category_emoji, c.color AS category_color
    FROM products p JOIN categories c ON c.id = p.category_id
  `;

  function mapProduct(row) {
    if (!row) return null;
    return { ...row, is_active: Boolean(row.is_active) };
  }

  function getProduct(id) {
    return mapProduct(db.prepare(`${PRODUCT_SELECT} WHERE p.id = ?`).get(id));
  }

  function getMember(id) {
    return db.prepare('SELECT * FROM members WHERE id = ?').get(id) || null;
  }

  function listProducts({ activeOnly = false, search = '', categoryId = null } = {}) {
    const where = [];
    const params = [];
    if (activeOnly) where.push('p.is_active = 1');
    if (categoryId) {
      where.push('p.category_id = ?');
      params.push(categoryId);
    }
    if (search) {
      where.push('(p.name LIKE ? OR p.barcode LIKE ? OR p.spec LIKE ?)');
      const kw = `%${search}%`;
      params.push(kw, kw, kw);
    }
    const sql = `${PRODUCT_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY c.sort_order ASC, p.id ASC`;
    return db.prepare(sql).all(...params).map(mapProduct);
  }

  function getOrderDetail(id) {
    const row = db.prepare(`
      SELECT o.*, m.phone AS member_phone, m.level AS member_level, m.points AS member_points
      FROM orders o LEFT JOIN members m ON m.id = o.member_id
      WHERE o.id = ?
    `).get(id);
    if (!row) return null;
    const items = db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC').all(id);
    return { ...row, items };
  }

  function getHeldOrder(id) {
    const row = db.prepare(`
      SELECT h.*, m.name AS member_name, m.level AS member_level, m.discount_rate AS member_discount_rate
      FROM held_orders h LEFT JOIN members m ON m.id = h.member_id
      WHERE h.id = ?
    `).get(id);
    if (!row) return null;
    let rawItems = [];
    try {
      rawItems = JSON.parse(row.items_json);
    } catch (err) {
      rawItems = [];
    }
    const items = [];
    for (const raw of rawItems) {
      const p = db.prepare(`${PRODUCT_SELECT} WHERE p.id = ?`).get(raw.product_id);
      if (!p) continue;
      items.push({
        product_id: p.id,
        name: p.name,
        emoji: p.emoji,
        color: p.color,
        spec: p.spec,
        unit: p.unit,
        price_cents: p.price_cents,
        qty: raw.qty,
        stock: p.stock,
        is_active: Boolean(p.is_active),
      });
    }
    const subtotal = items.reduce((s, it) => s + it.price_cents * it.qty, 0);
    const rate = row.member_discount_rate;
    const discount = rate ? Math.round(subtotal * (1 - rate)) : 0;
    return {
      id: row.id,
      hold_no: row.hold_no,
      member_id: row.member_id,
      member_name: row.member_name || '',
      member_level: row.member_level || '',
      note: row.note,
      created_at: row.created_at,
      items,
      item_count: items.reduce((s, it) => s + it.qty, 0),
      subtotal_cents: subtotal,
      discount_cents: discount,
      total_cents: subtotal - discount,
    };
  }

  function normalizeItems(rawItems) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) throw badRequest('购物车为空，无法继续');
    const merged = new Map();
    for (const raw of rawItems) {
      if (!raw || typeof raw !== 'object') throw badRequest('商品明细格式不正确');
      const pid = toInt(raw.product_id);
      const qty = toInt(raw.qty);
      if (!pid || pid <= 0) throw badRequest('商品明细格式不正确');
      if (!qty || qty <= 0) throw badRequest('商品数量必须大于 0');
      if (qty > 999) throw badRequest('单个商品数量过大');
      merged.set(pid, (merged.get(pid) || 0) + qty);
    }
    return Array.from(merged.entries()).map(([product_id, qty]) => ({ product_id, qty }));
  }

  function nextDailyNo(table, column, prefix, width = 4) {
    const row = db.prepare(`
      SELECT MAX(CAST(substr(${column}, ?) AS INTEGER)) AS max_seq
      FROM ${table} WHERE ${column} LIKE ?
    `).get(prefix.length + 1, `${prefix}%`);
    const next = Number(row && row.max_seq ? row.max_seq : 0) + 1;
    return String(next).padStart(width, '0');
  }

  function generateBarcode() {
    for (let attempt = 0; attempt < 30; attempt += 1) {
      const code = `69${String(Date.now()).slice(-8)}${String(Math.floor(Math.random() * 1000)).padStart(3, '0')}`;
      const exists = db.prepare('SELECT 1 AS x FROM products WHERE barcode = ?').get(code);
      if (!exists) return code;
    }
    throw new HttpError(500, '生成商品条码失败，请手动填写条码');
  }

  /* ---------- 扫码支付收款单 ---------- */
  function parseStamp(str) {
    return new Date(String(str).replace(' ', 'T'));
  }

  function mapPayment(row) {
    if (!row) return null;
    const expiresAt = parseStamp(row.expires_at).getTime();
    const remaining = row.status === 'pending' ? Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000)) : 0;
    return {
      pay_no: row.pay_no,
      amount_cents: row.amount_cents,
      mode: row.mode,
      channel: row.channel,
      auth_tail: row.auth_tail,
      status: row.status,
      order_no: row.order_no,
      created_at: row.created_at,
      paid_at: row.paid_at,
      expires_at: row.expires_at,
      expires_in: remaining,
    };
  }

  function getPaymentRow(payNo) {
    return db.prepare('SELECT * FROM payments WHERE pay_no = ?').get(payNo) || null;
  }

  /** 待支付收款单超过有效期后置为已过期，返回最新记录 */
  function refreshPayment(payNo) {
    const row = getPaymentRow(payNo);
    if (!row) return null;
    if (row.status === 'pending' && Date.now() > parseStamp(row.expires_at).getTime()) {
      db.prepare("UPDATE payments SET status = 'expired' WHERE id = ? AND status = 'pending'").run(row.id);
      row.status = 'expired';
    }
    return row;
  }

  function requestProto(req) {
    const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
    return req.socket && req.socket.encrypted ? 'https' : 'http';
  }

  /** 顾客付款页地址：携带收款单密钥 k，作为未登录访问该收款单的凭证 */
  function buildPayUrl(req, row) {
    const host = cleanText(req.headers.host || '', 80) || `localhost:${process.env.PORT || 3000}`;
    const secretPart = row.pay_secret ? `?k=${encodeURIComponent(row.pay_secret)}` : '';
    return `${requestProto(req)}://${host}/#/pay/${row.pay_no}${secretPart}`;
  }

  /**
   * 收款单对外输出：同时给出付款页地址（二维码内容 qr_text）。
   * 地址过长时退化为短码 XMPAY|单号|密钥|金额，保证二维码尺寸可控。
   */
  function paymentPayload(row, req) {
    const payUrl = row.mode === PAY_MODE_QR ? buildPayUrl(req, row) : '';
    const shortText = `XMPAY|${row.pay_no}|${row.pay_secret || ''}|${row.amount_cents}`;
    return {
      ...mapPayment(row),
      pay_url: payUrl,
      qr_text: payUrl && Buffer.byteLength(payUrl, 'utf8') <= 100 ? payUrl : shortText,
    };
  }

  /* ---------- 账号与会话 ---------- */
  function mapUser(row) {
    return { id: row.id, username: row.username, name: row.name, role: row.role };
  }

  /** 从 Authorization: Bearer <token> 解析登录态；失败返回 null */
  function readAuth(req) {
    const header = String(req.headers.authorization || '');
    const match = header.match(/^Bearer\s+([a-f0-9]{32,128})$/i);
    if (!match) return null;
    const tokenHash = hashToken(match[1]);
    const row = db.prepare(`
      SELECT s.token_hash, s.expires_at, s.last_seen_at, u.id, u.username, u.name, u.role, u.is_active
      FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?
    `).get(tokenHash);
    if (!row) return null;
    if (!row.is_active || Date.now() > parseStamp(row.expires_at).getTime()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    // 活跃会话顺延有效期，并节流回写 last_seen_at
    const now = Date.now();
    if (now - parseStamp(row.last_seen_at).getTime() > SESSION_TOUCH_MS) {
      const nextExpire = formatDateTime(new Date(now + SESSION_TTL_DAYS * 24 * 3600 * 1000));
      db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?')
        .run(formatDateTime(new Date(now)), nextExpire, tokenHash);
    }
    return { tokenHash, user: mapUser(row) };
  }

  function createSession(userId, device) {
    const token = newToken();
    const now = Date.now();
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(formatDateTime(new Date(now)));
    db.prepare(`
      INSERT INTO sessions (token_hash, user_id, device, created_at, expires_at, last_seen_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      hashToken(token), userId, cleanText(device, 120),
      formatDateTime(new Date(now)),
      formatDateTime(new Date(now + SESSION_TTL_DAYS * 24 * 3600 * 1000)),
      formatDateTime(new Date(now))
    );
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(formatDateTime(new Date(now)), userId);
    return token;
  }

  /** 无需登录即可访问的接口：登录、门店公开信息、顾客付款页（凭收款单密钥 k） */
  function publicRouteKind(method, pathname) {
    if (method === 'POST' && pathname === '/api/auth/login') return 'open';
    if (method === 'GET' && pathname === '/api/meta') return 'open';
    if (method === 'GET' && /^\/api\/payments\/[^/]+$/.test(pathname)) return 'payment';
    if (method === 'POST' && /^\/api\/payments\/[^/]+\/confirm$/.test(pathname)) return 'payment';
    return '';
  }

  function dayStats(dateStr) {
    const row = db.prepare(`
      SELECT COUNT(*) AS orders,
             COALESCE(SUM(total_cents), 0) AS revenue_cents,
             COALESCE(SUM(total_cents - cost_cents), 0) AS profit_cents,
             COALESCE(SUM(discount_cents), 0) AS discount_cents
      FROM orders WHERE status = 'completed' AND substr(created_at, 1, 10) = ?
    `).get(dateStr);
    const itemRow = db.prepare(`
      SELECT COALESCE(SUM(oi.qty), 0) AS items
      FROM order_items oi JOIN orders o ON o.id = oi.order_id
      WHERE o.status = 'completed' AND substr(o.created_at, 1, 10) = ?
    `).get(dateStr);
    const orders = Number(row.orders || 0);
    const revenue = Number(row.revenue_cents || 0);
    return {
      date: dateStr,
      orders,
      items: Number(itemRow.items || 0),
      revenue_cents: revenue,
      profit_cents: Number(row.profit_cents || 0),
      discount_cents: Number(row.discount_cents || 0),
      avg_cents: orders ? Math.round(revenue / orders) : 0,
    };
  }

  function pctChange(current, previous) {
    if (!previous) return null;
    return Math.round(((current - previous) / previous) * 1000) / 10;
  }

  function lowStockList(limit = null) {
    const sql = `
      SELECT p.id, p.name, p.emoji, p.color, p.spec, p.unit, p.stock, p.low_stock
      FROM products p WHERE p.is_active = 1 AND p.stock <= p.low_stock
      ORDER BY p.stock ASC, (p.low_stock - p.stock) DESC, p.id ASC
      ${limit ? 'LIMIT ?' : ''}
    `;
    return limit ? db.prepare(sql).all(limit) : db.prepare(sql).all();
  }

  function listOrders({ status = '', range = '7d', q = '', limit = 200 } = {}) {
    const where = [];
    const params = [];
    if (status === 'completed' || status === 'refunded') {
      where.push('o.status = ?');
      params.push(status);
    }
    const today = startOfDay(new Date());
    if (range === 'today') {
      where.push('substr(o.created_at, 1, 10) = ?');
      params.push(formatDate(today));
    } else if (range === '7d') {
      where.push('substr(o.created_at, 1, 10) >= ?');
      params.push(formatDate(addDays(today, -6)));
    } else if (range === '30d') {
      where.push('substr(o.created_at, 1, 10) >= ?');
      params.push(formatDate(addDays(today, -29)));
    }
    if (q) {
      where.push(`(o.order_no LIKE ? OR o.member_name LIKE ? OR EXISTS (
        SELECT 1 FROM order_items oi2 WHERE oi2.order_id = o.id AND oi2.product_name LIKE ?
      ))`);
      const kw = `%${q}%`;
      params.push(kw, kw, kw);
    }
    const sql = `
      SELECT o.*,
             COALESCE(SUM(oi.qty), 0) AS item_count,
             GROUP_CONCAT(oi.product_name, '、') AS item_names
      FROM orders o LEFT JOIN order_items oi ON oi.order_id = o.id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      GROUP BY o.id
      ORDER BY o.created_at DESC, o.id DESC
      LIMIT ?
    `;
    params.push(Math.min(Math.max(Number(limit) || 200, 1), 500));
    return db.prepare(sql).all(...params).map((row) => ({
      ...row,
      item_count: Number(row.item_count || 0),
      item_names: row.item_names ? String(row.item_names).split('、') : [],
    }));
  }

  async function handle(req, res, url, auth) {
    const method = req.method || 'GET';
    const pathname = url.pathname;
    const segments = pathname.split('/').filter(Boolean); // ['api', ...]
    const body = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) ? await readJsonBody(req) : {};

    // ---------- 访问控制：除登录、门店公开信息与顾客付款页外，均需登录 ----------
    const publicKind = publicRouteKind(method, pathname);
    if (!auth) {
      if (!publicKind) throw new HttpError(401, '请先登录后再操作');
      if (publicKind === 'payment') {
        // 顾客付款页不登录，但必须携带收款单创建时生成的密钥 k（作为不可猜测的凭证）
        const payNo = cleanText(segments[2] || '', 32);
        const row = getPaymentRow(payNo);
        if (!row) throw new HttpError(404, '收款单不存在或已失效');
        const secret = cleanText(url.searchParams.get('k') || body.k || '', 40);
        if (!row.pay_secret || !secret || !safeEqual(row.pay_secret, secret)) {
          throw new HttpError(401, '收款链接无效或已失效，请重新扫描收银台的收款码');
        }
      }
    }

    // ---------- 登录、会话与账号 ----------
    if (method === 'POST' && pathname === '/api/auth/login') {
      const username = cleanText(body.username, 32).toLowerCase();
      const password = String(body.password ?? '');
      if (!username || !password) throw badRequest('请输入账号和密码');
      const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
      if (!row || !verifyPassword(password, row.password_hash)) throw new HttpError(401, '账号或密码不正确');
      if (!row.is_active) throw new HttpError(403, '该账号已停用，请联系店长');
      const device = cleanText(body.device || req.headers['user-agent'] || '', 120);
      const token = createSession(row.id, device);
      return sendJson(res, 200, { token, expires_in_days: SESSION_TTL_DAYS, user: mapUser(row) });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      return sendJson(res, 200, { user: auth.user });
    }

    if (method === 'POST' && pathname === '/api/auth/logout') {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(auth.tokenHash);
      return sendJson(res, 200, { ok: true });
    }

    if (method === 'POST' && pathname === '/api/auth/password') {
      const row = db.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
      if (!row) throw new HttpError(404, '账号不存在');
      const current = String(body.current_password ?? '');
      const next = String(body.new_password ?? '');
      if (!verifyPassword(current, row.password_hash)) throw badRequest('当前密码不正确');
      if (next.length < 6 || next.length > 32) throw badRequest('新密码长度需为 6-32 位');
      if (next === current) throw badRequest('新密码不能与当前密码相同');
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hashPassword(next), row.id);
      // 修改密码后，其他设备上的登录会话全部失效，仅保留当前这台设备
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(row.id, auth.tokenHash);
      return sendJson(res, 200, { ok: true });
    }

    // ---------- 基础信息 ----------
    if (method === 'GET' && pathname === '/api/meta') {
      const categories = db.prepare('SELECT * FROM categories ORDER BY sort_order ASC, id ASC').all();
      return sendJson(res, 200, {
        store: STORE,
        categories,
        member_levels: Object.entries(LEVEL_DISCOUNT).map(([name, rate]) => ({ name, rate })),
        payment_methods: PAYMENT_METHODS.map((key) => ({ key, label: PAYMENT_LABELS[key] })),
      });
    }

    if (method === 'GET' && pathname === '/api/summary') {
      const today = dayStats(formatDate(new Date()));
      const low = lowStockList();
      const heldCount = Number(db.prepare('SELECT COUNT(*) AS c FROM held_orders').get().c || 0);
      return sendJson(res, 200, {
        store: STORE,
        today,
        low_stock_count: low.length,
        low_stock: low.slice(0, 5),
        held_count: heldCount,
        goal_cents: STORE.goal_cents,
        goal_pct: Math.min(100, Math.round((today.revenue_cents / STORE.goal_cents) * 100)),
      });
    }

    // ---------- 商品 ----------
    if (method === 'GET' && pathname === '/api/products') {
      const activeOnly = url.searchParams.get('active') === '1';
      const search = cleanText(url.searchParams.get('search') || '', 40);
      const categoryId = toInt(url.searchParams.get('category_id'));
      return sendJson(res, 200, { products: listProducts({ activeOnly, search, categoryId: categoryId || null }) });
    }

    if (method === 'POST' && pathname === '/api/products') {
      const name = cleanText(body.name, 40);
      if (!name) throw badRequest('请输入商品名称');
      const categoryId = toInt(body.category_id);
      const category = categoryId ? db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId) : null;
      if (!category) throw badRequest('请选择商品分类');

      let barcode = cleanText(body.barcode, 20);
      if (barcode) {
        if (!/^\d{6,14}$/.test(barcode)) throw badRequest('商品条码应为 6-14 位数字');
        if (db.prepare('SELECT 1 AS x FROM products WHERE barcode = ?').get(barcode)) {
          throw new HttpError(409, '该条码已绑定其他商品');
        }
      } else {
        barcode = generateBarcode();
      }

      const priceCents = parseMoneyToCents(body.price, '售价');
      const costCents = parseMoneyToCents(body.cost, '成本价');
      const stock = toInt(body.stock, 0);
      const lowStock = toInt(body.low_stock, 8);
      if (stock < 0 || stock > 999999) throw badRequest('库存数量不正确');
      if (lowStock < 0 || lowStock > 9999) throw badRequest('库存预警线不正确');
      const spec = cleanText(body.spec, 30);
      const unit = cleanText(body.unit, 6) || '件';
      const emoji = Array.from(cleanText(body.emoji, 8) || '📦').slice(0, 2).join('') || '📦';
      const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? String(body.color) : '#F3EEE6';
      const now = nowString();

      db.exec('BEGIN IMMEDIATE');
      let newId;
      try {
        const info = db.prepare(`
          INSERT INTO products (name, barcode, category_id, spec, unit, price_cents, cost_cents, stock, low_stock, emoji, color, is_active, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
        `).run(name, barcode, categoryId, spec, unit, priceCents, costCents, stock, lowStock, emoji, color, now, now);
        newId = Number(info.lastInsertRowid);
        if (stock > 0) {
          db.prepare(`
            INSERT INTO inventory_logs (product_id, product_name, type, change_qty, before_qty, after_qty, note, order_no, created_at)
            VALUES (?, ?, 'init', ?, 0, ?, '新建商品期初入库', '', ?)
          `).run(newId, name, stock, stock, now);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        if (String(err.message || '').includes('UNIQUE')) throw new HttpError(409, '商品条码已存在');
        throw err;
      }
      return sendJson(res, 201, { product: getProduct(newId) });
    }

    if (segments[0] === 'api' && segments[1] === 'products' && segments[2] && segments.length === 3) {
      const id = toInt(segments[2]);
      const existing = id ? getProduct(id) : null;
      if (!existing) throw new HttpError(404, '商品不存在');

      if (method === 'PUT') {
        const name = cleanText(body.name, 40);
        if (!name) throw badRequest('请输入商品名称');
        const categoryId = toInt(body.category_id);
        const category = categoryId ? db.prepare('SELECT id FROM categories WHERE id = ?').get(categoryId) : null;
        if (!category) throw badRequest('请选择商品分类');
        const barcode = cleanText(body.barcode, 20);
        if (!/^\d{6,14}$/.test(barcode)) throw badRequest('商品条码应为 6-14 位数字');
        const dup = db.prepare('SELECT 1 AS x FROM products WHERE barcode = ? AND id <> ?').get(barcode, id);
        if (dup) throw new HttpError(409, '该条码已绑定其他商品');
        const priceCents = parseMoneyToCents(body.price, '售价');
        const costCents = parseMoneyToCents(body.cost, '成本价');
        const lowStock = toInt(body.low_stock, existing.low_stock);
        if (lowStock < 0 || lowStock > 9999) throw badRequest('库存预警线不正确');
        const spec = cleanText(body.spec, 30);
        const unit = cleanText(body.unit, 6) || '件';
        const emoji = Array.from(cleanText(body.emoji, 8) || '📦').slice(0, 2).join('') || '📦';
        const color = /^#[0-9a-fA-F]{6}$/.test(String(body.color || '')) ? String(body.color) : existing.color;
        db.prepare(`
          UPDATE products SET name = ?, barcode = ?, category_id = ?, spec = ?, unit = ?, price_cents = ?, cost_cents = ?,
                 low_stock = ?, emoji = ?, color = ?, updated_at = ?
          WHERE id = ?
        `).run(name, barcode, categoryId, spec, unit, priceCents, costCents, lowStock, emoji, color, nowString(), id);
        return sendJson(res, 200, { product: getProduct(id) });
      }

      if (method === 'PATCH') {
        const active = body.is_active === true || body.is_active === 1 || body.is_active === '1';
        db.prepare('UPDATE products SET is_active = ?, updated_at = ? WHERE id = ?').run(active ? 1 : 0, nowString(), id);
        return sendJson(res, 200, { product: getProduct(id) });
      }
    }

    // ---------- 会员 ----------
    if (method === 'GET' && pathname === '/api/members') {
      const q = cleanText(url.searchParams.get('q') || '', 30);
      let rows;
      if (q) {
        const kw = `%${q}%`;
        rows = db.prepare('SELECT * FROM members WHERE name LIKE ? OR phone LIKE ? ORDER BY total_spent_cents DESC, id ASC').all(kw, kw);
      } else {
        rows = db.prepare('SELECT * FROM members ORDER BY total_spent_cents DESC, id ASC').all();
      }
      return sendJson(res, 200, { members: rows });
    }

    if (method === 'POST' && pathname === '/api/members') {
      const name = cleanText(body.name, 20);
      const phone = cleanText(body.phone, 11);
      const level = cleanText(body.level, 10) || '普通会员';
      if (!name) throw badRequest('请输入会员姓名');
      if (!/^1\d{10}$/.test(phone)) throw badRequest('请输入 11 位手机号码');
      if (!(level in LEVEL_DISCOUNT)) throw badRequest('会员等级不正确');
      if (db.prepare('SELECT 1 AS x FROM members WHERE phone = ?').get(phone)) {
        throw new HttpError(409, '该手机号已注册为会员');
      }
      const info = db.prepare(`
        INSERT INTO members (name, phone, level, discount_rate, points, total_spent_cents, visits, note, joined_at)
        VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?)
      `).run(name, phone, level, LEVEL_DISCOUNT[level], cleanText(body.note, 60), nowString());
      return sendJson(res, 201, { member: getMember(Number(info.lastInsertRowid)) });
    }

    if (segments[0] === 'api' && segments[1] === 'members' && segments[2] && segments.length === 3 && method === 'PUT') {
      const id = toInt(segments[2]);
      const existing = id ? getMember(id) : null;
      if (!existing) throw new HttpError(404, '会员不存在');
      const name = cleanText(body.name, 20);
      const phone = cleanText(body.phone, 11);
      const level = cleanText(body.level, 10);
      if (!name) throw badRequest('请输入会员姓名');
      if (!/^1\d{10}$/.test(phone)) throw badRequest('请输入 11 位手机号码');
      if (!(level in LEVEL_DISCOUNT)) throw badRequest('会员等级不正确');
      if (db.prepare('SELECT 1 AS x FROM members WHERE phone = ? AND id <> ?').get(phone, id)) {
        throw new HttpError(409, '该手机号已注册为会员');
      }
      db.prepare(`
        UPDATE members SET name = ?, phone = ?, level = ?, discount_rate = ?, note = ? WHERE id = ?
      `).run(name, phone, level, LEVEL_DISCOUNT[level], cleanText(body.note, 60), id);
      return sendJson(res, 200, { member: getMember(id) });
    }

    // ---------- 挂单 ----------
    if (method === 'GET' && pathname === '/api/held-orders') {
      const rows = db.prepare('SELECT id FROM held_orders ORDER BY created_at DESC, id DESC').all();
      const holds = rows.map((r) => getHeldOrder(r.id)).filter(Boolean);
      return sendJson(res, 200, { holds });
    }

    if (method === 'POST' && pathname === '/api/held-orders') {
      const items = normalizeItems(body.items);
      for (const it of items) {
        const p = getProduct(it.product_id);
        if (!p) throw badRequest('挂单中包含不存在的商品');
        if (!p.is_active) throw badRequest(`「${p.name}」已下架，无法挂单`);
      }
      let memberId = toInt(body.member_id);
      if (memberId) {
        if (!getMember(memberId)) throw badRequest('会员不存在');
      } else {
        memberId = null;
      }
      const now = new Date();
      const prefix = `GD${compactDate(now)}-`;
      const holdNo = `${prefix}${nextDailyNo('held_orders', 'hold_no', prefix, 4)}`;
      const itemCount = items.reduce((s, it) => s + it.qty, 0);
      const info = db.prepare(`
        INSERT INTO held_orders (hold_no, member_id, items_json, item_count, note, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(holdNo, memberId, JSON.stringify(items), itemCount, cleanText(body.note, 80), formatDateTime(now));
      return sendJson(res, 201, { hold: getHeldOrder(Number(info.lastInsertRowid)) });
    }

    if (segments[0] === 'api' && segments[1] === 'held-orders' && segments[2] && segments.length === 3 && method === 'DELETE') {
      const id = toInt(segments[2]);
      const existing = getHeldOrder(id);
      if (!existing) throw new HttpError(404, '挂单不存在或已取回');
      db.prepare('DELETE FROM held_orders WHERE id = ?').run(id);
      return sendJson(res, 200, { ok: true, hold: existing });
    }

    // ---------- 扫码支付 ----------
    // 说明：本地演示版用 /confirm 模拟「支付网关异步通知」，真实环境应由支付服务商回调并验签。
    if (method === 'POST' && pathname === '/api/payments') {
      const amount = toInt(body.amount_cents);
      if (!amount || amount <= 0) throw badRequest('收款金额不正确');
      if (amount > 99999999) throw badRequest('收款金额超出允许范围');
      const now = new Date();
      const prefix = `PAY${compactDate(now)}-`;
      const payNo = `${prefix}${nextDailyNo('payments', 'pay_no', prefix, 4)}`;
      db.prepare(`
        INSERT INTO payments (pay_no, amount_cents, mode, channel, auth_tail, status, created_at, expires_at, pay_secret)
        VALUES (?, ?, ?, '', '', 'pending', ?, ?, ?)
      `).run(
        payNo, amount, PAY_MODE_QR,
        formatDateTime(now), formatDateTime(new Date(now.getTime() + PAY_TTL_SECONDS * 1000)),
        newPaySecret()
      );
      return sendJson(res, 201, { payment: paymentPayload(getPaymentRow(payNo), req) });
    }

    if (segments[0] === 'api' && segments[1] === 'payments' && segments[2] && segments.length === 3 && method === 'GET') {
      const row = refreshPayment(cleanText(segments[2], 32));
      if (!row) throw new HttpError(404, '收款单不存在或已失效');
      return sendJson(res, 200, { payment: paymentPayload(row, req) });
    }

    if (segments[0] === 'api' && segments[1] === 'payments' && segments[2] && segments[3] === 'confirm' && segments.length === 4 && method === 'POST') {
      const row = refreshPayment(cleanText(segments[2], 32));
      if (!row) throw new HttpError(404, '收款单不存在或已失效');
      const channel = cleanText(body.channel, 12) || 'wechat';
      if (!['wechat', 'alipay'].includes(channel)) throw badRequest('收款渠道不正确');
      if (row.status === 'expired') throw new HttpError(409, '收款码已过期，请刷新后重试');
      if (row.status === 'cancelled') throw new HttpError(409, '收款码已取消，请重新发起收款');
      if (row.status === 'pending') {
        db.prepare("UPDATE payments SET status = 'paid', channel = ?, paid_at = ? WHERE id = ? AND status = 'pending'")
          .run(channel, nowString(), row.id);
      } else if (row.status !== 'paid' && row.status !== 'consumed') {
        throw new HttpError(409, '当前收款单状态不支持支付');
      }
      // paid / consumed 直接幂等返回，避免顾客重复点击或网络重试时报错
      return sendJson(res, 200, { payment: paymentPayload(getPaymentRow(row.pay_no), req) });
    }

    if (segments[0] === 'api' && segments[1] === 'payments' && segments[2] && segments[3] === 'cancel' && segments.length === 4 && method === 'POST') {
      const row = refreshPayment(cleanText(segments[2], 32));
      if (!row) throw new HttpError(404, '收款单不存在或已失效');
      if (row.status === 'pending' || row.status === 'expired') {
        db.prepare("UPDATE payments SET status = 'cancelled' WHERE id = ? AND status IN ('pending', 'expired')").run(row.id);
      } else if (row.status !== 'cancelled') {
        const blocked = row.status === 'consumed'
          ? '该收款单已完成收款，无法取消'
          : row.status === 'refunded'
            ? '该收款单已退款，无法取消'
            : '收款单已支付，无法取消';
        throw new HttpError(409, blocked);
      }
      return sendJson(res, 200, { payment: paymentPayload(getPaymentRow(row.pay_no), req) });
    }

    // ---------- 订单 ----------
    if (method === 'GET' && pathname === '/api/orders') {
      const orders = listOrders({
        status: cleanText(url.searchParams.get('status') || '', 12),
        range: cleanText(url.searchParams.get('range') || '7d', 10),
        q: cleanText(url.searchParams.get('q') || '', 40),
        limit: toInt(url.searchParams.get('limit'), 200),
      });
      return sendJson(res, 200, { orders });
    }

    if (method === 'POST' && pathname === '/api/orders') {
      const items = normalizeItems(body.items);
      const paymentMethod = cleanText(body.payment_method, 12);
      const isScanPay = paymentMethod === 'scan';
      if (!PAYMENT_METHODS.includes(paymentMethod) && !isScanPay) throw badRequest('请选择正确的收款方式');

      let member = null;
      const memberId = toInt(body.member_id);
      if (memberId) {
        member = getMember(memberId);
        if (!member) throw badRequest('会员不存在，请重新选择');
      }

      const lines = [];
      let subtotal = 0;
      let cost = 0;
      for (const it of items) {
        const p = getProduct(it.product_id);
        if (!p) throw badRequest('订单中包含不存在的商品');
        if (!p.is_active) throw badRequest(`「${p.name}」已下架，请从购物车移除`);
        if (p.stock < it.qty) {
          throw new HttpError(409, `「${p.name}」库存不足，当前仅剩 ${p.stock} ${p.unit}`);
        }
        const lineTotal = p.price_cents * it.qty;
        subtotal += lineTotal;
        cost += p.cost_cents * it.qty;
        lines.push({ product: p, qty: it.qty, lineTotal });
      }

      const discount = member ? Math.round(subtotal * (1 - Number(member.discount_rate))) : 0;
      const total = subtotal - discount;

      // 扫码支付：被扫（扫描顾客付款码）或主扫（顾客已扫收银台收款码）
      // 无论哪种方式，订单的 payment_method 最终都落到 微信支付 / 支付宝，便于按渠道统计营收
      let finalMethod = paymentMethod;
      let payMode = '';
      let payChannel = '';
      let payNo = '';
      let payTail = '';
      let qrPayment = null;
      if (isScanPay) {
        const payCode = cleanText(body.pay_code, 32).replace(/\s+/g, '');
        const qrNo = cleanText(body.pay_no, 32);
        payMode = 'scan';
        if (payCode) {
          if (!/^\d{16,24}$/.test(payCode)) throw badRequest('付款码格式不正确，请重新扫描顾客的付款码');
          // 与主流付款码规则一致：25~30 开头为支付宝，其余（10~15 开头）为微信支付
          payChannel = /^(2[5-9]|30)/.test(payCode) ? 'alipay' : 'wechat';
          finalMethod = payChannel;
          payTail = payCode.slice(-4);
        } else if (qrNo) {
          qrPayment = refreshPayment(qrNo);
          if (!qrPayment || qrPayment.mode !== PAY_MODE_QR) throw new HttpError(404, '收款单不存在，请重新生成收款码');
          if (qrPayment.status === 'pending') throw new HttpError(409, '尚未收到顾客付款，请等待支付完成');
          if (qrPayment.status === 'expired') throw new HttpError(409, '收款码已过期，请刷新后重试');
          if (qrPayment.status === 'cancelled') throw new HttpError(409, '该收款码已取消，请重新发起收款');
          if (qrPayment.status === 'refunded') throw new HttpError(409, '该笔收款已退款，请重新发起收款');
          if (qrPayment.status !== 'paid') throw new HttpError(409, '该笔收款已使用，请勿重复提交');
          if (qrPayment.amount_cents !== total) {
            throw new HttpError(409, `实付金额 ¥${(qrPayment.amount_cents / 100).toFixed(2)} 与本单应收 ¥${(total / 100).toFixed(2)} 不一致，请重新发起收款`);
          }
          payChannel = qrPayment.channel || 'wechat';
          finalMethod = payChannel;
          payNo = qrPayment.pay_no;
        } else {
          throw badRequest('请扫描顾客付款码，或让顾客扫描收款码完成支付');
        }
      }

      let received = total;
      if (paymentMethod === 'cash') {
        if (body.received !== undefined && body.received !== null && body.received !== '') {
          received = parseMoneyToCents(body.received, '实收金额');
          if (received < total) throw badRequest(`实收金额不足，还差 ¥${((total - received) / 100).toFixed(2)}`);
        }
      }
      const change = Math.max(0, received - total);
      const pointsEarned = member ? Math.floor(total / 100) : 0;
      const now = new Date();
      const nowStamp = formatDateTime(now);
      const prefix = `XS${compactDate(now)}-`;
      if (payMode === 'scan' && !qrPayment) {
        // 被扫：为这笔付款码交易生成收款单号，收款记录与订单一一对应
        const payPrefix = `PAY${compactDate(now)}-`;
        payNo = `${payPrefix}${nextDailyNo('payments', 'pay_no', payPrefix, 4)}`;
      }

      db.exec('BEGIN IMMEDIATE');
      let orderId;
      let orderNo;
      try {
        orderNo = `${prefix}${nextDailyNo('orders', 'order_no', prefix, 4)}`;
        const cashierName = cleanText(auth && auth.user ? auth.user.name : '', 20);
        const info = db.prepare(`
          INSERT INTO orders (order_no, member_id, member_name, cashier_name, subtotal_cents, discount_cents, total_cents, cost_cents,
                              payment_method, pay_mode, pay_channel, pay_no, pay_tail, received_cents, change_cents,
                              points_earned, status, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'completed', ?, ?)
        `).run(
          orderNo, member ? member.id : null, member ? member.name : '', cashierName, subtotal, discount, total, cost,
          finalMethod, payMode, payMode ? payChannel : '', payNo, payTail, received, change,
          pointsEarned, cleanText(body.note, 100), nowStamp
        );
        orderId = Number(info.lastInsertRowid);

        if (payMode === 'scan') {
          if (qrPayment) {
            const done = db.prepare("UPDATE payments SET status = 'consumed', order_id = ?, order_no = ?, channel = ? WHERE id = ? AND status = 'paid'")
              .run(orderId, orderNo, payChannel, qrPayment.id);
            if (Number(done.changes) !== 1) throw new Error('收款单状态已变化');
          } else {
            db.prepare(`
              INSERT INTO payments (pay_no, amount_cents, mode, channel, auth_tail, status, order_id, order_no, created_at, paid_at, expires_at)
              VALUES (?, ?, 'code', ?, ?, 'consumed', ?, ?, ?, ?, ?)
            `).run(payNo, total, payChannel, payTail, orderId, orderNo, nowStamp, nowStamp, nowStamp);
          }
        }

        const insertItem = db.prepare(`
          INSERT INTO order_items (order_id, product_id, product_name, product_emoji, product_color, spec, unit,
                                   unit_price_cents, cost_cents, qty, line_total_cents)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        const updateStock = db.prepare('UPDATE products SET stock = stock - ?, updated_at = ? WHERE id = ?');
        const insertLog = db.prepare(`
          INSERT INTO inventory_logs (product_id, product_name, type, change_qty, before_qty, after_qty, note, order_no, created_at)
          VALUES (?, ?, 'sale', ?, ?, ?, '销售出库', ?, ?)
        `);

        for (const line of lines) {
          const p = line.product;
          insertItem.run(
            orderId, p.id, p.name, p.emoji, p.color, p.spec, p.unit,
            p.price_cents, p.cost_cents, line.qty, line.lineTotal
          );
          updateStock.run(line.qty, nowStamp, p.id);
          insertLog.run(p.id, p.name, -line.qty, p.stock, p.stock - line.qty, orderNo, nowStamp);
        }

        if (member) {
          db.prepare(`
            UPDATE members SET points = points + ?, total_spent_cents = total_spent_cents + ?, visits = visits + 1 WHERE id = ?
          `).run(pointsEarned, total, member.id);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        // 主扫已收款但下单失败（例如库存刚被其他订单扣完）：自动原路退回，避免钱货不一致
        if (qrPayment && qrPayment.status === 'paid') {
          try {
            db.prepare("UPDATE payments SET status = 'refunded' WHERE id = ? AND status = 'paid'").run(qrPayment.id);
          } catch (e) { /* ignore */ }
        }
        throw err;
      }
      return sendJson(res, 201, { order: getOrderDetail(orderId) });
    }

    if (segments[0] === 'api' && segments[1] === 'orders' && segments[2] && segments.length === 3 && method === 'GET') {
      const id = toInt(segments[2]);
      const order = id ? getOrderDetail(id) : null;
      if (!order) throw new HttpError(404, '订单不存在');
      return sendJson(res, 200, { order });
    }

    if (segments[0] === 'api' && segments[1] === 'orders' && segments[2] && segments[3] === 'refund' && segments.length === 4 && method === 'POST') {
      const id = toInt(segments[2]);
      const order = id ? getOrderDetail(id) : null;
      if (!order) throw new HttpError(404, '订单不存在');
      if (order.status === 'refunded') throw new HttpError(409, '该订单已退款，请勿重复操作');
      if (order.status !== 'completed') throw new HttpError(409, '当前订单状态不支持退款');

      const nowStamp = nowString();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare("UPDATE orders SET status = 'refunded', refunded_at = ? WHERE id = ?").run(nowStamp, id);
        // 扫码支付的订单同步把收款单置为已退回，顾客付款页会显示「该笔收款已退回」且不可再次核销
        db.prepare("UPDATE payments SET status = 'refunded' WHERE order_id = ? AND status = 'consumed'").run(id);
        const updateStock = db.prepare('UPDATE products SET stock = stock + ?, updated_at = ? WHERE id = ?');
        const insertLog = db.prepare(`
          INSERT INTO inventory_logs (product_id, product_name, type, change_qty, before_qty, after_qty, note, order_no, created_at)
          VALUES (?, ?, 'refund', ?, ?, ?, '订单退款，库存回补', ?, ?)
        `);
        for (const item of order.items) {
          if (!item.product_id) continue;
          const p = getProduct(item.product_id);
          if (!p) continue;
          const after = p.stock + item.qty;
          updateStock.run(item.qty, nowStamp, p.id);
          insertLog.run(p.id, p.name, item.qty, p.stock, after, order.order_no, nowStamp);
        }
        if (order.member_id) {
          db.prepare(`
            UPDATE members
            SET points = MAX(0, points - ?),
                total_spent_cents = MAX(0, total_spent_cents - ?),
                visits = MAX(0, visits - 1)
            WHERE id = ?
          `).run(order.points_earned, order.total_cents, order.member_id);
        }
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 200, { order: getOrderDetail(id) });
    }

    // ---------- 库存 ----------
    if (method === 'GET' && pathname === '/api/inventory/logs') {
      const limit = Math.min(Math.max(toInt(url.searchParams.get('limit'), 40), 1), 200);
      const logs = db.prepare('SELECT * FROM inventory_logs ORDER BY created_at DESC, id DESC LIMIT ?').all(limit);
      return sendJson(res, 200, { logs });
    }

    if (method === 'POST' && pathname === '/api/inventory/adjust') {
      const productId = toInt(body.product_id);
      const product = productId ? getProduct(productId) : null;
      if (!product) throw new HttpError(404, '商品不存在');
      const type = cleanText(body.type, 10);
      if (!['in', 'out', 'adjust'].includes(type)) throw badRequest('请选择正确的库存调整类型');
      const quantity = toInt(body.quantity);
      if (quantity === null || quantity === undefined || !Number.isFinite(quantity)) throw badRequest('请输入正确的数量');
      if (type !== 'adjust' && quantity <= 0) throw badRequest('数量必须大于 0');
      if (type === 'adjust' && quantity < 0) throw badRequest('盘点数量不能为负数');
      if (quantity > 999999) throw badRequest('数量超出允许范围');

      const before = product.stock;
      let after;
      if (type === 'in') after = before + quantity;
      else if (type === 'out') after = before - quantity;
      else after = quantity;
      if (after < 0) throw new HttpError(409, `库存不足，当前仅剩 ${before} ${product.unit}`);
      const change = after - before;
      if (type === 'adjust' && change === 0) throw badRequest('盘点数量与当前库存一致，无需调整');

      const noteDefault = type === 'in' ? '手动入库' : type === 'out' ? '手动出库' : '库存盘点';
      const note = cleanText(body.note, 80) || noteDefault;
      const nowStamp = nowString();
      db.exec('BEGIN IMMEDIATE');
      let logId;
      try {
        db.prepare('UPDATE products SET stock = ?, updated_at = ? WHERE id = ?').run(after, nowStamp, productId);
        const info = db.prepare(`
          INSERT INTO inventory_logs (product_id, product_name, type, change_qty, before_qty, after_qty, note, order_no, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
        `).run(productId, product.name, type, change, before, after, note, nowStamp);
        logId = Number(info.lastInsertRowid);
        db.exec('COMMIT');
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
      return sendJson(res, 200, {
        product: getProduct(productId),
        log: db.prepare('SELECT * FROM inventory_logs WHERE id = ?').get(logId),
      });
    }

    // ---------- 经营看板 ----------
    if (method === 'GET' && pathname === '/api/dashboard') {
      const rangeParam = toInt(url.searchParams.get('range'), 7);
      const rangeDays = [7, 14, 30].includes(rangeParam) ? rangeParam : 7;
      const todayDate = new Date();
      const todayStr = formatDate(todayDate);
      const yesterdayStr = formatDate(addDays(todayDate, -1));
      const today = dayStats(todayStr);
      const yesterday = dayStats(yesterdayStr);

      const start = startOfDay(todayDate);
      const fromStr = formatDate(addDays(start, -(rangeDays - 1)));
      const seriesRows = db.prepare(`
        SELECT substr(created_at, 1, 10) AS day,
               COUNT(*) AS orders,
               COALESCE(SUM(total_cents), 0) AS revenue_cents,
               COALESCE(SUM(total_cents - cost_cents), 0) AS profit_cents
        FROM orders
        WHERE status = 'completed' AND substr(created_at, 1, 10) BETWEEN ? AND ?
        GROUP BY substr(created_at, 1, 10)
      `).all(fromStr, todayStr);
      const seriesMap = new Map(seriesRows.map((r) => [r.day, r]));
      const weekdayNames = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
      const series = [];
      for (let i = rangeDays - 1; i >= 0; i -= 1) {
        const d = addDays(start, -i);
        const ds = formatDate(d);
        const row = seriesMap.get(ds);
        series.push({
          date: ds,
          label: `${d.getMonth() + 1}/${d.getDate()}`,
          weekday: weekdayNames[d.getDay()],
          orders: row ? Number(row.orders) : 0,
          revenue_cents: row ? Number(row.revenue_cents) : 0,
          profit_cents: row ? Number(row.profit_cents) : 0,
        });
      }

      const rangeTotals = series.reduce((acc, s) => {
        acc.revenue_cents += s.revenue_cents;
        acc.orders += s.orders;
        acc.profit_cents += s.profit_cents;
        return acc;
      }, { revenue_cents: 0, orders: 0, profit_cents: 0 });

      const paymentRows = db.prepare(`
        SELECT payment_method, COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS amount_cents
        FROM orders WHERE status = 'completed' AND substr(created_at, 1, 10) BETWEEN ? AND ?
        GROUP BY payment_method
      `).all(fromStr, todayStr);
      const paymentMap = new Map(paymentRows.map((r) => [r.payment_method, r]));
      const payments = PAYMENT_METHODS.map((key) => {
        const row = paymentMap.get(key);
        const amount = row ? Number(row.amount_cents) : 0;
        return {
          method: key,
          label: PAYMENT_LABELS[key],
          orders: row ? Number(row.orders) : 0,
          amount_cents: amount,
          pct: rangeTotals.revenue_cents ? Math.round((amount / rangeTotals.revenue_cents) * 1000) / 10 : 0,
        };
      });

      const topProducts = db.prepare(`
        SELECT oi.product_id, oi.product_name AS name, oi.product_emoji AS emoji,
               COALESCE(MAX(p.color), '#F3EEE6') AS color,
               SUM(oi.qty) AS qty, SUM(oi.line_total_cents) AS revenue_cents
        FROM order_items oi JOIN orders o ON o.id = oi.order_id
        LEFT JOIN products p ON p.id = oi.product_id
        WHERE o.status = 'completed' AND substr(o.created_at, 1, 10) BETWEEN ? AND ?
        GROUP BY oi.product_id, oi.product_name, oi.product_emoji
        ORDER BY qty DESC, revenue_cents DESC
        LIMIT 5
      `).all(fromStr, todayStr).map((r) => ({ ...r, qty: Number(r.qty), revenue_cents: Number(r.revenue_cents) }));

      return sendJson(res, 200, {
        range_days: rangeDays,
        today: {
          ...today,
          yesterday,
          vs_yesterday: {
            revenue_pct: pctChange(today.revenue_cents, yesterday.revenue_cents),
            orders_pct: pctChange(today.orders, yesterday.orders),
            avg_pct: pctChange(today.avg_cents, yesterday.avg_cents),
            profit_pct: pctChange(today.profit_cents, yesterday.profit_cents),
          },
        },
        range: {
          days: rangeDays,
          from: fromStr,
          to: todayStr,
          ...rangeTotals,
          avg_daily_cents: Math.round(rangeTotals.revenue_cents / rangeDays),
          series,
          payments,
          top_products: topProducts,
        },
        low_stock: lowStockList(6),
        recent_orders: listOrders({ range: 'all', limit: 6 }),
      });
    }

    throw new HttpError(404, '接口不存在');
  }

  return async function apiHandler(req, res, url) {
    try {
      const auth = readAuth(req);
      await handle(req, res, url, auth);
    } catch (err) {
      if (res.headersSent) {
        try { res.end(); } catch (e) { /* ignore */ }
        return;
      }
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error('[API ERROR]', err);
        sendJson(res, 500, { error: '服务器开小差了，请稍后再试' });
      }
    }
  };
}

module.exports = { createApi, STORE, PAYMENT_LABELS };
