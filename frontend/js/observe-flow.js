// 持續觀察的流程（M6）：結果頁的建議 → 準備 → 觀察中 →（最後再測一次速度）→ 觀察結果
//
// - 觀察紀錄放在這一輪（round.observations，分頁暫存），重新整理後還看得到
// - 摘要另外存進「我的紀錄」（localStorage），完整的每秒資料匿名送到後端
// - 「開始時的速度」沿用觀察前最後一次檢測的結果；結束時再測一次（可以跳過）
// - 觀察中：用 Wake Lock 讓螢幕不要自動關掉；網頁在背景時不重畫（回到畫面再一次畫好）

import { saveObservation, wake } from './api.js';
import { taiwanHourMinuteText } from './chart.js';
import { APP_VERSION, CONNECTION_TYPES, OBSERVE_CONFIG, OBSERVE_TARGETS, SYMPTOMS } from './config.js';
import { diagnose, formatValue, gradeOf } from './diagnosis.js';
import { el } from './diagnosis-view.js';
import { setFoldHint } from './folds.js';
import { addToHistory, updateHistory } from './history.js';
import {
  OBSERVE_LABELS, OBSERVE_RULES, analyzeObservation, durationText, linkedShareId, observationEntry, observationPayload,
  shouldOfferObserve,
} from './observe.js';
import { analyzeRecord, drawObserveChart, renderObservation, timeOfFor, zoneLegend } from './observe-view.js';
import { startObserver } from './observer.js';
import { SHARE_TEXT, renderShareBox } from './share-button.js';
import { runSpeedTest } from './speed.js';

const $ = (id) => document.getElementById(id);

// 流量估計：每秒 2 個網站 × 2 個請求，每個約 1.3 KB（只有請求和回應的標頭）
const BYTES_PER_SECOND = 4 * 1300;

const symptomLabel = (id) => SYMPTOMS.find((s) => s.id === id)?.label ?? id;
const connectionLabel = (id) => CONNECTION_TYPES.find((c) => c.id === id)?.label ?? id;
const clockText = (sec) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;

// 觀察中的標題換了，分頁標題也跟著換（main.js 的 showStep 只在換步驟時設定）
function setObservingTitle(text) {
  $('observing-title').textContent = text;
  if (!$('step-observing').hidden) document.title = `${text}｜WhereLag`;
}

function button(label, kind, onClick) {
  const b = el('button', label, `button ${kind}`);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

// deps：main.js 提供的東西
//   getRound()、saveRound()、showStep(id)、backToResult()、newId()、storage、renderOptions(container, name, items)、selectedValue(name)
export function createObserveFlow(deps) {
  const { getRound, saveRound, showStep, backToResult, newId, storage, renderOptions, selectedValue } = deps;
  let session = null;   // 正在進行的觀察
  let shownId = null;   // 結果頁正在顯示哪一筆觀察
  let lastDuration = OBSERVE_CONFIG.defaultDuration;
  const saving = new Set();
  let wakeLock = null;

  // ---------- 螢幕不要自動關掉 ----------

  async function keepAwake() {
    if (wakeLock || !navigator.wakeLock) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } catch {
      wakeLock = null; // 不支援或不允許（例如省電模式），不影響觀察
    }
  }

  function releaseAwake() {
    wakeLock?.release().catch(() => {});
    wakeLock = null;
  }

  function warnLeave(event) {
    event.preventDefault();
    event.returnValue = ''; // 舊版瀏覽器需要
  }

  // ---------- 結果頁 ----------

  function bloatPoorOf(test) {
    const grade = gradeOf('bloat', diagnose(test.measurement).metrics.bloat);
    return grade === 'poor' || grade === 'bad';
  }

  // 建議觀察：時好時壞，或遊戲、視訊看起來正常時，在結果頁上方放卡片；其他情況放在「其他動作」裡。
  // 只在最後一次檢測的結果頁顯示（觀察開始時的速度沿用最後一次檢測）。code：這次檢測的診斷代碼
  function renderOffer(index, code) {
    const round = getRound();
    const offer = $('observe-offer');
    if (index !== round.tests.length - 1) {
      offer.hidden = true;
      return;
    }
    if (shouldOfferObserve(round.symptom, code)) {
      const unstable = round.symptom === 'unstable';
      // 放在結果頁「下一步」的框裡（main.js 的 renderRetest），是這時候最建議的動作
      offer.replaceChildren(
        el('p', unstable ? '持續觀察 3 分鐘，抓出什麼時候卡' : '玩遊戲或視訊時，持續觀察 3 分鐘', 'observe-offer-title'),
        el('p', unstable
          ? '一次 30 秒的檢測不一定剛好碰到網路變差。開著這個網頁，每秒量一次延遲，看什麼時候延遲飆高、會不會斷線。'
          : '遊戲 lag、視訊斷斷續續常常只有幾秒鐘，一次檢測不一定抓得到。最好用另一台裝置開著這個網頁，每秒量一次延遲。', 'muted'),
        button('開始持續觀察', 'primary', openPrep),
      );
      offer.hidden = false;
      $('retest').hidden = false;
    } else {
      offer.hidden = true;
      $('retest-other-actions').append(button('持續觀察（每秒量延遲，看會不會斷線）', 'secondary', openPrep));
      $('retest-other').hidden = false;
      $('retest').hidden = false;
    }
  }

  // 這一輪做過的觀察
  function renderList() {
    const items = getRound()?.observations ?? [];
    $('observations').hidden = !items.length;
    if (items.length) {
      const last = analyzeRecord(items[items.length - 1]);
      setFoldHint($('observations'), `${items.length} 次・最近一次：${OBSERVE_LABELS[last.code]}`);
    }
    $('observe-list').replaceChildren(...items.map((obs) => {
      const a = analyzeRecord(obs);
      const li = el('li', null, 'observe-item');
      const text = el('div', null, 'observe-item-text');
      text.append(
        el('strong', OBSERVE_LABELS[a.code]),
        el('span', `${taiwanHourMinuteText(obs.started_at)} 開始・${durationText(a.elapsed)}・${connectionLabel(obs.connection)}`, 'observe-item-meta'),
      );
      li.append(text, button('看結果', 'secondary small', () => showObservation(obs.id)));
      return li;
    }));
  }

  // ---------- 準備 ----------

  function check(name, value) {
    const input = document.querySelector(`input[name="${name}"][value="${value}"]`);
    if (input) input.checked = true;
  }

  function updateDataNote() {
    const seconds = Number(selectedValue('observe-duration')) || lastDuration;
    $('observe-data-note').textContent =
      `觀察 ${durationText(seconds)}約用掉 ${(seconds * BYTES_PER_SECOND / 1e6).toFixed(1)} MB 流量；結束時會再測一次速度（約 35 秒，可以跳過），和開始時比較。`;
  }

  function openPrep() {
    const round = getRound();
    renderOptions($('observe-duration-options'), 'observe-duration', OBSERVE_CONFIG.durations);
    check('observe-duration', lastDuration);
    renderOptions($('observe-connection-options'), 'observe-connection', CONNECTION_TYPES);
    check('observe-connection', round.tests[round.tests.length - 1].measurement.connection_type);
    updateDataNote();
    $('observe-error').textContent = '';
    showStep('step-observe');
  }

  // ---------- 觀察中 ----------

  function resetObservingView(durationS) {
    setObservingTitle('觀察中…');
    $('observe-remaining').textContent = `還剩 ${clockText(durationS)}`;
    $('observe-clock-detail').textContent = `　共 ${durationText(durationS)}`;
    $('observe-progress').value = 0;
    $('observe-status').textContent = '正在連線…';
    for (const id of ['observe-live-now', 'observe-live-spikes', 'observe-live-drops']) $(id).textContent = '—';
    $('observe-live-legend').replaceChildren(zoneLegend());
    $('observe-live-chart').replaceChildren();
    $('observe-controls').hidden = false;
    $('observe-final').hidden = true;
    $('observe-mark').disabled = false;
    $('observe-stop').disabled = false;
    $('observe-mark-note').textContent = '覺得卡的時候按一下，結束後會對照那個時間點的網路。';
    $('observe-speed-progress').value = 0;
    for (const id of ['observe-speed-down', 'observe-speed-up', 'observe-speed-latency']) $(id).textContent = '—';
  }

  function updateClock(s) {
    const { obs } = s;
    if (obs.started_at == null || s.phase === 'speed') return;
    const passed = Math.min(obs.duration_s, Math.max(0, (Date.now() - obs.started_at) / 1000));
    $('observe-remaining').textContent = s.phase === 'stopping' ? '結束中…' : `還剩 ${clockText(Math.ceil(obs.duration_s - passed))}`;
    $('observe-progress').value = passed / obs.duration_s;
  }

  // 每收到一秒的結果就重畫；網頁在背景時先不畫，回到畫面再畫
  function renderLive(s) {
    if (document.hidden) {
      s.dirty = true;
      return;
    }
    s.dirty = false;
    const { obs, state } = s;
    updateClock(s);
    if (!state || obs.started_at == null) return;
    const a = analyzeObservation({ samples: state.samples, marks: obs.marks, elapsed: state.settled });
    drawObserveChart($('observe-live-chart'), a, state.samples, {
      startedAt: obs.started_at, intervalMs: obs.interval_ms, durationS: obs.duration_s, live: true,
    });
    const last = a.seconds.at(-1);
    const nowText = { ok: () => formatValue('latency', last.ms), fail: () => '沒回應', missing: () => '沒量到' };
    $('observe-live-now').textContent = last ? nowText[last.state]() : '—';
    $('observe-live-spikes').textContent = `${a.spike_count} 次`;
    $('observe-live-drops').textContent = `${a.drop_count} 次`;
    $('observe-status').textContent = a.missing
      ? `網頁被暫停了 ${durationText(a.missing)}，那段時間沒量到（圖上灰色的部分）。`
      : '';
  }

  async function start() {
    const round = getRound();
    const durationS = Number(selectedValue('observe-duration'));
    const connection = selectedValue('observe-connection');
    if (!OBSERVE_CONFIG.durations.some((d) => Number(d.id) === durationS) || !connection) {
      $('observe-error').textContent = '請選擇觀察多久，以及觀察時怎麼連上網路。';
      return;
    }
    lastDuration = durationS;
    const obs = {
      id: newId(),
      symptom: round.symptom,
      connection,
      duration_s: durationS,
      interval_ms: OBSERVE_CONFIG.intervalMs,
      after_test: round.tests.length - 1,
      created_at: null,
      started_at: null,
      elapsed_s: 0,
      samples: {},
      marks: [],
      end_speed: null,
      end_speed_status: null,
      history_id: null,
      saved: null,
      saveError: null,
    };
    const s = { obs, roundId: round.id, observer: null, speedCtrl: null, phase: 'observing', state: null, dirty: false, clock: null };
    session = s;
    resetObservingView(durationS);
    showStep('step-observing');
    keepAwake();
    // 觀察中不會連到 WhereLag 伺服器；先叫醒它，最長 10 分鐘的觀察加上最後的測速，存的時候還沒睡著
    // （伺服器剛睡醒要等一會，存進去的開始時間會跟著晚）
    wake();
    window.addEventListener('beforeunload', warnLeave);

    s.observer = startObserver({
      durationS,
      targets: OBSERVE_TARGETS,
      intervalMs: OBSERVE_CONFIG.intervalMs,
      timeoutMs: OBSERVE_CONFIG.timeoutMs,
      onUpdate: (state, msg) => {
        if (session !== s) return;
        s.state = state;
        if (msg.type === 'started') {
          obs.started_at = msg.startedAt;
          obs.created_at = new Date(msg.startedAt).toISOString();
          s.clock = setInterval(() => { if (!document.hidden) updateClock(s); }, 500);
        }
        renderLive(s);
      },
    });
    window.__observeSession = s; // 方便除錯與自動化測試

    let state;
    try {
      state = await s.observer.done;
    } catch (err) {
      if (session !== s) return; // 取消了
      session = null;
      endSession(s);
      console.error(err);
      openPrep();
      $('observe-error').textContent = '觀察時發生錯誤，請再試一次。';
      return;
    }
    if (session !== s) return;
    clearInterval(s.clock);
    obs.samples = state.samples;
    obs.elapsed_s = state.elapsed;
    if (obs.started_at == null) { // 還沒開始就結束了
      cancel();
      return;
    }
    if (analyzeRecord(obs).measured >= OBSERVE_RULES.minSeconds) await runFinalSpeed(s);
    else obs.end_speed_status = 'too_short';
    if (session === s) finish(s);
  }

  function mark() {
    const s = session;
    if (!s || s.phase !== 'observing' || s.obs.started_at == null) return;
    const { obs } = s;
    const t = Math.min(obs.duration_s - 1, Math.max(0, Math.floor((Date.now() - obs.started_at) / obs.interval_ms)));
    if (!obs.marks.includes(t)) obs.marks.push(t);
    $('observe-mark-note').textContent = `已標記 ${obs.marks.length} 次（最近一次 ${timeOfFor(obs.started_at, obs.interval_ms)(t)}）。`;
    renderLive(s);
  }

  function stop() {
    const s = session;
    if (!s || s.phase !== 'observing') return;
    if (s.obs.started_at == null) {
      cancel();
      return;
    }
    s.phase = 'stopping';
    setObservingTitle('結束中…');
    $('observe-stop').disabled = true;
    $('observe-mark').disabled = true;
    s.observer.stop();
    updateClock(s);
  }

  function endSession(s) {
    clearInterval(s.clock);
    releaseAwake();
    window.removeEventListener('beforeunload', warnLeave);
  }

  function cancel() {
    const s = session;
    if (!s) return;
    session = null;
    s.observer?.cancel();
    s.speedCtrl?.abort();
    endSession(s);
    backToResult();
  }

  // ---------- 最後再測一次速度 ----------

  async function runFinalSpeed(s) {
    s.phase = 'speed';
    wake(); // 再叫一次，存觀察結果時比較不用等
    setObservingTitle('觀察完成，最後再測一次速度');
    $('observe-remaining').textContent = '觀察完成';
    $('observe-progress').value = 1;
    $('observe-controls').hidden = true;
    $('observe-final').hidden = false;
    const ctrl = new AbortController();
    s.speedCtrl = ctrl;
    try {
      const speed = await runSpeedTest({
        signal: ctrl.signal,
        onProgress: ({ fraction, live }) => {
          if (ctrl.signal.aborted) return;
          $('observe-speed-progress').value = fraction;
          $('observe-speed-down').textContent = formatValue('download', live.download_mbps);
          $('observe-speed-up').textContent = formatValue('upload', live.upload_mbps);
          $('observe-speed-latency').textContent = formatValue('latency', live.latency_idle_ms);
        },
      });
      const { scores, bytes_down, bytes_up, elapsed_s: elapsed, errors, ...numbers } = speed;
      s.obs.end_speed = numbers;
      s.obs.end_speed_status = 'done';
    } catch (err) {
      s.obs.end_speed_status = err.name === 'AbortError' ? 'skipped' : 'error';
      if (err.name !== 'AbortError') console.error(err);
    }
  }

  // ---------- 觀察結果 ----------

  // forSave：真的要送出時才加上這一輪的密鑰和「幾毫秒前開始」（畫面上的原始資料不顯示密鑰）
  function payloadOf(obs, a, { forSave = false } = {}) {
    const round = getRound();
    return observationPayload({ ...obs, analysis: a }, {
      appVersion: APP_VERSION,
      measurementShareId: linkedShareId(round?.tests, obs.after_test),
      ...(forSave ? { roundToken: round?.token ?? null, now: Date.now() } : {}),
    });
  }

  function finish(s) {
    session = null;
    endSession(s);
    const round = getRound();
    if (!round || round.id !== s.roundId) return;
    const { obs } = s;
    obs.history_id = newId();
    round.observations = [...(round.observations ?? []), obs];
    saveRound();
    const r = showObservation(obs.id);
    addToHistory(storage, observationEntry(obs, r.analysis, r.description.headline, { id: obs.history_id, roundId: round.id }));
    save(obs, r.analysis);
  }

  async function save(obs, a) {
    saving.add(obs.id);
    renderSaveNote(obs);
    try {
      const saved = await saveObservation(payloadOf(obs, a, { forSave: true }));
      obs.saved = { share_id: saved.share_id };
      updateHistory(storage, obs.history_id, { share_id: saved.share_id, isp: saved.isp?.name ?? null });
    } catch (err) {
      obs.saveError = { code: err.code, detail: err.detail };
    }
    saving.delete(obs.id);
    saveRound();
    if (shownId === obs.id) renderSaveNote(obs);
  }

  function renderSaveNote(obs) {
    let note;
    if (obs.saved) note = '這次觀察已匿名儲存，用來做統計；不會儲存你的 IP。';
    else if (saving.has(obs.id)) note = '正在儲存觀察結果…';
    else if (obs.saveError?.code === 'rate_limited') note = obs.saveError.detail || '儲存次數太多，這次觀察沒有儲存。';
    else note = '暫時連不上 WhereLag 伺服器，這次觀察沒有儲存。結果不受影響。';
    $('observe-save-note').textContent = note;
    renderShare(obs);
  }

  // 分享（M7）：這次觀察存到伺服器才能分享。連結會打開整輪（觀察前的檢測也看得到）
  function renderShare(obs) {
    let reason = '';
    if (!obs.saved) {
      reason = saving.has(obs.id)
        ? '正在儲存觀察結果，存好之後就可以分享。'
        : '這次觀察沒有存到 WhereLag 伺服器，所以沒辦法分享連結。';
    }
    renderShareBox($('observe-share-box'), { shareId: obs.saved?.share_id ?? null, disabledReason: reason, text: SHARE_TEXT });
  }

  // 顯示一筆觀察的結果，回傳 { analysis, description }
  function showObservation(id) {
    const round = getRound();
    const obs = round?.observations?.find((o) => o.id === id);
    if (!obs) return null;
    shownId = id;
    showStep('step-observe-result'); // 先顯示再畫，圖才量得到寬度
    const test = round.tests[obs.after_test] ?? round.tests[round.tests.length - 1];
    const r = renderObservation($('observe-view'), obs, {
      bloatPoor: bloatPoorOf(test),
      startSpeed: test.measurement.speed,
      symptomLabel: symptomLabel(obs.symptom),
      connectionLabel: connectionLabel(obs.connection),
    });
    window.__lastObservation = { obs, analysis: r.analysis, description: r.description };
    $('observe-raw').textContent = JSON.stringify(payloadOf(obs, r.analysis), null, 2);
    renderSaveNote(obs);
    return r;
  }

  // ---------- 按鈕 ----------

  $('observe-duration-options').addEventListener('change', updateDataNote);
  $('observe-start').addEventListener('click', start);
  $('observe-back').addEventListener('click', backToResult);
  $('observe-mark').addEventListener('click', mark);
  $('observe-stop').addEventListener('click', stop);
  $('observe-cancel').addEventListener('click', cancel);
  $('observe-skip').addEventListener('click', () => session?.speedCtrl?.abort());
  $('observe-again').addEventListener('click', openPrep);
  $('observe-to-result').addEventListener('click', () => {
    shownId = null;
    backToResult();
  });
  document.addEventListener('visibilitychange', () => {
    const s = session;
    if (!s || document.hidden) return;
    keepAwake(); // 切到背景時瀏覽器會自動放掉，回來要再要一次
    if (s.dirty) renderLive(s);
  });

  return { renderOffer, renderList, openPrep, showObservation };
}
