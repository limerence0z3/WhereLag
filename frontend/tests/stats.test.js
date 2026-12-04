// 統計頁和折線圖的單元測試：cd frontend && node --test tests/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { nearestIndex, niceTicks, splitSegments, taiwanTimeText, timeTicks, typicalGap } from '../js/chart.js';
import { chartTableRows, chartTooltip, defaultChartAsn, radarOverview, seriesFrom, siteOverview } from '../js/stats.js';

const HOUR = 3600 * 1000;

// ---------- 折線圖的計算 ----------

test('刻度從 0 開始、整齊、蓋過最大值', () => {
  assert.deepEqual(niceTicks(30), [0, 10, 20, 30]);
  assert.deepEqual(niceTicks(22), [0, 10, 20, 30]);
  assert.deepEqual(niceTicks(44.5), [0, 20, 40, 60]);
  assert.deepEqual(niceTicks(3.2), [0, 1, 2, 3, 4]);
  assert.deepEqual(niceTicks(0), [0, 1]);
});

test('時間刻度用台灣時間，半夜 0 點顯示日期', () => {
  const start = Date.parse('2026-12-02T07:00:00Z'); // 台灣 12/2 15:00
  const ticks = timeTicks(start, start + 23 * HOUR);
  assert.deepEqual(ticks.map((t) => t.label), ['18:00', '12/3', '6:00', '12:00']);
  assert.equal(taiwanTimeText(start), '12/2 15:00');
  // 短時間（M6 觀察模式）：每 5 分鐘
  const short = timeTicks(start + 2 * 60000, start + 22 * 60000);
  assert.deepEqual(short.map((t) => t.label), ['15:05', '15:10', '15:15', '15:20']);
});

test('資料中斷的地方把線斷開', () => {
  const pts = [0, 1, 2, 6, 7].map((h) => ({ x: h * HOUR, y: 10 }));
  assert.equal(typicalGap(pts), HOUR);
  assert.deepEqual(splitSegments(pts, 2.5 * HOUR).map((s) => s.length), [3, 2]);
  const withHole = [{ x: 0, y: 1 }, { x: 1, y: NaN }, { x: 2, y: 3 }];
  assert.deepEqual(splitSegments(withHole).map((s) => s.length), [1, 1]);
  assert.equal(nearestIndex(pts, 5.4 * HOUR), 3);
});

// ---------- Cloudflare Radar ----------

const LAST_24H = {
  timestamps: ['2026-12-03T04:00:00Z', '2026-12-03T05:00:00Z'],
  p25: ['9.9', '10.2'], p50: ['16.5', '17.1'], p75: ['30', null],
};

const RADAR = {
  status: 'ok',
  isps: [
    {
      asn: 3462, name: '中華電信', status: 'ok', tests: 22273,
      period: { start: '2026-09-04T00:00:00Z', end: '2026-12-03T00:00:00Z' },
      download: 100.8, upload: 59.1, latency: 17,
      now: { status: 'worse' }, last_24h: LAST_24H,
    },
    { asn: 24158, name: '台灣大哥大', status: 'too_few', now: { status: 'unknown' }, last_24h: { timestamps: [] } },
    { asn: 9674, name: '遠傳電信', status: 'unavailable', now: { status: 'unavailable' }, last_24h: null },
  ],
};

test('Radar：各電信的表格', () => {
  const v = radarOverview(RADAR);
  assert.equal(v.status, 'ok');
  assert.deepEqual(v.rows.map((r) => [r.name, r.download, r.latency, r.tests, r.now.text]), [
    ['中華電信', '100.8', '17', '22,273 次測速', '比平常慢'],
    ['台灣大哥大', '—', '—', null, '資料不足'],
    ['遠傳電信', '—', '—', null, '—'],
  ]);
  assert.match(v.source, /2026\/9\/4～2026\/12\/3 在台灣的測速/);
  assert.match(v.note, /台灣大哥大的測速次數太少/);
  assert.deepEqual(v.charts.map((c) => c.asn), [3462]); // 沒有 24 小時資料的不畫
  assert.equal(radarOverview({ status: 'unavailable', isps: [] }).status, 'unavailable');
  assert.equal(radarOverview(null).status, 'unavailable');
});

test('Radar：24 小時延遲轉成折線圖的點、提示框、表格', () => {
  const pts = seriesFrom(LAST_24H);
  assert.deepEqual(pts[0], { x: Date.parse('2026-12-03T04:00:00Z'), y: 16.5, low: 9.9, high: 30 });
  assert.ok(Number.isNaN(pts[1].high));
  assert.deepEqual(chartTooltip(pts[0]), {
    value: '17 ms', label: '中位數', lines: ['中間一半的人：9.9 ms～30 ms'], time: '12/3 12:00（台灣時間）',
  });
  assert.deepEqual(chartTooltip(pts[1]).lines, []);
  assert.deepEqual(chartTableRows(pts).map((r) => r.map((c) => c.text)), [
    ['12/3 13:00', '17 ms', '10 ms', '—'],
    ['12/3 12:00', '17 ms', '9.9 ms', '30 ms'],
  ]);
});

test('圖表預設畫使用者最近一次的電信，沒有就畫中華電信', () => {
  const charts = [{ asn: 24158, name: '台灣大哥大' }, { asn: 3462, name: '中華電信' }];
  assert.equal(defaultChartAsn(charts, [{ isp: null }, { isp: '台灣大哥大' }]), 24158);
  assert.equal(defaultChartAsn(charts, [{ isp: '小電信' }]), 3462);
  assert.equal(defaultChartAsn(charts), 3462);
  assert.equal(defaultChartAsn([{ asn: 9674, name: '遠傳電信' }]), 9674);
  assert.equal(defaultChartAsn([]), null);
});

// ---------- WhereLag 使用者 ----------

const SITE = {
  min_count: 10, recent_days: 90, total: 1234, recent_total: 40, first_total: 20,
  diagnoses: [{ code: 'looks_fine', count: 12 }, { code: 'bufferbloat', count: 6 }, { code: 'wifi_unstable', count: 2 }],
  connections: [{ type: 'wifi', count: 30 }, { type: 'mobile', count: 10 }],
  retests: [{ action: 'near_router', count: 12, improved: 9 }, { action: 'wired', count: 3, improved: 3 }],
  isps: [{ asn: 3462, name: '中華電信', count: 15, download: 80, upload: 30, latency: 8, bloat: 40 }],
  observations: { total: 14, counted: 12, conclusions: [{ code: 'obs_stable', count: 9 }, { code: 'obs_drops', count: 3 }] },
};

test('本站：樣本夠時的各區塊', () => {
  const v = siteOverview(SITE);
  assert.deepEqual(v.totals.map((t) => t.value), ['1,234', '40', '20']);
  assert.deepEqual(v.diagnoses.bars.map((b) => [b.label, b.ratio, b.value]), [
    ['正常', 1, '12 次（60%）'],
    ['網路塞車', 0.5, '6 次（30%）'],
    ['Wi-Fi 訊號不穩', 2 / 12, '2 次（10%）'],
  ]);
  assert.equal(v.connections, '連線方式（最近 90 天）：Wi-Fi 30 次、行動網路 10 次。');
  assert.deepEqual(v.isps.rows[0].map((c) => c.text), ['中華電信', '80.0', '30.0', '8.0', '40']);
  assert.equal(v.isps.rows[0][0].sub, '15 次檢測');
  assert.deepEqual(v.retests.rows.map((r) => r.map((c) => c.text)), [
    ['走到路由器旁邊', '12', '9', '75%'],
    ['改接網路線', '3', '3', '次數還不夠'],
  ]);
  assert.deepEqual(v.observations.bars.map((b) => [b.label, b.ratio, b.value]), [
    ['很穩', 1, '9 次（75%）'],
    ['會斷線', 1 / 3, '3 次（25%）'],
  ]);
  assert.match(v.observations.note, /^12 次持續觀察的結論（另外 2 次觀察太短/);

  // 收起來時的重點
  assert.equal(v.diagnoses.hint, '最多：正常，12 次（60%）');
  assert.equal(v.observations.hint, '最多：很穩，9 次（75%）');
  assert.equal(v.isps.hint, '1 家電信累積了 10 次以上的檢測');
  assert.equal(v.retests.hint, '改善比例最高：走到路由器旁邊（75%）'); // 改接網路線只有 3 次，不算
});

test('本站：持續觀察不到 10 次、或舊版後端沒有這一項', () => {
  const few = siteOverview({ ...SITE, observations: { total: 5, counted: 4, conclusions: [{ code: 'obs_stable', count: 4 }] } });
  assert.deepEqual(few.observations.bars, []);
  assert.match(few.observations.note, /還不到 10 次（目前 4 次）/);
  assert.equal(few.observations.hint, few.observations.note);
  const { observations, ...old } = SITE;
  assert.equal(siteOverview(old).observations, null);
});

test('本站：樣本不夠時只顯示說明', () => {
  const v = siteOverview({ ...SITE, first_total: 4, diagnoses: [{ code: 'looks_fine', count: 4 }], connections: [], retests: [], isps: [] });
  assert.deepEqual(v.diagnoses.bars, []);
  assert.match(v.diagnoses.note, /還不到 10 次（目前 4 次）/);
  assert.equal(v.connections, null);
  assert.deepEqual(v.isps.rows, []);
  assert.match(v.isps.note, /還沒有電信業者累積到 10 次/);
  assert.equal(v.retests.note, '還沒有人使用引導重測。');
  assert.equal(v.diagnoses.hint, v.diagnoses.note);
  assert.equal(v.isps.hint, v.isps.note);
  assert.equal(v.retests.hint, '還沒有人使用引導重測。');
  const fewRetests = siteOverview({ ...SITE, retests: [{ action: 'wired', count: 3, improved: 3 }] });
  assert.equal(fewRetests.retests.hint, '每個動作的重測都還不到 10 次，還不能比較');
  assert.equal(siteOverview(null), null);
});
