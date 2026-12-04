// 啟動持續觀察：在主畫面這邊接收 observe-worker.js 每秒送回來的結果。
//
// const obs = startObserver({ durationS, targets, intervalMs, timeoutMs, onUpdate });
//   obs.state：{ startedAt, samples: { 網站 id: [...] }, elapsed, settled, finished }
//     samples 的格式見 observe.js；settled 是「前面每一秒都有結果了」的秒數（畫即時圖用，避免還在等的秒數被當成沒量到）
//   obs.done：結束時 resolve(state)；取消或出錯時 reject
//   obs.stop()：提前結束（最多再等 3 秒，讓還沒回來的請求回來）
//   obs.cancel()：取消，丟掉結果

export function startObserver({ durationS, targets, intervalMs, timeoutMs, onUpdate }) {
  const worker = new Worker(new URL('./observe-worker.js', import.meta.url));
  const state = {
    startedAt: null,
    samples: Object.fromEntries(targets.map((t) => [t.id, []])),
    elapsed: 0,
    settled: 0,
    finished: false,
  };
  const received = [];
  let resolveDone;
  let rejectDone;
  const done = new Promise((resolve, reject) => {
    resolveDone = resolve;
    rejectDone = reject;
  });
  done.catch(() => {}); // 取消時沒有人等也不要報錯

  const settle = () => {
    while (received[state.settled]) state.settled += 1;
  };

  worker.onmessage = (event) => {
    const msg = event.data;
    if (msg.type === 'started') {
      state.startedAt = msg.startedAt;
    } else if (msg.type === 'sample') {
      for (const t of targets) state.samples[t.id][msg.index] = msg.values[t.id] ?? null;
      received[msg.index] = true;
      state.elapsed = Math.max(state.elapsed, msg.index + 1);
      settle();
    } else if (msg.type === 'missing') {
      for (let i = msg.from; i <= msg.to; i++) {
        for (const t of targets) state.samples[t.id][i] = null;
        received[i] = true;
      }
      state.elapsed = Math.max(state.elapsed, msg.to + 1);
      settle();
    } else if (msg.type === 'done') {
      state.elapsed = msg.elapsed;
      state.settled = msg.elapsed;
      state.finished = true;
      worker.terminate();
      resolveDone(state);
    }
    onUpdate?.(state, msg);
  };
  worker.onerror = (event) => {
    event.preventDefault();
    worker.terminate();
    rejectDone(new Error(event.message || '觀察程式出錯'));
  };

  worker.postMessage({
    type: 'start',
    targets: targets.map(({ id, url }) => ({ id, url })),
    durationS,
    intervalMs,
    timeoutMs,
  });

  return {
    state,
    done,
    stop() {
      worker.postMessage({ type: 'stop' });
    },
    cancel() {
      worker.terminate();
      rejectDone(new DOMException('已取消觀察', 'AbortError'));
    },
  };
}
