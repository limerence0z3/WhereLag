// WhereLag 主程式：控制「選擇 → 檢測中 → 結果 →（重測前的準備 → 檢測中 → 結果）」
// 結果頁也可以開始「持續觀察」（M6，流程在 observe-flow.js）
//
// 「一輪」檢測：第一次檢測，加上照建議做的重測。每次重測都和上一次比較，
// 這一輪的資料記在分頁的暫存（sessionStorage）裡，重新整理頁面不會不見，關掉分頁就清掉。
// 每次檢測的摘要另外存進「我的紀錄」（localStorage，見 history.js），用來和自己之前比。

import { APP_VERSION, SPEEDTEST_LIB_VERSION, SYMPTOMS, CONNECTION_TYPES, SITE_TARGETS, PLAN_OPTIONS } from './config.js';
import { measureSites, normalizeCustomUrl } from './sites.js';
import { runSpeedTest } from './speed.js';
import { fetchComparison, saveMeasurement, wake } from './api.js';
import { describeHistory, describeIspNow, describeRadar, describeSite, othersHint } from './compare.js';
import { diagnose } from './diagnosis.js';
import { basisHint, el, fillTable, renderBasis, renderDiagnosis } from './diagnosis-view.js';
import { rememberFolds, setFoldHint } from './folds.js';
import { addToHistory, browserStorage, compareWithHistory, historyEntry, loadHistory, updateHistory } from './history.js';
import { shouldOfferObserve } from './observe.js';
import { createObserveFlow } from './observe-flow.js';
import { SHARE_TEXT, renderShareBox } from './share-button.js';
import {
  connectionLabel, fillComparisonTable, fillMetaTable, fillRoundTable, fillSitesTable, fillSpeedTable, fmtMbps, fmtMs,
} from './result-tables.js';
import { RETEST_ACTIONS, compareRetest, homeConnectionOf, otherActions, suggestedActions, targetConnection } from './retest.js';

const $ = (id) => document.getElementById(id);

// 多網站對照約占整體進度的 15%，測速占 85%
const SITES_WEIGHT = 0.15;
const STEPS = ['step-select', 'step-testing', 'step-result', 'step-retest', 'step-observe', 'step-observing', 'step-observe-result'];
const ROUND_KEY = 'wherelag-round-v1';
const TITLE_HOME = 'WhereLag｜找出你的網路卡在哪裡';

let abortController = null;
let runCounter = 0;        // 每次檢測加 1；儲存結果回來時，用它確認畫面還是同一次檢測
let currentAction = null;  // 正在進行的檢測是哪一個重測動作（第一次檢測是 null）
// 正在儲存的檢測（記檢測本身，不記第幾次：按了「從頭開始」後，舊的一輪晚存好也不會影響新的一輪；
// 重新整理後是新的物件，會當作沒存到）
const savingTests = new WeakSet();
let shownIndex = null;     // 結果頁正在顯示第幾次檢測

// round：{ id, token, symptom, customUrl, planMbps, tests: [{ measurement, action, history_id, saved, saveError }], pendingAction, observations }
// token：這一輪的密鑰，儲存時一起送到後端，重測、持續觀察才連得進這一輪（不會出現在分享連結裡，見 backend/app/db.py）
// observations：這一輪的持續觀察（格式見 observe-flow.js）
let round = null;
let observeFlow = null;

const storage = browserStorage();  // 「我的紀錄」；瀏覽器不允許時是 null
const comparisons = new Map();     // 分享代碼 → { data, error }：「和別人比」的結果，同一筆不重複查詢

function newId() {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  }
}

// 這一輪的密鑰：18 個隨機位元組，轉成 24 個字的網址安全文字（crypto.getRandomValues 在 http 頁面也能用）
function newRoundToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_');
}

// ---------- 小工具 ----------

function showStep(id) {
  for (const step of STEPS) {
    $(step).hidden = step !== id;
  }
  // 換步驟時把畫面捲回頂端，並把焦點移到標題（方便螢幕閱讀器）；分頁標題也跟著換
  window.scrollTo({ top: 0 });
  const heading = $(id).querySelector('h2');
  if (heading) {
    heading.setAttribute('tabindex', '-1');
    heading.focus({ preventScroll: true });
  }
  document.title = id === 'step-select' || !heading ? TITLE_HOME : `${heading.textContent.trim()}｜WhereLag`;
}

// ---------- 這一輪的資料（存在分頁暫存） ----------

// 瀏覽器可能不允許使用暫存（例如無痕模式的某些設定），所以都要包 try/catch，失敗也不影響檢測
function saveRound() {
  try {
    if (round) sessionStorage.setItem(ROUND_KEY, JSON.stringify(round));
    else sessionStorage.removeItem(ROUND_KEY);
  } catch {
    // 存不了就算了，只是重新整理後不會記得
  }
}

function loadRound() {
  try {
    const data = JSON.parse(sessionStorage.getItem(ROUND_KEY) || 'null');
    if (data && Array.isArray(data.tests) && data.tests.length) {
      data.token ??= newRoundToken(); // M7 以前開始的一輪沒有密鑰（之後的重測不會連到第一次檢測）
      return data;
    }
  } catch {
    // 資料壞掉就當作沒有
  }
  return null;
}

// 這一輪最近用過的家裡網路（Wi-Fi 或網路線）
const homeConnection = (tests) => homeConnectionOf(tests.map((t) => t.measurement));

function contextOf(tests) {
  return { connection: tests[tests.length - 1].measurement.connection_type, homeConnection: homeConnection(tests) };
}

// ---------- 第 1 步：選擇 ----------

function renderOptions(container, name, items) {
  container.replaceChildren(
    ...items.map((item) => {
      const label = el('label', null, 'option');
      const input = document.createElement('input');
      input.type = 'radio';
      input.name = name;
      input.value = item.id;
      label.append(input, el('span', item.label, 'option-label'));
      if (item.hint) label.append(el('span', item.hint, 'option-hint'));
      return label;
    }),
  );
}

function selectedValue(name) {
  const checked = document.querySelector(`input[name="${name}"]:checked`);
  return checked ? checked.value : null;
}

// 方案速度：用行動網路時不需要
function renderPlanOptions() {
  const select = $('plan-speed');
  select.replaceChildren(el('option', '不知道／不填'));
  select.firstChild.value = '';
  for (const mbps of PLAN_OPTIONS) {
    const option = el('option', mbps >= 1000 ? `${mbps / 1000}G（${mbps} Mbps）` : `${mbps}M（${mbps} Mbps）`);
    option.value = String(mbps);
    select.append(option);
  }
}

function updatePlanField() {
  $('plan-field').hidden = selectedValue('connection') === 'mobile';
}

// 「下載很慢」最需要和方案比，選了就把方案速度打開（只打開，不會自動收起）
function openPlanForDownload() {
  if (selectedValue('symptom') === 'slow_download') $('plan-field').open = true;
}

function updateCustomUrlField() {
  const symptom = SYMPTOMS.find((s) => s.id === selectedValue('symptom'));
  const needsUrl = Boolean(symptom?.needsUrl);
  $('custom-url-field').hidden = !needsUrl;
  if (!needsUrl) $('custom-url-error').textContent = '';
}

// 檢查表單，通過的話回傳 { symptom, connection, customUrl, planMbps }，否則回傳 null 並顯示錯誤
function readForm() {
  $('form-error').textContent = '';
  $('custom-url-error').textContent = '';

  const symptom = selectedValue('symptom');
  const connection = selectedValue('connection');
  if (!symptom) {
    $('form-error').textContent = '請先選擇最困擾你的情況。';
    return null;
  }
  if (!connection) {
    $('form-error').textContent = '請選擇你現在怎麼連上網路。';
    return null;
  }

  let customUrl = null;
  if (SYMPTOMS.find((s) => s.id === symptom)?.needsUrl) {
    customUrl = normalizeCustomUrl($('custom-url').value);
    if (!customUrl) {
      $('custom-url-error').textContent = '請輸入連不上的網站，例如 example.com。';
      $('custom-url').focus();
      return null;
    }
  }
  const planValue = Number($('plan-speed').value);
  const planMbps = PLAN_OPTIONS.includes(planValue) ? planValue : null;
  return { symptom, connection, customUrl, planMbps };
}

// ---------- 第 2 步：檢測 ----------

function setPhase(id, state, detail = '') {
  const li = $(id);
  li.classList.toggle('active', state === 'active');
  li.classList.toggle('done', state === 'done');
  li.querySelector('.phase-detail').textContent = detail;
}

function resetTestingView() {
  $('progress').value = 0;
  setPhase('phase-sites', 'active', '');
  setPhase('phase-speed', '', '');
  $('live-down').textContent = '—';
  $('live-up').textContent = '—';
  $('live-latency').textContent = '—';
}

// 執行一次完整檢測，回傳整理好的檢測紀錄；被取消時回傳 null
async function runCheck(selection) {
  // 每次檢測用自己的 controller：取消後馬上再測，舊的那次也不會繼續更新畫面
  const controller = new AbortController();
  abortController = controller;
  const cancelled = () => controller.signal.aborted;
  const startedAt = new Date();
  const t0 = performance.now();
  resetTestingView();
  $('testing-title').textContent = currentAction ? `重測中：${RETEST_ACTIONS[currentAction].phrase}` : '檢測中…';
  showStep('step-testing');

  // 1. 多網站對照（先做，這時網路是閒置的，量到的延遲比較準）
  const sites = await measureSites(SITE_TARGETS, selection.customUrl, ({ done, total, current }) => {
    if (cancelled()) return;
    $('progress').value = (done / total) * SITES_WEIGHT;
    setPhase('phase-sites', 'active', current ? `${current}（${done + 1}/${total}）` : '');
  });
  if (cancelled()) return null;
  setPhase('phase-sites', 'done');
  setPhase('phase-speed', 'active');

  // 2. 速度與延遲
  const phaseNames = { latency: '量延遲', download: '量下載速度', upload: '量上傳速度' };
  let speed;
  try {
    speed = await runSpeedTest({
      signal: controller.signal,
      onProgress: ({ fraction, phase, live }) => {
        if (cancelled()) return;
        $('progress').value = SITES_WEIGHT + fraction * (1 - SITES_WEIGHT);
        setPhase('phase-speed', 'active', phaseNames[phase] || '');
        $('live-down').textContent = fmtMbps(live.download_mbps);
        $('live-up').textContent = fmtMbps(live.upload_mbps);
        $('live-latency').textContent = fmtMs(live.latency_idle_ms);
      },
    });
  } catch (err) {
    if (err.name === 'AbortError') return null;
    throw err;
  }
  if (cancelled()) return null;
  $('progress').value = 1;
  setPhase('phase-speed', 'done');

  const { scores, bytes_down, bytes_up, elapsed_s: speedElapsed, errors, ...speedNumbers } = speed;
  return {
    schema_version: 1,
    app_version: APP_VERSION,
    created_at: startedAt.toISOString(),
    symptom: selection.symptom,
    connection_type: selection.connection,
    custom_url: selection.customUrl,
    // 行動網路沒有方案速度
    plan_mbps: selection.connection === 'mobile' ? null : selection.planMbps,
    speed: speedNumbers,
    cloudflare_scores: scores,
    sites,
    meta: {
      elapsed_s: Math.round((performance.now() - t0) / 100) / 10,
      speed_elapsed_s: speedElapsed,
      bytes_down,
      bytes_up,
      speedtest_lib_version: SPEEDTEST_LIB_VERSION,
      speedtest_errors: errors,
    },
  };
}

// 檢測完成：診斷、和上一次比較、加進這一輪、顯示結果、送到後端儲存
async function runAndFinish(selection, action) {
  currentAction = action;
  const runId = ++runCounter;
  const m = await runCheck(selection);
  if (!m || runId !== runCounter) return;

  // 診斷在瀏覽器裡算，不用等伺服器；只把代碼和分數一起存進資料庫
  const d = diagnose(m);
  m.diagnosis = { rules_version: d.rules_version, score: d.score, code: d.code, confidence: d.confidence };
  if (round.tests.length > 0) {
    const prev = round.tests[round.tests.length - 1].measurement;
    const comparison = compareRetest(prev, m, action, { homeConnection: homeConnection([...round.tests, { measurement: m }]) });
    // 用這一輪第一個存到的檢測的分享代碼把這一輪連起來（第一次沒存成功時，連到之後第一個存到的；都沒有就是 null）
    m.retest = { parent_share_id: round.tests.find((t) => t.saved)?.saved.share_id ?? null, action, improved: comparison.improved };
  }
  // 存進「我的紀錄」（只存摘要，在這個瀏覽器裡）
  const historyId = newId();
  addToHistory(storage, historyEntry(m, d, { id: historyId, roundId: round.id, action }));
  round.tests.push({ measurement: m, action, history_id: historyId });
  round.pendingAction = null;
  currentAction = null;
  saveRound();

  const index = round.tests.length - 1;
  window.__lastMeasurement = m; // 方便除錯與自動化測試讀取
  const test = round.tests[index];
  savingTests.add(test);
  showTest(index);

  // 結果先顯示，再到後端儲存並查電信業者（後端失敗也不影響診斷）
  try {
    const saved = await saveMeasurement({ ...m, round_token: round.token });
    test.saved = { share_id: saved.share_id, isp: saved.isp, region: saved.region };
    updateHistory(storage, historyId, { isp: saved.isp?.name ?? null, region: saved.region?.name ?? null, share_id: saved.share_id });
    window.__lastSaved = saved;
  } catch (err) {
    test.saveError = { code: err.code, detail: err.detail };
    window.__lastSaved = { error: err.code, status: err.status };
  }
  savingTests.delete(test);
  // 儲存期間使用者可能按了「從頭開始」，這時候這一輪已經不在了
  if (round?.tests[index] !== test) return;
  saveRound();
  if (shownIndex === index) {
    renderNetwork(test);
    renderOthers(test);
    renderShare(test);
  }
}

function reportError(err, errorId) {
  console.error(err);
  $(errorId).textContent = '檢測時發生錯誤，請再試一次。';
}

// ---------- 第 3 步：結果 ----------

// 連線資訊：電信業者、地區（由後端依 IP 推估）
function renderNetwork(test) {
  let isp = '—';
  let region = '—';
  let note;
  if (test.saved) {
    const { isp: i, region: r } = test.saved;
    isp = i ? `${i.name ?? '未知業者'}（AS${i.asn}）` : '查不到';
    region = r ? `${[r.country, r.name].filter(Boolean).join(' ')}（依 IP 推估，可能不準）` : '查不到';
    note = '這次結果已匿名儲存，用來做統計；不會儲存你的 IP。';
  } else if (test.saveError?.code === 'rate_limited') {
    note = test.saveError.detail || '儲存次數太多，這次結果沒有儲存。';
  } else if (test.saveError || !savingTests.has(test)) {
    note = '暫時連不上 WhereLag 伺服器，所以查不到電信業者和地區，這次結果也沒有儲存。診斷不受影響。';
  } else {
    isp = region = '查詢中…';
    note = '正在儲存結果並查詢電信業者。伺服器剛睡醒時，最久要等 1 分鐘。';
  }
  fillTable($('network-table'), ['項目', '內容'], [
    [{ text: '電信業者' }, { text: isp }],
    [{ text: '地區' }, { text: region }],
  ]);
  $('network-note').textContent = note;
}

function renderComparison(comparison) {
  if (!comparison) {
    $('comparison').hidden = true;
    return;
  }
  $('comparison').hidden = false;
  setFoldHint($('comparison'), `${RETEST_ACTIONS[comparison.action].phrase}前後的數字`);
  fillComparisonTable($('comparison-table'), comparison);
}

// 分享這次結果（M7）：這次存到伺服器才能分享。連結會打開整輪（之後的重測和持續觀察也看得到）
function renderShare(test) {
  let reason = '';
  if (!test.saved) {
    reason = savingTests.has(test) && !test.saveError
      ? '正在儲存結果，存好之後就可以分享。'
      : '這次結果沒有存到 WhereLag 伺服器，所以沒辦法分享連結。';
  }
  renderShareBox($('share-box'), {
    shareId: test.saved?.share_id ?? null,
    disabledReason: reason,
    text: SHARE_TEXT,
  });
}

function actionButton(action, primary) {
  const button = el('button', RETEST_ACTIONS[action].label, `button ${primary ? 'primary' : 'secondary'}`);
  button.type = 'button';
  button.addEventListener('click', () => openRetestStep(action));
  return button;
}

// 下一步：照建議重測的按鈕；offering：這次要建議持續觀察（說明和按鈕由 observe-flow.js 放進同一個框）
function renderRetest(index, view, comparison, offering) {
  const tests = round.tests.slice(0, index + 1);
  const ctx = contextOf(tests);
  const suggested = comparison ? comparison.next : suggestedActions(view.code, ctx);
  const others = otherActions(suggested, ctx);
  const isLast = index === round.tests.length - 1;

  $('retest').hidden = !isLast || (!suggested.length && !others.length && !offering);
  $('retest-actions').replaceChildren(...suggested.map((a, i) => actionButton(a, i === 0 && !offering)));
  $('retest-other-actions').replaceChildren(...others.map((a) => actionButton(a, false)));
  $('retest-other').hidden = !others.length;
  $('retest-other').open = false;

  // 有沒有比較出結論（「直接再測一次」、上一次就正常時，沒有比較結論）
  const conclusion = comparison?.conclusion?.code;
  let heading = '下一步';
  let intro;
  if (conclusion === 'rt_incomplete') {
    heading = '再試一次';
    intro = '這次重測沒有完成，做同樣的動作再測一次。';
  } else if (suggested.length) {
    intro = conclusion
      ? '還有其他可能，照下面的動作再測一次，可以把範圍縮得更小。'
      : '做完下面的動作再測一次，比較前後的差異，就能更確定問題在哪裡。';
  } else if (offering) {
    intro = ''; // 持續觀察的說明寫在下面
  } else {
    intro = conclusion
      ? '已經照建議比較過了。想再確認的話，可以選一個動作再測。'
      : '想再確認的話，可以選一個動作再測，比較前後的差異。';
  }
  $('retest-heading').textContent = heading;
  $('retest-intro').textContent = intro;
  $('retest-intro').hidden = !intro;
  $('retest-other-summary').textContent = suggested.length || offering ? '其他動作' : '選一個動作再測';
}

// 重測 2 次以上時，列出這一輪所有的檢測
function renderRound(index) {
  const tests = round.tests.slice(0, index + 1);
  $('round').hidden = tests.length < 3;
  if (tests.length < 3) return;
  setFoldHint($('round'), `共 ${tests.length} 次：第一次檢測和 ${tests.length - 1} 次重測`);
  fillRoundTable($('round-table'), tests);
}

function showTest(index) {
  shownIndex = index;
  const test = round.tests[index];
  const m = test.measurement;
  let view = diagnose(m);
  const code = view.code; // 這次檢測本身的診斷（重測時 view 會換成前後比較的結論）
  let comparison = null;
  if (index > 0) {
    comparison = compareRetest(round.tests[index - 1].measurement, m, test.action, {
      homeConnection: homeConnection(round.tests.slice(0, index + 1)),
    });
    view = comparison.view;
  }
  window.__lastDiagnosis = view;
  window.__lastComparison = comparison;

  const symptom = SYMPTOMS.find((s) => s.id === m.symptom);
  $('result-title').textContent = index === 0 ? '檢測結果' : `重測結果（第 ${index + 1} 次）`;
  $('result-context').textContent =
    `你選的情況：${symptom?.label ?? m.symptom}｜連線方式：${connectionLabel(m.connection_type)}` +
    (m.plan_mbps ? `｜方案：${m.plan_mbps} Mbps` : '');

  renderDiagnosis($('diagnosis'), view);
  renderBasis($('basis'), view);
  setFoldHint($('fold-basis'), basisHint(view));
  renderComparison(comparison);
  const offering = index === round.tests.length - 1 && shouldOfferObserve(round.symptom, code);
  renderRetest(index, view, comparison, offering);
  observeFlow.renderOffer(index, code);
  observeFlow.renderList();
  renderRound(index);
  renderOthers(test);
  renderMine(test);
  renderNetwork(test);
  renderShare(test);
  renderDetails(m);
  showStep('step-result');
}

// ---------- 和別人比（Cloudflare Radar、本站使用者） ----------

const changeClass = (change) => (change && change !== 'same' ? `change-${change}` : '');

function renderOthers(test) {
  $('others').hidden = false;
  for (const id of ['isp-alert', 'isp-now', 'radar-block', 'site-block']) $(id).hidden = true;
  if (!test.saved) {
    const saving = savingTests.has(test) && !test.saveError;
    $('others-status').textContent = saving ? '正在和其他使用者比較…' : '這次結果沒有存到 WhereLag 伺服器，所以沒辦法和別人比較。';
    setFoldHint($('others'), saving ? '比較中…' : '這次沒辦法比較');
    return;
  }
  const shareId = test.saved.share_id;
  let entry = comparisons.get(shareId);
  if (!entry) {
    entry = {};
    comparisons.set(shareId, entry);
    fetchComparison(shareId)
      .then((data) => { entry.data = data; }, (err) => { entry.error = err; })
      .finally(() => {
        // 查詢期間使用者可能換到別的畫面，還在看同一筆才更新
        if (round && round.tests[shownIndex] === test) renderOthers(test);
      });
  }
  if (entry.error) {
    $('others-status').textContent = '暫時連不上 WhereLag 伺服器，沒辦法和別人比較。';
    setFoldHint($('others'), '這次沒辦法比較');
    return;
  }
  if (!entry.data) {
    $('others-status').textContent = '正在和其他使用者比較…';
    setFoldHint($('others'), '比較中…');
    return;
  }
  $('others-status').textContent = '';
  fillOthers(entry.data);
}

function fillOthers(data) {
  window.__lastComparisonWithOthers = data; // 方便除錯
  const ispName = data.isp?.name ?? null;

  // 電信業者整體現在比平常慢：是重點，放在結論卡下面；其他情況放在收起來的區塊裡
  const now = describeIspNow(data.isp_now, ispName);
  if (now?.tone === 'warn') {
    $('isp-alert').hidden = false;
    $('isp-alert').textContent = now.text;
  } else if (now) {
    $('isp-now').hidden = false;
    $('isp-now').className = `isp-now tone-${now.tone}`;
    $('isp-now').textContent = now.text;
  }

  const radar = describeRadar(data.radar, ispName);
  $('radar-block').hidden = false;
  $('radar-title').textContent = ispName ? `和${ispName}的使用者比` : '和同電信的使用者比';
  if (radar.status === 'ok') {
    $('radar-summary').textContent = radar.summary ?? '';
    fillTable($('radar-table'), ['項目', '你', '中位數', '你的位置'], radar.rows.map((r) => [
      { text: r.label }, { text: r.you, num: true }, { text: r.median, num: true }, { text: r.better, num: true },
    ]), [1, 2, 3]);
    $('radar-source').textContent = `資料來源：${radar.source}。`;
    $('radar-note').textContent = radar.note;
  } else {
    $('radar-summary').textContent = radar.note;
    $('radar-table').replaceChildren();
    $('radar-source').textContent = '';
    $('radar-note').textContent = '';
  }

  const site = describeSite(data.site, ispName);
  setFoldHint($('others'), othersHint(now, radar, site));
  if (site) {
    $('site-block').hidden = false;
    if (site.status === 'ok') {
      $('site-title').textContent = `${site.title}（中位數）：`;
      fillTable($('site-table'), ['項目', '你', '其他人', '你比較'], site.rows.map((r) => [
        { text: r.label }, { text: r.you, num: true }, { text: r.median, num: true },
        { text: r.text, num: true, className: changeClass(r.change) },
      ]), [1, 2, 3]);
    } else {
      $('site-title').textContent = site.note;
      $('site-table').replaceChildren();
    }
  }
}

// ---------- 和你之前比（這個瀏覽器裡的紀錄） ----------

function renderMine(test) {
  const list = loadHistory(storage);
  const current = list.find((e) => e.id === test.history_id);
  // 瀏覽器不能存紀錄，或是 M5 以前的舊資料，就不顯示
  if (!storage || !current) {
    $('mine').hidden = true;
    return;
  }
  const r = describeHistory(compareWithHistory(list, current, { roundId: round.id }), current.connection_type);
  $('mine').hidden = false;
  setFoldHint($('mine'), r.short);
  $('mine-text').textContent = r.text;
  if (r.rows) {
    fillTable($('mine-table'), ['項目', r.usualLabel, '這次', '比較'], r.rows.map((x) => [
      { text: x.label }, { text: x.usual, num: true }, { text: x.now, num: true },
      { text: x.text, num: true, className: changeClass(x.change) },
    ]), [1, 2, 3]);
  } else {
    $('mine-table').replaceChildren();
  }
}

// 詳細數據（預設收起；表格內容和分享頁共用，見 result-tables.js）
function renderDetails(m) {
  fillSpeedTable($('speed-table'), m.speed);
  fillSitesTable($('sites-table'), m.sites);
  fillMetaTable($('meta-table'), {
    createdAt: m.created_at,
    elapsedS: m.meta.elapsed_s,
    bytesDown: m.meta.bytes_down,
    bytesUp: m.meta.bytes_up,
    errorCount: m.meta.speedtest_errors.length,
  });
  $('raw-json').textContent = JSON.stringify(m, null, 2);
}

// ---------- 重測前的準備 ----------

function openRetestStep(action) {
  round.pendingAction = action;
  saveRound();
  const info = RETEST_ACTIONS[action];
  $('retest-action-name').textContent = info.label;
  $('retest-how').replaceChildren(...info.how.map((text) => el('li', text)));
  $('retest-error').textContent = '';

  renderOptions($('retest-connection-options'), 'retest-connection', CONNECTION_TYPES);
  const target = targetConnection(action, contextOf(round.tests));
  const input = document.querySelector(`input[name="retest-connection"][value="${target}"]`);
  if (input) input.checked = true;
  showStep('step-retest');
}

function startRetest() {
  const action = round.pendingAction;
  const connection = selectedValue('retest-connection');
  if (!action || !connection) {
    $('retest-error').textContent = '請選擇重測時怎麼連上網路。';
    return;
  }
  // 情況、網址、方案速度都沿用這一輪的設定
  const selection = { symptom: round.symptom, connection, customUrl: round.customUrl, planMbps: round.planMbps };
  runAndFinish(selection, action).catch((err) => {
    currentAction = null;
    openRetestStep(action);
    reportError(err, 'retest-error');
  });
}

// ---------- 初始化 ----------

function init() {
  wake(); // 先叫醒休眠中的後端
  observeFlow = createObserveFlow({
    getRound: () => round,
    saveRound,
    showStep,
    backToResult: () => showTest(round.tests.length - 1),
    newId,
    storage,
    renderOptions,
    selectedValue,
  });
  renderOptions($('symptom-options'), 'symptom', SYMPTOMS);
  renderOptions($('connection-options'), 'connection', CONNECTION_TYPES);
  renderPlanOptions();
  $('connection-options').addEventListener('change', updatePlanField);
  $('symptom-options').addEventListener('change', updateCustomUrlField);
  $('symptom-options').addEventListener('change', openPlanForDownload);
  rememberFolds(); // 結果頁收起來的區塊：照使用者上次的選擇打開或收起

  // 開始一輪新的檢測
  $('select-form').addEventListener('submit', (event) => {
    event.preventDefault();
    const selection = readForm();
    if (!selection) return;
    round = {
      id: newId(), token: newRoundToken(), symptom: selection.symptom, customUrl: selection.customUrl, planMbps: selection.planMbps,
      tests: [], pendingAction: null,
    };
    saveRound();
    runAndFinish(selection, null).catch((err) => {
      currentAction = null;
      showStep('step-select');
      reportError(err, 'form-error');
    });
  });

  // 取消：重測時回到準備頁，第一次檢測時回到選擇頁
  $('cancel').addEventListener('click', () => {
    abortController?.abort();
    runCounter++; // 取消後，還在路上的結果不要再更新畫面
    const action = currentAction;
    currentAction = null;
    if (action && round?.tests.length) openRetestStep(action);
    else showStep('step-select');
  });

  $('retest-start').addEventListener('click', startRetest);
  $('retest-back').addEventListener('click', () => {
    round.pendingAction = null;
    saveRound();
    showTest(round.tests.length - 1);
  });

  // 從頭開始：清掉這一輪，回到第 1 步（保留剛剛的選擇）
  $('again').addEventListener('click', () => {
    round = null;
    saveRound();
    showStep('step-select');
  });
  document.title = TITLE_HOME;

  // 重新整理頁面時，接著顯示這一輪（例如重開數據機時頁面被重新整理）
  round = loadRound();
  if (round) {
    if (round.pendingAction && RETEST_ACTIONS[round.pendingAction]) openRetestStep(round.pendingAction);
    else showTest(round.tests.length - 1);
  }
}

init();
