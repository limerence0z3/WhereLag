// 持續觀察（M6）：給「時好時壞」。開著網頁 1／3／10 分鐘，每秒量一次延遲，找出延遲飆高和斷線的時間點。
//
// 這個檔案只有規則和文字（不碰畫面、不送請求），可以在 Node.js 跑測試（tests/observe.test.js）。
// 量測在 observe-worker.js（Web Worker）和 observer.js，畫面在 observe-view.js。
// 規則和門檻的說明見 docs/診斷規則.md 的「持續觀察」；改門檻時兩邊要一起改，並把 OBSERVE_RULES_VERSION 加 1。
//
// 每秒的資料（samples）：{ cloudflare: [...], google: [...] }，陣列的第 i 個是第 i 秒
//   數字：延遲（毫秒）
//   -1：沒有回應（超過 3 秒或連線失敗）
//   null 或沒有值：沒量到（網頁或裝置被暫停）

import { changeText } from './compare.js';
import { OBSERVE_TARGETS } from './config.js';
import { extractMetrics, formatValue } from './diagnosis.js';
import { changeOf } from './history.js';

export const OBSERVE_RULES_VERSION = '1';

// ---------- 門檻 ----------

export const OBSERVE_RULES = {
  minSeconds: 60,       // 至少量到 1 分鐘才下結論
  spikeExtraMs: 50,     // 飆高：比這次的中位數多 50 ms 以上……
  spikeRatio: 2,        // ……而且是中位數的 2 倍以上（低延遲時 10 → 25 ms 不算）
  dropSeconds: 3,       // 斷線：連續 3 秒以上兩邊都沒回應（短於 3 秒的當作飆高）
  mergeGap: 2,          // 兩次飆高（或斷線）中間只隔 2 秒以內，合併成同一次
  unstableSpikes: 2,    // 飆高 2 次以上 → 延遲不穩
  unstableShare: 0.05,  // 或飆高的秒數超過 5%
  mostlyMissing: 0.5,   // 超過一半的時間沒量到 → 不下結論
  markBefore: 10,       // 「剛剛卡了」：按之前 10 秒內……
  markAfter: 2,         // ……到按之後 2 秒內有飆高或斷線，就算對得上
  siteShare: 0.05,      // 只有一個網站有問題：該網站有問題的秒數超過 5%……
  siteMinSeconds: 5,    // ……而且至少 5 秒（實測 1 分鐘內單一網站偶爾慢 3 秒很常見）
  highLatencyMs: 100,   // 平常延遲超過 100 ms（診斷規則的「很差」）時，另外提醒
};

// 觀察的結論代碼（會存進資料庫；後端也會檢查是不是這幾個）
export const OBSERVE_CODES = [
  'obs_too_short',       // 量到的時間不到 1 分鐘
  'obs_mostly_missing',  // 大部分時間網頁被暫停，沒量到
  'obs_drops',           // 有斷線
  'obs_unstable',        // 延遲不穩：飆高 2 次以上或超過 5% 的時間
  'obs_one_spike',       // 大致穩定，只飆高 1 次
  'obs_app_side',        // 網路很穩，但使用者按「剛剛卡了」的時候網路都正常
  'obs_stable',          // 很穩
];

// 結論的簡短名稱（統計頁、我的紀錄用）
export const OBSERVE_LABELS = {
  obs_too_short: '觀察太短',
  obs_mostly_missing: '大部分時間沒量到',
  obs_drops: '會斷線',
  obs_unstable: '延遲不穩',
  obs_one_spike: '大致穩定，偶爾飆高',
  obs_app_side: '網路正常，卡頓可能在 App 端',
  obs_stable: '很穩',
};

// ---------- 小工具 ----------

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// 百分位（最接近的排名，例如 0.95 → 95% 的值不超過它）
export function quantile(values, q) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
}

const isOk = (v) => typeof v === 'number' && v >= 0;
const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

// 「3 分鐘」「2 分 30 秒」「45 秒」
export function durationText(seconds) {
  const total = Math.round(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m && !s) return `${m} 分鐘`;
  if (!m) return `${s} 秒`;
  return `${m} 分 ${s} 秒`;
}

// 什麼時候建議觀察：「時好時壞」一律建議；遊戲 lag、視訊斷斷續續在一般檢測看起來正常時建議
export function shouldOfferObserve(symptom, code) {
  if (symptom === 'unstable') return true;
  return ['game_lag', 'call_choppy'].includes(symptom) && ['looks_fine', 'mostly_fine'].includes(code);
}

// ---------- 分析 ----------

// 每一秒「你的網路」的狀態：兩個網站中比較快的那個。
// 回傳 [{ t, state: ok／fail／missing, ms }]
export function networkSeconds(samples, elapsed) {
  const ids = Object.keys(samples);
  const n = elapsed ?? Math.max(0, ...ids.map((id) => samples[id].length));
  const out = [];
  for (let t = 0; t < n; t++) {
    const values = ids.map((id) => samples[id][t]);
    const ok = values.filter(isOk);
    if (ok.length) out.push({ t, state: 'ok', ms: Math.min(...ok) });
    else if (values.some((v) => v === -1)) out.push({ t, state: 'fail', ms: null });
    else out.push({ t, state: 'missing', ms: null });
  }
  return out;
}

// 每一秒歸類成 ok／spike／drop／missing
function classify(seconds, baseline) {
  const R = OBSERVE_RULES;
  const isSpike = (ms) => baseline != null && ms >= baseline + R.spikeExtraMs && ms >= baseline * R.spikeRatio;
  const kinds = seconds.map((s) => {
    if (s.state === 'ok') return isSpike(s.ms) ? 'spike' : 'ok';
    return s.state;
  });
  // 連續沒回應：3 秒以上算斷線，更短的當作飆高（超過 3 秒沒回應，一定很慢）
  for (let i = 0; i < kinds.length;) {
    if (kinds[i] !== 'fail') { i++; continue; }
    let j = i;
    while (j < kinds.length && kinds[j] === 'fail') j++;
    const kind = j - i >= R.dropSeconds ? 'drop' : 'spike';
    for (let k = i; k < j; k++) kinds[k] = kind;
    i = j;
  }
  return kinds;
}

// 把連續（或只隔幾秒）的飆高、斷線合併成事件
function eventsOf(kinds, seconds) {
  const events = [];
  let current = null;
  kinds.forEach((kind, t) => {
    if (kind === 'missing') { current = null; return; }
    if (kind === 'ok') return;
    const s = seconds[t];
    if (current && current.type === kind && t - current.end - 1 <= OBSERVE_RULES.mergeGap) {
      current.end = t;
    } else {
      current = { type: kind, start: t, end: t, bad_seconds: 0, peak_ms: null, timeout: false };
      events.push(current);
    }
    current.bad_seconds += 1;
    if (s.state === 'ok') current.peak_ms = Math.max(current.peak_ms ?? 0, s.ms);
    else current.timeout = true;
  });
  return events.map((e) => ({ ...e, peak_ms: round1(e.peak_ms), duration: e.end - e.start + 1 }));
}

function rangesOf(kinds, kind) {
  const ranges = [];
  kinds.forEach((k, t) => {
    if (k !== kind) return;
    const last = ranges.at(-1);
    if (last && last.end === t - 1) last.end = t;
    else ranges.push({ start: t, end: t });
  });
  return ranges;
}

// 只有一個網站有問題（另一個正常，所以你的網路沒事）
function siteIssuesOf(samples, kinds, measured) {
  const R = OBSERVE_RULES;
  const issues = [];
  for (const target of OBSERVE_TARGETS) {
    const values = samples[target.id] ?? [];
    const base = median(values.filter(isOk));
    let bad = 0;
    kinds.forEach((kind, t) => {
      if (kind !== 'ok') return;
      const v = values[t];
      if (v === -1 || (isOk(v) && base != null && v >= base + R.spikeExtraMs && v >= base * R.spikeRatio)) bad++;
    });
    if (bad >= Math.max(R.siteMinSeconds, Math.ceil(measured * R.siteShare))) {
      issues.push({ id: target.id, name: target.name, seconds: bad });
    }
  }
  return issues;
}

// 分析一次觀察。marks：使用者按「剛剛卡了」的秒數
export function analyzeObservation({ samples, marks = [], elapsed }) {
  const R = OBSERVE_RULES;
  const seconds = networkSeconds(samples, elapsed);
  const okMs = seconds.filter((s) => s.state === 'ok').map((s) => s.ms);
  const baseline = median(okMs);
  const kinds = classify(seconds, baseline);
  const events = eventsOf(kinds, seconds);
  const missingRanges = rangesOf(kinds, 'missing');
  const measured = kinds.filter((k) => k !== 'missing').length;
  const missing = kinds.length - measured;
  const spikes = events.filter((e) => e.type === 'spike');
  const drops = events.filter((e) => e.type === 'drop');
  const spikeSeconds = spikes.reduce((sum, e) => sum + e.bad_seconds, 0);
  const markList = marks
    .filter((t) => t >= 0 && t < kinds.length)
    .map((t) => ({ t, matched: events.some((e) => e.start <= t + R.markAfter && e.end >= t - R.markBefore) }));
  const matched = markList.filter((mk) => mk.matched).length;

  let code;
  if (measured < R.minSeconds) code = 'obs_too_short';
  else if (missing > kinds.length * R.mostlyMissing) code = 'obs_mostly_missing';
  else if (drops.length) code = 'obs_drops';
  else if (spikes.length >= R.unstableSpikes || spikeSeconds >= measured * R.unstableShare) code = 'obs_unstable';
  else if (spikes.length === 1) code = 'obs_one_spike';
  else if (markList.length && !matched) code = 'obs_app_side';
  else code = 'obs_stable';

  return {
    rules_version: OBSERVE_RULES_VERSION,
    code,
    elapsed: kinds.length,
    measured,
    missing,
    baseline: round1(baseline),
    p95: round1(quantile(okMs, 0.95)),
    spike_count: spikes.length,
    spike_seconds: spikeSeconds,
    drop_count: drops.length,
    drop_seconds: drops.reduce((sum, e) => sum + e.bad_seconds, 0),
    longest_drop: drops.reduce((max, e) => Math.max(max, e.duration), 0),
    events,
    missing_ranges: missingRanges,
    site_issues: siteIssuesOf(samples, kinds, measured),
    marks: markList,
    marks_matched: matched,
    seconds,
    kinds,
  };
}

// ---------- 白話說明 ----------

const CONNECTION_TEXT = {
  wifi: {
    name: 'Wi-Fi',
    where: 'Wi-Fi 訊號不穩或路由器',
    next: '改接網路線（或走到路由器旁邊）再觀察一次：接線後就穩了，就是 Wi-Fi 的問題',
  },
  wired: {
    name: '網路線',
    where: '數據機或電信業者',
    next: '重開數據機和路由器後再觀察一次；還是一樣的話，可以把這份觀察結果給電信業者的客服看',
  },
  mobile: {
    name: '行動網路',
    where: '行動網路的訊號或基地台太擠',
    next: '移到訊號好的地方（窗邊、室外），或改連 Wi-Fi 再觀察一次',
  },
};

// 最嚴重的一次：超過 3 秒沒回應的優先，其次是延遲最高的
function worstOf(events) {
  return events.reduce((x, e) => {
    if (x.timeout !== e.timeout) return x.timeout ? x : e;
    return (e.peak_ms ?? 0) > (x.peak_ms ?? 0) ? e : x;
  });
}

// 中文後面接英文時加空格：「你用 Wi-Fi，」「你用網路線，」（後面都接標點，不用再加）
function spaced(text) {
  return /^[A-Za-z0-9]/.test(text) ? ` ${text}` : text;
}

// timeOf(t)：第 t 秒的時間文字（例如「14:05:23」），由畫面提供
// ctx：{ connection, symptom, bloatPoor（剛才的檢測有沒有發現網路塞車）, durationS（選的觀察長度）, timeOf }
// 回傳 { headline, reasons, suggestions }
export function describeObservation(a, ctx = {}) {
  const conn = CONNECTION_TEXT[ctx.connection] ?? CONNECTION_TEXT.wifi;
  const timeOf = ctx.timeOf ?? ((t) => `第 ${t} 秒`);
  const dur = durationText(a.elapsed);
  const base = formatValue('latency', a.baseline);
  const spikes = a.events.filter((e) => e.type === 'spike');
  const peak = (e) => (e.timeout ? '超過 3 秒沒回應' : formatValue('latency', e.peak_ms));
  const yourNetwork = `你用${spaced(conn.name)}，最可能是${spaced(conn.where)}。`;
  const longest = (ctx.durationS ?? a.elapsed) >= 600; // 已經選了最長的 10 分鐘
  let headline;
  let reasons = [];
  let suggestions = [];

  switch (a.code) {
    case 'obs_too_short':
      return {
        headline: '觀察不到 1 分鐘，資料太少，沒辦法判斷',
        reasons: [`這次只量到 ${durationText(a.measured)}，至少要 1 分鐘才看得出網路穩不穩。`],
        suggestions: ['再觀察一次，選 3 分鐘以上'],
      };
    case 'obs_mostly_missing':
      return {
        headline: '網頁被暫停太久，沒辦法判斷',
        reasons: [`${dur}裡有 ${durationText(a.missing)}網頁被瀏覽器暫停（例如切到別的 App、螢幕關掉），那段時間沒辦法量。`],
        suggestions: [
          '觀察時讓這個網頁保持在畫面上，螢幕不要關',
          '要在同一支手機玩遊戲或視訊時，改用另一台裝置（電腦或另一支手機）連同一個網路來觀察',
        ],
      };
    case 'obs_drops':
      headline = `這 ${dur}斷線 ${a.drop_count} 次，最長 ${durationText(a.longest_drop)}`;
      reasons = [
        'Cloudflare 和 Google 兩個不同的網站同時沒有回應，代表是你這端的網路斷了，不是某個網站的問題。',
        yourNetwork,
      ];
      suggestions = [conn.next];
      break;
    case 'obs_unstable':
      headline = `延遲時常飆高：${dur}內 ${a.spike_count} 次，共 ${durationText(a.spike_seconds)}`;
      reasons = [
        `平常延遲約 ${base}，飆高時最高到 ${peak(worstOf(spikes))}。`,
        `兩個不同的網站同時變慢，代表問題在你這端的網路。${yourNetwork}`,
      ];
      if (ctx.bloatPoor) {
        reasons.push('剛才的檢測發現「網路塞車」（下載或上傳時延遲暴增），飆高很可能是家裡其他裝置或程式在大量傳資料。');
        suggestions.push('暫停其他裝置的下載、系統更新、雲端備份和影片後，再觀察一次');
      }
      suggestions.push(conn.next);
      break;
    case 'obs_one_spike': {
      const e = spikes[0];
      headline = `大致穩定，只在 ${timeOf(e.start)} 飆高一次（${durationText(e.duration)}）`;
      reasons = [`平常延遲約 ${base}，那次最高到 ${peak(e)}；偶爾一次短暫飆高，一般使用不太會感覺到。`];
      suggestions = [longest
        ? '如果還是常常覺得卡，下次覺得卡的時候再觀察一次，觀察中覺得卡就按「剛剛卡了」'
        : '如果還是常常覺得卡，選 10 分鐘再觀察一次，比較容易抓到'];
      break;
    }
    case 'obs_app_side':
      headline = '你覺得卡的時候，網路都正常';
      reasons = [
        `你按了 ${a.marks.length} 次「剛剛卡了」，那些時間點前後網路的延遲都正常（約 ${base}），也沒有斷線。`,
        '所以卡頓比較可能來自那個 App 或遊戲的伺服器，或是裝置本身（例如手機太燙、背景程式太多），不是你的網路。',
      ];
      suggestions = ['換一個 App 或遊戲試試看，只有某一個會卡，就是它那邊的問題', '重開裝置、關掉背景程式再試'];
      break;
    default:
      headline = `這 ${dur}沒有斷線，延遲也沒有飆高`;
      reasons = [`延遲一直維持在 ${base} 左右（95% 的時間在 ${formatValue('latency', a.p95)} 以內），沒有斷線，也沒有明顯飆高。`];
      suggestions = [ctx.symptom === 'unstable'
        ? `時好時壞的問題可能剛好沒有發生。下次覺得卡的時候再觀察${longest ? '' : '，或選 10 分鐘'}；觀察中覺得卡就按「剛剛卡了」`
        : '網路本身很穩；如果還是覺得卡，可能是那個 App 或網站的問題'];
  }

  // 補充說明
  if (a.marks.length && a.code !== 'obs_app_side') {
    reasons.push(a.marks_matched
      ? `你按了 ${a.marks.length} 次「剛剛卡了」，其中 ${a.marks_matched} 次同時量到延遲飆高或斷線，表示你感覺到的卡頓和網路有關。`
      : `你按了 ${a.marks.length} 次「剛剛卡了」，但那些時間點網路都正常，卡頓可能有一部分來自 App 或裝置本身。`);
  }
  for (const issue of a.site_issues) {
    reasons.push(`另外，${issue.name} 有 ${durationText(issue.seconds)}沒回應或特別慢，但另一個網站正常，那是 ${issue.name} 那邊的問題，不是你的網路。`);
  }
  if (a.baseline != null && a.baseline > OBSERVE_RULES.highLatencyMs) {
    reasons.push(`延遲一直都偏高（約 ${base}），玩即時遊戲、視訊會覺得慢半拍。`);
  }
  if (a.missing > 0) {
    reasons.push(`有 ${durationText(a.missing)}網頁被暫停沒量到（圖上灰色的部分），那段時間不算。`);
  }
  return { headline, reasons, suggestions };
}

// ---------- 時間軸和表格 ----------

export const KIND_LABELS = { ok: '正常', spike: '延遲飆高', drop: '斷線', missing: '沒量到' };
export const EVENT_LABELS = { spike: '延遲飆高', drop: '斷線' };
const CHART_MAX_MS = 1000; // 數值軸最高到 1 秒，更高的畫在最上面

function valueText(v) {
  if (v === -1) return '沒回應';
  if (typeof v !== 'number') return '沒量到';
  return formatValue('latency', v);
}

// 給 chart.js 的 drawLineChart：每秒一個點（x 是毫秒時間），飆高、斷線、沒量到畫成底色時段，「剛剛卡了」畫成三角形
// a：analyzeObservation 的結果；startedAt：開始的時間（毫秒）；durationS：選的觀察長度（觀察中線從左往右長）
export function chartData(a, samples, { startedAt, intervalMs = 1000, durationS = null }) {
  const xOf = (t) => startedAt + t * intervalMs;
  const points = a.seconds.map((s) => ({
    x: xOf(s.t),
    y: s.state === 'ok' ? s.ms : null,
    t: s.t,
    kind: a.kinds[s.t],
    values: Object.fromEntries(OBSERVE_TARGETS.map((target) => [target.id, samples[target.id]?.[s.t]])),
  }));
  const band = (start, end, kind) => ({ start: xOf(start - 0.5), end: xOf(end + 0.5), kind });
  const bands = [
    ...a.missing_ranges.map((r) => band(r.start, r.end, 'missing')),
    ...a.events.map((e) => band(e.start, e.end, e.type)),
  ];
  const okMs = a.seconds.filter((s) => s.state === 'ok').map((s) => s.ms);
  const maxMs = okMs.length ? Math.max(...okMs) : 0;
  // 至少畫到「算飆高」的高度，很穩的時候線才不會因為刻度太細而看起來忽高忽低
  const floor = a.baseline == null ? 50 : Math.max(a.baseline + OBSERVE_RULES.spikeExtraMs, a.baseline * OBSERVE_RULES.spikeRatio);
  const end = Math.max(durationS ?? 0, a.elapsed) - 1;
  return {
    points,
    bands,
    markers: a.marks.map((mk) => ({ x: xOf(mk.t) })),
    xDomain: [xOf(-0.5), xOf(Math.max(end, 1) + 0.5)],
    yMax: Math.max(floor, Math.min(maxMs, CHART_MAX_MS)),
    clipped: maxMs > CHART_MAX_MS,
  };
}

// 時間軸的提示框。timeOf(t)：第 t 秒的時間文字
export function pointTooltip(p, timeOf) {
  const kind = p.kind ?? 'ok';
  const value = p.y == null ? (kind === 'drop' ? '沒回應' : KIND_LABELS[kind]) : formatValue('latency', p.y);
  const lines = OBSERVE_TARGETS.map((t) => `${t.name}：${valueText(p.values?.[t.id])}`);
  if (kind !== 'ok' && p.y != null) lines.unshift(KIND_LABELS[kind]);
  if (kind === 'drop') lines.unshift('斷線');
  return { value, lines, time: timeOf(p.t) };
}

// 每秒的表格（給不方便看圖的人）：時間、你的網路、各網站、狀態
export function secondRows(a, samples, timeOf) {
  return a.seconds.map((s) => [
    { text: timeOf(s.t) },
    { text: s.state === 'ok' ? formatValue('latency', s.ms) : valueText(s.state === 'fail' ? -1 : null), num: true },
    ...OBSERVE_TARGETS.map((t) => ({ text: valueText(samples[t.id]?.[s.t]), num: true })),
    { text: KIND_LABELS[a.kinds[s.t]], className: a.kinds[s.t] === 'ok' ? 'muted' : null },
  ]);
}

// 事件列表：哪一種（按了「剛剛卡了」的另外註明）、開始時間、多久、最高延遲
export function eventRows(a, timeOf) {
  const R = OBSERVE_RULES;
  return a.events.map((e) => {
    const marked = a.marks.some((mk) => e.start <= mk.t + R.markAfter && e.end >= mk.t - R.markBefore);
    return [
      { text: EVENT_LABELS[e.type], sub: marked ? '你按了「剛剛卡了」' : null },
      { text: timeOf(e.start) },
      { text: durationText(e.duration), num: true },
      { text: e.timeout ? '超過 3 秒' : formatValue('latency', e.peak_ms), num: true },
    ];
  });
}

// ---------- 開始和結束的速度比較 ----------

const SPEED_ROWS = [
  ['download', '下載速度'],
  ['upload', '上傳速度'],
  ['latency', '延遲'],
  ['bloat', '網路塞車'],
];

// start、end：測速結果（m.speed 的格式），可以是 null。回傳表格的列
export function speedRows(start, end) {
  // 和診斷用同一套算法（例如網路塞車＝忙碌時延遲－閒置延遲）
  const a = start ? extractMetrics({ speed: start }) : {};
  const b = end ? extractMetrics({ speed: end }) : {};
  return SPEED_ROWS.map(([name, label]) => {
    const before = a[name] ?? null;
    const after = b[name] ?? null;
    const { change, pct } = changeOf(name, before, after);
    return { name, label, before: formatValue(name, before), after: formatValue(name, after), change, text: changeText(name, change, pct) };
  });
}

// ---------- 我的紀錄（存在這個瀏覽器，見 history.js） ----------

// 觀察的摘要：kind 是 'observe'，和檢測的紀錄放在同一個清單，「和你之前比」會跳過它
export function observationEntry(obs, a, headline, { id, roundId = null } = {}) {
  return {
    id,
    kind: 'observe',
    round_id: roundId,
    created_at: obs.created_at,
    symptom: obs.symptom,
    connection_type: obs.connection,
    duration_s: obs.duration_s,
    elapsed_s: a.elapsed,
    code: a.code,
    headline,
    baseline: a.baseline,
    spike_count: a.spike_count,
    drop_count: a.drop_count,
    longest_drop: a.longest_drop,
    missing: a.missing,
    isp: null,
    share_id: null,
  };
}

// ---------- 存到後端的資料 ----------

export const STARTED_AGO_MAX_MS = 7_200_000; // 要和後端 schemas.py 的 started_ago_ms 上限一致

// 存觀察時要連到這一輪的哪一次檢測：觀察前的那次；它沒存成功就往前找最近一次有存到的
export function linkedShareId(tests, afterTest) {
  if (!Array.isArray(tests) || afterTest == null) return null;
  for (let i = Math.min(afterTest, tests.length - 1); i >= 0; i -= 1) {
    if (tests[i]?.saved?.share_id) return tests[i].saved.share_id;
  }
  return null;
}

// 幾毫秒前開始觀察。送相對時間給後端，使用者電腦的時鐘不準也沒關係；
// 算出來不合理（例如中間調過時鐘）就不送，免得整筆觀察因為這個欄位存不進去
export function startedAgoMs(startedAt, now) {
  const ago = Math.round(now - startedAt);
  return Number.isFinite(ago) && ago >= 0 && ago <= STARTED_AGO_MAX_MS ? ago : null;
}

// obs：main.js 裡的觀察紀錄。
// roundToken、now 只在真的要送出時給（這一輪的密鑰、送出的時間）；畫面上顯示的原始資料不含這兩項
export function observationPayload(obs, { appVersion, measurementShareId, roundToken = null, now = null }) {
  const a = obs.analysis;
  const payload = {
    schema_version: 1,
    app_version: appVersion,
    rules_version: OBSERVE_RULES_VERSION,
    measurement_share_id: measurementShareId ?? null,
    symptom: obs.symptom,
    connection_type: obs.connection,
    duration_s: obs.duration_s,
    elapsed_s: a.elapsed,
    interval_ms: obs.interval_ms,
    samples: Object.fromEntries(OBSERVE_TARGETS.map((t) => [
      t.id, Array.from({ length: a.elapsed }, (_, i) => {
        const v = obs.samples[t.id]?.[i];
        return typeof v === 'number' ? round1(v) : null;
      }),
    ])),
    marks: a.marks.map((mk) => mk.t),
    conclusion: a.code,
    summary: {
      baseline_ms: a.baseline,
      p95_ms: a.p95,
      spike_count: a.spike_count,
      spike_seconds: a.spike_seconds,
      drop_count: a.drop_count,
      drop_seconds: a.drop_seconds,
      longest_drop_s: a.longest_drop,
      missing_seconds: a.missing,
      marks_matched: a.marks_matched,
      site_issues: a.site_issues.map((x) => x.id),
    },
    end_speed: obs.end_speed ?? null,
  };
  if (roundToken) payload.round_token = roundToken;
  if (now != null) payload.started_ago_ms = startedAgoMs(obs.started_at, now);
  return payload;
}
