// 持續觀察的規則測試：node --test tests/*.test.js
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  OBSERVE_CODES, OBSERVE_LABELS, analyzeObservation, chartData, describeObservation, durationText,
  eventRows, networkSeconds, observationPayload, pointTooltip, quantile, secondRows, shouldOfferObserve, speedRows,
} from '../js/observe.js';
import { OBSERVE_SCENARIOS, makeMeasurement, makeSamples } from './fixtures.js';

const analyze = (seconds, opts = {}, marks = []) => analyzeObservation({ samples: makeSamples(seconds, opts), marks });

test('每個結論代碼都有簡短名稱', () => {
  assert.deepEqual(Object.keys(OBSERVE_LABELS).sort(), [...OBSERVE_CODES].sort());
});

test('durationText', () => {
  assert.equal(durationText(180), '3 分鐘');
  assert.equal(durationText(150), '2 分 30 秒');
  assert.equal(durationText(45), '45 秒');
  assert.equal(durationText(0), '0 秒');
});

test('quantile', () => {
  assert.equal(quantile([], 0.95), null);
  assert.equal(quantile([5, 1, 3, 2, 4], 0.95), 5);
  assert.equal(quantile([5, 1, 3, 2, 4], 0.5), 3);
});

test('什麼時候建議觀察', () => {
  assert.equal(shouldOfferObserve('unstable', 'wifi_signal'), true);
  assert.equal(shouldOfferObserve('unstable', 'looks_fine'), true);
  assert.equal(shouldOfferObserve('game_lag', 'looks_fine'), true);
  assert.equal(shouldOfferObserve('call_choppy', 'mostly_fine'), true);
  assert.equal(shouldOfferObserve('game_lag', 'bufferbloat'), false);
  assert.equal(shouldOfferObserve('slow_web', 'looks_fine'), false);
});

test('每一秒取兩個網站中比較快的；都沒回應是 fail；都沒量到是 missing', () => {
  const s = networkSeconds({ cloudflare: [10, -1, -1, null, undefined, 30], google: [20, 15, -1, null, null, -1] });
  assert.deepEqual(s.map((x) => x.state), ['ok', 'ok', 'fail', 'missing', 'missing', 'ok']);
  assert.deepEqual(s.map((x) => x.ms), [10, 15, null, null, null, 30]);
});

test('很穩：沒有飆高也沒有斷線', () => {
  const a = analyze(180);
  assert.equal(a.code, 'obs_stable');
  assert.equal(a.elapsed, 180);
  assert.equal(a.measured, 180);
  assert.equal(a.events.length, 0);
  assert.ok(a.baseline > 11 && a.baseline < 13, `baseline ${a.baseline}`);
});

test('量不到 1 分鐘不下結論', () => {
  assert.equal(analyze(45).code, 'obs_too_short');
  assert.equal(analyze(60).code, 'obs_stable');
});

test('飆高的門檻：比中位數多 50 ms 而且是 2 倍以上', () => {
  // 中位數約 12 ms：60 ms 不算（沒多 50），70 ms 算
  assert.equal(analyze(180, { spikes: [[50, 1, 60]] }).spike_count, 0);
  assert.equal(analyze(180, { spikes: [[50, 1, 70]] }).spike_count, 1);
  // 平常 100 ms：160 ms 不算（不到 2 倍），210 ms 算
  assert.equal(analyze(180, { base: 100, spikes: [[50, 1, 160]] }).spike_count, 0);
  assert.equal(analyze(180, { base: 100, spikes: [[50, 1, 210]] }).spike_count, 1);
});

test('只飆高一次：大致穩定', () => {
  const a = analyze(180, { spikes: [[50, 2, 200]] });
  assert.equal(a.code, 'obs_one_spike');
  assert.equal(a.events.length, 1);
  assert.deepEqual([a.events[0].start, a.events[0].end, a.events[0].duration, a.events[0].peak_ms], [50, 51, 2, 200]);
});

test('飆高 2 次以上，或飆高超過 5% 的時間：延遲不穩', () => {
  assert.equal(analyze(180, { spikes: [[30, 1, 200], [90, 1, 200]] }).code, 'obs_unstable');
  const long = analyze(180, { spikes: [[30, 10, 200]] }); // 只有 1 次，但 10/180 > 5%
  assert.equal(long.spike_count, 1);
  assert.equal(long.code, 'obs_unstable');
});

test('只隔 2 秒以內的飆高合併成同一次', () => {
  assert.equal(analyze(180, { spikes: [[30, 1, 200], [33, 1, 200]] }).spike_count, 1);
  assert.equal(analyze(180, { spikes: [[30, 1, 200], [34, 1, 200]] }).spike_count, 2);
  const merged = analyze(180, { spikes: [[30, 1, 200], [33, 1, 200]] }).events[0];
  assert.equal(merged.duration, 4);
  assert.equal(merged.bad_seconds, 2);
});

test('兩個網站連續 3 秒以上沒回應才算斷線；更短的算飆高', () => {
  const drop = analyze(180, { drops: [[40, 5]] });
  assert.equal(drop.code, 'obs_drops');
  assert.equal(drop.drop_count, 1);
  assert.equal(drop.longest_drop, 5);
  assert.equal(drop.events[0].timeout, true);
  const short = analyze(180, { drops: [[40, 2]] });
  assert.equal(short.drop_count, 0);
  assert.equal(short.spike_count, 1);
  assert.equal(short.events[0].timeout, true);
  assert.equal(short.code, 'obs_one_spike');
});

test('沒量到的秒數不算斷線，也不算進結論', () => {
  const a = analyze(180, { missing: [[80, 40]] });
  assert.equal(a.code, 'obs_stable');
  assert.equal(a.missing, 40);
  assert.equal(a.measured, 140);
  assert.deepEqual(a.missing_ranges, [{ start: 80, end: 119 }]);
});

test('超過一半時間沒量到：不下結論', () => {
  assert.equal(analyze(180, { missing: [[30, 120]] }).code, 'obs_mostly_missing');
  // 量到的不到 1 分鐘時，先說太短
  assert.equal(analyze(180, { missing: [[20, 150]] }).code, 'obs_too_short');
});

test('「剛剛卡了」：按之前 10 秒到之後 2 秒內有飆高或斷線，就對得上', () => {
  const a = analyze(180, { spikes: [[50, 1, 200]] }, [55, 120]);
  assert.deepEqual(a.marks, [{ t: 55, matched: true }, { t: 120, matched: false }]);
  assert.equal(a.marks_matched, 1);
  assert.equal(analyze(180, { spikes: [[50, 1, 200]] }, [61]).marks_matched, 0); // 飆高在 11 秒前
  assert.equal(analyze(180, { spikes: [[50, 1, 200]] }, [48]).marks_matched, 1); // 按了之後 2 秒內飆高
  assert.equal(analyze(180, { spikes: [[50, 1, 200]] }, [47]).marks_matched, 0);
});

test('網路很穩但按「剛剛卡了」的時候都正常：卡頓可能在 App 端', () => {
  assert.equal(analyze(180, {}, [40, 95]).code, 'obs_app_side');
  // 超出範圍的標記不算
  assert.equal(analyze(180, {}, [-1, 500]).code, 'obs_stable');
});

test('只有一個網站有問題：網路本身正常，另外列出那個網站', () => {
  const a = analyze(180, { siteFails: [['google', 60, 25]] });
  assert.equal(a.code, 'obs_stable');
  assert.deepEqual(a.site_issues.map((x) => [x.id, x.seconds]), [['google', 25]]);
  const slow = analyze(180, { siteSlow: [['cloudflare', 60, 12, 300]] });
  assert.equal(slow.code, 'obs_stable');
  assert.deepEqual(slow.site_issues.map((x) => x.id), ['cloudflare']);
  // 太短（少於 5% 的時間）不列；1 分鐘的觀察至少要 5 秒
  assert.deepEqual(analyze(180, { siteFails: [['google', 60, 5]] }).site_issues, []);
  assert.deepEqual(analyze(60, { siteFails: [['google', 10, 4]] }).site_issues, []);
  assert.deepEqual(analyze(60, { siteFails: [['google', 10, 5]] }).site_issues.map((x) => x.seconds), [5]);
});

test('白話說明：每個例子都有標題、原因、建議，沒有 undefined／null／NaN', () => {
  for (const sc of OBSERVE_SCENARIOS) {
    const a = analyzeObservation({ samples: sc.samples, marks: sc.marks ?? [] });
    const d = describeObservation(a, { connection: sc.connection, symptom: 'unstable', bloatPoor: sc.bloatPoor, timeOf: (t) => `T${t}` });
    const all = [d.headline, ...d.reasons, ...d.suggestions].join('\n');
    assert.ok(d.headline, sc.title);
    assert.ok(d.reasons.length >= 1, sc.title);
    assert.ok(d.suggestions.length >= 1, sc.title);
    assert.doesNotMatch(all, /undefined|null|NaN/, sc.title);
  }
});

test('白話說明的內容', () => {
  const drop = describeObservation(analyze(180, { drops: [[40, 5]] }), { connection: 'wifi' });
  assert.match(drop.headline, /斷線 1 次，最長 5 秒/);
  assert.match(drop.reasons.join(), /你用 Wi-Fi，最可能是 Wi-Fi 訊號/);
  assert.match(describeObservation(analyze(180, { drops: [[40, 5]] }), { connection: 'wired' }).reasons.join(), /你用網路線，最可能是數據機/);
  const wired = describeObservation(analyze(180, { drops: [[40, 5]] }), { connection: 'wired' });
  assert.match(wired.suggestions.join(), /數據機/);
  const one = describeObservation(analyze(180, { spikes: [[50, 2, 200]] }), { timeOf: (t) => `T${t}` });
  assert.match(one.headline, /T50 飆高一次/);
  assert.match(one.reasons.join(), /200 ms/);
  assert.match(one.suggestions[0], /選 10 分鐘/);
  assert.doesNotMatch(describeObservation(analyze(600, { spikes: [[50, 2, 200]] }), { durationS: 600 }).suggestions[0], /選 10 分鐘/);
  assert.match(describeObservation(analyze(180, { missing: [[30, 120]] }), {}).reasons[0], /有 2 分鐘網頁/);
  const unstable = describeObservation(analyze(180, { spikes: [[30, 1, 200], [90, 1, 400]] }), { connection: 'wifi', bloatPoor: true });
  assert.match(unstable.reasons.join(), /最高到 405 ms|最高到 400 ms/);
  assert.match(unstable.suggestions[0], /暫停其他裝置/);
  const timeout = describeObservation(analyze(180, { spikes: [[30, 1, 200]], drops: [[90, 2]] }), {});
  assert.match(timeout.reasons.join(), /超過 3 秒沒回應/);
  const marked = describeObservation(analyze(180, { spikes: [[30, 1, 200], [90, 1, 200]] }, [32]), {});
  assert.match(marked.reasons.join(), /其中 1 次同時量到/);
  const site = describeObservation(analyze(180, { siteFails: [['google', 60, 25]] }), {});
  assert.match(site.reasons.join(), /Google 那邊的問題/);
  const high = describeObservation(analyze(180, { base: 140 }), {});
  assert.match(high.reasons.join(), /一直都偏高/);
});

test('時間軸的資料：底色時段、標記、刻度上限', () => {
  const samples = makeSamples(180, { spikes: [[50, 2, 200]], missing: [[100, 10]] });
  const a = analyzeObservation({ samples, marks: [52] });
  const c = chartData(a, samples, { startedAt: 1_000_000, durationS: 180 });
  assert.equal(c.points.length, 180);
  assert.equal(c.points[0].x, 1_000_000);
  assert.equal(c.points[100].y, null);
  assert.deepEqual(c.bands.map((b) => b.kind).sort(), ['missing', 'spike']);
  assert.deepEqual(c.markers, [{ x: 1_052_000 }]);
  assert.equal(c.yMax, 200);
  assert.equal(c.clipped, false);
  assert.deepEqual(c.xDomain, [999_500, 1_179_500]);
  // 很穩的時候至少畫到「算飆高」的高度
  assert.ok(chartData(analyze(180), makeSamples(180), { startedAt: 0 }).yMax >= 60);
  // 超過 1 秒的畫在最上面
  const huge = makeSamples(180, { spikes: [[50, 1, 2500]] });
  const ch = chartData(analyzeObservation({ samples: huge }), huge, { startedAt: 0 });
  assert.equal(ch.yMax, 1000);
  assert.equal(ch.clipped, true);
  // 觀察中：時間軸是整段觀察時間
  const live = makeSamples(30);
  assert.deepEqual(chartData(analyzeObservation({ samples: live }), live, { startedAt: 0, durationS: 180 }).xDomain, [-500, 179_500]);
});

test('提示框和表格', () => {
  const samples = makeSamples(180, { spikes: [[50, 1, 200]], drops: [[90, 4]] });
  const a = analyzeObservation({ samples, marks: [51] });
  const c = chartData(a, samples, { startedAt: 0 });
  const timeOf = (t) => `T${t}`;
  assert.deepEqual(pointTooltip(c.points[50], timeOf), { value: '200 ms', lines: ['延遲飆高', 'Cloudflare：200 ms', 'Google：205 ms'], time: 'T50' });
  assert.equal(pointTooltip(c.points[91], timeOf).value, '沒回應');
  assert.equal(pointTooltip(c.points[0], timeOf).lines.length, 2);
  const rows = secondRows(a, samples, timeOf);
  assert.equal(rows.length, 180);
  assert.deepEqual(rows[91].map((x) => x.text), ['T91', '沒回應', '沒回應', '沒回應', '斷線']);
  const events = eventRows(a, timeOf);
  assert.deepEqual(events.map((r) => r.map((x) => x.text)), [
    ['延遲飆高', 'T50', '1 秒', '200 ms'],
    ['斷線', 'T90', '4 秒', '超過 3 秒'],
  ]);
  assert.deepEqual(events.map((r) => r[0].sub), ['你按了「剛剛卡了」', null]);
});

test('開始和結束的速度比較', () => {
  const start = makeMeasurement().speed;
  const end = { ...start, download_mbps: 40, latency_loaded_down_ms: 200 };
  const rows = speedRows(start, end);
  assert.deepEqual(rows.map((r) => r.name), ['download', 'upload', 'latency', 'bloat']);
  assert.equal(rows[0].change, 'worse');
  assert.equal(rows[1].change, 'same');
  assert.equal(rows[3].change, 'worse');
  assert.match(rows[0].text, /比較慢/);
  assert.equal(speedRows(start, null)[0].after, '—');
  assert.equal(speedRows(start, null)[0].text, '—');
});

test('存到後端的資料：每秒的值都有、四捨五入到 0.1 ms、沒量到是 null', () => {
  const samples = makeSamples(70, { drops: [[10, 3]], missing: [[20, 2]] });
  samples.cloudflare[5] = 12.345;
  samples.google.length = 65; // 最後幾秒沒收到
  const analysis = analyzeObservation({ samples, marks: [11] });
  const p = observationPayload(
    { analysis, samples, symptom: 'unstable', connection: 'wifi', duration_s: 180, interval_ms: 1000, end_speed: null },
    { appVersion: 'test', measurementShareId: 'abc' },
  );
  assert.equal(p.elapsed_s, 70);
  assert.equal(p.samples.cloudflare.length, 70);
  assert.equal(p.samples.google.length, 70);
  assert.equal(p.samples.cloudflare[5], 12.3);
  assert.equal(p.samples.cloudflare[10], -1);
  assert.equal(p.samples.cloudflare[20], null);
  assert.equal(p.samples.google[69], null);
  assert.deepEqual(p.marks, [11]);
  assert.equal(p.conclusion, 'obs_drops');
  assert.equal(p.summary.drop_count, 1);
  assert.equal(p.measurement_share_id, 'abc');
  assert.ok(OBSERVE_CODES.includes(p.conclusion));
});
