import { api } from '../api.js';
import { icon } from '../icons.js';
import {
  escapeHtml, fmtMoney, fmtMoneyCompact, fmtDateTime, PAYMENTS, toast,
} from '../utils.js';

const PAY_COLORS = {
  wechat: '#27B567',
  alipay: '#3478F6',
  cash: '#F0A52A',
  card: '#8A6CE0',
};

let currentRange = 7;
let lastData = null;

export async function render(container, ctx) {
  currentRange = 7;
  lastData = null;
  let disposed = false;
  let loading = false;

  async function loadData(range) {
    return api.get(`/api/dashboard?range=${range}`);
  }

  function niceStep(raw) {
    if (raw <= 0) return 1;
    const power = Math.pow(10, Math.floor(Math.log10(raw)));
    const fraction = raw / power;
    let factor;
    if (fraction <= 1) factor = 1;
    else if (fraction <= 2) factor = 2;
    else if (fraction <= 2.5) factor = 2.5;
    else if (fraction <= 5) factor = 5;
    else factor = 10;
    return factor * power;
  }

  function smoothPath(points) {
    if (!points.length) return '';
    if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
    let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
    for (let i = 0; i < points.length - 1; i += 1) {
      const p0 = points[i - 1] || points[i];
      const p1 = points[i];
      const p2 = points[i + 1];
      const p3 = points[i + 2] || p2;
      const c1x = p1.x + (p2.x - p0.x) / 6;
      const c1y = p1.y + (p2.y - p0.y) / 6;
      const c2x = p2.x - (p3.x - p1.x) / 6;
      const c2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${c1x.toFixed(1)} ${c1y.toFixed(1)}, ${c2x.toFixed(1)} ${c2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }
    return d;
  }

  function buildLineChart(series) {
    const W = 760;
    const H = 286;
    const padL = 48;
    const padR = 16;
    const padT = 20;
    const padB = 34;
    const innerW = W - padL - padR;
    const innerH = H - padT - padB;
    const baseY = padT + innerH;
    const maxCents = Math.max(...series.map((s) => s.revenue_cents), 1);
    const stepYuan = niceStep((maxCents / 100) / 4);
    const niceMaxYuan = Math.ceil((maxCents / 100) / stepYuan) * stepYuan || stepYuan;
    const tickCount = Math.max(1, Math.round(niceMaxYuan / stepYuan));
    const n = series.length;
    const points = series.map((s, i) => ({
      ...s,
      x: n === 1 ? padL + innerW / 2 : padL + (i / (n - 1)) * innerW,
      y: baseY - (s.revenue_cents / 100 / niceMaxYuan) * innerH,
    }));

    const linePath = smoothPath(points);
    const areaPath = points.length
      ? `${linePath} L ${points[points.length - 1].x.toFixed(1)} ${baseY} L ${points[0].x.toFixed(1)} ${baseY} Z`
      : '';

    const yTicks = [];
    for (let i = 0; i <= tickCount; i += 1) {
      const val = stepYuan * i;
      const y = baseY - (val / niceMaxYuan) * innerH;
      yTicks.push(`
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}"></line>
        <text x="${padL - 9}" y="${(y + 4).toFixed(1)}" text-anchor="end" class="chart-axis">¥${Number(val.toFixed(0)).toLocaleString('zh-CN')}</text>`);
    }

    // X 轴标签：最多 7 个，首尾优先
    const labelIdx = new Set();
    if (n <= 8) {
      for (let i = 0; i < n; i += 1) labelIdx.add(i);
    } else {
      const step = Math.ceil((n - 1) / 5);
      for (let i = 0; i < n; i += step) labelIdx.add(i);
      labelIdx.add(n - 1);
      if (n - 1 - (n - 1 - step) < step / 2) labelIdx.delete(n - 1 - step);
    }
    const xLabels = points.map((p, i) => {
      if (!labelIdx.has(i)) return '';
      let anchor = 'middle';
      let x = p.x;
      if (i === 0) { anchor = 'start'; x = Math.max(padL, p.x - 4); }
      if (i === n - 1 && n > 1) { anchor = 'end'; x = Math.min(W - padR, p.x + 4); }
      return `<text x="${x.toFixed(1)}" y="${H - 9}" text-anchor="${anchor}" class="chart-axis chart-axis--x">${escapeHtml(p.label)}</text>`;
    }).join('');

    const dots = points.map((p, i) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${n > 16 ? 2.8 : 3.8}" class="chart-dot"></circle>`).join('');

    // 命中区域：按相邻点中点切分
    let hits = '';
    for (let i = 0; i < n; i += 1) {
      const left = i === 0 ? padL : (points[i - 1].x + points[i].x) / 2;
      const right = i === n - 1 ? W - padR : (points[i].x + points[i + 1].x) / 2;
      hits += `<rect x="${left.toFixed(1)}" y="${padT}" width="${(right - left).toFixed(1)}" height="${innerH}" class="chart-hit" data-index="${i}"></rect>`;
    }

    const svg = `
      <svg viewBox="0 0 ${W} ${H}" class="sales-chart" id="sales-chart" role="img" aria-label="近 ${n} 天销售额趋势图">
        <defs>
          <linearGradient id="salesAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#EF642B" stop-opacity="0.24"></stop>
            <stop offset="100%" stop-color="#EF642B" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        <g class="chart-grid">${yTicks.join('')}</g>
        <path d="${areaPath}" fill="url(#salesAreaGrad)"></path>
        <path d="${linePath}" class="chart-line"></path>
        <g class="chart-dots">${dots}</g>
        <line class="chart-hover-line" id="chart-hover-line" x1="0" y1="${padT}" x2="0" y2="${baseY}" opacity="0"></line>
        <circle class="chart-dot chart-dot--active" id="chart-active-dot" cx="0" cy="0" r="6" opacity="0"></circle>
        <g class="chart-labels">${xLabels}</g>
        <g class="chart-hits">${hits}</g>
      </svg>
      <div class="chart-tooltip" id="chart-tooltip"></div>`;

    return { svg, points, width: W, height: H };
  }

  function bindChart(chart) {
    const svg = container.querySelector('#sales-chart');
    const tooltip = container.querySelector('#chart-tooltip');
    if (!svg || !tooltip) return;
    const hoverLine = svg.querySelector('#chart-hover-line');
    const activeDot = svg.querySelector('#chart-active-dot');
    const wrap = svg.closest('.chart-wrap');

    function show(index) {
      const p = chart.points[index];
      if (!p) return;
      hoverLine.setAttribute('x1', p.x.toFixed(1));
      hoverLine.setAttribute('x2', p.x.toFixed(1));
      hoverLine.setAttribute('opacity', '1');
      activeDot.setAttribute('cx', p.x.toFixed(1));
      activeDot.setAttribute('cy', p.y.toFixed(1));
      activeDot.setAttribute('opacity', '1');
      tooltip.innerHTML = `
        <div class="chart-tip__date">${escapeHtml(p.date)} ${escapeHtml(p.weekday)}</div>
        <div class="chart-tip__value">${fmtMoney(p.revenue_cents)}</div>
        <div class="chart-tip__meta">${p.orders} 笔订单 · 毛利 ${fmtMoney(p.profit_cents)}</div>`;
      const svgRect = svg.getBoundingClientRect();
      const wrapRect = wrap.getBoundingClientRect();
      const px = svgRect.left - wrapRect.left + (p.x / chart.width) * svgRect.width;
      const py = svgRect.top - wrapRect.top + (p.y / chart.height) * svgRect.height;
      tooltip.style.left = `${Math.min(Math.max(px, 86), wrapRect.width - 86)}px`;
      tooltip.style.top = `${Math.max(py - 10, 34)}px`;
      tooltip.classList.add('is-visible');
    }

    function hide() {
      hoverLine.setAttribute('opacity', '0');
      activeDot.setAttribute('opacity', '0');
      tooltip.classList.remove('is-visible');
    }

    svg.querySelectorAll('.chart-hit').forEach((hit) => {
      const index = Number(hit.dataset.index);
      hit.addEventListener('mouseenter', () => show(index));
      hit.addEventListener('click', () => show(index));
      hit.addEventListener('touchstart', () => show(index), { passive: true });
    });
    svg.addEventListener('mouseleave', hide);
    svg.addEventListener('touchend', () => setTimeout(hide, 1800), { passive: true });
  }

  function deltaBadge(pct) {
    if (pct === null || pct === undefined) return `<span class="delta is-flat">昨日暂无数据</span>`;
    const dir = pct > 0 ? 'is-up' : pct < 0 ? 'is-down' : 'is-flat';
    const arrow = pct > 0 ? icon('arrow-up', 12) : pct < 0 ? icon('arrow-down', 12) : '';
    return `<span class="delta ${dir}">${arrow}${pct > 0 ? '+' : ''}${pct}%</span>`;
  }

  function renderDonut(payments, totalCents) {
    const size = 140;
    const r = 52;
    const cx = 70;
    const cy = 70;
    const C = 2 * Math.PI * r;
    let offset = 0;
    const segments = payments.filter((p) => p.amount_cents > 0).map((p) => {
      const len = totalCents > 0 ? (p.amount_cents / totalCents) * C : 0;
      const seg = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${PAY_COLORS[p.method] || '#999'}" stroke-width="16"
        stroke-dasharray="${Math.max(len - 2, 0).toFixed(2)} ${(C - Math.max(len - 2, 0)).toFixed(2)}"
        stroke-dashoffset="${(-offset).toFixed(2)}" transform="rotate(-90 ${cx} ${cy})" stroke-linecap="butt"></circle>`;
      offset += len;
      return seg;
    }).join('');

    return `
      <svg viewBox="0 0 ${size} ${size}" class="donut" role="img" aria-label="收款方式占比">
        <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="#F1ECE4" stroke-width="16"></circle>
        ${segments}
        <text x="${cx}" y="${cy - 5}" text-anchor="middle" class="donut-label">总收款</text>
        <text x="${cx}" y="${cy + 17}" text-anchor="middle" class="donut-value">${fmtMoneyCompact(totalCents)}</text>
      </svg>`;
  }

  function recentOrderRows(orders) {
    if (!orders.length) {
      return `<tr><td colspan="6"><div class="mini-empty">今天还没有订单，去收银台完成第一笔收款吧。</div></td></tr>`;
    }
    return orders.map((o) => {
      const names = o.item_names || [];
      const summary = names.length === 0 ? '—' : (o.item_count > 1 ? `${names[0]} 等 ${o.item_count} 件` : names[0]);
      const pay = PAYMENTS[o.payment_method] || PAYMENTS.wechat;
      return `
        <tr>
          <td><span class="order-no-text">${escapeHtml(o.order_no)}</span></td>
          <td class="muted nowrap">${fmtDateTime(o.created_at)}</td>
          <td><span class="recent-items" title="${escapeHtml(names.join('、'))}">${escapeHtml(summary)}</span></td>
          <td class="num text-right"><b>${fmtMoney(o.total_cents)}</b></td>
          <td><span class="pay-badge"><span class="pay-badge__glyph pay-badge__glyph--${pay.cls}">${pay.glyph}</span>${pay.label}</span></td>
          <td>${o.status === 'refunded' ? '<span class="badge badge--red">已退款</span>' : '<span class="badge badge--green">已完成</span>'}</td>
        </tr>`;
    }).join('');
  }

  function pageHtml(data) {
    const { today, range } = data;
    const profitMargin = today.revenue_cents > 0 ? ((today.profit_cents / today.revenue_cents) * 100).toFixed(1) : '0.0';
    const rangeMargin = range.revenue_cents > 0 ? Math.round((range.profit_cents / range.revenue_cents) * 100) : 0;
    const chart = buildLineChart(range.series);
    lastData = data;

    return `
      <div class="page-stack dash">
        <section class="stat-grid" aria-label="今日经营概览">
          <article class="stat-card stat-card--brand">
            <div class="stat-card__top">
              <span class="stat-card__label">今日营业额</span>
              <span class="stat-card__icon">${icon('wallet', 19)}</span>
            </div>
            <div class="stat-card__value"><small>¥</small>${fmtMoney(today.revenue_cents, { symbol: false })}</div>
            <div class="stat-card__foot">${deltaBadge(today.vs_yesterday.revenue_pct)}<span>昨日 ${fmtMoney(today.yesterday.revenue_cents)}</span></div>
          </article>
          <article class="stat-card stat-card--blue">
            <div class="stat-card__top">
              <span class="stat-card__label">今日订单数</span>
              <span class="stat-card__icon">${icon('orders', 19)}</span>
            </div>
            <div class="stat-card__value">${today.orders}<small class="unit">笔</small></div>
            <div class="stat-card__foot">${deltaBadge(today.vs_yesterday.orders_pct)}<span>共售出 ${today.items} 件商品</span></div>
          </article>
          <article class="stat-card stat-card--green">
            <div class="stat-card__top">
              <span class="stat-card__label">平均客单价</span>
              <span class="stat-card__icon">${icon('tag', 19)}</span>
            </div>
            <div class="stat-card__value"><small>¥</small>${fmtMoney(today.avg_cents, { symbol: false })}</div>
            <div class="stat-card__foot">${deltaBadge(today.vs_yesterday.avg_pct)}<span>昨日 ${fmtMoney(today.yesterday.avg_cents)}</span></div>
          </article>
          <article class="stat-card stat-card--purple">
            <div class="stat-card__top">
              <span class="stat-card__label">今日毛利润</span>
              <span class="stat-card__icon">${icon('sparkles', 19)}</span>
            </div>
            <div class="stat-card__value"><small>¥</small>${fmtMoney(today.profit_cents, { symbol: false })}</div>
            <div class="stat-card__foot">${deltaBadge(today.vs_yesterday.profit_pct)}<span>毛利率 ${profitMargin}%</span></div>
          </article>
        </section>

        <section class="dash-grid">
          <article class="panel chart-panel">
            <div class="panel__head">
              <div>
                <h3 class="panel__title">${icon('trending-up', 18)}销售趋势</h3>
                <p class="panel__sub">近 ${range.days} 天 · ${range.from} 至 ${range.to} · 仅统计已完成订单</p>
              </div>
              <div class="segmented" role="tablist" aria-label="趋势时间范围">
                <button type="button" class="${currentRange === 7 ? 'is-active' : ''}" data-range="7" role="tab" aria-selected="${currentRange === 7}">近 7 天</button>
                <button type="button" class="${currentRange === 30 ? 'is-active' : ''}" data-range="30" role="tab" aria-selected="${currentRange === 30}">近 30 天</button>
              </div>
            </div>
            <div class="chart-stats">
              <div><span>区间营业额</span><b>${fmtMoney(range.revenue_cents)}</b></div>
              <div><span>区间订单</span><b>${range.orders} <small>笔</small></b></div>
              <div><span>区间毛利</span><b>${fmtMoney(range.profit_cents)} <small>· ${rangeMargin}%</small></b></div>
              <div><span>日均营业额</span><b>${fmtMoney(range.avg_daily_cents)}</b></div>
            </div>
            <div class="chart-wrap" id="chart-wrap">${chart.svg}</div>
          </article>

          <article class="panel pay-panel">
            <div class="panel__head">
              <div>
                <h3 class="panel__title">${icon('wallet', 18)}收款构成</h3>
                <p class="panel__sub">近 ${range.days} 天各收款方式占比</p>
              </div>
              <span class="panel__chip">${range.orders} 笔</span>
            </div>
            <div class="donut-wrap">
              ${renderDonut(range.payments, range.revenue_cents)}
              <div class="pay-legend">
                ${range.payments.map((p) => `
                  <div class="pay-legend__item ${p.amount_cents === 0 ? 'is-zero' : ''}">
                    <div class="pay-legend__top">
                      <span class="pay-dot" style="background:${PAY_COLORS[p.method]}"></span>
                      <span class="pay-legend__name">${escapeHtml(p.label)}</span>
                      <b class="num">${fmtMoney(p.amount_cents)}</b>
                    </div>
                    <div class="pay-legend__sub"><span>${p.orders} 笔 · ${p.pct}%</span><span class="pay-legend__bar"><i style="width:${p.pct}%;background:${PAY_COLORS[p.method]}"></i></span></div>
                  </div>`).join('')}
              </div>
            </div>
            <div class="pay-summary">
              <span>${icon('info', 14)} 微信与支付宝合计占比 ${(range.payments[0].pct + range.payments[1].pct).toFixed(1)}%</span>
            </div>
          </article>
        </section>

        <section class="dash-grid dash-grid--lower">
          <article class="panel">
            <div class="panel__head">
              <div>
                <h3 class="panel__title">${icon('sparkles', 18)}热销商品 TOP 5</h3>
                <p class="panel__sub">近 ${range.days} 天按销售件数排行</p>
              </div>
              <button type="button" class="link-btn" data-go="products">管理商品 ${icon('chevron-right', 14)}</button>
            </div>
            ${range.top_products.length === 0 ? `
              <div class="empty empty--compact">
                <div class="empty__icon">${icon('products', 24)}</div>
                <h4>还没有销售数据</h4>
                <p>完成几笔收款后，这里会展示最受欢迎的商品。</p>
              </div>` : `
              <div class="top-list">
                ${range.top_products.map((item, idx) => {
                  const maxRev = Math.max(...range.top_products.map((x) => x.revenue_cents), 1);
                  return `
                    <div class="top-item">
                      <span class="rank ${idx < 3 ? 'rank--top' : ''}">${idx + 1}</span>
                      <span class="top-thumb" style="background:${escapeHtml(item.color)}">${escapeHtml(item.emoji)}</span>
                      <div class="top-main">
                        <div class="top-line">
                          <span class="top-name">${escapeHtml(item.name)} <small>售出 ${item.qty} 件</small></span>
                          <b class="num">${fmtMoney(item.revenue_cents)}</b>
                        </div>
                        <div class="top-bar"><i style="width:${Math.max(8, Math.round((item.revenue_cents / maxRev) * 100))}%"></i></div>
                      </div>
                    </div>`;
                }).join('')}
              </div>`}
          </article>

          <article class="panel">
            <div class="panel__head">
              <div>
                <h3 class="panel__title">${icon('alert', 18)}库存预警</h3>
                <p class="panel__sub">低于预警线或已售罄的商品</p>
              </div>
              <button type="button" class="link-btn" data-go="inventory">去补货 ${icon('chevron-right', 14)}</button>
            </div>
            ${data.low_stock.length === 0 ? `
              <div class="stock-good">
                <div class="stock-good__icon">${icon('check-circle', 28)}</div>
                <h4>库存状态良好</h4>
                <p>所有在售商品库存都在预警线以上，继续保持。</p>
              </div>` : `
              <div class="low-list">
                ${data.low_stock.map((item) => `
                  <button type="button" class="low-row" data-go="inventory">
                    <span class="mini-tile" style="background:${escapeHtml(item.color)}">${escapeHtml(item.emoji)}</span>
                    <span class="low-row__main">
                      <b>${escapeHtml(item.name)}</b>
                      <small>${escapeHtml(item.spec || '')} · 预警线 ${item.low_stock} ${escapeHtml(item.unit)}</small>
                    </span>
                    <span class="badge ${item.stock === 0 ? 'badge--red' : 'badge--amber'}">${item.stock === 0 ? '已售罄' : `仅剩 ${item.stock} ${escapeHtml(item.unit)}`}</span>
                  </button>`).join('')}
              </div>`}
          </article>
        </section>

        <section class="panel recent-panel">
          <div class="panel__head">
            <div>
              <h3 class="panel__title">${icon('orders', 18)}最近订单</h3>
              <p class="panel__sub">最新完成的交易记录</p>
            </div>
            <button type="button" class="link-btn" data-go="orders">查看全部订单 ${icon('chevron-right', 14)}</button>
          </div>
          <div class="table-wrap">
            <table class="data-table data-table--compact recent-table">
              <thead>
                <tr>
                  <th>订单号</th>
                  <th>时间</th>
                  <th>商品</th>
                  <th class="text-right">实收金额</th>
                  <th>支付方式</th>
                  <th>状态</th>
                </tr>
              </thead>
              <tbody>${recentOrderRows(data.recent_orders)}</tbody>
            </table>
          </div>
        </section>
      </div>`;
  }

  function paint(data) {
    container.innerHTML = pageHtml(data);
    const chart = buildLineChart(data.range.series);
    const chartWrap = container.querySelector('#chart-wrap');
    if (chartWrap) {
      chartWrap.innerHTML = chart.svg;
      bindChart(chart);
    }
  }

  async function changeRange(range) {
    if (loading || range === currentRange) return;
    loading = true;
    container.classList.add('is-refreshing');
    try {
      const data = await loadData(range);
      if (disposed) return;
      currentRange = range;
      paint(data);
    } catch (err) {
      if (!disposed) toast(err.message || '看板数据加载失败，请重试', 'error');
    } finally {
      loading = false;
      container.classList.remove('is-refreshing');
    }
  }

  function handleClick(event) {
    const rangeBtn = event.target.closest('[data-range]');
    if (rangeBtn) {
      changeRange(Number(rangeBtn.dataset.range));
      return;
    }
    const go = event.target.closest('[data-go]');
    if (go) {
      ctx.navigate(go.dataset.go);
    }
  }

  const data = await loadData(currentRange);
  paint(data);
  container.addEventListener('click', handleClick);
  ctx.refreshShell();

  return function cleanup() {
    disposed = true;
    container.removeEventListener('click', handleClick);
  };
}
