// 分享頁（M7）：用網址的分享代碼向後端拿整輪的資料，用現在的規則重新診斷後顯示。
// 先寫重點：最後一次檢測的結論卡和建議 → 持續觀察（標題列寫結論）→ 收起來的判斷依據、前後比較、這一輪的檢測、詳細數據。
// 不顯示「和別人比」：那是和檢測當時的其他使用者比，之後才打開連結時已經不準了。

import { fetchShared } from './api.js';
import { taiwanTimeText } from './chart.js';
import { gradeOf } from './diagnosis.js';
import { basisHint, el, fillTable, renderBasis, renderDiagnosis } from './diagnosis-view.js';
import { makeFold, rememberFolds, setFoldHint } from './folds.js';
import { OBSERVE_LABELS, durationText } from './observe.js';
import { renderObservation } from './observe-view.js';
import { RETEST_ACTIONS } from './retest.js';
import {
  fillComparisonTable, fillMetaTable, fillRoundTable, fillSitesTable, fillSpeedTable, taiwanDateTimeText,
} from './result-tables.js';
import {
  DEVICE_LABELS, TRUNCATED_NOTE, buildRound, comparisonDiffers, connectionLabel, contextText, ispText, regionText,
  roundLine, shareIdFrom, testStartIso,
} from './share.js';

const $ = (id) => document.getElementById(id);
const NOT_FOUND = '找不到這個分享連結的結果：可能已經超過 90 天被刪除了，或是連結不完整。';

function setStatus(text, { retry = false } = {}) {
  $('share-status').hidden = false;
  $('share-status').textContent = text;
  $('share-retry').hidden = !retry;
}

function bloatPoorOf(test) {
  const grade = gradeOf('bloat', test.diagnosis.metrics.bloat);
  return grade === 'poor' || grade === 'bad';
}

// 觀察的 ctx（開始時的速度沿用觀察前的那次檢測）。
// 不傳 symptomLabel：觀察結果頁寫的是「你選的情況」，看分享頁的人不一定是本人，情況已經寫在頁面最上面
// headingLevel：放在「持續觀察」h3 底下的區塊裡時，小標題用 h4
function observeContext(round, obs, { withConnection = true, headingLevel = 3 } = {}) {
  const test = obs.after_test != null ? round.tests[obs.after_test] : null;
  return {
    bloatPoor: test ? bloatPoorOf(test) : false,
    startSpeed: test?.measurement.speed ?? null,
    connectionLabel: withConnection ? connectionLabel(obs.connection) : null,
    headingLevel,
  };
}

function approximateNote(obs) {
  return obs.approximate_start ? el('p', '這次觀察沒有記錄開始時間，時間軸上的時間是估計的，可能不準。', 'muted') : null;
}

// 有重測時說明下面是哪一次；紀錄太多、只列出一部分時也寫出來
function setRoundLine(round) {
  const line = [roundLine(round.tests), round.truncated ? TRUNCATED_NOTE : null].filter(Boolean).join('');
  $('share-round-line').hidden = !line;
  $('share-round-line').textContent = line;
}

// ---------- 有檢測的一輪 ----------

function renderTests(round) {
  const last = round.tests.at(-1);
  const raw = last.raw;
  $('share-context').textContent = `${taiwanDateTimeText(testStartIso(raw))} 檢測（台灣時間）｜${contextText(raw)}`;
  setRoundLine(round);

  renderDiagnosis($('share-diagnosis'), last.view);

  $('share-basis-fold').hidden = false;
  renderBasis($('share-basis'), last.view);
  setFoldHint($('share-basis-fold'), basisHint(last.view));

  $('share-comparison').hidden = !last.comparison;
  if (last.comparison) {
    setFoldHint($('share-comparison'), `${RETEST_ACTIONS[last.action].phrase}前後的數字`);
    fillComparisonTable($('share-comparison-table'), last.comparison);
  }
  // 規則沒變、前後比較卻和當時不同：中間可能有一次檢測沒存到（規則變了的話，上面已經有說明）
  $('share-comparison-note').hidden = !(comparisonDiffers(last) && !round.rulesChanged);

  // 和結果頁一樣：重測 2 次以上（共 3 次檢測）才列出整輪
  $('share-round').hidden = round.tests.length < 3;
  if (round.tests.length >= 3) {
    setFoldHint($('share-round'), `共 ${round.tests.length} 次：第一次檢測和 ${round.tests.length - 1} 次重測`);
    fillRoundTable($('share-round-table'), round.tests);
  }

  $('share-details').hidden = false;
  const network = [
    [{ text: '電信業者' }, { text: ispText(raw.isp) ?? '查不到' }],
    [{ text: '地區' }, { text: regionText(raw.region) ? `${regionText(raw.region)}（依 IP 推估，可能不準）` : '查不到' }],
    [{ text: '連線方式' }, { text: connectionLabel(raw.connection_type) }],
    [{ text: '裝置類型' }, { text: DEVICE_LABELS[raw.device_type] ?? '—' }],
  ];
  if (raw.plan_mbps) network.push([{ text: '方案速度' }, { text: `${raw.plan_mbps} Mbps` }]);
  if (raw.custom_host) network.push([{ text: '連不上的網站' }, { text: raw.custom_host }]);
  fillTable($('share-network-table'), ['項目', '內容'], network);
  fillSpeedTable($('share-speed-table'), last.measurement.speed);
  fillSitesTable($('share-sites-table'), last.measurement.sites);
  fillMetaTable($('share-meta-table'), {
    createdAt: testStartIso(raw),
    elapsedS: raw.meta?.elapsed_s,
    bytesDown: raw.meta?.bytes_down,
    bytesUp: raw.meta?.bytes_up,
    errorCount: raw.meta?.error_count,
  });

  renderObservationFolds(round);
  document.title = `${last.view.headline}｜WhereLag`;
}

// 這一輪的持續觀察：一次一個收起來的區塊，標題列寫結論
function renderObservationFolds(round) {
  $('share-observations').hidden = !round.observations.length;
  const items = round.observations.map((obs) => {
    const body = el('div');
    const after = obs.after_test != null && round.tests.length > 1 ? `，第 ${obs.after_test + 1} 次檢測之後` : '';
    const fold = makeFold('share-observation', `持續觀察 ${durationText(obs.elapsed_s)}（${taiwanTimeText(obs.started_at)} 開始${after}）`, '', body);
    return { obs, body, fold };
  });
  // 先放進頁面再畫：打開的區塊裡，時間軸圖才量得到寬度（收起來的等打開時再依寬度重畫）
  $('share-observe-list').replaceChildren(...items.map((x) => x.fold));
  for (const { obs, body, fold } of items) {
    const r = renderObservation(body, obs, observeContext(round, obs, { headingLevel: 4 }));
    const note = approximateNote(obs);
    if (note) body.append(note);
    setFoldHint(fold, `${OBSERVE_LABELS[r.analysis.code]}・${r.description.headline}`);
  }
}

// ---------- 只有持續觀察（觀察前的檢測沒有存成功） ----------

function renderOnlyObservation(round) {
  const obs = round.observations[0];
  const raw = round.rawObservations[0];
  // 用觀察開始的時間（created_at 是存的時間，在觀察和結束時的測速之後）
  const started = taiwanDateTimeText(new Date(obs.started_at).toISOString());
  $('share-context').textContent = `${started} 開始的持續觀察（台灣時間）｜${contextText(raw)}`;
  $('share-round-line').hidden = true;
  for (const id of ['share-basis-fold', 'share-comparison', 'share-round', 'share-details', 'share-observations']) $(id).hidden = true;
  const r = renderObservation($('share-diagnosis'), obs, observeContext(round, obs, { withConnection: false }));
  const note = approximateNote(obs);
  if (note) $('share-diagnosis').append(note);
  document.title = `${r.description.headline}｜WhereLag`;
}

// ---------- 讀取 ----------

function render(data) {
  const round = { ...buildRound(data), rawObservations: data.observations ?? [] };
  window.__shared = { data, round }; // 方便除錯與自動化測試
  if (!round.tests.length && !round.observations.length) {
    setStatus(NOT_FOUND);
    return;
  }
  $('share-status').hidden = true;
  $('share-retry').hidden = true;
  $('share-view').hidden = false; // 先顯示再畫，時間軸圖才量得到寬度
  $('share-print').hidden = false;
  $('share-rules-note').hidden = !round.rulesChanged;
  if (round.tests.length) renderTests(round);
  else renderOnlyObservation(round);
  $('share-raw').textContent = JSON.stringify(data, null, 2);
  // 讀好了：焦點移到標題，螢幕閱讀器會念出來（和檢測頁換步驟一樣）
  $('share-title').focus({ preventScroll: true });
}

async function load() {
  const id = shareIdFrom(location.search);
  if (!id) {
    setStatus('這個分享連結不完整，請確認有沒有複製到整段網址。');
    return;
  }
  setStatus('正在讀取分享的結果…');
  // 後端放在 Render 免費方案，閒置後第一次要等它醒來
  const slow = setTimeout(() => setStatus('正在讀取分享的結果…伺服器剛睡醒時，最久要等 1 分鐘。'), 5000);
  let data;
  try {
    data = await fetchShared(id);
  } catch (err) {
    if (err.status === 404) setStatus(err.detail || NOT_FOUND);
    else if (err.code === 'no_backend') setStatus('目前沒有連上 WhereLag 伺服器，沒辦法顯示分享的結果。');
    else setStatus('暫時連不上 WhereLag 伺服器，請稍後再試一次。', { retry: true });
    return;
  } finally {
    clearTimeout(slow);
  }
  render(data);
}

// 列印：收起來的區塊先全部打開，印完再收回去（每秒的數字表格可能有 600 列，不印）
const openedForPrint = [];
window.addEventListener('beforeprint', () => {
  document.querySelectorAll('#share-view details:not([open]):not(.no-print):not(.chart-data)').forEach((d) => {
    d.open = true;
    openedForPrint.push(d);
  });
});
window.addEventListener('afterprint', () => {
  openedForPrint.splice(0).forEach((d) => { d.open = false; });
});

$('share-print').addEventListener('click', () => window.print());
// 「再試一次」按了會被藏起來：先把焦點移到標題，鍵盤使用者才不會被丟回頁面最上面
$('share-retry').addEventListener('click', () => {
  $('share-title').focus({ preventScroll: true });
  load();
});
rememberFolds();
load();
