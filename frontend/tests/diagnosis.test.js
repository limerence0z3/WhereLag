// 診斷規則的單元測試。用 Node.js 內建的測試工具，不需要安裝套件：
//   cd frontend && node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DIAGNOSIS_CODES, METRICS, SYMPTOM_WEIGHTS, computeScore, diagnose, extractMetrics, gradeOf, scoreOf,
} from '../js/diagnosis.js';
import { SYMPTOMS } from '../js/config.js';
import { SCENARIOS, makeMeasurement, withCustomSite, withSiteStatus } from './fixtures.js';

const codeOf = (m) => diagnose(m).code;

// ---------- 門檻與計分 ----------

test('等級門檻：數值越小越好的指標', () => {
  assert.equal(gradeOf('latency', 20), 'good');
  assert.equal(gradeOf('latency', 20.1), 'fair');
  assert.equal(gradeOf('latency', 50), 'fair');
  assert.equal(gradeOf('latency', 100), 'poor');
  assert.equal(gradeOf('latency', 101), 'bad');
  assert.equal(gradeOf('jitter', 31), 'poor');       // 抖動只有三級
  assert.equal(gradeOf('bloat', 60), 'fair');      // 門檻都含等號：≤ 60 還是普通
  assert.equal(gradeOf('bloat', 60.1), 'poor');
  assert.equal(gradeOf('bloat', 201), 'bad');
});

test('等級門檻：數值越大越好的指標', () => {
  assert.equal(gradeOf('download', 25), 'good');
  assert.equal(gradeOf('download', 24.9), 'fair');
  assert.equal(gradeOf('download', 4.9), 'poor');
  assert.equal(gradeOf('upload', 1.2), 'fair');
  assert.equal(gradeOf('planRatio', 0.8), 'good');
  assert.equal(gradeOf('latency', null), null);
});

test('計分：門檻點的分數，以及中間按比例', () => {
  assert.equal(scoreOf('latency', 5), 100);
  assert.equal(scoreOf('latency', 50), 60);
  assert.equal(scoreOf('latency', 35), 80);          // 20→100、50→60 的中間
  assert.equal(scoreOf('latency', 9999), 0);
  assert.equal(scoreOf('download', 2.5), 30);
  assert.equal(scoreOf('download', 500), 100);
});

test('計分點的分數由好到壞一路遞減（不會越差分數越高）', () => {
  for (const [name, def] of Object.entries(METRICS)) {
    const ys = def.anchors.map(([, y]) => y);
    const xs = def.anchors.map(([x]) => x);
    assert.deepEqual(xs, [...xs].sort((a, b) => a - b), `${name} 的計分點要由小到大`);
    const expected = def.higherIsBetter ? [...ys].sort((a, b) => a - b) : [...ys].sort((a, b) => b - a);
    assert.deepEqual(ys, expected, name);
  }
});

test('每個症狀都有權重，而且加起來是 1', () => {
  for (const s of SYMPTOMS) {
    const weights = SYMPTOM_WEIGHTS[s.id];
    assert.ok(weights, s.id);
    const sum = Object.values(weights).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(sum - 1) < 1e-9, `${s.id} 權重總和 ${sum}`);
  }
});

// ---------- 指標計算 ----------

test('網路塞車 = 下載中、上傳中較大的延遲 − 閒置延遲', () => {
  const m = makeMeasurement({ speed: { latency_idle_ms: 10, latency_loaded_down_ms: 50, latency_loaded_up_ms: 80 } });
  assert.equal(extractMetrics(m).bloat, 70);
});

test('沒量到的忙碌延遲（0 或 null）不當成延遲很低', () => {
  const m = makeMeasurement({ speed: { latency_loaded_down_ms: 0, latency_loaded_up_ms: null } });
  assert.equal(extractMetrics(m).bloat, null);
});

test('被廣告外掛擋掉的網站不列入；第一次連線取中位數', () => {
  const m = withSiteStatus(makeMeasurement(), 'facebook', 'maybe_blocked');
  const metrics = extractMetrics(m);
  assert.equal(metrics.sites.total, 6);
  assert.equal(metrics.sites.failed.length, 0);
  assert.equal(metrics.firstConnect, 52.5); // 40、42、50、55、150、160 的中位數
});

test('缺少的指標不計分，權重重新分配', () => {
  const m = makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: null, latency_loaded_up_ms: null } });
  const { score, items } = computeScore('game_lag', extractMetrics(m));
  assert.equal(items.find((i) => i.name === 'bloat').score, null);
  assert.equal(score, 100); // 只剩延遲和抖動，兩個都是滿分
});

test('最差的指標決定總分上限：有「差」不會是良好，有「很差」不會超過 59', () => {
  const poor = diagnose(makeMeasurement({ symptom: 'game_lag', connection_type: 'wired', speed: { latency_idle_ms: 70, latency_loaded_down_ms: 90 } }));
  assert.equal(poor.score, 79);
  const bad = diagnose(makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 240 } }));
  assert.ok(bad.score <= 59);
});

test('量測不完整時沒有總分', () => {
  const d = diagnose(makeMeasurement({ speed: { download_mbps: null } }));
  assert.equal(d.score, null);
  assert.equal(d.score_grade, null);
});

test('「下載很慢」有填方案時，改看達到方案速度的比例', () => {
  const m = makeMeasurement({ symptom: 'slow_download', plan_mbps: 100, speed: { download_mbps: 90 } });
  const names = computeScore('slow_download', extractMetrics(m)).items.map((i) => i.name);
  assert.deepEqual(names.sort(), ['bloat', 'planRatio']);
});

// ---------- 卡在哪一段：每條規則 ----------

test('1. 量測不完整', () => {
  assert.equal(codeOf(makeMeasurement({ speed: { download_mbps: null } })), 'incomplete');
  assert.equal(codeOf(makeMeasurement({ speed: { latency_idle_ms: null } })), 'incomplete');
  assert.equal(diagnose(makeMeasurement({ speed: { download_mbps: null } })).confidence, 'low');
});

test('2. 只有輸入的網站連不上 → 網站的問題（高）', () => {
  for (const status of ['error', 'timeout']) {
    const d = diagnose(withCustomSite(makeMeasurement({ symptom: 'site_down' }), status));
    assert.equal(d.code, 'site_unreachable');
    assert.equal(d.confidence, 'high');
    assert.equal(d.path.find((p) => p.id === 'site').state, 'bad');
  }
});

test('2. 輸入的網站連不上，但其他網站也有問題 → 不判斷成網站的問題', () => {
  const m = withSiteStatus(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error'), 'google', 'error');
  assert.notEqual(codeOf(m), 'site_unreachable');
});

test('2. 輸入的網站比其他網站慢很多 → 網站比較慢', () => {
  assert.equal(codeOf(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok', 400)), 'site_slow');
  assert.notEqual(codeOf(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok', 40)), 'site_slow');
});

test('3. 網路塞車超過 60 ms → 家裡網路被塞滿；超過 200 ms 把握程度高', () => {
  const medium = diagnose(makeMeasurement({ symptom: 'game_lag', connection_type: 'wired', speed: { latency_loaded_down_ms: 70 } }));
  assert.equal(medium.code, 'bufferbloat');
  assert.equal(medium.confidence, 'medium');
  const high = diagnose(makeMeasurement({ symptom: 'game_lag', connection_type: 'wired', speed: { latency_loaded_up_ms: 300 } }));
  assert.equal(high.confidence, 'high');
  assert.equal(high.path.find((p) => p.id === 'home').state, 'bad');
});

test('3. 塞車剛好 60 ms 還不算', () => {
  assert.notEqual(codeOf(makeMeasurement({ speed: { latency_idle_ms: 4, latency_loaded_down_ms: 64 } })), 'bufferbloat');
});

test('3. 塞車優先於延遲偏高（延遲高是塞車造成的）', () => {
  const m = makeMeasurement({ speed: { latency_idle_ms: 60, latency_loaded_down_ms: 300 } });
  assert.equal(codeOf(m), 'bufferbloat');
});

test('4. 沒塞車但延遲或抖動偏高：依連線方式判斷', () => {
  const highLatency = { latency_idle_ms: 70, latency_loaded_down_ms: 90 };
  assert.equal(codeOf(makeMeasurement({ speed: highLatency })), 'wifi_unstable');
  assert.equal(codeOf(makeMeasurement({ connection_type: 'mobile', speed: highLatency })), 'mobile_signal');
  assert.equal(codeOf(makeMeasurement({ connection_type: 'wired', speed: highLatency })), 'line_quality');
  assert.equal(codeOf(makeMeasurement({ speed: { jitter_idle_ms: 40 } })), 'wifi_unstable');
});

test('4. 延遲剛好 50 ms、抖動剛好 30 ms 還不算偏高', () => {
  const m = makeMeasurement({ speed: { latency_idle_ms: 50, jitter_idle_ms: 30, latency_loaded_down_ms: 60 } });
  assert.notEqual(codeOf(m), 'wifi_unstable');
});

test('5. 速度不到方案一半：網路線 → 電信業者，Wi-Fi → Wi-Fi', () => {
  const slow = { plan_mbps: 300, speed: { download_mbps: 100 } };
  assert.equal(codeOf(makeMeasurement({ ...slow, connection_type: 'wired' })), 'below_plan_wired');
  assert.equal(codeOf(makeMeasurement({ ...slow, connection_type: 'wifi' })), 'below_plan_wifi');
  // 行動網路沒有方案速度，不套用這條
  assert.notEqual(codeOf(makeMeasurement({ ...slow, connection_type: 'mobile' })), 'below_plan_wired');
  // 剛好一半不算
  assert.notEqual(codeOf(makeMeasurement({ plan_mbps: 200, speed: { download_mbps: 100 } })), 'below_plan_wifi');
});

test('6. 總分不到 60 → 整體偏慢（把握程度低）', () => {
  const d = diagnose(makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 2 } }));
  assert.equal(d.code, 'overall_slow');
  assert.equal(d.confidence, 'low');
  assert.ok(d.path.filter((p) => p.state === 'maybe').length >= 2);
});

test('6. 超過一半的網站連不上 → 整體偏慢', () => {
  let m = makeMeasurement();
  for (const id of ['google', 'youtube', 'cloudflare', 'shopee']) m = withSiteStatus(m, id, 'error');
  assert.equal(codeOf(m), 'overall_slow');
});

test('7. 全部都好 → 看起來正常（高）；有普通 → 大致正常（中）', () => {
  const fine = diagnose(makeMeasurement({ symptom: 'game_lag' }));
  assert.equal(fine.code, 'looks_fine');
  assert.equal(fine.confidence, 'high');
  assert.ok(fine.path.every((p) => p.state === 'ok'));
  assert.equal(codeOf(makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 12 } })), 'mostly_fine');
});

test('先寫重點：大致正常時直接寫出哪幾項只有普通；時好時壞的標題說可能沒碰到', () => {
  const d = diagnose(makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 12 } }));
  assert.equal(d.code, 'mostly_fine');
  assert.match(d.reasons[0], /^沒有嚴重的問題，不過下載速度 12\.0 Mbps 只有「普通」。$/);
  assert.ok(!d.reasons.join('').includes('表格'), '原因不能叫使用者去看收起來的表格');

  const unstable = diagnose(makeMeasurement({ symptom: 'unstable' }));
  assert.equal(unstable.code, 'looks_fine');
  assert.equal(unstable.headline, '這次測起來正常，可能剛好沒碰到網路變差的時候');
  const fine = diagnose(makeMeasurement({ symptom: 'game_lag' }));
  assert.equal(fine.headline, '這次測起來網路正常');
});

test('7. 輸入的網站現在連得上', () => {
  assert.equal(codeOf(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok')), 'site_ok_now');
});

// ---------- 白話說明 ----------

test('影片：依下載速度說明夠不夠看 4K／1080p', () => {
  const reasons = (down) => diagnose(makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: down } })).reasons.join('');
  assert.match(reasons(81.8), /4K 影片也夠/);
  assert.match(reasons(12), /4K 可能不夠/);
});

test('視訊：依上傳速度說明', () => {
  const d = diagnose(makeMeasurement({ symptom: 'call_choppy', speed: { upload_mbps: 0.8 } }));
  assert.match(d.reasons.join(''), /Zoom/);
});

test('其他症狀時，有網站連不上會另外說明', () => {
  const d = diagnose(withSiteStatus(makeMeasurement({ symptom: 'game_lag' }), 'ptt', 'error'));
  assert.match(d.reasons.join(''), /PTT 這次連不上/);
});

test('時好時壞但測起來正常 → 建議在變差的當下再測', () => {
  const d = diagnose(makeMeasurement({ symptom: 'unstable' }));
  assert.match(d.suggestions.join(''), /當下/);
});

// ---------- 整體檢查 ----------

test('所有例子都能產生完整的診斷，代碼都在清單裡', () => {
  const seen = new Set();
  for (const { title, m } of SCENARIOS) {
    const d = diagnose(m);
    seen.add(d.code);
    assert.ok(DIAGNOSIS_CODES.includes(d.code), title);
    assert.ok(d.headline && d.reasons.length && d.suggestions.length && d.confidence_note, title);
    assert.ok(['high', 'medium', 'low'].includes(d.confidence), title);
    assert.equal(d.path.length, 4, title);
    assert.ok(!/undefined|NaN|null/.test([d.headline, ...d.reasons, ...d.suggestions, d.confidence_note].join('')), `${title} 的文字有缺值`);
    assert.equal(new Set(d.reasons).size, d.reasons.length, `${title} 的原因有重複`);
    if (d.score != null) assert.ok(d.score >= 0 && d.score <= 100, title);
  }
  // 例子涵蓋每一個診斷代碼（除了大致正常以外都有專屬例子）
  for (const code of DIAGNOSIS_CODES) assert.ok(seen.has(code), `缺少 ${code} 的例子`);
});

test('同樣的輸入一定得到同樣的結果', () => {
  for (const { m } of SCENARIOS) {
    assert.deepEqual(diagnose(m), diagnose(structuredClone(m)));
  }
});

test('不會修改傳進來的資料', () => {
  const m = makeMeasurement({ symptom: 'unstable' });
  const copy = structuredClone(m);
  diagnose(m);
  diagnose(m);
  assert.deepEqual(m, copy);
});

// ---------- 第 2 版規則（M11） ----------

test('3. 用 Wi-Fi、閒置延遲正常，一傳資料延遲就暴增 → 先懷疑 Wi-Fi 訊號（中）', () => {
  const d = diagnose(makeMeasurement({ speed: { latency_idle_ms: 14, jitter_idle_ms: 5, latency_loaded_down_ms: 45, latency_loaded_up_ms: 320 } }));
  assert.equal(d.code, 'wifi_unstable');
  assert.equal(d.variant, 'wifi_queue');
  assert.equal(d.confidence, 'medium');
  assert.equal(d.path.find((p) => p.id === 'device').state, 'bad');
  assert.match(d.reasons[0], /閒置時延遲只有 14 ms/);
  // 網路線、行動網路沒有 Wi-Fi，照舊判網路塞車
  const wired = diagnose(makeMeasurement({ connection_type: 'wired', speed: { latency_idle_ms: 14, latency_loaded_up_ms: 320 } }));
  assert.equal(wired.code, 'bufferbloat');
  assert.equal(wired.variant, null);
});

test('3. 閒置延遲已經超過 30 ms 時，Wi-Fi 忙碌延遲暴增仍判網路塞車', () => {
  const m = makeMeasurement({ speed: { latency_idle_ms: 40, jitter_idle_ms: 18, latency_loaded_down_ms: 60, latency_loaded_up_ms: 134 } });
  assert.equal(codeOf(m), 'bufferbloat');
  // 剛好 30 ms 還算正常
  const edge = makeMeasurement({ speed: { latency_idle_ms: 30, latency_loaded_up_ms: 200 } });
  assert.equal(diagnose(edge).variant, 'wifi_queue');
});

test('3b. 閒置延遲和抖動都只是「普通」→ 網路可能正在被其他裝置使用（低）', () => {
  const busy = { latency_idle_ms: 42, jitter_idle_ms: 16, latency_loaded_down_ms: 60, latency_loaded_up_ms: 75 };
  const d = diagnose(makeMeasurement({ symptom: 'video_buffering', speed: busy }));
  assert.equal(d.code, 'bufferbloat');
  assert.equal(d.variant, 'idle_busy');
  assert.equal(d.confidence, 'low');
  assert.match(d.headline, /其他裝置/);
  // 把握程度低：路徑只標「可能在這」；用 Wi-Fi 時 Wi-Fi 干擾也有可能
  const state = (x, id) => x.path.find((p) => p.id === id).state;
  assert.equal(state(d, 'home'), 'maybe');
  assert.equal(state(d, 'device'), 'maybe');
  assert.match(d.reasons[0], /Wi-Fi 受到干擾/);
  const wired = diagnose(makeMeasurement({ connection_type: 'wired', speed: busy }));
  assert.equal(wired.variant, 'idle_busy');
  assert.equal(state(wired, 'device'), 'ok');
  assert.doesNotMatch(wired.reasons[0] + wired.confidence_note, /Wi-Fi (受到)?干擾/);
  // 行動網路平常延遲就比較高，不適用
  assert.notEqual(codeOf(makeMeasurement({ connection_type: 'mobile', speed: busy })), 'bufferbloat');
  // 延遲 > 50 或抖動 > 30（差）留給第 4 條；抖動 ≤ 10 不算；延遲剛好 30 不算
  assert.equal(codeOf(makeMeasurement({ speed: { ...busy, latency_idle_ms: 55, latency_loaded_down_ms: 70, latency_loaded_up_ms: 80 } })), 'wifi_unstable');
  assert.equal(codeOf(makeMeasurement({ speed: { ...busy, jitter_idle_ms: 35 } })), 'wifi_unstable');
  assert.notEqual(diagnose(makeMeasurement({ speed: { ...busy, jitter_idle_ms: 10 } })).variant, 'idle_busy');
  assert.notEqual(diagnose(makeMeasurement({ speed: { ...busy, latency_idle_ms: 30 } })).variant, 'idle_busy');
});

test('4. 有 2 個以上網站比測速伺服器快很多 → 往部分網站的路徑慢（電信業者）', () => {
  const route = SCENARIOS.find((s) => s.title.startsWith('往部分網站的路徑慢')).m;
  const d = diagnose(route);
  assert.equal(d.code, 'route_slow');
  assert.equal(d.path.find((p) => p.id === 'isp').state, 'bad');
  assert.equal(d.path.find((p) => p.id === 'home').state, 'ok');
  assert.match(d.reasons[0], /Instagram、Facebook、蝦皮 只要 35～60 ms/);
  assert.match(d.reasons[0], /手機到基地台/);
  // 只有 1 個網站快：不夠，照舊判訊號
  const oneFast = { ...route, sites: route.sites.map((s) => (['instagram', 'shopee', 'ptt'].includes(s.id) ? { ...s, warm_median_ms: 300 } : s)) };
  assert.equal(codeOf(oneFast), 'mobile_signal');
  // 網站快，但差不到 100 ms（例如測速 70 ms、網站 10 ms）：不判路徑
  const small = makeMeasurement({ speed: { latency_idle_ms: 70, latency_loaded_down_ms: 90 } });
  assert.equal(codeOf(small), 'wifi_unstable');
  // 所有網站都一樣慢（線路延遲）：不判路徑
  const allSlow = { ...route, sites: route.sites.map((s) => ({ ...s, warm_median_ms: 320 })) };
  assert.equal(codeOf(allSlow), 'mobile_signal');
});
