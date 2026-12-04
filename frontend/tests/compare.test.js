// 和別人比、和自己之前比的單元測試：cd frontend && node --test tests/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { describeHistory, describeIspNow, describeRadar, describeSite, othersHint } from '../js/compare.js';
import { diagnose } from '../js/diagnosis.js';
import {
  HISTORY_KEY, HISTORY_MAX, addToHistory, changeOf, clearHistory, compareWithHistory, historyEntry, loadHistory, updateHistory,
} from '../js/history.js';
import { makeMeasurement } from './fixtures.js';

// 假的 localStorage
function fakeStorage(initial = {}) {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => { data[k] = String(v); },
    removeItem: (k) => { delete data[k]; },
  };
}

const RADAR_OK = {
  status: 'ok', tests: 22273,
  period: { start: '2026-09-04T00:00:00Z', end: '2026-12-03T00:00:00Z' },
  metrics: {
    download: { you: 46.4, median: 100.8, better_than_pct: 24 },
    upload: { you: 30, median: 59.1, better_than_pct: 31 },
    latency: { you: 4.3, median: 17, better_than_pct: 96 },
  },
};

// ---------- Radar ----------

test('Radar：表格、摘要、資料來源', () => {
  const r = describeRadar(RADAR_OK, '中華電信');
  assert.equal(r.status, 'ok');
  assert.equal(r.summary, '和中華電信的使用者比，你的下載速度比約 24% 的測速結果快，延遲比約 96% 的結果低。');
  assert.deepEqual(r.rows.map((x) => [x.label, x.you, x.median, x.better]), [
    ['下載速度', '46.4 Mbps', '100.8 Mbps', '贏過 24%'],
    ['上傳速度', '30.0 Mbps', '59.1 Mbps', '贏過 31%'],
    ['延遲', '4.3 ms', '17 ms', '贏過 96%'],
  ]);
  assert.match(r.source, /2026\/9\/4～2026\/12\/3 的 22,273 次測速/);
  assert.equal(r.short, '和中華電信的測速比：下載贏過 24%、延遲贏過 96%');
});

test('Radar：拿不到、查不到電信、樣本太少', () => {
  assert.equal(describeRadar(null).status, 'unavailable');
  assert.equal(describeRadar({ status: 'unavailable' }).status, 'unavailable');
  assert.equal(describeRadar({ status: 'no_isp' }).status, 'no_isp');
  assert.match(describeRadar({ status: 'too_few' }, '小電信').note, /小電信的測速次數太少/);
});

test('電信業者現在正常嗎', () => {
  const base = { latency_now: 32, latency_usual: 16, ratio: 2 };
  assert.equal(describeIspNow({ ...base, status: 'worse' }, '中華電信').tone, 'warn');
  assert.match(describeIspNow({ ...base, status: 'worse' }, '中華電信').text, /中華電信整體現在比平常慢（延遲約 32 ms，平常這個時段約 16 ms）/);
  assert.equal(describeIspNow({ ...base, status: 'normal' }, '中華電信').tone, 'ok');
  assert.equal(describeIspNow({ status: 'unknown' }, '中華電信').tone, 'muted');
  assert.equal(describeIspNow({ status: 'unavailable' }), null);
  assert.equal(describeIspNow(null), null);
  assert.equal(describeIspNow({ ...base, status: 'worse' }, '中華電信').short, '中華電信現在比平常慢');
  assert.equal(describeIspNow({ ...base, status: 'normal' }, '中華電信').short, '中華電信現在正常');
  assert.equal(describeIspNow({ status: 'unknown' }, '中華電信').short, null);
});

test('和別人比收起來時的重點（一行）', () => {
  const now = describeIspNow({ latency_now: 16, latency_usual: 16, ratio: 1, status: 'normal' }, '中華電信');
  const radar = describeRadar(RADAR_OK, '中華電信');
  assert.equal(othersHint(now, radar, null), '中華電信現在正常；和中華電信的測速比：下載贏過 24%、延遲贏過 96%');
  assert.equal(othersHint(null, radar, null), '和中華電信的測速比：下載贏過 24%、延遲贏過 96%');
  assert.equal(othersHint(null, describeRadar(null), null), '目前沒有可以比較的資料');
  assert.match(othersHint(null, describeRadar(null), { status: 'ok', title: '同電信、高雄市的 12 次檢測' }), /WhereLag 上同電信、高雄市的 12 次檢測/);
});

// ---------- 本站使用者 ----------

test('本站使用者：樣本夠時的表格與說明', () => {
  const r = describeSite({
    status: 'ok', level: 'isp_region_slot', region: '高雄市', slot: 'evening', count: 12,
    medians: { download: 100, latency: 10, bloat: 20 }, you: { download: 50, latency: 11, bloat: 80 },
  }, '中華電信');
  assert.equal(r.title, '同電信、高雄市、晚上（18～24 點）的 12 次檢測');
  assert.deepEqual(r.rows.map((x) => x.text), ['比較慢（差 50%）', '差不多', '比較多（差 300%）']);
  assert.deepEqual(r.rows.map((x) => x.change), ['worse', 'same', 'worse']);
});

test('本站使用者：樣本不夠、查不到電信', () => {
  assert.match(describeSite({ status: 'too_few', count: 3, min_count: 10 }, '中華電信').note,
    /中華電信的檢測還不到 10 筆（目前 3 筆）/);
  assert.equal(describeSite({ status: 'no_isp' }), null);
});

// ---------- 自己的歷史紀錄 ----------

function entry(id, created_at, overrides = {}) {
  return { id, created_at, connection_type: 'wifi', round_id: null, download: 100, latency: 10, bloat: 20, ...overrides };
}

test('歷史紀錄：新增、更新、上限 100 筆、清除', () => {
  const storage = fakeStorage();
  const m = makeMeasurement({ symptom: 'game_lag' });
  const e = historyEntry(m, diagnose(m), { id: 'a', roundId: 'r1' });
  assert.equal(e.code, 'looks_fine');
  assert.equal(e.download, 81.8);
  addToHistory(storage, e);
  addToHistory(storage, { ...e, score: 50 }); // 同一個 id 取代
  assert.equal(loadHistory(storage).length, 1);
  updateHistory(storage, 'a', { isp: '中華電信' });
  assert.equal(loadHistory(storage)[0].isp, '中華電信');

  for (let i = 0; i < 120; i++) addToHistory(storage, entry(`x${i}`, `2026-12-0${(i % 9) + 1}T00:00:00Z`));
  const list = loadHistory(storage);
  assert.equal(list.length, HISTORY_MAX);
  assert.equal(list[0].id, 'x119'); // 新的在前
  clearHistory(storage);
  assert.deepEqual(loadHistory(storage), []);
});

test('歷史紀錄：資料壞掉或不能用 localStorage 時不會出錯', () => {
  assert.deepEqual(loadHistory(fakeStorage({ [HISTORY_KEY]: '{壞掉' })), []);
  assert.deepEqual(loadHistory(fakeStorage({ [HISTORY_KEY]: '[1, {"id": 2}, {"id": "ok", "created_at": "x"}]' })),
    [{ id: 'ok', created_at: 'x' }]);
  assert.deepEqual(loadHistory(null), []);
  const throwing = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); }, removeItem() { throw new Error('denied'); } };
  assert.deepEqual(loadHistory(throwing), []);
  assert.doesNotThrow(() => addToHistory(throwing, entry('a', '2026-12-03T00:00:00Z')));
  assert.doesNotThrow(() => clearHistory(throwing));
});

test('和你之前比：同連線方式、不同一輪、最近 5 次的中位數', () => {
  const list = [
    entry('now', '2026-12-03T10:00:00Z', { round_id: 'r9', download: 50, latency: 30, bloat: 20 }),
    entry('same-round', '2026-12-03T09:59:00Z', { round_id: 'r9', download: 999 }),
    entry('wired', '2026-12-03T09:00:00Z', { connection_type: 'wired', download: 999 }),
    entry('later', '2026-12-04T00:00:00Z', { download: 999 }),
    entry('observe', '2026-12-03T08:00:00Z', { kind: 'observe', download: undefined, latency: undefined, bloat: undefined }),
    ...[1, 2, 3, 4, 5, 6].map((d) => entry(`old${d}`, `2026-11-0${d}T00:00:00Z`, { download: d === 1 ? 999 : 100 })),
  ];
  const r = compareWithHistory(list, list[0], { roundId: 'r9' });
  assert.equal(r.total, 6);
  assert.equal(r.used, 5); // old1（最舊、999）沒用到
  const byName = Object.fromEntries(r.rows.map((x) => [x.name, x]));
  assert.equal(byName.download.usual, 100);
  assert.equal(byName.download.change, 'worse');
  assert.equal(byName.download.pct, 50);
  assert.equal(byName.latency.change, 'worse'); // 10 → 30 ms
  assert.equal(byName.bloat.change, 'same');

  assert.equal(compareWithHistory([list[0]], list[0]), null);
  const d = describeHistory(r, 'wifi');
  assert.equal(d.text, '和你之前用 Wi-Fi 的 5 次檢測（中位數）比：');
  assert.deepEqual(d.rows.map((x) => x.text), ['比較慢（差 50%）', '比較高（差 200%）', '差不多']);
  assert.equal(d.usualLabel, '你平常');
  assert.match(describeHistory(null, 'mobile').text, /第一次用行動網路檢測/);
  const one = describeHistory({ ...r, used: 1 }, 'wifi');
  assert.equal(one.text, '和你上一次用 Wi-Fi 的檢測比：');
  assert.equal(one.usualLabel, '上一次');

  // 收起來時的重點：只列有變化的項目
  assert.equal(d.short, '比你平常：下載速度比較慢（差 50%）、延遲比較高（差 200%）');
  assert.equal(one.short, '比上一次：下載速度比較慢（差 50%）、延遲比較高（差 200%）');
  const same = { ...r, rows: r.rows.map((x) => ({ ...x, change: 'same' })) };
  assert.equal(describeHistory(same, 'wifi').short, '和你平常差不多');
  assert.equal(describeHistory(null, 'wifi').short, '第一次用 Wi-Fi 檢測，還沒有可以比的紀錄');
});

test('變化太小算差不多', () => {
  assert.equal(changeOf('latency', 3.5, 4.3).change, 'same');  // 差 23%，但只差 0.8 ms
  assert.equal(changeOf('download', 100, 85).change, 'same');  // 差 15%
  assert.equal(changeOf('download', 100, 130).change, 'better');
  assert.equal(changeOf('download', null, 130).change, null);
});
