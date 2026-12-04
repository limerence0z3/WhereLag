// 分享頁的資料整理（M7）：把後端 GET /api/share/{id} 的回應轉成結果頁用的格式，再用「現在的」規則重新診斷。
// 不使用瀏覽器專用的東西，可以在 Node.js 測試（tests/share.test.js）。畫面在 share-page.js。
//
// 後端存的是量到的數字，不是說明文字：分享頁用現在的規則重算，所以規則更新後，舊連結看到的結果可能和當時不同
// （這時候頁面上會註明，見 rulesChanged）。

import { CONNECTION_TYPES, SYMPTOMS } from './config.js';
import { RULES_VERSION, diagnose } from './diagnosis.js';
import { OBSERVE_RULES_VERSION } from './observe.js';
import { RETEST_ACTIONS, compareRetest, homeConnectionOf } from './retest.js';

export const SHARE_ID_PATTERN = /^[A-Za-z0-9_-]{8,16}$/;
export const DEVICE_LABELS = { mobile: '手機', tablet: '平板', desktop: '電腦' };

// 網址的 ?id=…；格式不對就回傳 null（不送出請求）
export function shareIdFrom(search) {
  const id = new URLSearchParams(search).get('id');
  return id && SHARE_ID_PATTERN.test(id) ? id : null;
}

// 檢測開始的時間（大約）：後端的 created_at 是伺服器收到結果的時間，比結果頁顯示的開始時間晚了整個檢測（約 30～40 秒），
// 所以扣掉檢測花的時間（伺服器剛睡醒時還會再晚一點）
export function testStartIso(t) {
  const created = Date.parse(t.created_at ?? '');
  if (!Number.isFinite(created)) return t.created_at ?? null;
  const elapsed = Number(t.meta?.elapsed_s);
  return new Date(created - (Number.isFinite(elapsed) && elapsed > 0 ? elapsed * 1000 : 0)).toISOString();
}

// 後端的一次檢測 → main.js 的檢測紀錄格式（diagnose、compareRetest 用得到的欄位）
export function toMeasurement(t) {
  return {
    created_at: testStartIso(t),
    symptom: t.symptom,
    connection_type: t.connection_type,
    custom_url: t.custom_host ? `https://${t.custom_host}/` : null,
    plan_mbps: t.plan_mbps ?? null,
    speed: t.speed ?? {},
    sites: Array.isArray(t.sites) ? t.sites : [],
    meta: t.meta ?? {},
  };
}

// 後端的一次持續觀察 → observe-flow.js 的觀察紀錄格式（renderObservation 用得到的欄位）
export function toObservation(o, index = 0) {
  const started = Date.parse(o.started_at ?? '');
  const created = Date.parse(o.created_at ?? '');
  return {
    id: `shared-${index}`,
    symptom: o.symptom,
    connection: o.connection_type,
    duration_s: o.duration_s,
    interval_ms: o.interval_ms,
    elapsed_s: o.elapsed_s,
    // 沒有開始時間（M7 以前存的，或觀察時手機睡太久、超過 2 小時）：用伺服器收到的時間往前推觀察的秒數，只是估計
    started_at: Number.isFinite(started) ? started : created - o.elapsed_s * o.interval_ms,
    approximate_start: !Number.isFinite(started),
    created_at: o.created_at,
    samples: o.samples ?? {},
    marks: Array.isArray(o.marks) ? o.marks : [],
    end_speed: o.end_speed ?? null,
    end_speed_status: o.end_speed ? 'done' : null, // 沒有結束時的測速：後端沒存原因（跳過、失敗或觀察太短）
    after_test: Number.isInteger(o.after_test) ? o.after_test : null,
  };
}

// 診斷規則或觀察規則和當時不同（舊連結）
export function rulesChanged(data) {
  return (data.tests ?? []).some((t) => t.diagnosis && t.diagnosis.rules_version !== RULES_VERSION)
    || (data.observations ?? []).some((o) => o.rules_version !== OBSERVE_RULES_VERSION);
}

// 重算的前後比較和當時存的不同（「有沒有變好」不一樣）：可能是中間有一次檢測沒存到，這裡和更早的一次比
export function comparisonDiffers(test) {
  const stored = test?.raw?.retest?.improved;
  return Boolean(test?.comparison) && stored !== undefined && stored !== test.comparison.improved;
}

// 整輪：每次檢測用現在的規則重新診斷；重測和上一次比較（和結果頁的算法一樣）
// 回傳 { tests: [{ raw, measurement, action, diagnosis, comparison, view }], observations, rulesChanged }
export function buildRound(data) {
  const tests = (data.tests ?? []).map((raw) => ({
    raw,
    measurement: toMeasurement(raw),
    action: RETEST_ACTIONS[raw.retest?.action] ? raw.retest.action : null,
  }));
  tests.forEach((t, i) => {
    t.diagnosis = diagnose(t.measurement);
    t.comparison = i > 0 && t.action
      ? compareRetest(tests[i - 1].measurement, t.measurement, t.action, {
        homeConnection: homeConnectionOf(tests.slice(0, i + 1).map((x) => x.measurement)),
      })
      : null;
    t.view = t.comparison ? t.comparison.view : t.diagnosis;
  });
  return {
    tests,
    observations: (data.observations ?? []).map(toObservation),
    rulesChanged: rulesChanged(data),
    truncated: data.truncated === true,
  };
}

export const TRUNCATED_NOTE = '這一輪的紀錄很多，這裡只列出第一次檢測和最近幾次的重測、持續觀察。';

export const symptomLabel = (id) => SYMPTOMS.find((s) => s.id === id)?.label ?? id ?? '—';
export const connectionLabel = (id) => CONNECTION_TYPES.find((c) => c.id === id)?.label ?? id ?? '—';

// 電信業者：「中華電信（AS3462）」
export function ispText(isp) {
  if (!isp) return null;
  return isp.asn ? `${isp.name ?? '未知業者'}（AS${isp.asn}）` : isp.name ?? null;
}

// 地區：「臺灣 高雄市」；查不到是 null
export function regionText(region) {
  if (!region) return null;
  return [region.country ?? region.country_code, region.name].filter(Boolean).join(' ') || null;
}

// 檢測或觀察的情況說明（一行）：「情況：遊戲 lag｜連線方式：Wi-Fi｜中華電信・高雄市｜手機」
// 看分享頁的人不一定是做檢測的人，所以不寫「你選的」
export function contextText(raw) {
  const where = [raw.isp?.name, raw.region?.name].filter(Boolean).join('・');
  return [
    `情況：${symptomLabel(raw.symptom)}`,
    `連線方式：${connectionLabel(raw.connection_type)}`,
    raw.plan_mbps && `方案：${raw.plan_mbps} Mbps`,
    where,
    DEVICE_LABELS[raw.device_type],
  ].filter(Boolean).join('｜');
}

// 有重測時，說明下面顯示的是哪一次：「這一輪做了 3 次檢測，下面是最後一次（改用網路線重測）的結果。」
export function roundLine(tests) {
  if (tests.length < 2) return null;
  const last = tests.at(-1);
  const what = last.action && last.action !== 'same' ? `${RETEST_ACTIONS[last.action].phrase}後重測` : '直接再測一次';
  return `這一輪做了 ${tests.length} 次檢測，下面是最後一次（${what}）的結果。`;
}
