// 分享連結（M7）的單元測試：cd frontend && node --test tests/*.test.js
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { RULES_VERSION, diagnose } from '../js/diagnosis.js';
import { taiwanHourMinuteText } from '../js/chart.js';
import {
  OBSERVE_RULES_VERSION, STARTED_AGO_MAX_MS, analyzeObservation, linkedShareId, observationPayload, startedAgoMs,
} from '../js/observe.js';
import { comparisonRows, metaRows, roundRows, siteRows, speedRows, taiwanDateTimeText } from '../js/result-tables.js';
import { compareRetest } from '../js/retest.js';
import { SHARE_DETAIL_HREF, SHARE_KEEP_DAYS, SHARE_VISIBLE_NOTE, shareUrl, shareable } from '../js/share-button.js';
import {
  buildRound, comparisonDiffers, contextText, ispText, regionText, roundLine, rulesChanged, shareIdFrom, testStartIso,
  toMeasurement, toObservation,
} from '../js/share.js';
import { makeMeasurement, withCustomSite } from './fixtures.js';

const wifiBad = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 65, jitter_idle_ms: 42, latency_loaded_down_ms: 90 } });
const wifiGood = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 12, jitter_idle_ms: 5, latency_loaded_down_ms: 30 } });

// 後端 GET /api/share/{id} 回傳的一次檢測（格式見 backend/app/share.py）
function serverTest(m, { retest = null, rulesVersion = RULES_VERSION, ...extra } = {}) {
  const d = diagnose(m);
  return {
    created_at: m.created_at,
    symptom: m.symptom,
    connection_type: m.connection_type,
    custom_host: m.custom_url ? new URL(m.custom_url).hostname : null,
    plan_mbps: m.plan_mbps,
    device_type: 'mobile',
    isp: { asn: 3462, name: '中華電信' },
    region: { country_code: 'TW', country: '臺灣', name: '高雄市' },
    speed: m.speed,
    sites: m.sites,
    meta: { elapsed_s: 30, bytes_down: 80e6, bytes_up: 36e6, error_count: 0 },
    diagnosis: { rules_version: rulesVersion, code: d.code, score: d.score, confidence: d.confidence },
    retest,
    ...extra,
  };
}

function serverObservation(overrides = {}) {
  const cf = Array.from({ length: 60 }, () => 12);
  const gg = Array.from({ length: 60 }, () => 15);
  for (let t = 20; t < 25; t++) cf[t] = gg[t] = -1;
  return {
    after_test: 0,
    created_at: '2026-12-04T06:05:00Z',
    started_at: '2026-12-04T06:02:00Z',
    symptom: 'unstable',
    connection_type: 'wifi',
    device_type: 'desktop',
    isp: null,
    region: null,
    duration_s: 180,
    elapsed_s: 60,
    interval_ms: 1000,
    samples: { cloudflare: cf, google: gg },
    marks: [22],
    end_speed: { download_mbps: 80 },
    rules_version: OBSERVE_RULES_VERSION,
    conclusion: 'obs_drops',
    ...overrides,
  };
}

// ---------- 網址 ----------

test('分享代碼：格式不對就不送出請求', () => {
  assert.equal(shareIdFrom('?id=AbC_12-xyz09'), 'AbC_12-xyz09');
  assert.equal(shareIdFrom('?utm=line&id=abcdefgh'), 'abcdefgh');
  for (const bad of ['', '?id=', '?id=short', `?id=${'a'.repeat(17)}`, '?id=abc%2F..%2Fdefg', '?id=abc defgh', '?x=abcdefgh']) {
    assert.equal(shareIdFrom(bad), null, bad);
  }
});

test('分享連結指向同一個資料夾的 share.html', () => {
  assert.equal(shareUrl('abcDEF123_-x', 'https://example.github.io/WhereLag/index.html?x=1#top'),
    'https://example.github.io/WhereLag/share.html?id=abcDEF123_-x');
  assert.equal(shareUrl('abcdefgh', 'http://127.0.0.1:8765/frontend/history.html'), 'http://127.0.0.1:8765/frontend/share.html?id=abcdefgh');
});

test('我的紀錄：有分享代碼、還沒超過 90 天才能分享', () => {
  const now = Date.parse('2026-12-04T00:00:00Z');
  const day = 86400e3;
  assert.equal(SHARE_KEEP_DAYS, 90);
  assert.equal(shareable({ share_id: 'abcdefgh', created_at: new Date(now - 89 * day).toISOString() }, now), true);
  assert.equal(shareable({ share_id: 'abcdefgh', created_at: new Date(now - 90 * day).toISOString() }, now), false);
  assert.equal(shareable({ share_id: null, created_at: new Date(now).toISOString() }, now), false);
  assert.equal(shareable({ share_id: 'abcdefgh', created_at: 'not a date' }, now), false);
  assert.equal(shareable(null, now), false);
});

// ---------- 後端資料 → 結果頁的格式 ----------

test('檢測：自訂網址只有網域名稱，用來重新診斷', () => {
  const m = toMeasurement(serverTest(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error')));
  assert.equal(m.custom_url, 'https://example.com/');
  assert.equal(diagnose(m).code, diagnose(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error')).code);
  const empty = toMeasurement({ symptom: 'slow_web', connection_type: 'wifi' });
  assert.deepEqual([empty.custom_url, empty.plan_mbps, empty.sites, empty.speed], [null, null, [], {}]);
});

test('觀察：用伺服器記的開始時間；舊資料沒有就往前推估', () => {
  const obs = toObservation(serverObservation(), 2);
  assert.equal(obs.id, 'shared-2');
  assert.equal(obs.started_at, Date.parse('2026-12-04T06:02:00Z'));
  assert.equal(obs.approximate_start, false);
  assert.equal(obs.connection, 'wifi');
  assert.equal(obs.end_speed_status, 'done');
  assert.equal(analyzeObservation({ samples: obs.samples, marks: obs.marks, elapsed: obs.elapsed_s }).code, 'obs_drops');

  const old = toObservation(serverObservation({ started_at: null, end_speed: null, after_test: 'x' }));
  assert.equal(old.started_at, Date.parse('2026-12-04T06:05:00Z') - 60 * 1000);
  assert.equal(old.approximate_start, true);
  assert.equal(old.end_speed_status, null);
  assert.equal(old.after_test, null);
});

test('整輪：和結果頁一樣重新診斷，重測和上一次比較', () => {
  const data = {
    tests: [
      serverTest(wifiBad),
      serverTest(wifiGood, { retest: { action: 'near_router', improved: true } }),
    ],
    observations: [serverObservation({ after_test: 1 })],
  };
  const round = buildRound(data);
  assert.equal(round.tests.length, 2);
  assert.equal(round.tests[0].comparison, null);
  assert.deepEqual(round.tests[0].view, diagnose(wifiBad));
  const expected = compareRetest(wifiBad, wifiGood, 'near_router', { homeConnection: 'wifi' });
  assert.deepEqual(round.tests[1].view, expected.view);
  assert.equal(round.tests[1].view.code, expected.view.code);
  assert.equal(round.observations[0].after_test, 1);
  assert.equal(round.rulesChanged, false);
});

test('整輪：第一次是重測（它的第一次檢測沒存成功）、不認得的動作，都只用這次的診斷', () => {
  const lone = buildRound({ tests: [serverTest(wifiGood, { retest: { action: 'wired', improved: true } })] });
  assert.equal(lone.tests[0].comparison, null);
  assert.equal(lone.tests[0].action, 'wired');
  const unknown = buildRound({ tests: [serverTest(wifiBad), serverTest(wifiGood, { retest: { action: 'teleport', improved: true } })] });
  assert.equal(unknown.tests[1].action, null);
  assert.deepEqual(unknown.tests[1].view, diagnose(wifiGood));
  assert.deepEqual(buildRound({}).tests, []);
});

test('規則版本不同（舊連結）要註明', () => {
  assert.equal(rulesChanged({ tests: [serverTest(wifiBad)] }), false);
  assert.equal(rulesChanged({ tests: [serverTest(wifiBad, { rulesVersion: '0' })] }), true);
  assert.equal(rulesChanged({ tests: [serverTest(wifiBad, { diagnosis: null })] }), false);
  assert.equal(rulesChanged({ observations: [serverObservation({ rules_version: '0' })] }), true);
  assert.equal(rulesChanged({ observations: [serverObservation()] }), false);
});

test('情況說明：看的人不一定是做檢測的人，不寫「你」', () => {
  const raw = serverTest(makeMeasurement({ symptom: 'game_lag', plan_mbps: 300 }));
  assert.equal(contextText(raw), '情況：遊戲 lag｜連線方式：Wi-Fi｜方案：300 Mbps｜中華電信・高雄市｜手機');
  assert.equal(contextText({ symptom: 'unstable', connection_type: 'mobile' }), '情況：時好時壞｜連線方式：行動網路');
  assert.equal(ispText({ asn: 3462, name: '中華電信' }), '中華電信（AS3462）');
  assert.equal(ispText(null), null);
  assert.equal(regionText({ country_code: 'TW', country: '臺灣', name: '高雄市' }), '臺灣 高雄市');
  assert.equal(regionText({ country_code: 'JP', country: null, name: null }), 'JP');
  assert.equal(regionText(null), null);
});

test('有重測時說明下面是哪一次', () => {
  const round = buildRound({ tests: [serverTest(wifiBad), serverTest(wifiGood, { retest: { action: 'near_router', improved: true } })] });
  assert.equal(roundLine(round.tests), '這一輪做了 2 次檢測，下面是最後一次（走到路由器旁邊後重測）的結果。');
  const same = buildRound({ tests: [serverTest(wifiBad), serverTest(wifiBad, { retest: { action: 'same', improved: null } })] });
  assert.equal(roundLine(same.tests), '這一輪做了 2 次檢測，下面是最後一次（直接再測一次）的結果。');
  assert.equal(roundLine(round.tests.slice(0, 1)), null);
});

// ---------- 結果頁和分享頁共用的表格 ----------

test('表格內容：速度、網站、檢測資訊（台灣時間）', () => {
  const speed = speedRows(wifiBad.speed);
  assert.deepEqual(speed[0].map((c) => c.text), ['下載速度', '81.8 Mbps']);
  assert.deepEqual(speed[2].map((c) => c.text), ['延遲（閒置時）', '65 ms']);
  assert.equal(speedRows({})[0][1].text, '—');

  const sites = siteRows([{ name: 'PTT', status: 'timeout', warm_median_ms: null, cold_ms: 5000 },
    { name: 'Google', status: 'ok', warm_median_ms: 8.12, cold_ms: 40 }]);
  assert.deepEqual(sites[0].map((c) => c.text), ['PTT', '逾時', '—', '5000 ms']);
  assert.equal(sites[0][1].className, 'status-bad');
  assert.equal(sites[1][2].text, '8.1 ms');

  assert.equal(taiwanDateTimeText('2026-12-31T17:05:00Z'), '2027/1/1 1:05');
  assert.equal(taiwanDateTimeText('bad'), '—');
  const meta = metaRows({ createdAt: '2026-12-03T05:00:00Z', elapsedS: 30, bytesDown: 80e6, bytesUp: 36e6, errorCount: 2 });
  assert.deepEqual(meta.map((r) => r[1].text), ['2026/12/3 13:00（台灣時間）', '30 秒', '下載 80.0 MB、上傳 36.0 MB', '2 個']);
  assert.deepEqual(metaRows({ createdAt: null }).map((r) => r[1].text), ['—（台灣時間）', '—', '下載 —、上傳 —', '0 個']);
});

test('表格內容：前後比較、這一輪的檢測', () => {
  const comparison = compareRetest(wifiBad, wifiGood, 'near_router', { homeConnection: 'wifi' });
  const rows = comparisonRows(comparison);
  assert.equal(rows.length, comparison.rows.length);
  assert.ok(rows.some((r) => r.rowClass === 'key-row'));
  assert.ok(rows.some((r) => /^變好 \d+%$/.test(r[3].text)));

  const round = roundRows([{ measurement: wifiBad, action: null }, { measurement: wifiGood, action: 'near_router' }]);
  assert.deepEqual(round.map((r) => r[1].text), ['第一次檢測', '走到路由器旁邊']);
  assert.equal(round[1][0].text, '第 2 次');
});

// ---------- 持續觀察要送出的資料 ----------

test('觀察開始時間：送「幾毫秒前開始」，不合理就不送', () => {
  assert.equal(startedAgoMs(1000, 96_000), 95_000);
  assert.equal(startedAgoMs(5000, 1000), null);              // 時鐘被往回調
  assert.equal(startedAgoMs(0, STARTED_AGO_MAX_MS + 1), null); // 超過後端的上限
  assert.equal(startedAgoMs(undefined, 1000), null);
});

test('觀察要送出的資料：密鑰和開始時間只在真的送出時加上', () => {
  const obs = { symptom: 'unstable', connection: 'wifi', duration_s: 60, interval_ms: 1000, started_at: 1_000_000,
    samples: { cloudflare: [10, 11], google: [12, 13] }, marks: [], end_speed: null };
  obs.analysis = analyzeObservation({ samples: obs.samples, marks: [], elapsed: 2 });
  const shown = observationPayload(obs, { appVersion: 'test', measurementShareId: null });
  assert.equal('round_token' in shown, false);
  assert.equal('started_ago_ms' in shown, false);
  const sent = observationPayload(obs, { appVersion: 'test', measurementShareId: 'abcdefgh', roundToken: 'token-1234567890abcd', now: 1_090_000 });
  assert.equal(sent.round_token, 'token-1234567890abcd');
  assert.equal(sent.started_ago_ms, 90_000);
  assert.equal(sent.measurement_share_id, 'abcdefgh');
});

test('檢測時間：伺服器收到的時間扣掉檢測花的時間，接近結果頁顯示的開始時間', () => {
  assert.equal(testStartIso({ created_at: '2026-12-04T06:05:40.000Z', meta: { elapsed_s: 40 } }), '2026-12-04T06:05:00.000Z');
  assert.equal(testStartIso({ created_at: '2026-12-04T06:05:40.000Z', meta: {} }), '2026-12-04T06:05:40.000Z');
  const m = toMeasurement({ created_at: '2026-12-04T06:05:40.000Z', meta: { elapsed_s: 40 }, speed: {} });
  assert.equal(m.created_at, '2026-12-04T06:05:00.000Z');
});

test('「9:05」不會多一個冒號（小時不補 0）', () => {
  assert.equal(taiwanHourMinuteText(Date.parse('2026-12-04T01:05:23Z')), '9:05');
  assert.equal(taiwanHourMinuteText(Date.parse('2026-12-04T06:05:23Z')), '14:05');
});

test('觀察連到這一輪：觀察前的那次沒存到，就往前找最近一次存到的', () => {
  const tests = [{ saved: { share_id: 'AAAAAAAAAAAA' } }, {}, { saved: { share_id: 'CCCCCCCCCCCC' } }, {}];
  assert.equal(linkedShareId(tests, 2), 'CCCCCCCCCCCC');
  assert.equal(linkedShareId(tests, 1), 'AAAAAAAAAAAA');
  assert.equal(linkedShareId(tests, 3), 'CCCCCCCCCCCC');
  assert.equal(linkedShareId([{}, {}], 1), null);
  assert.equal(linkedShareId(tests, null), null);
  assert.equal(linkedShareId(undefined, 0), null);
});

test('前後比較和當時存的不同（中間有檢測沒存到）要註明；紀錄太多時標記', () => {
  const data = {
    truncated: true,
    tests: [
      serverTest(wifiBad),
      serverTest(wifiGood, { retest: { action: 'near_router', improved: false } }), // 當時和另一次比，沒有變好
    ],
    observations: [],
  };
  const round = buildRound(data);
  assert.equal(round.truncated, true);
  assert.equal(round.tests[1].comparison.improved, true);
  assert.equal(comparisonDiffers(round.tests[1]), true);
  data.tests[1].retest.improved = true;
  assert.equal(comparisonDiffers(buildRound(data).tests[1]), false);
  assert.equal(comparisonDiffers(buildRound(data).tests[0]), false); // 第一次檢測沒有比較
  assert.equal(buildRound({ tests: [], observations: [] }).truncated, false);
});

test('分享說明只寫重點，逐項清單在隱私頁', () => {
  for (const item of ['所有內容', '你選和填的資料', '電信業者', '縣市', '看不到你的 IP', '90 天']) {
    assert.ok(SHARE_VISIBLE_NOTE.includes(item), item);
  }
  assert.ok(SHARE_VISIBLE_NOTE.length <= 60, `太長：${SHARE_VISIBLE_NOTE.length} 字`);
  assert.equal(SHARE_DETAIL_HREF, 'privacy.html#sharing');
  const privacy = readFileSync(new URL('../privacy.html', import.meta.url), 'utf8');
  assert.ok(privacy.includes('id="sharing"'));
  for (const item of ['你選的情況', '網路方案速度', '重測時做了什麼', '剛剛卡了', '網域名稱', '持續觀察', '電信業者', '縣市']) {
    assert.ok(privacy.includes(item), `隱私頁少了：${item}`);
  }
});
