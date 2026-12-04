// 持續觀察的量測（Web Worker，在背景執行緒跑）。由 observer.js 啟動。
//
// 為什麼用 Worker：網頁切到背景時，瀏覽器會把主畫面的計時器放慢（Chrome 最慢 1 分鐘才跑一次），
// Worker 的計時器比較不受影響。手機（尤其 iPhone）切到背景時整個網頁都會被暫停，那段時間就標成「沒量到」。
//
// 收到的訊息：
//   { type: 'start', targets: [{ id, url }], durationS, intervalMs, timeoutMs }
//   { type: 'stop' }：提前結束（等還沒回來的請求回來，最多 timeoutMs）
// 送出的訊息：
//   { type: 'started', startedAt }：暖身完、開始計時（毫秒時間）
//   { type: 'sample', index, values: { 網站 id: 延遲毫秒 | -1（沒回應） | null（量的時候被暫停） } }
//   { type: 'missing', from, to }：第 from～to 秒（含）沒量到（計時器晚了 2 秒以上才跑，代表被暫停）
//   { type: 'done', elapsed }：結束，總共 elapsed 秒
//
// 計時用 Date.now()（裝置睡著也會繼續走），量延遲用 performance.now()（比較精準）。
//
// 每秒、每個網站連送兩個請求，取比較快的那個（2026-12-04 實測後決定）：
// 閒置 1 秒後的第一個請求常常特別慢（例如 Wi-Fi 省電模式要先把網卡叫醒），實測中位數 45 ms、最慢 994 ms；
// 緊接著的第二個請求中位數 34 ms。遊戲、視訊一直在傳資料，不會碰到這種「剛醒來」的延遲，
// 只送一個請求會把它誤判成延遲飆高。真的網路塞車或斷線時，兩個請求都會慢或都失敗，還是抓得到。

const SUSPEND_MARGIN_MS = 2000; // 一個請求實際經過的時間比逾時還多 2 秒，代表中途被暫停

let run = null;

self.onmessage = (event) => {
  const msg = event.data;
  if (msg.type === 'start') start(msg);
  else if (msg.type === 'stop') stop();
};

// 送一個請求，回傳延遲（毫秒）、-1（沒回應）或 null（量的時候被暫停，不準）
async function probe(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const wallStart = Date.now();
  const start = performance.now();
  let ms;
  try {
    // 和 sites.js 一樣：收到回應標頭就完成；no-cors 拿不到內容，只量時間
    await fetch(url, {
      mode: 'no-cors',
      cache: 'no-store',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    ms = performance.now() - start;
  } catch {
    ms = -1;
  } finally {
    clearTimeout(timer);
    ctrl.abort();
  }
  if (Date.now() - wallStart > timeoutMs + SUSPEND_MARGIN_MS) return null;
  return ms;
}

async function start({ targets, durationS, intervalMs, timeoutMs }) {
  if (run) return;
  const r = { targets, total: durationS, intervalMs, timeoutMs, startedAt: null, next: 0, timer: null, pending: 0, stopping: false, finished: false };
  run = r;
  // 暖身：先連一次（查 DNS、建立加密連線），之後每秒的請求共用這條連線，第一秒才不會特別慢
  await Promise.all(targets.map((t) => probe(t.url, timeoutMs)));
  if (r.stopping) {
    finish(r);
    return;
  }
  r.startedAt = Date.now();
  postMessage({ type: 'started', startedAt: r.startedAt });
  tick(r);
}

function tick(r) {
  if (r.stopping) return;
  const now = Date.now();
  let index = r.next;
  // 計時器晚了 2 秒以上才跑：中間被暫停了，跳過的秒數標成「沒量到」
  const late = now - (r.startedAt + index * r.intervalMs);
  if (late >= 2 * r.intervalMs) {
    const resume = Math.min(r.total, Math.floor((now - r.startedAt) / r.intervalMs));
    if (resume > index) {
      postMessage({ type: 'missing', from: index, to: resume - 1 });
      index = resume;
    }
  }
  if (index >= r.total) {
    r.next = r.total;
    r.stopping = true;
    maybeFinish(r);
    return;
  }
  r.next = index + 1;
  measure(r, index);
  const wait = r.startedAt + r.next * r.intervalMs - Date.now();
  r.timer = setTimeout(() => tick(r), Math.max(0, wait));
}

// 連送兩個請求，回傳比較快的；第一個就沒回應或被暫停，就不送第二個（避免一秒拖太久）
async function probePair(url, timeoutMs) {
  const first = await probe(url, timeoutMs);
  if (first === null || first === -1) return first;
  const second = await probe(url, timeoutMs);
  return typeof second === 'number' && second >= 0 ? Math.min(first, second) : first;
}

async function measure(r, index) {
  r.pending += 1;
  const results = await Promise.all(r.targets.map(async (t) => [t.id, await probePair(t.url, r.timeoutMs)]));
  r.pending -= 1;
  if (run !== r) return;
  postMessage({ type: 'sample', index, values: Object.fromEntries(results) });
  maybeFinish(r);
}

function stop() {
  const r = run;
  if (!r || r.stopping) return;
  r.stopping = true;
  clearTimeout(r.timer);
  if (r.startedAt != null) maybeFinish(r);
  // 還在暖身：暖身結束時 start() 會呼叫 finish()
}

function maybeFinish(r) {
  if (r.stopping && r.pending === 0 && r.startedAt != null) finish(r);
}

function finish(r) {
  if (r.finished) return;
  r.finished = true;
  run = null;
  postMessage({ type: 'done', elapsed: r.next });
}
