/**
 * 轻量二维码编码器（QR Code Model 2，字节模式，纠错等级 M，版本 1-6）
 *
 * 仅用于生成「扫码支付」收款码，无任何外部依赖，浏览器与 Node 均可直接导入。
 * 算法遵循 ISO/IEC 18004：字节模式编码 → Reed-Solomon 纠错 → 分块交错 →
 * 功能图形绘制 → 8 种掩码择优 → 格式信息写入。
 *
 * 用法：
 *   const { size, modules } = encodeQr('http://localhost:3000/#/pay/PAY20261231-0001');
 *   const svg = qrSvg('...', { size: 200 });
 */

// 版本 1-6（纠错等级 M）参数表
const RAW_CODEWORDS = [26, 44, 70, 100, 134, 172]; // 总码字数（数据 + 纠错）
const ECC_PER_BLOCK = [10, 16, 26, 18, 24, 16]; // 每块纠错码字数
const NUM_BLOCKS = [1, 1, 1, 2, 2, 4]; // 分块数量
const ALIGN_POS = { 1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34] };
const MAX_VERSION = 6;
const FORMAT_BITS_M = 0; // 纠错等级 M 的格式位（L=1, M=0, Q=3, H=2）

function dataCodewords(version) {
  return RAW_CODEWORDS[version - 1] - ECC_PER_BLOCK[version - 1] * NUM_BLOCKS[version - 1];
}

/* ---------------- GF(256) 与 Reed-Solomon ---------------- */
function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i -= 1) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}

function rsDivisor(degree) {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i += 1) {
    for (let j = 0; j < degree; j += 1) {
      result[j] = gfMul(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMul(root, 0x02);
  }
  return result;
}

function rsRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length);
  for (const b of data) {
    const factor = b ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let i = 0; i < result.length; i += 1) {
      result[i] ^= gfMul(divisor[i], factor);
    }
  }
  return result;
}

/* ---------------- 数据编码 ---------------- */
function buildDataCodewords(bytes, capacity) {
  const capacityBits = capacity * 8;
  const bits = [];
  const appendBits = (value, len) => {
    for (let i = len - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1);
  };
  // 字节模式：模式指示符 0100 + 字符计数（版本 1-9 为 8 位）+ 数据字节
  appendBits(0b0100, 4);
  appendBits(bytes.length, 8);
  for (const b of bytes) appendBits(b, 8);
  // 结束符 + 补齐到字节边界
  appendBits(0, Math.min(4, capacityBits - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | bits[i + j];
    data.push(byte);
  }
  // 交替填充码字 0xEC / 0x11
  const padBytes = [0xec, 0x11];
  let pi = 0;
  while (data.length < capacity) {
    data.push(padBytes[pi % 2]);
    pi += 1;
  }
  return Uint8Array.from(data);
}

function addEccAndInterleave(data, version) {
  const rawCount = RAW_CODEWORDS[version - 1];
  const ecLen = ECC_PER_BLOCK[version - 1];
  const blocks = NUM_BLOCKS[version - 1];
  const dataLen = data.length / blocks;
  const divisor = rsDivisor(ecLen);
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < blocks; b += 1) {
    const part = data.slice(b * dataLen, (b + 1) * dataLen);
    dataBlocks.push(part);
    ecBlocks.push(rsRemainder(part, divisor));
  }
  const result = [];
  for (let i = 0; i < dataLen; i += 1) {
    for (let b = 0; b < blocks; b += 1) result.push(dataBlocks[b][i]);
  }
  for (let i = 0; i < ecLen; i += 1) {
    for (let b = 0; b < blocks; b += 1) result.push(ecBlocks[b][i]);
  }
  if (result.length !== rawCount) throw new Error('二维码码字数量不匹配');
  return result;
}

/* ---------------- 矩阵绘制 ---------------- */
function setFn(modules, isFn, x, y, dark) {
  const size = modules.length;
  if (x < 0 || y < 0 || x >= size || y >= size) return;
  modules[y][x] = Boolean(dark);
  isFn[y][x] = true;
}

function drawFinder(modules, isFn, cx, cy) {
  for (let dy = -4; dy <= 4; dy += 1) {
    for (let dx = -4; dx <= 4; dx += 1) {
      const dist = Math.max(Math.abs(dx), Math.abs(dy));
      setFn(modules, isFn, cx + dx, cy + dy, dist !== 2 && dist !== 4);
    }
  }
}

function drawFormatBits(modules, isFn, mask, size) {
  const data = (FORMAT_BITS_M << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const bit = (i) => ((bits >>> i) & 1) !== 0;

  for (let i = 0; i <= 5; i += 1) setFn(modules, isFn, 8, i, bit(i));
  setFn(modules, isFn, 8, 7, bit(6));
  setFn(modules, isFn, 8, 8, bit(7));
  setFn(modules, isFn, 7, 8, bit(8));
  for (let i = 9; i < 15; i += 1) setFn(modules, isFn, 14 - i, 8, bit(i));

  for (let i = 0; i < 8; i += 1) setFn(modules, isFn, size - 1 - i, 8, bit(i));
  for (let i = 8; i < 15; i += 1) setFn(modules, isFn, 8, size - 15 + i, bit(i));
  setFn(modules, isFn, 8, size - 8, true); // 固定的深色模块
}

function drawFunctionPatterns(modules, isFn, version, size) {
  // 定位图形（含分隔符）
  drawFinder(modules, isFn, 3, 3);
  drawFinder(modules, isFn, size - 4, 3);
  drawFinder(modules, isFn, 3, size - 4);
  // 校正图形
  const pos = ALIGN_POS[version] || [];
  for (const ay of pos) {
    for (const ax of pos) {
      if (isFn[ay][ax]) continue; // 与定位图形重叠时跳过
      for (let dy = -2; dy <= 2; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(modules, isFn, ax + dx, ay + dy, dist !== 1);
        }
      }
    }
  }
  // 时序图形
  for (let i = 0; i < size; i += 1) {
    if (!isFn[6][i]) setFn(modules, isFn, i, 6, i % 2 === 0);
    if (!isFn[i][6]) setFn(modules, isFn, 6, i, i % 2 === 0);
  }
  // 预先占位格式信息区域（最终在选定掩码后重写）
  drawFormatBits(modules, isFn, 0, size);
}

function drawCodewords(modules, isFn, codewords, size) {
  const totalBits = codewords.length * 8;
  let i = 0;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // 跳过垂直时序图形所在列
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFn[y][x] && i < totalBits) {
          modules[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
          i += 1;
        }
      }
    }
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function applyMask(modules, isFn, mask, size) {
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (!isFn[y][x] && maskBit(mask, x, y)) modules[y][x] = !modules[y][x];
    }
  }
}

function penaltyScore(modules, size) {
  let score = 0;
  // 规则 1：同色连续模块 ≥ 5 个
  for (let pass = 0; pass < 2; pass += 1) {
    for (let a = 0; a < size; a += 1) {
      let runColor = pass === 0 ? modules[a][0] : modules[0][a];
      let runLen = 1;
      for (let b = 1; b < size; b += 1) {
        const cur = pass === 0 ? modules[a][b] : modules[b][a];
        if (cur === runColor) {
          runLen += 1;
          if (runLen === 5) score += 3;
          else if (runLen > 5) score += 1;
        } else {
          runColor = cur;
          runLen = 1;
        }
      }
    }
  }
  // 规则 2：2×2 同色块
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const c = modules[y][x];
      if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
    }
  }
  // 规则 3：类似定位图形的 1:1:3:1:1 组合
  const patterns = [
    [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0],
    [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1],
  ];
  for (let pass = 0; pass < 2; pass += 1) {
    for (let a = 0; a < size; a += 1) {
      for (let b = 0; b <= size - 11; b += 1) {
        for (const pat of patterns) {
          let match = true;
          for (let k = 0; k < 11; k += 1) {
            const cur = pass === 0 ? modules[a][b + k] : modules[b + k][a];
            if (cur !== (pat[k] === 1)) { match = false; break; }
          }
          if (match) score += 40;
        }
      }
    }
  }
  // 规则 4：深浅模块比例失衡
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) if (modules[y][x]) dark += 1;
  }
  const total = size * size;
  score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
  return score;
}

/* ---------------- 对外接口 ---------------- */
const cache = new Map();

/**
 * 将文本编码为二维码矩阵
 * @param {string} text 要编码的内容（UTF-8）
 * @returns {{ version:number, size:number, mask:number, modules:boolean[][] }}
 */
export function encodeQr(text) {
  const content = String(text ?? '');
  if (cache.has(content)) return cache.get(content);

  const bytes = new TextEncoder().encode(content);
  let version = 0;
  for (let v = 1; v <= MAX_VERSION; v += 1) {
    if (bytes.length <= dataCodewords(v) - 2) { version = v; break; }
  }
  if (!version) throw new Error('二维码内容过长，无法生成');

  const data = buildDataCodewords(bytes, dataCodewords(version));
  const codewords = addEccAndInterleave(data, version);
  const size = version * 4 + 17;

  const base = Array.from({ length: size }, () => new Array(size).fill(false));
  const isFn = Array.from({ length: size }, () => new Array(size).fill(false));
  drawFunctionPatterns(base, isFn, version, size);
  drawCodewords(base, isFn, codewords, size);

  let best = null;
  let bestMask = 0;
  let minScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = base.map((row) => row.slice());
    applyMask(candidate, isFn, mask, size);
    drawFormatBits(candidate, isFn, mask, size);
    const score = penaltyScore(candidate, size);
    if (score < minScore) {
      minScore = score;
      bestMask = mask;
      best = candidate;
    }
  }

  const result = { version, size, mask: bestMask, modules: best };
  cache.set(content, result);
  return result;
}

function escapeAttr(value) {
  return String(value).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/**
 * 生成二维码 SVG 字符串（每个深色模块合并为一条 path，体积小、缩放清晰）
 */
export function qrSvg(text, { margin = 3, dark = '#1e2a24', light = '#ffffff', size = 200, label = '收款二维码' } = {}) {
  const { size: n, modules } = encodeQr(text);
  const dim = n + margin * 2;
  const parts = [];
  for (let y = 0; y < n; y += 1) {
    let x = 0;
    while (x < n) {
      if (!modules[y][x]) { x += 1; continue; }
      let run = 1;
      while (x + run < n && modules[y][x + run]) run += 1;
      parts.push(`M${x + margin} ${y + margin}h${run}v1h-${run}z`);
      x += run;
    }
  }
  const bg = light ? `<rect width="${dim}" height="${dim}" fill="${light}"/>` : '';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${size}" height="${size}" role="img" aria-label="${escapeAttr(label)}" shape-rendering="crispEdges">${bg}<path d="${parts.join('')}" fill="${dark}"/></svg>`;
}
