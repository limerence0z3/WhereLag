// 自己的歷史紀錄：存在這個瀏覽器（localStorage），不會上傳，也不用登入。
//
// 每次檢測（含重測）存一筆摘要，最多 100 筆（新的在前）。持續觀察（M6）也存在同一個清單，kind 是 'observe'（見 observe.js）。
// 換瀏覽器、換裝置、清除瀏覽器資料就看不到了。

import { MIN_DELTA } from './retest.js';

export const HISTORY_KEY = 'wherelag-history-v1';
export const HISTORY_MAX = 100;
const RECENT_COUNT = 5;     // 「和你之前比」用最近幾次的中位數
const CHANGE_RATIO = 0.2;   // 差 20% 以上（而且超過 MIN_DELTA）才說「比平常快／慢」

// 數字越大越好的指標
const HIGHER_IS_BETTER = new Set(['download', 'upload']);

// 瀏覽器可能不允許使用 localStorage（例如某些無痕模式），拿不到就回傳 null
export function browserStorage() {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function isEntry(x) {
  return x && typeof x === 'object' && typeof x.id === 'string' && typeof x.created_at === 'string';
}

export function loadHistory(storage) {
  if (!storage) return [];
  try {
    const list = JSON.parse(storage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(list) ? list.filter(isEntry) : [];
  } catch {
    return []; // 資料壞掉就當作沒有
  }
}

function saveHistory(storage, list) {
  if (!storage) return false;
  try {
    storage.setItem(HISTORY_KEY, JSON.stringify(list.slice(0, HISTORY_MAX)));
    return true;
  } catch {
    return false; // 空間不夠或不允許儲存
  }
}

// 由檢測紀錄和診斷結果做成一筆摘要（不存網站清單、原始數字等細節）
export function historyEntry(m, d, { id, roundId = null, action = null } = {}) {
  const x = d.metrics;
  return {
    id,
    round_id: roundId,
    created_at: m.created_at,
    symptom: m.symptom,
    connection_type: m.connection_type,
    action,
    score: d.score,
    code: d.code,
    headline: d.headline,
    download: x.download,
    upload: x.upload,
    latency: x.latency,
    jitter: x.jitter,
    bloat: x.bloat,
    isp: null,
    region: null,
    share_id: null,
  };
}

// 加一筆（同一個 id 會取代舊的），回傳新的清單
export function addToHistory(storage, entry) {
  const list = [entry, ...loadHistory(storage).filter((e) => e.id !== entry.id)];
  saveHistory(storage, list);
  return list.slice(0, HISTORY_MAX);
}

// 更新一筆（例如儲存成功後補上電信業者）
export function updateHistory(storage, id, patch) {
  const list = loadHistory(storage).map((e) => (e.id === id ? { ...e, ...patch } : e));
  saveHistory(storage, list);
  return list;
}

export function clearHistory(storage) {
  if (!storage) return;
  try {
    storage.removeItem(HISTORY_KEY);
  } catch {
    // 不允許就算了
  }
}

function median(values) {
  const v = values.filter((x) => typeof x === 'number' && Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

// 這次和「平常」比：better／worse／same，pct 是差幾 %
export function changeOf(name, usual, now) {
  if (usual == null || now == null || usual <= 0) return { change: null, pct: null };
  const ratio = (now - usual) / usual;
  const pct = Math.round(Math.abs(ratio) * 100);
  if (Math.abs(now - usual) < (MIN_DELTA[name] ?? 0) || Math.abs(ratio) < CHANGE_RATIO) return { change: 'same', pct };
  const up = ratio > 0;
  return { change: up === HIGHER_IS_BETTER.has(name) ? 'better' : 'worse', pct };
}

// 和自己之前的檢測比：同一種連線方式、不是這一輪的、比這次早的最近 5 次
// 回傳 null 代表之前沒有可以比的紀錄
export function compareWithHistory(list, current, { roundId = null } = {}) {
  const previous = list
    .filter((e) => e.kind !== 'observe') // 持續觀察的紀錄沒有速度，不拿來比
    .filter((e) => e.id !== current.id && e.connection_type === current.connection_type)
    .filter((e) => !roundId || e.round_id !== roundId)
    .filter((e) => e.created_at < current.created_at)
    .sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  if (!previous.length) return null;
  const recent = previous.slice(0, RECENT_COUNT);
  const rows = ['download', 'latency', 'bloat'].map((name) => {
    const usual = median(recent.map((e) => e[name]));
    return { name, usual, now: current[name], ...changeOf(name, usual, current[name]) };
  });
  return { total: previous.length, used: recent.length, rows };
}
