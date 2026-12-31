'use strict';

const { formatDateTime, formatDate, compactDate, addDays, pad2 } = require('./helpers');

const CATEGORIES = [
  { name: '饮料', emoji: '🥤', color: '#FFE7D6' },
  { name: '零食', emoji: '🍪', color: '#FFF0C9' },
  { name: '方便速食', emoji: '🍜', color: '#FFE3DC' },
  { name: '乳品烘焙', emoji: '🥛', color: '#E8F1FF' },
  { name: '日用百货', emoji: '🧴', color: '#E7F3EC' },
  { name: '酒水', emoji: '🍻', color: '#F3E8FF' },
  { name: '文具', emoji: '✏️', color: '#E5F4F7' },
];

const PRODUCTS = [
  // 饮料
  { name: '农夫山泉 饮用天然水', barcode: '6921168509256', category: '饮料', spec: '550ml', unit: '瓶', price: 2.0, cost: 1.2, stock: 46, low: 12, emoji: '💧', color: '#E3F2FD', weight: 9 },
  { name: '可口可乐 汽水', barcode: '6928804011159', category: '饮料', spec: '500ml', unit: '瓶', price: 3.5, cost: 2.3, stock: 32, low: 12, emoji: '🥤', color: '#FFE3E0', weight: 8 },
  { name: '元气森林 白桃气泡水', barcode: '6970399920001', category: '饮料', spec: '480ml', unit: '瓶', price: 5.5, cost: 3.7, stock: 18, low: 8, emoji: '🍑', color: '#FFE8EF', weight: 4 },
  { name: '康师傅 冰红茶', barcode: '6920698400637', category: '饮料', spec: '500ml', unit: '瓶', price: 4.0, cost: 2.6, stock: 9, low: 12, emoji: '🍋', color: '#FFF3D6', weight: 6 },
  { name: '东方树叶 茉莉花茶', barcode: '6920698430011', category: '饮料', spec: '500ml', unit: '瓶', price: 5.0, cost: 3.3, stock: 0, low: 8, emoji: '🍵', color: '#E6F4EA', weight: 3 },
  { name: '脉动 维生素饮料', barcode: '6902538005141', category: '饮料', spec: '600ml', unit: '瓶', price: 5.0, cost: 3.4, stock: 14, low: 8, emoji: '🍈', color: '#E8F7E4', weight: 4 },
  // 零食
  { name: '乐事 薯片原味', barcode: '6924743915848', category: '零食', spec: '70g', unit: '袋', price: 7.0, cost: 4.6, stock: 20, low: 8, emoji: '🥔', color: '#FFF1C9', weight: 6 },
  { name: '奥利奥 夹心饼干', barcode: '6901668005356', category: '零食', spec: '116g', unit: '盒', price: 8.5, cost: 5.6, stock: 15, low: 6, emoji: '🍪', color: '#E8E3FF', weight: 5 },
  { name: '卫龙 辣条大面筋', barcode: '6935284400019', category: '零食', spec: '106g', unit: '袋', price: 5.0, cost: 3.1, stock: 5, low: 10, emoji: '🌶️', color: '#FFE1DA', weight: 6 },
  { name: '旺旺 仙贝', barcode: '6920210700007', category: '零食', spec: '84g', unit: '袋', price: 6.5, cost: 4.0, stock: 22, low: 8, emoji: '🍘', color: '#FFF0D9', weight: 4 },
  { name: '德芙 丝滑牛奶巧克力', barcode: '6902265114345', category: '零食', spec: '43g', unit: '条', price: 9.9, cost: 6.5, stock: 14, low: 6, emoji: '🍫', color: '#F1E1D5', weight: 4 },
  { name: '洽洽 香瓜子', barcode: '6924187820005', category: '零食', spec: '108g', unit: '袋', price: 7.5, cost: 4.8, stock: 4, low: 8, emoji: '🌻', color: '#FFF4CC', weight: 4 },
  // 方便速食
  { name: '康师傅 红烧牛肉面', barcode: '6920698400415', category: '方便速食', spec: '104g', unit: '桶', price: 4.5, cost: 2.9, stock: 28, low: 12, emoji: '🍜', color: '#FFE4D4', weight: 7 },
  { name: '统一 老坛酸菜牛肉面', barcode: '6925303721466', category: '方便速食', spec: '121g', unit: '桶', price: 4.5, cost: 2.9, stock: 24, low: 12, emoji: '🍲', color: '#F3E8D8', weight: 5 },
  { name: '双汇 王中王火腿肠', barcode: '6902890021337', category: '方便速食', spec: '60g', unit: '根', price: 2.5, cost: 1.5, stock: 38, low: 15, emoji: '🌭', color: '#FFE8DC', weight: 6 },
  { name: '自热米饭 香菇滑鸡', barcode: '6970123450016', category: '方便速食', spec: '260g', unit: '盒', price: 16.9, cost: 11.2, stock: 6, low: 6, emoji: '🍚', color: '#EDE7DB', weight: 2 },
  { name: '乡巴佬 卤蛋', barcode: '6934567890123', category: '方便速食', spec: '35g', unit: '个', price: 2.0, cost: 1.1, stock: 35, low: 15, emoji: '🥚', color: '#F7EBD9', weight: 5 },
  // 乳品烘焙
  { name: '伊利 纯牛奶', barcode: '6907992500103', category: '乳品烘焙', spec: '250ml', unit: '盒', price: 3.5, cost: 2.4, stock: 30, low: 12, emoji: '🥛', color: '#E7F1FF', weight: 7 },
  { name: '蒙牛 风味酸奶', barcode: '6923644270002', category: '乳品烘焙', spec: '200g', unit: '杯', price: 4.5, cost: 2.9, stock: 16, low: 8, emoji: '🥣', color: '#F0F0FF', weight: 4 },
  { name: '达利园 法式小面包', barcode: '6911988000015', category: '乳品烘焙', spec: '200g', unit: '袋', price: 8.0, cost: 5.0, stock: 10, low: 8, emoji: '🍞', color: '#FFEFD8', weight: 5 },
  { name: '桃李 手撕面包', barcode: '6925856500016', category: '乳品烘焙', spec: '400g', unit: '袋', price: 7.5, cost: 4.5, stock: 7, low: 8, emoji: '🥐', color: '#FFE9CC', weight: 4 },
  // 日用百货
  { name: '心相印 抽纸', barcode: '6903244950034', category: '日用百货', spec: '3层100抽', unit: '包', price: 3.5, cost: 2.0, stock: 26, low: 10, emoji: '🧻', color: '#EAF4F1', weight: 5 },
  { name: '舒肤佳 香皂', barcode: '6903148046024', category: '日用百货', spec: '115g', unit: '块', price: 6.5, cost: 4.1, stock: 18, low: 6, emoji: '🧼', color: '#E7F2FF', weight: 2 },
  { name: '黑人 牙膏', barcode: '6920354818038', category: '日用百货', spec: '120g', unit: '支', price: 9.9, cost: 6.2, stock: 12, low: 6, emoji: '🪥', color: '#E6F4F8', weight: 2 },
  { name: '南孚 5号电池', barcode: '6903148200010', category: '日用百货', spec: '2粒装', unit: '卡', price: 6.0, cost: 3.6, stock: 5, low: 8, emoji: '🔋', color: '#FDECC8', weight: 2 },
  // 酒水
  { name: '青岛啤酒 经典', barcode: '6901035600021', category: '酒水', spec: '500ml', unit: '罐', price: 5.5, cost: 3.6, stock: 24, low: 10, emoji: '🍺', color: '#F5F0D8', weight: 5 },
  { name: '江小白 果立方', barcode: '6959843600016', category: '酒水', spec: '168ml', unit: '瓶', price: 16.8, cost: 10.8, stock: 9, low: 6, emoji: '🍾', color: '#E8F3E8', weight: 2 },
  { name: '中国劲酒', barcode: '6920340700017', category: '酒水', spec: '125ml', unit: '瓶', price: 18.0, cost: 12.0, stock: 6, low: 6, emoji: '🍶', color: '#F3E9DC', weight: 2 },
  // 文具
  { name: '晨光 中性笔', barcode: '6932717200011', category: '文具', spec: '0.5mm 黑色', unit: '支', price: 2.0, cost: 0.9, stock: 48, low: 15, emoji: '🖊️', color: '#E9EEF9', weight: 4 },
  { name: '得力 笔记本', barcode: '6921734900011', category: '文具', spec: 'A5 / 60页', unit: '本', price: 6.0, cost: 3.4, stock: 17, low: 8, emoji: '📒', color: '#FFF0E0', weight: 2 },
  { name: '晨光 套尺四件套', barcode: '6932717200080', category: '文具', spec: '15cm', unit: '套', price: 4.5, cost: 2.4, stock: 11, low: 5, emoji: '📐', color: '#E4F2F7', weight: 1 },
];

const MEMBERS = [
  { name: '陈阿姨', phone: '13800138001', level: '金卡会员', points: 520, note: '爱买无糖茶饮', joined: '2025-03-12' },
  { name: '王先生', phone: '13900139002', level: '银卡会员', points: 300, note: '常备矿泉水', joined: '2025-05-08' },
  { name: '周小满', phone: '13700137003', level: '普通会员', points: 80, note: '', joined: '2026-01-15' },
  { name: '李奶奶', phone: '13600136004', level: '金卡会员', points: 460, note: '常买面包和牛奶', joined: '2025-02-20' },
  { name: '刘同学', phone: '13500135005', level: '普通会员', points: 36, note: '放学后来买零食', joined: '2026-09-01' },
  { name: '张女士', phone: '13400134006', level: '银卡会员', points: 210, note: '', joined: '2025-11-02' },
  { name: '赵师傅', phone: '13300133007', level: '普通会员', points: 96, note: '夜班常客', joined: '2026-04-18' },
];

const LEVEL_DISCOUNT = {
  '普通会员': 0.98,
  '银卡会员': 0.95,
  '金卡会员': 0.92,
};

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedDatabase(db) {
  const rng = mulberry32(20261231);
  const now = new Date();

  const insertCategory = db.prepare('INSERT INTO categories (name, emoji, color, sort_order) VALUES (?, ?, ?, ?)');
  const categoryIds = {};
  CATEGORIES.forEach((cat, idx) => {
    const info = insertCategory.run(cat.name, cat.emoji, cat.color, idx + 1);
    categoryIds[cat.name] = Number(info.lastInsertRowid);
  });

  const insertProduct = db.prepare(`
    INSERT INTO products (name, barcode, category_id, spec, unit, price_cents, cost_cents, stock, low_stock, emoji, color, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const createdStamp = formatDateTime(addDays(now, -30));
  const products = PRODUCTS.map((p) => {
    const info = insertProduct.run(
      p.name, p.barcode, categoryIds[p.category], p.spec, p.unit,
      Math.round(p.price * 100), Math.round(p.cost * 100), p.stock, p.low, p.emoji, p.color,
      createdStamp, createdStamp
    );
    return { ...p, id: Number(info.lastInsertRowid), price_cents: Math.round(p.price * 100), cost_cents: Math.round(p.cost * 100) };
  });

  const insertMember = db.prepare(`
    INSERT INTO members (name, phone, level, discount_rate, points, total_spent_cents, visits, note, joined_at)
    VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?)
  `);
  const members = MEMBERS.map((m) => {
    const info = insertMember.run(m.name, m.phone, m.level, LEVEL_DISCOUNT[m.level], m.points, m.note, `${m.joined} 10:00:00`);
    return { ...m, id: Number(info.lastInsertRowid), discount_rate: LEVEL_DISCOUNT[m.level], total_spent_cents: 0 };
  });

  // 库存流水：与当前库存保持前后衔接，便于演示
  const insertLog = db.prepare(`
    INSERT INTO inventory_logs (product_id, product_name, type, change_qty, before_qty, after_qty, note, order_no, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?)
  `);
  const logSeeds = [
    { name: '农夫山泉 饮用天然水', type: 'in', before: 22, change: 24, note: '供应商日常补货', minutesAgo: 35 },
    { name: '卫龙 辣条大面筋', type: 'out', before: 7, change: -2, note: '包装破损，报损出库', minutesAgo: 128 },
    { name: '心相印 抽纸', type: 'in', before: 14, change: 12, note: '生活用品补货', minutesAgo: 60 * 26 },
    { name: '康师傅 冰红茶', type: 'adjust', before: 12, change: -3, note: '月度盘点差异', minutesAgo: 60 * 30 },
    { name: '青岛啤酒 经典', type: 'in', before: 0, change: 24, note: '周末备货入库', minutesAgo: 60 * 50 },
    { name: '达利园 法式小面包', type: 'in', before: 4, change: 6, note: '烘焙品类补货', minutesAgo: 60 * 74 },
  ];
  logSeeds.forEach((log) => {
    const product = products.find((p) => p.name === log.name);
    if (!product) return;
    const after = log.before + log.change;
    const when = new Date(now.getTime() - log.minutesAgo * 60 * 1000);
    insertLog.run(product.id, product.name, log.type, log.change, log.before, after, log.note, formatDateTime(when));
  });

  // 挂单示例
  const holdItems = [
    { product_id: products[0].id, qty: 2 },
    { product_id: products[12].id, qty: 1 },
    { product_id: products[14].id, qty: 2 },
  ];
  const holdInfo = db.prepare(`
    INSERT INTO held_orders (hold_no, member_id, items_json, item_count, note, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    `GD${compactDate(now)}-0001`,
    members[1].id,
    JSON.stringify(holdItems),
    holdItems.reduce((s, i) => s + i.qty, 0),
    '顾客去取车，稍后回来',
    formatDateTime(new Date(now.getTime() - 18 * 60 * 1000))
  );

  // 生成近 30 天订单，让看板与订单页在首次打开时就有真实感
  const weightedPool = [];
  products.forEach((p) => {
    for (let i = 0; i < p.weight; i += 1) weightedPool.push(p);
  });

  const insertOrder = db.prepare(`
    INSERT INTO orders (order_no, member_id, member_name, subtotal_cents, discount_cents, total_cents, cost_cents, payment_method, received_cents, change_cents, points_earned, status, note, created_at, refunded_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, ?)
  `);
  const insertOrderItem = db.prepare(`
    INSERT INTO order_items (order_id, product_id, product_name, product_emoji, product_color, spec, unit, unit_price_cents, cost_cents, qty, line_total_cents)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateMemberStats = db.prepare(`
    UPDATE members SET points = points + ?, total_spent_cents = total_spent_cents + ?, visits = visits + 1 WHERE id = ?
  `);

  const paymentMethods = ['wechat', 'alipay', 'cash', 'card'];
  const paymentWeights = [0.45, 0.24, 0.23, 0.08];

  function pickPayment() {
    const r = rng();
    let acc = 0;
    for (let i = 0; i < paymentMethods.length; i += 1) {
      acc += paymentWeights[i];
      if (r <= acc) return paymentMethods[i];
    }
    return 'wechat';
  }

  let refundedMarked = false;

  for (let dayOffset = 29; dayOffset >= 0; dayOffset -= 1) {
    const day = addDays(now, -dayOffset);
    const datePart = formatDate(day);
    const isToday = dayOffset === 0;
    const orderCount = isToday ? 10 : 7 + Math.floor(rng() * 6); // 今日 10 单，历史每日 7-12 单
    const timePoints = [];

    if (isToday) {
      const todayStart = new Date(day);
      todayStart.setHours(0, 0, 0, 0);
      const endMs = Math.max(todayStart.getTime(), now.getTime() - 3 * 60 * 1000);
      const startMs = Math.max(todayStart.getTime(), endMs - 8 * 60 * 60 * 1000);
      for (let i = 0; i < orderCount; i += 1) {
        const ratio = (i + 0.25 + rng() * 0.5) / orderCount;
        timePoints.push(new Date(startMs + ratio * (endMs - startMs)));
      }
    } else {
      const used = new Set();
      while (timePoints.length < orderCount) {
        const minute = 8 * 60 + Math.floor(rng() * (13 * 60 + 30)); // 08:00 - 21:30
        if (used.has(minute)) continue;
        used.add(minute);
        const t = new Date(day);
        t.setHours(Math.floor(minute / 60), minute % 60, Math.floor(rng() * 60), 0);
        timePoints.push(t);
      }
    }
    timePoints.sort((a, b) => a - b);

    let seq = 0;
    for (const time of timePoints) {
      seq += 1;
      const createdAt = formatDateTime(time);
      let orderNo = `XS${compactDate(day)}-${String(seq).padStart(4, '0')}`;

      // 选出 1-4 种不重复商品
      const wantedKinds = 1 + Math.floor(rng() * 3.4);
      const chosen = new Map();
      let guard = 0;
      while (chosen.size < Math.min(wantedKinds, 4) && guard < 40) {
        guard += 1;
        const candidate = weightedPool[Math.floor(rng() * weightedPool.length)];
        if (chosen.has(candidate.id)) continue;
        let qty = 1;
        const qr = rng();
        if (qr > 0.8) qty = 2;
        if (qr > 0.95) qty = 3;
        chosen.set(candidate.id, qty);
      }

      const items = Array.from(chosen.entries()).map(([productId, qty]) => {
        const p = products.find((item) => item.id === productId);
        return { product: p, qty };
      });

      const member = rng() < 0.44 ? members[Math.floor(rng() * members.length)] : null;
      const paymentMethod = pickPayment();
      const subtotal = items.reduce((s, it) => s + it.product.price_cents * it.qty, 0);
      const discount = member ? Math.round(subtotal * (1 - member.discount_rate)) : 0;
      const total = subtotal - discount;
      const cost = items.reduce((s, it) => s + it.product.cost_cents * it.qty, 0);
      const points = member ? Math.floor(total / 100) : 0;

      let received = total;
      if (paymentMethod === 'cash') {
        const rounded = Math.ceil(total / 1000) * 1000;
        received = rng() < 0.78 ? Math.max(rounded, 1000) : total;
        if (received < total) received = total;
      }
      const change = received - total;

      // 4 天前标记一笔退款订单，演示售后状态
      const isRefunded = !refundedMarked && dayOffset === 4 && seq === 2;
      const status = isRefunded ? 'refunded' : 'completed';
      const refundedAt = isRefunded ? formatDateTime(new Date(time.getTime() + 22 * 60 * 1000)) : null;
      if (isRefunded) refundedMarked = true;

      const orderInfo = insertOrder.run(
        orderNo,
        member ? member.id : null,
        member ? member.name : '',
        subtotal, discount, total, cost, paymentMethod, received, change, points, status, createdAt, refundedAt
      );
      const orderId = Number(orderInfo.lastInsertRowid);
      items.forEach((it) => {
        insertOrderItem.run(
          orderId, it.product.id, it.product.name, it.product.emoji, it.product.color,
          it.product.spec, it.product.unit, it.product.price_cents, it.product.cost_cents, it.qty,
          it.product.price_cents * it.qty
        );
      });
      if (member && status === 'completed') {
        updateMemberStats.run(points, total, member.id);
      }
    }
  }

  db.exec('COMMIT');
}

function ensureSeed(db) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM products').get();
  if (row && Number(row.count) > 0) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    seedDatabase(db);
    return true;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

/**
 * 初始化默认收银账号（与商品种子数据独立：老数据库升级后也会自动补齐）。
 * 生产/公网使用前请登录后在「账号」中修改密码，或通过环境变量指定初始密码。
 */
const DEFAULT_USERS = [
  { username: 'xiaoman', name: '林小满', role: '店长', password: process.env.XIAOMAN_ADMIN_PASSWORD || 'xiaoman888' },
  { username: 'clerk', name: '周小满', role: '店员', password: process.env.XIAOMAN_CLERK_PASSWORD || 'clerk888' },
];

function ensureUsers(db) {
  const row = db.prepare('SELECT COUNT(*) AS count FROM users').get();
  if (row && Number(row.count) > 0) return false;
  const { hashPassword } = require('./auth');
  const insert = db.prepare(`
    INSERT INTO users (username, name, role, password_hash, is_active, created_at)
    VALUES (?, ?, ?, ?, 1, ?)
  `);
  const now = formatDateTime(new Date());
  for (const user of DEFAULT_USERS) {
    insert.run(user.username.toLowerCase(), user.name, user.role, hashPassword(user.password), now);
  }
  return true;
}

module.exports = { ensureSeed, ensureUsers, LEVEL_DISCOUNT, CATEGORIES };
