// 把持續觀察畫成畫面：結論卡片、數字、原因、建議、每秒延遲的時間軸、事件列表、開始和結束的速度比較。
// 結果頁（observe-flow.js）和預覽頁（dev/observe-preview.html）共用；觀察中的即時圖也用 drawObserveChart。

import { drawLineChart, taiwanClockText, taiwanHourMinuteText } from './chart.js';
import { OBSERVE_TARGETS } from './config.js';
import { formatValue } from './diagnosis.js';
import { el, fillTable } from './diagnosis-view.js';
import { makeFold } from './folds.js';
import {
  KIND_LABELS, OBSERVE_LABELS, analyzeObservation, chartData, describeObservation, durationText, eventRows,
  pointTooltip, secondRows, speedRows,
} from './observe.js';

// 結論卡片的顏色（沿用診斷的等級顏色）
const CODE_GRADE = {
  obs_stable: 'good',
  obs_app_side: 'good',
  obs_one_spike: 'fair',
  obs_unstable: 'poor',
  obs_drops: 'bad',
  obs_too_short: 'none',
  obs_mostly_missing: 'none',
};

// 第 t 秒的時間文字（台灣時間，例如「14:05:23」）
export function timeOfFor(startedAt, intervalMs = 1000) {
  return (t) => taiwanClockText(startedAt + t * intervalMs);
}

// 時間軸的圖例：底色和三角形代表什麼（顏色一定搭配文字）
export function zoneLegend() {
  const p = el('p', null, 'chart-legend');
  for (const kind of ['spike', 'drop', 'missing']) {
    const item = el('span', null, 'legend-item');
    item.append(el('span', null, `legend-swatch zone-${kind}`), document.createTextNode(KIND_LABELS[kind]));
    p.append(item);
  }
  const mark = el('span', null, 'legend-item');
  mark.append(el('span', '▼', 'legend-marker'), document.createTextNode('你按了「剛剛卡了」'));
  p.append(mark);
  return p;
}

// 畫時間軸。live：觀察中（時間軸是整段觀察時間，線從左往右長，最後一點標數值）
export function drawObserveChart(container, a, samples, { startedAt, intervalMs = 1000, durationS = null, live = false }) {
  const c = chartData(a, samples, { startedAt, intervalMs, durationS });
  const timeOf = timeOfFor(startedAt, intervalMs);
  drawLineChart(container, {
    points: c.points,
    xDomain: c.xDomain,
    yMax: c.yMax,
    bands: c.bands,
    markers: c.markers,
    height: 200,
    hoverGaps: true,
    endLabel: live,
    formatY: (v) => formatValue('latency', v),
    formatTick: (v) => `${v} ms`,
    tooltip: (p) => pointTooltip(p, timeOf),
    ariaLabel: `每秒的延遲，${durationText(a.elapsed)}內延遲飆高 ${a.spike_count} 次、斷線 ${a.drop_count} 次`,
  });
  return c;
}

function tile(label, value) {
  const div = el('div', null, 'stat-tile');
  div.append(el('dt', label), el('dd', value));
  return div;
}

function list(tag, items, className) {
  const node = el(tag, null, className);
  items.forEach((text) => node.append(el('li', text)));
  return node;
}

function tableBlock(headers, rows, numericCols) {
  const wrap = el('div', null, 'table-wrap');
  const table = el('table', null, 'numbers');
  fillTable(table, headers, rows, numericCols);
  wrap.append(table);
  return wrap;
}

// 觀察的時間範圍：「12/4 14:02～14:05」
function rangeText(obs, elapsed) {
  const start = new Date(obs.started_at);
  const date = start.toLocaleDateString('zh-TW', { month: 'numeric', day: 'numeric', timeZone: 'Asia/Taipei' });
  return `${date} ${taiwanHourMinuteText(obs.started_at)}～${taiwanHourMinuteText(obs.started_at + elapsed * obs.interval_ms)}`;
}

// 分析一筆觀察紀錄（observe-flow.js 的格式）
export function analyzeRecord(obs) {
  return analyzeObservation({ samples: obs.samples, marks: obs.marks, elapsed: obs.elapsed_s });
}

// 把一筆觀察畫進 container（會清掉原本的內容），回傳 { analysis, description }
// obs：{ started_at, interval_ms, duration_s, elapsed_s, samples, marks, symptom, connection, end_speed, end_speed_status }
// ctx：{ bloatPoor, startSpeed（開始時的測速，沿用最後一次檢測）, connectionLabel, symptomLabel,
//        headingLevel（小標題的層級，預設 3；分享頁放在「持續觀察」h3 底下時用 4） }
export function renderObservation(container, obs, ctx = {}) {
  const a = analyzeRecord(obs);
  const heading = `h${ctx.headingLevel ?? 3}`;
  const timeOf = timeOfFor(obs.started_at, obs.interval_ms);
  const d = describeObservation(a, {
    connection: obs.connection, symptom: obs.symptom, bloatPoor: ctx.bloatPoor, durationS: obs.duration_s, timeOf,
  });

  // 先寫重點：結論（卡在哪、原因）→ 建議 → 時間軸；事件列表、前後測速收起來，標題列寫重點
  const context = el('p', [
    ctx.symptomLabel && `你選的情況：${ctx.symptomLabel}`,
    ctx.connectionLabel && `連線方式：${ctx.connectionLabel}`,
  ].filter(Boolean).join('｜'), 'muted');

  const card = el('div', null, `verdict-card observe-card grade-${CODE_GRADE[a.code]}`);
  const reasons = el('div', null, 'verdict-reasons');
  d.reasons.forEach((r) => reasons.append(el('p', r)));
  card.append(
    el('p', `持續觀察 ${durationText(a.elapsed)}｜${rangeText(obs, a.elapsed)}`, 'card-caption'),
    el('p', OBSERVE_LABELS[a.code], 'observe-verdict'),
    el('p', d.headline, 'headline'),
    reasons,
  );

  // 時間軸
  const chart = el('div', null, 'observe-chart');
  const caption = el('p', [
    `每秒同時連 ${OBSERVE_TARGETS.map((t) => t.name).join(' 和 ')}，取比較快的那個當作你的網路延遲。`,
    '斷線、沒量到的秒數沒有線。',
  ].join(''), 'muted chart-caption');
  const secondsTable = el('details', null, 'chart-data');
  secondsTable.append(
    el('summary', '看每秒的數字（表格）'),
    tableBlock(['時間', '你的網路', ...OBSERVE_TARGETS.map((t) => t.name), '狀態'], secondRows(a, obs.samples, timeOf), [1, 2, 3]),
  );

  // 延遲飆高和斷線的時間（收起來）
  const tiles = el('dl', null, 'stat-tiles');
  tiles.append(
    tile('平常延遲', formatValue('latency', a.baseline)),
    tile('延遲飆高', `${a.spike_count} 次`),
    tile('斷線', `${a.drop_count} 次`),
  );
  const events = a.events.length
    ? tableBlock(['', '開始', '多久', '最高延遲'], eventRows(a, timeOf), [2, 3])
    : el('p', '這段時間沒有延遲飆高，也沒有斷線。', 'muted');
  const eventsHint = a.events.length
    ? `延遲飆高 ${a.spike_count} 次、斷線 ${a.drop_count} 次・平常延遲 ${formatValue('latency', a.baseline)}`
    : `沒有延遲飆高，也沒有斷線・平常延遲 ${formatValue('latency', a.baseline)}`;

  // 開始和結束的速度（收起來；compare-block：項目名稱不換行、最後一欄可以換行，和結果頁的比較表一樣）
  const speedBlock = [];
  let speedHint;
  if (obs.end_speed) {
    const rows = speedRows(ctx.startSpeed, obs.end_speed);
    speedBlock.push(tableBlock(['項目', '開始時', '結束時', '比較'], rows.map((r) => [
      { text: r.label }, { text: r.before, num: true }, { text: r.after, num: true },
      { text: r.text, num: true, className: r.change && r.change !== 'same' ? `change-${r.change}` : '' },
    ]), [1, 2, 3]));
    speedBlock.push(el('p', '「開始時」是觀察前最後一次檢測的結果。速度差很多，代表這段時間網路有變化（例如有人開始下載）。', 'muted'));
    const keyRows = rows.filter((r) => ['download', 'latency'].includes(r.name));
    speedHint = ctx.startSpeed
      ? `和開始時比：${keyRows.map((r) => `${r.label}${r.text}`).join('、')}`
      : `結束時：${keyRows.map((r) => `${r.label} ${r.after}`).join('、')}`;
  } else {
    const why = { skipped: '結束時跳過了測速。', error: '結束時的測速沒有完成。', too_short: '觀察太短，結束時沒有測速。' };
    speedHint = why[obs.end_speed_status] ?? '結束時沒有測速。';
    speedBlock.push(el('p', speedHint, 'muted'));
  }
  const speedFold = makeFold('observe-speed', '開始和結束的速度', speedHint, ...speedBlock);
  speedFold.querySelector('.fold-body').classList.add('compare-block');

  const folds = el('div', null, 'folds');
  folds.append(makeFold('observe-events', '延遲飆高和斷線的時間', eventsHint, tiles, events), speedFold);

  container.replaceChildren(
    ...(context.textContent ? [context] : []), // 分享頁另外寫情況說明時，不需要這一行
    card,
    el(heading, '建議你這樣做'),
    list('ol', d.suggestions, 'suggestions'),
    el(heading, '每秒的延遲'),
    zoneLegend(),
    chart,
    caption,
    secondsTable,
    folds,
  );
  const c = drawObserveChart(chart, a, obs.samples, { startedAt: obs.started_at, intervalMs: obs.interval_ms });
  if (c.clipped) caption.append(' 超過 1000 ms 的畫在最上面，實際數值看提示框或表格。');
  return { analysis: a, description: d };
}
