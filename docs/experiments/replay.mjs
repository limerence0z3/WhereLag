// 用規則版本 1 和 2 重算 M9 實驗的資料，輸出 replay.md。
//
// 用法（在 WhereLag 資料夾）：
//     node docs/experiments/replay.mjs
//
// 規則版本 2 是看過這些資料以後訂的，所以這裡的數字只說明「新規則解釋得了舊資料」，不能當成驗證。
// 版本 1 的程式從 git 取出（commit 4c4d0d0 是改規則前最後一版），版本 2 用目前資料夾裡的程式。
// raw.json 只存了 Google、PTT 的延遲和網站延遲中位數，其他網站用中位數代替；第一次連線時間沒有存，不計。
// 重算前先確認版本 1 算出來的結果和當時存的一樣，不一樣就停下來。

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const V1_COMMIT = '4c4d0d0';

// 取出版本 1 的程式
const v1Dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wherelag-rules-v1-'));
for (const f of ['diagnosis.js', 'retest.js', 'config.js']) {
  const src = execFileSync('git', ['-C', REPO, 'show', `${V1_COMMIT}:frontend/js/${f}`]);
  fs.writeFileSync(path.join(v1Dir, f), src);
}
const v1 = await import(pathToFileURL(path.join(v1Dir, 'diagnosis.js')).href);
const v1Retest = await import(pathToFileURL(path.join(v1Dir, 'retest.js')).href);
const v2 = await import(pathToFileURL(path.join(REPO, 'frontend/js/diagnosis.js')).href);
const v2Retest = await import(pathToFileURL(path.join(REPO, 'frontend/js/retest.js')).href);

const raw = JSON.parse(fs.readFileSync(path.join(HERE, 'raw.json'), 'utf8'));
const checks = raw.filter((r) => r.mode !== 'observe');
const observes = raw.filter((r) => r.mode === 'observe');

// 判斷標準：和 frontend/dev/experiment.html 的 SCENARIOS 一樣（實驗前定好）
const CRITERIA = {
  normal: { label: 'Wi-Fi 在路由器旁', correct: ['looks_fine', 'mostly_fine'], lenient: [] },
  wired: { label: '有線（網路線）', correct: ['looks_fine', 'mostly_fine'], lenient: [] },
  wifi_weak: { label: 'Wi-Fi 訊號差', correct: ['wifi_unstable', 'below_plan_wifi'], lenient: [] },
  saturated: { label: '頻寬被占滿', correct: ['bufferbloat'], lenient: ['below_plan_wifi'] },
  latency_loss: { label: '延遲高、掉封包', correct: ['wifi_unstable', 'line_quality'], lenient: ['overall_slow'] },
  site_slow: { label: '單一網站慢', correct: ['site_slow'], lenient: [] },
};
const IDS = ['google', 'youtube', 'cloudflare', 'facebook', 'instagram', 'shopee', 'ptt'];

function rebuild(r) {
  const failed = new Set((r.sites_failed || '').split(' ').filter(Boolean));
  const sites = IDS.map((id) => {
    const ms = (id === 'google' ? r.google_ms : id === 'ptt' ? r.ptt_ms : null) ?? r.sites_median_ms;
    return failed.has(id) ? { id, name: id, kind: 'cdn', status: 'timeout' }
      : { id, name: id, kind: 'cdn', status: 'ok', cold_ms: null, warm_median_ms: ms };
  });
  if (r.scenario === 'site_slow') {
    sites.push(r.custom_ms == null ? { id: 'custom', name: 'custom', kind: 'custom', status: 'timeout' }
      : { id: 'custom', name: 'custom', kind: 'custom', status: 'ok', cold_ms: null, warm_median_ms: r.custom_ms });
  }
  return {
    symptom: r.symptom, connection_type: r.connection, plan_mbps: r.plan_mbps,
    speed: { download_mbps: r.download_mbps, upload_mbps: r.upload_mbps, latency_idle_ms: r.latency_ms,
      jitter_idle_ms: r.jitter_ms, latency_loaded_down_ms: r.loaded_down_ms, latency_loaded_up_ms: r.loaded_up_ms },
    sites,
  };
}

const label = (d) => v2.DIAGNOSIS_LABELS[d.code] + (d.variant ? `（${d.variant}）` : '');
const out = [];
const p = (s = '') => out.push(s);

p('# 用規則版本 2 重算 M9 實驗（自動產生，不要手動改）');
p();
p('產生方式：`node docs/experiments/replay.mjs`。版本 1 的程式取自 commit ' + V1_COMMIT + '，版本 2 是目前的程式。');
p();
p('**這不是驗證**：版本 2 的門檻是看過這批資料以後訂的，重算只說明新規則解釋得了舊資料。驗證要用改版後新做的實驗。');
p();

// 1. 檢測
const tally = {};
const changed = [];
let mismatch = 0;
for (const r of checks) {
  const m = rebuild(r);
  const a = v1.diagnose(m);
  const b = v2.diagnose(m);
  if (a.code !== r.code) mismatch++;
  const c = CRITERIA[r.scenario];
  const t = (tally[r.scenario] ??= { n: 0, v1: 0, v2: 0, v1len: 0, v2len: 0 });
  const ok = (code) => c.correct.includes(code);
  const len = (code) => ok(code) || c.lenient.includes(code);
  t.n++; t.v1 += ok(a.code); t.v2 += ok(b.code); t.v1len += len(a.code); t.v2len += len(b.code);
  if (a.code !== b.code || b.variant) {
    changed.push(`| ${c.label} | ${r.run} | ${r.latency_ms} | ${r.jitter_ms} | ${r.bloat_ms} | ${v1.DIAGNOSIS_LABELS[a.code]} | ${label(b)} | ${ok(b.code) ? '✓' : '✗'} |`);
  }
}
if (mismatch) {
  console.error(`版本 1 重算有 ${mismatch} 筆和當時存的不一樣，重建量測的方法有問題，停止。`);
  process.exit(1);
}
p('## 檢測（60 次）');
p();
p('版本 1 重算的 60 次結果和當時存的完全一樣，表示重建量測的方法沒有改變判斷。');
p();
p('| 情境 | 次數 | 版本 1 正確 | 版本 1 寬鬆 | 版本 2 正確 | 版本 2 寬鬆 |');
p('|---|---|---|---|---|---|');
const sum = { n: 0, v1: 0, v2: 0, v1len: 0, v2len: 0 };
for (const [id, c] of Object.entries(CRITERIA)) {
  const t = tally[id];
  p(`| ${c.label} | ${t.n} | ${t.v1}/${t.n} | ${t.v1len}/${t.n} | ${t.v2}/${t.n} | ${t.v2len}/${t.n} |`);
  for (const k of Object.keys(sum)) sum[k] += t[k];
}
p(`| 合計 | ${sum.n} | ${sum.v1}/${sum.n} | ${sum.v1len}/${sum.n} | ${sum.v2}/${sum.n} | ${sum.v2len}/${sum.n} |`);
p();
p('判斷改變的檢測：');
p();
p('| 情境 | 第幾次 | 閒置延遲 ms | 抖動 ms | 網路塞車 ms | 版本 1 | 版本 2 | 版本 2 對不對 |');
p('|---|---|---|---|---|---|---|---|');
changed.forEach((x) => p(x));
p();

// 2. 加上持續觀察（規則沒改，結果不變）
const obsOk = observes.filter((r) => r.correct).length;
const obsLen = observes.filter((r) => r.lenient).length;
p('## 全部 85 次（加上持續觀察 25 次，觀察的規則沒改）');
p();
p('| | 正確 | 寬鬆標準 |');
p('|---|---|---|');
p(`| 版本 1 | ${sum.v1 + obsOk}/${sum.n + observes.length} | ${sum.v1len + obsLen}/${sum.n + observes.length} |`);
p(`| 版本 2（重算，不算驗證） | ${sum.v2 + obsOk}/${sum.n + observes.length} | ${sum.v2len + obsLen}/${sum.n + observes.length} |`);
p();

// 3. 行動網路
const mobile = JSON.parse(fs.readFileSync(path.join(HERE, 'mobile.json'), 'utf8')).tests;
p('## 手機行動網路（5 次，完整的網站延遲，`mobile.json`）');
p();
p('| 時間（UTC） | 閒置延遲 ms | 網路塞車 ms | 最快的網站 ms | 版本 1 | 版本 2 |');
p('|---|---|---|---|---|---|');
for (const m of mobile) {
  const a = v1.diagnose(m);
  const b = v2.diagnose(m);
  const fastest = Math.min(...m.sites.filter((x) => x.status === 'ok' && x.warm_median_ms != null).map((x) => x.warm_median_ms));
  p(`| ${m.created_at.slice(0, 16).replace('T', ' ')} | ${m.speed.latency_idle_ms} | ${Math.round(a.metrics.bloat)} | ${fastest} | ${v1.DIAGNOSIS_LABELS[a.code]} | ${label(b)} |`);
}
p();
p('網路塞車超過 60 ms 的 3 次，規則先判斷塞車，還是「網路塞車」；這 3 次真正的原因不確定，要再到外面用行動網路測。');
p();

// 4. 重測的波動
const meas = (lat, jit) => ({ symptom: 'slow_web', connection_type: 'wifi', plan_mbps: null,
  speed: { download_mbps: 80, upload_mbps: 30, latency_idle_ms: lat, jitter_idle_ms: jit,
    latency_loaded_down_ms: lat + 30, latency_loaded_up_ms: lat + 30 }, sites: [] });
const before = meas(35, 30.4);
const after = meas(15, 6.9);
const r1 = v1Retest.compareRetest(before, after, 'near_router').view;
const r2 = v2Retest.compareRetest(before, after, 'near_router').view;
p('## 引導重測：筆電沒移動的那一次');
p();
p('實驗截圖時筆電沒有移動，動作選「走到路由器旁邊」：延遲 35 → 15 ms、抖動 30 → 6.9 ms（第一次的抖動是 30 ms，延遲只改善 20 ms）。');
p('當時判成「Wi-Fi 不穩」，延遲只有 35 ms，所以抖動一定超過 30 ms（畫面四捨五入成 30），這裡用 30.4；下載、上傳和下載中的延遲沒有記下來，用一般的值代替（不影響這個結論）。');
p();
p('| | 結論 | 把握程度 |');
p('|---|---|---|');
p(`| 版本 1 | ${r1.headline} | ${v1.CONFIDENCE_LABELS[r1.confidence]} |`);
p(`| 版本 2 | ${r2.headline} | ${v2.CONFIDENCE_LABELS[r2.confidence]} |`);
p();

fs.writeFileSync(path.join(HERE, 'replay.md'), out.join('\n'));
fs.rmSync(v1Dir, { recursive: true, force: true });
console.log(`寫好 docs/experiments/replay.md：檢測 v1 ${sum.v1}/${sum.n} → v2 ${sum.v2}/${sum.n}；全部 v1 ${sum.v1 + obsOk}/85 → v2 ${sum.v2 + obsOk}/85`);
