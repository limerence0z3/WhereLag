// 引導重測的單元測試：cd frontend && node --test tests/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  RETEST_ACTIONS, RETEST_ACTION_IDS, RETEST_CONCLUSION_CODES, compareRetest, otherActions, suggestedActions, targetConnection,
} from '../js/retest.js';
import { RETEST_SCENARIOS, makeMeasurement, withCustomSite } from './fixtures.js';

// 常用的「前後」組合
const wifiBad = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 65, jitter_idle_ms: 42, latency_loaded_down_ms: 90 } });
const wifiGood = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 12, jitter_idle_ms: 5, latency_loaded_down_ms: 30 } });
const wifiSlightlyBetter = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 58, jitter_idle_ms: 38, latency_loaded_down_ms: 80 } });
const asWired = (m) => ({ ...m, connection_type: 'wired' });
// 網路線的塞車（用 Wi-Fi 且閒置延遲正常時，規則 2 會先懷疑 Wi-Fi）
const bloated = asWired(makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 240 } }));
const unbloated = asWired(makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 25 } }));
const asMobile = (m) => ({ ...m, connection_type: 'mobile', plan_mbps: null });

// ---------- 建議的動作 ----------

test('依診斷建議動作（表 1）', () => {
  const wifi = { connection: 'wifi', homeConnection: 'wifi' };
  const wired = { connection: 'wired', homeConnection: 'wired' };
  const mobile = { connection: 'mobile', homeConnection: null };
  assert.deepEqual(suggestedActions('bufferbloat', wifi), ['pause_downloads']);
  assert.deepEqual(suggestedActions('wifi_unstable', wifi), ['near_router', 'wired']);
  assert.deepEqual(suggestedActions('mobile_signal', mobile), ['better_signal', 'switch_wifi']);
  assert.deepEqual(suggestedActions('line_quality', wired), ['restart_router', 'mobile_data']);
  assert.deepEqual(suggestedActions('below_plan_wired', wired), ['restart_router']);
  assert.deepEqual(suggestedActions('below_plan_wifi', wifi), ['near_router', 'wired']);
  assert.deepEqual(suggestedActions('overall_slow', wifi), ['mobile_data', 'restart_router']);
  assert.deepEqual(suggestedActions('overall_slow', mobile), ['switch_wifi', 'better_signal']);
  assert.deepEqual(suggestedActions('site_unreachable', wifi), ['mobile_data']);
  assert.deepEqual(suggestedActions('site_unreachable', mobile), ['switch_wifi']);
  assert.deepEqual(suggestedActions('incomplete', wifi), ['same']);
  for (const code of ['looks_fine', 'mostly_fine', 'site_ok_now']) assert.deepEqual(suggestedActions(code, wifi), []);
});

test('只用行動網路時，不建議重開家裡的路由器或走到路由器旁邊', () => {
  const mobile = { connection: 'mobile', homeConnection: null };
  const others = otherActions([], mobile);
  assert.ok(!others.includes('restart_router') && !others.includes('near_router') && !others.includes('mobile_data'));
  assert.ok(others.includes('switch_wifi') && others.includes('better_signal'));
});

test('「其他動作」不重複列出已經建議的動作', () => {
  const ctx = { connection: 'wifi', homeConnection: 'wifi' };
  const others = otherActions(['near_router', 'wired'], ctx);
  assert.ok(!others.includes('near_router') && !others.includes('wired') && !others.includes('switch_wifi'));
  assert.ok(others.includes('mobile_data') && others.includes('restart_router'));
});

test('重測時預設的連線方式', () => {
  assert.equal(targetConnection('wired', { connection: 'wifi' }), 'wired');
  assert.equal(targetConnection('pause_downloads', { connection: 'wired' }), 'wired');
  // 用行動網路測完後要重開家裡路由器：回到家裡的網路
  assert.equal(targetConnection('restart_router', { connection: 'mobile', homeConnection: 'wired' }), 'wired');
  assert.equal(targetConnection('near_router', { connection: 'mobile', homeConnection: 'wifi' }), 'wifi');
});

test('每個動作都有名稱、做法', () => {
  for (const id of RETEST_ACTION_IDS) {
    const a = RETEST_ACTIONS[id];
    assert.ok(a.label && a.phrase && a.how.length, id);
  }
});

// ---------- 前後比較（表 2） ----------

test('走到路由器旁邊：明顯變好 → 確定是 Wi-Fi 訊號（高）', () => {
  const r = compareRetest(wifiBad, wifiGood, 'near_router');
  assert.equal(r.improved, true);
  assert.equal(r.view.code, 'rt_wifi_signal');
  assert.equal(r.view.confidence, 'high');
  assert.equal(r.view.path.find((p) => p.id === 'device').state, 'bad');
  assert.match(r.view.reasons[0], /延遲從 65 ms 變成 12 ms/);
  assert.deepEqual(r.next, []);
});

test('走到路由器旁邊：只改善一點（不到 30%）→ 不是距離的問題，下一步改接網路線', () => {
  const r = compareRetest(wifiBad, wifiSlightlyBetter, 'near_router');
  assert.equal(r.improved, false);
  assert.equal(r.view.code, 'rt_not_distance');
  assert.deepEqual(r.next, ['wired', 'mobile_data']);
});

test('改接網路線：變好 → 確定是 Wi-Fi；沒變好 → 數據機或電信業者', () => {
  assert.equal(compareRetest(wifiBad, asWired(wifiGood), 'wired').view.code, 'rt_wifi_confirmed');
  const no = compareRetest(wifiBad, asWired(wifiBad), 'wired');
  assert.equal(no.view.code, 'rt_not_wifi');
  assert.equal(no.view.path.find((p) => p.id === 'isp').state, 'bad');
  assert.deepEqual(no.next, ['restart_router']);
});

test('暫停其他下載：塞車消失 → 其他裝置占用頻寬；還在塞 → 路由器的問題', () => {
  assert.equal(compareRetest(bloated, unbloated, 'pause_downloads').view.code, 'rt_other_devices');
  assert.equal(compareRetest(bloated, bloated, 'pause_downloads').view.code, 'rt_router_bloat');
});

test('改善很多但等級還是「差」，不算明顯變好', () => {
  // 塞車從 236 降到 96 ms（改善 59%），但 96 ms 還是「差」
  const stillBad = makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 100 } });
  const r = compareRetest(bloated, stillBad, 'pause_downloads');
  assert.equal(r.improved, false);
});

test('重開數據機：變好 → 設備暫時異常；沒變好 → 偏向電信業者，下一步用行動網路', () => {
  const lineBad = asWired(wifiBad);
  assert.equal(compareRetest(lineBad, asWired(wifiGood), 'restart_router').view.code, 'rt_restart_fixed');
  const no = compareRetest(lineBad, lineBad, 'restart_router', { homeConnection: 'wired' });
  assert.equal(no.view.code, 'rt_restart_no_help');
  assert.deepEqual(no.next, ['mobile_data']);
});

test('改用行動網路：變好 → 家裡網路或固網；沒變好 → 裝置本身', () => {
  const slow = makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 2 } });
  const fast = asMobile(makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 40 } }));
  const yes = compareRetest(slow, fast, 'mobile_data', { homeConnection: 'wifi' });
  assert.equal(yes.view.code, 'rt_home_or_isp');
  assert.deepEqual(yes.next, ['restart_router', 'near_router']); // 回到家裡的網路繼續縮小範圍
  // 路徑用第一次的連線方式（Wi-Fi）顯示
  assert.equal(yes.view.path[0].label, '你的裝置／Wi-Fi');
  assert.equal(compareRetest(slow, asMobile(slow), 'mobile_data').view.code, 'rt_device');
});

test('網站連不上：換網路就連得上 → 原本的網路連不到；還是連不上 → 確定是網站', () => {
  const before = withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error');
  const yes = compareRetest(before, asMobile(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok')), 'mobile_data');
  assert.equal(yes.view.code, 'rt_site_route');
  assert.match(yes.view.suggestions.join(''), /DNS/);
  const no = compareRetest(before, asMobile(before), 'mobile_data');
  assert.equal(no.view.code, 'rt_site_confirmed');
  assert.equal(no.view.confidence, 'high');
  // 表格有那個網站的前後狀態
  assert.equal(yes.rows.find((r) => r.name === 'site').change, 'better');
});

test('行動網路：移到訊號好的地方、改連 Wi-Fi', () => {
  const mBad = asMobile(wifiBad);
  const mGood = asMobile(wifiGood);
  assert.equal(compareRetest(mBad, mGood, 'better_signal').view.code, 'rt_signal_confirmed');
  const congested = compareRetest(mBad, mBad, 'better_signal');
  assert.equal(congested.view.code, 'rt_cell_congested');
  assert.equal(congested.view.confidence, 'low');
  assert.deepEqual(congested.next, ['switch_wifi']);
  assert.equal(compareRetest(mBad, wifiGood, 'switch_wifi').view.code, 'rt_mobile_confirmed');
  assert.equal(compareRetest(mBad, wifiBad, 'switch_wifi').view.code, 'rt_device');
});

test('重測沒有完成 → 沒辦法比較，建議同一個動作再試', () => {
  const broken = makeMeasurement({ speed: { download_mbps: null } });
  const r = compareRetest(wifiBad, broken, 'near_router');
  assert.equal(r.view.code, 'rt_incomplete');
  assert.equal(r.improved, null);
  assert.deepEqual(r.next, ['near_router']);
});

test('直接再測一次：不做比較結論，用這次的診斷', () => {
  const broken = makeMeasurement({ speed: { download_mbps: null } });
  const r = compareRetest(broken, wifiBad, 'same');
  assert.equal(r.conclusion, null);
  assert.equal(r.view.code, 'wifi_unstable');
  assert.deepEqual(r.next, ['near_router', 'wired']);
});

test('關鍵數字變差時，提醒可能剛好遇到網路比較忙', () => {
  const worse = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 95, jitter_idle_ms: 60, latency_loaded_down_ms: 120 } });
  const r = compareRetest(wifiBad, worse, 'near_router');
  assert.match(r.view.reasons.join(''), /反而變差/);
});

test('比較表格：有填方案時多一列；變好、變差的標示', () => {
  const before = makeMeasurement({ symptom: 'slow_download', plan_mbps: 300, speed: { download_mbps: 90 } });
  const after = makeMeasurement({ symptom: 'slow_download', plan_mbps: 300, speed: { download_mbps: 280 } });
  const r = compareRetest(before, after, 'near_router');
  const plan = r.rows.find((x) => x.name === 'planRatio');
  assert.ok(plan.key);
  assert.equal(plan.change, 'better');
  assert.equal(r.view.code, 'rt_wifi_signal');
  assert.equal(r.rows.find((x) => x.name === 'latency').change, 'same');
});

test('差距很小（在量測誤差內）算「差不多」，不算變好或變差', () => {
  const before = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 3.5, jitter_idle_ms: 5.7 } });
  const after = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 4.3, jitter_idle_ms: 2.8 } });
  const r = compareRetest(before, after, 'same');
  assert.equal(r.rows.find((x) => x.name === 'latency').change, 'same'); // 差 23%，但只差 0.8 ms
  assert.equal(r.rows.find((x) => x.name === 'jitter').change, 'same');
});

test('上一次就正常：沒變好時不下比較結論，直接看這次的診斷', () => {
  const fine = makeMeasurement({ symptom: 'game_lag' });
  const r = compareRetest(fine, fine, 'near_router');
  assert.equal(r.improved, false);
  assert.equal(r.conclusion, null);
  assert.equal(r.view.code, 'looks_fine');
  assert.match(r.view.reasons.at(-1), /上一次測起來就沒有明顯的問題/); // 先寫這次的原因，這句放最後
  assert.ok(r.view.path.every((seg) => seg.state === 'ok'));

  // 這次反而出問題：顯示這次的診斷和它的建議
  const r2 = compareRetest(fine, wifiBad, 'near_router');
  assert.equal(r2.view.code, 'wifi_unstable');
  assert.deepEqual(r2.next, ['near_router', 'wired']);
});

// ---------- 整體檢查 ----------

test('每一種比較結論都測得到，文字沒有缺值', () => {
  const seen = new Set();
  for (const { prev, curr, action } of RETEST_SCENARIOS) {
    const r = compareRetest(prev, curr, action, { homeConnection: 'wifi' });
    seen.add(r.view.code);
    const text = [r.view.headline, ...r.view.reasons, ...r.view.suggestions, r.view.confidence_note].join('');
    assert.ok(!/undefined|NaN|null/.test(text), `${action}：${text}`);
    assert.ok(r.view.score_caption.endsWith('後的網路分數'));
    assert.equal(r.view.path.length, 4);
  }
  for (const code of RETEST_CONCLUSION_CODES) assert.ok(seen.has(code), `缺少 ${code} 的例子`);
});

test('不會修改傳進來的資料，同樣的輸入結果一樣', () => {
  const a = structuredClone(wifiBad);
  const b = structuredClone(wifiGood);
  const r1 = compareRetest(a, b, 'near_router');
  assert.deepEqual(a, wifiBad);
  assert.deepEqual(b, wifiGood);
  assert.deepEqual(r1, compareRetest(wifiBad, wifiGood, 'near_router'));
});

// ---------- 第 2 版（M11） ----------

test('往部分網站的路徑慢：建議換另一種網路比較', () => {
  assert.deepEqual(suggestedActions('route_slow', { connection: 'mobile', homeConnection: null }), ['switch_wifi']);
  assert.deepEqual(suggestedActions('route_slow', { connection: 'wifi', homeConnection: 'wifi' }), ['mobile_data']);
});

test('Wi-Fi 一傳資料就暴增：關鍵指標是忙碌時多出的延遲', () => {
  const queue = makeMeasurement({ speed: { latency_idle_ms: 14, jitter_idle_ms: 5, latency_loaded_up_ms: 320 } });
  const fixed = makeMeasurement({ speed: { latency_idle_ms: 12, jitter_idle_ms: 4, latency_loaded_up_ms: 40 } });
  const r = compareRetest(queue, fixed, 'near_router');
  assert.deepEqual(r.keys, ['bloat']);
  assert.equal(r.improved, true);
  assert.equal(r.view.code, 'rt_wifi_signal');
  assert.equal(r.view.confidence, 'high');
});

test('改善幅度沒有超過第一次的抖動：可能只是波動，不說「確定」', () => {
  // 延遲 35 → 15 ms（少 20 ms），但第一次的抖動有 31 ms
  const spiky = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 35, jitter_idle_ms: 31 } });
  const calm = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 15, jitter_idle_ms: 4 } });
  const r = compareRetest(spiky, calm, 'near_router');
  assert.equal(r.improved, true);
  assert.equal(r.view.confidence, 'medium');
  assert.equal(r.view.headline, '可能是 Wi-Fi 訊號不夠');
  assert.ok(r.view.reasons.some((x) => /波動/.test(x)));
  // 改善幅度超過抖動（65 → 12 ms，抖動 42 ms）：照舊說確定
  const big = compareRetest(wifiBad, wifiGood, 'near_router');
  assert.equal(big.view.confidence, 'high');
  assert.equal(big.view.headline, '確定是 Wi-Fi 訊號不夠');
});
