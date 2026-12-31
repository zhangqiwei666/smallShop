'use strict';

/**
 * 认证相关工具：密码哈希（scrypt）、会话令牌、收款链接密钥。
 * 仅使用 Node 内置 crypto，不引入外部依赖。
 */
const crypto = require('node:crypto');

const SCRYPT_KEYLEN = 64;

/** 生成「scrypt$盐$哈希」格式的密码摘要 */
function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

/** 常量时间校验密码 */
function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const salt = parts[1];
  let expected;
  try {
    expected = Buffer.from(parts[2], 'hex');
  } catch (err) {
    return false;
  }
  if (!salt || expected.length !== SCRYPT_KEYLEN) return false;
  let actual;
  try {
    actual = crypto.scryptSync(String(password), salt, SCRYPT_KEYLEN);
  } catch (err) {
    return false;
  }
  return crypto.timingSafeEqual(expected, actual);
}

/** 生成会话令牌（仅返回给客户端一次，服务端只保存哈希） */
function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** 收款链接密钥：放入顾客付款页地址，作为未登录访问收款单的凭证 */
function newPaySecret() {
  return crypto.randomBytes(8).toString('hex');
}

/** 定长字符串常量时间比较 */
function safeEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || !sb) return false;
  const ba = Buffer.from(sa);
  const bb = Buffer.from(sb);
  if (ba.length !== bb.length) {
    // 长度不同仍做一次比较，避免通过耗时判断长度
    crypto.timingSafeEqual(ba, ba);
    return false;
  }
  return crypto.timingSafeEqual(ba, bb);
}

module.exports = { hashPassword, verifyPassword, newToken, hashToken, newPaySecret, safeEqual };
