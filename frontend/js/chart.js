// 自己畫的 SVG 折線圖（不用外部套件）。統計頁的「過去 24 小時的延遲」用，M6 觀察模式的時間軸也會共用。
//
// 畫法：
// - 一條線（2px）＋淺色範圍帶（同色、10% 透明度），只有一條線所以不放圖例，標題就說明了畫的是什麼
// - 格線 1px 實線、淺灰色；只在最後一個點標數值，其他數值看刻度、提示框或表格
// - 滑鼠移動（或用鍵盤左右鍵）時，十字線對齊最近的資料點，提示框顯示數值
// - 時間軸用台灣時間；資料中斷（間隔太久）時線會斷開，不會硬連起來
// - 可以加「底色時段」（觀察模式的延遲飆高、斷線、沒量到）和頂端的小三角形標記（使用者按了「剛剛卡了」）
// - 顏色在 css/style.css 的 .chart-* 設定；文字一律用 textContent
//
// 上半部是純函式（算刻度、切線段），可以在 Node.js 跑測試（tests/stats.test.js）；
// drawLineChart 才會碰到畫面。

const SVG_NS = 'http://www.w3.org/2000/svg';
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const TAIWAN_OFFSET = 8 * HOUR; // 台灣時間 UTC+8，沒有日光節約

// ---------- 純函式 ----------

// 從 0 開始的整齊刻度（0、10、20、30 或 0、20、40…），最上面的刻度不小於 max
export function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const n = Math.ceil(max / step - 1e-9);
  return Array.from({ length: n + 1 }, (_, i) => Number((i * step).toPrecision(12)));
}

// 台灣時間的月、日、時、分、秒
export function taiwanParts(ms) {
  const t = new Date(ms + TAIWAN_OFFSET);
  return {
    month: t.getUTCMonth() + 1, day: t.getUTCDate(), hour: t.getUTCHours(), minute: t.getUTCMinutes(), second: t.getUTCSeconds(),
  };
}

const pad2 = (n) => String(n).padStart(2, '0');

// 「12/3 14:00」
export function taiwanTimeText(ms) {
  const p = taiwanParts(ms);
  return `${p.month}/${p.day} ${p.hour}:${pad2(p.minute)}`;
}

// 「9:05」（小時不補 0，所以不能用 taiwanClockText 切前 5 個字）
export function taiwanHourMinuteText(ms) {
  const p = taiwanParts(ms);
  return `${p.hour}:${pad2(p.minute)}`;
}

// 「14:05:23」（觀察模式的事件時間）
export function taiwanClockText(ms) {
  const p = taiwanParts(ms);
  return `${p.hour}:${pad2(p.minute)}:${pad2(p.second)}`;
}

const TIME_STEPS = [
  10 * SECOND, 15 * SECOND, 30 * SECOND,
  ...[1, 2, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1440].map((m) => m * MINUTE),
];

// 時間軸刻度：對齊台灣時間的整點（每 6 小時、每 10 分鐘、每 15 秒…），最多 maxTicks 個；
// 半夜 0 點顯示日期，間隔不到 1 分鐘時顯示到秒
export function timeTicks(start, end, maxTicks = 5) {
  if (!(end > start)) return [{ time: start, label: taiwanTimeText(start) }];
  const step = TIME_STEPS.find((s) => (end - start) / s <= maxTicks) ?? TIME_STEPS.at(-1);
  const ticks = [];
  for (let t = Math.ceil((start + TAIWAN_OFFSET) / step) * step - TAIWAN_OFFSET; t <= end; t += step) {
    const p = taiwanParts(t);
    let label = `${p.hour}:${pad2(p.minute)}`;
    if (step < MINUTE) label = taiwanClockText(t);
    else if (p.hour === 0 && p.minute === 0 && step >= HOUR) label = `${p.month}/${p.day}`;
    ticks.push({ time: t, label });
  }
  return ticks;
}

// 相鄰兩點的一般間隔（中位數）
export function typicalGap(points) {
  const gaps = points.slice(1).map((p, i) => p.x - points[i].x).filter((g) => g > 0).sort((a, b) => a - b);
  return gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
}

// 把點切成連續的線段：沒有數值的點、或和前一點間隔超過 maxGap，就斷開
export function splitSegments(points, maxGap = Infinity) {
  const segments = [];
  let current = [];
  for (const p of points) {
    if (!Number.isFinite(p.y)) {
      if (current.length) segments.push(current);
      current = [];
      continue;
    }
    if (current.length && p.x - current.at(-1).x > maxGap) {
      segments.push(current);
      current = [];
    }
    current.push(p);
  }
  if (current.length) segments.push(current);
  return segments;
}

// 離 x 最近的點的索引
export function nearestIndex(points, x) {
  let best = 0;
  for (let i = 1; i < points.length; i++) {
    if (Math.abs(points[i].x - x) < Math.abs(points[best].x - x)) best = i;
  }
  return best;
}

// ---------- 畫圖 ----------

function svg(tag, attrs = {}, text = null) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  if (text != null) node.textContent = text;
  return node;
}

function html(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// 畫折線圖到 container（會清掉裡面原本的東西）。寬度跟著 container，視窗大小改變時自動重畫。
// options：
//   points：[{ x: 毫秒時間, y: 數值, low?, high? }]，依時間排序；low／high 有值時畫範圍帶
//   formatY(value)：數值的顯示方式（最後一點、提示框）
//   formatTick(value)：刻度的顯示方式（刻度都是整齊的數字）；沒給就用 formatY
//   tooltip(point)：回傳 { value, label, lines: [], time }；沒給就只顯示數值和時間
//   ariaLabel：給螢幕報讀器的一句話說明
//   height：預設 220
//   emptyText：沒有資料時顯示的文字
//   xDomain：[開始, 結束]（毫秒）；沒給就用第一個點到最後一個點（觀察中用整段觀察時間，線會從左往右長）
//   yMax：數值軸的上限；沒給就依資料決定。超過的點畫在最上面（呼叫的人要在說明裡寫出來）
//   bands：[{ start, end, kind }] 底色時段，kind 對應 CSS 的 .chart-zone-{kind}
//   markers：[{ x }] 圖頂端的小三角形
//   endLabel：最後一點要不要標數值，預設 true
//   hoverGaps：沒有數值的點（例如斷線）也可以用滑鼠、鍵盤查看，預設 false
export function drawLineChart(container, options) {
  container._chartOptions = options;
  if (!container._chartObserver && typeof ResizeObserver !== 'undefined') {
    container._chartObserver = new ResizeObserver(() => {
      const width = Math.round(container.clientWidth);
      if (width && width !== container._chartWidth) render(container);
    });
    container._chartObserver.observe(container);
  }
  render(container);
}

function render(container) {
  const o = container._chartOptions;
  const formatY = o.formatY ?? ((v) => String(Math.round(v)));
  const formatTick = o.formatTick ?? formatY;
  const width = Math.max(260, Math.round(container.clientWidth || 600));
  const height = o.height ?? 220;
  container._chartWidth = width;
  container.classList.add('chart');

  const all = (o.points ?? []).filter((p) => Number.isFinite(p.x)); // 沒有數值的點只用來把線斷開
  const points = all.filter((p) => Number.isFinite(p.y));
  // 有指定時間範圍（觀察模式）時，就算一個數值都沒有（例如一直斷線）也要畫出時間軸和底色時段
  if (!points.length && !o.xDomain) {
    container.replaceChildren(html('p', o.emptyText ?? '沒有資料', 'muted'));
    return;
  }

  // 版面：左邊放數值刻度，右邊留位置給最後一個點的數值，下面放時間
  const m = { top: 12, right: 56, bottom: 28, left: 48 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  let [xMin, xMax] = o.xDomain ?? [points[0].x, points.at(-1).x];
  if (xMax === xMin) { xMin -= 30 * MINUTE; xMax += 30 * MINUTE; }
  const yTicks = niceTicks(o.yMax ?? Math.max(1, ...points.map((p) => (Number.isFinite(p.high) ? p.high : p.y))));
  const yTop = yTicks.at(-1);
  const sx = (x) => m.left + ((Math.min(Math.max(x, xMin), xMax) - xMin) / (xMax - xMin)) * plotW;
  const sy = (y) => m.top + plotH - (Math.min(y, yTop) / yTop) * plotH; // 超過上限的畫在最上面
  const crisp = (v) => Math.round(v) + 0.5; // 1px 的線對齊像素才不會糊

  const root = svg('svg', {
    width, height, viewBox: `0 0 ${width} ${height}`, class: 'chart-svg', role: 'img', 'aria-label': o.ariaLabel ?? '',
  });

  // 底色時段（畫在最下層）
  for (const b of o.bands ?? []) {
    const x1 = sx(b.start);
    const x2 = Math.max(sx(b.end), x1 + 2); // 只有 1 秒也看得到
    root.append(svg('rect', { x: x1, y: m.top, width: x2 - x1, height: plotH, class: `chart-zone chart-zone-${b.kind}` }));
  }

  // 格線和數值刻度
  for (const t of yTicks) {
    const y = crisp(sy(t));
    root.append(svg('line', { x1: m.left, x2: width - m.right, y1: y, y2: y, class: 'chart-grid' }));
    root.append(svg('text', { x: m.left - 8, y: y + 4, 'text-anchor': 'end', class: 'chart-tick' }, formatTick(t)));
  }
  // 時間刻度（最左、最右的文字不超出圖的範圍）
  for (const t of timeTicks(xMin, xMax)) {
    const x = Math.min(Math.max(sx(t.time), m.left + 14), width - m.right - 14);
    root.append(svg('text', { x, y: height - 8, 'text-anchor': 'middle', class: 'chart-tick' }, t.label));
  }

  // 範圍帶和線（資料中斷的地方斷開）
  const gap = typicalGap(points);
  const segments = splitSegments(all, gap ? gap * 2.5 : Infinity);
  for (const seg of segments) {
    const band = seg.filter((p) => Number.isFinite(p.low) && Number.isFinite(p.high));
    if (band.length > 1) {
      const top = band.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.high).toFixed(1)}`);
      const bottom = [...band].reverse().map((p) => `L${sx(p.x).toFixed(1)},${sy(p.low).toFixed(1)}`);
      root.append(svg('path', { d: `${top.join('')}${bottom.join('')}Z`, class: 'chart-band' }));
    }
    if (seg.length > 1) {
      const d = seg.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join('');
      root.append(svg('path', { d, class: 'chart-line' }));
    } else {
      root.append(svg('circle', { cx: sx(seg[0].x), cy: sy(seg[0].y), r: 3, class: 'chart-dot' }));
    }
  }

  // 頂端的小三角形標記
  for (const mk of o.markers ?? []) {
    const x = sx(mk.x);
    root.append(svg('path', { d: `M${x - 6},${m.top - 10}L${x + 6},${m.top - 10}L${x},${m.top}Z`, class: 'chart-marker' }));
  }

  // 最後一個點：圓點＋數值
  const last = points.at(-1);
  if (last) root.append(svg('circle', { cx: sx(last.x), cy: sy(last.y), r: 4, class: 'chart-dot' }));
  if (last && o.endLabel !== false) {
    root.append(svg('text', { x: sx(last.x) + 8, y: sy(last.y) + 4, class: 'chart-end-label' }, formatY(last.y)));
  }

  // 滑鼠／鍵盤：十字線、跟著線走的圓點、提示框
  const cross = svg('line', { y1: m.top, y2: m.top + plotH, class: 'chart-cross', visibility: 'hidden' });
  const hoverDot = svg('circle', { r: 4, class: 'chart-dot', visibility: 'hidden' });
  const hit = svg('rect', {
    x: m.left, y: 0, width: plotW, height: m.top + plotH, class: 'chart-hit', tabindex: 0,
    'aria-label': `${o.ariaLabel ?? ''}。用左右鍵查看每個時間點的數值。`,
  });
  root.append(cross, hoverDot, hit);

  const tip = html('div', null, 'chart-tooltip');
  tip.hidden = true;
  tip.setAttribute('aria-live', 'polite');
  container.replaceChildren(root, tip);

  const targets = o.hoverGaps ? all : points;
  if (!targets.length) {
    root.append(cross, hoverDot);
    container.replaceChildren(root);
    return;
  }
  let current = null;
  const show = (i) => {
    current = i;
    const p = targets[i];
    const hasY = Number.isFinite(p.y);
    const x = sx(p.x);
    const y = hasY ? sy(p.y) : m.top + plotH / 2;
    cross.setAttribute('x1', crisp(x));
    cross.setAttribute('x2', crisp(x));
    hoverDot.setAttribute('cx', x);
    hoverDot.setAttribute('cy', y);
    cross.setAttribute('visibility', 'visible');
    hoverDot.setAttribute('visibility', hasY ? 'visible' : 'hidden');

    const info = o.tooltip ? o.tooltip(p) : { value: formatY(p.y), time: taiwanTimeText(p.x) };
    const head = html('div', null, 'chart-tooltip-head');
    head.append(html('strong', info.value));
    if (info.label) head.append(html('span', null, 'chart-key'), html('span', info.label, 'chart-tooltip-label'));
    tip.replaceChildren(head, ...(info.lines ?? []).map((line) => html('div', line)));
    if (info.time) tip.append(html('div', info.time, 'chart-tooltip-time'));
    tip.hidden = false;

    // 提示框放在點的上方，超出邊界就往內移；上面放不下就放到點的下方
    const tipW = tip.offsetWidth;
    const tipH = tip.offsetHeight;
    tip.style.left = `${Math.min(Math.max(x - tipW / 2, 0), width - tipW)}px`;
    tip.style.top = `${y - tipH - 12 >= 0 ? y - tipH - 12 : y + 12}px`;
  };
  const hide = () => {
    current = null;
    tip.hidden = true;
    cross.setAttribute('visibility', 'hidden');
    hoverDot.setAttribute('visibility', 'hidden');
  };
  const fromPointer = (e) => {
    const box = root.getBoundingClientRect();
    const x = ((e.clientX - box.left) / box.width) * width;
    show(nearestIndex(targets, xMin + ((x - m.left) / plotW) * (xMax - xMin)));
  };
  hit.addEventListener('pointermove', fromPointer);
  hit.addEventListener('pointerdown', fromPointer);
  hit.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') hide(); });
  hit.addEventListener('focus', () => { container.classList.add('has-focus'); show(current ?? targets.length - 1); });
  hit.addEventListener('blur', () => { container.classList.remove('has-focus'); hide(); });
  hit.addEventListener('keydown', (e) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -Infinity, End: Infinity };
    if (!(e.key in moves)) return;
    e.preventDefault();
    const i = (current ?? targets.length - 1) + moves[e.key];
    show(Math.min(Math.max(i, 0), targets.length - 1));
  });
}
