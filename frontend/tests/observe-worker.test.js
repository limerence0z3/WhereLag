// 持續觀察的 Worker（observe-worker.js）：用假的 fetch 和可以往前跳的時鐘，在 Node.js 裡測試排程、暫停偵測、提前結束。
// 每秒的間隔縮短成 10 ms，整個檔案幾秒內跑完。
import assert from 'node:assert/strict';
import { test } from 'node:test';

const realNow = Date.now.bind(Date);
let offset = 0;                 // 假裝時間往前跳（模擬網頁或裝置被暫停）
Date.now = () => realNow() + offset;

let messages = [];
let fetchPlan = () => ({ delay: 1 }); // 每個請求怎麼回應：{ delay, fail, jump }
let calls = 0;
globalThis.self = globalThis;
globalThis.postMessage = (m) => messages.push(m);
globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
  const plan = fetchPlan(url, calls++);
  if (plan.jump) offset += plan.jump; // 請求送出後裝置睡著了
  const timer = setTimeout(() => (plan.fail ? reject(new TypeError('network')) : resolve({})), plan.delay);
  opts.signal.addEventListener('abort', () => {
    clearTimeout(timer);
    reject(new DOMException('aborted', 'AbortError'));
  });
});

await import('../js/observe-worker.js');

const TARGETS = [{ id: 'cloudflare', url: 'cf' }, { id: 'google', url: 'gg' }];

function run(durationS, { stopAfterMs = null, onTick = null, intervalMs = 10 } = {}) {
  messages = [];
  calls = 0;
  return new Promise((resolve) => {
    const started = realNow();
    const check = setInterval(() => {
      onTick?.(realNow() - started);
      if (messages.some((m) => m.type === 'done')) {
        clearInterval(check);
        resolve(messages);
      }
    }, 2);
    self.onmessage({ data: { type: 'start', targets: TARGETS, durationS, intervalMs, timeoutMs: 40 } });
    if (stopAfterMs != null) setTimeout(() => self.onmessage({ data: { type: 'stop' } }), stopAfterMs);
  });
}

// 每一秒剛好被一個 sample 或 missing 涵蓋，沒有漏掉也沒有重複
function coverage(msgs) {
  const done = msgs.find((m) => m.type === 'done');
  const seen = new Array(done.elapsed).fill(0);
  for (const m of msgs) {
    if (m.type === 'sample') seen[m.index] += 1;
    if (m.type === 'missing') for (let i = m.from; i <= m.to; i++) seen[i] += 1;
  }
  return { elapsed: done.elapsed, ok: seen.every((n) => n === 1), seen };
}

test('正常跑完：每一秒都有結果，最後送出 done', async () => {
  offset = 0;
  fetchPlan = () => ({ delay: 1 });
  const msgs = await run(30);
  assert.equal(msgs[0].type, 'started');
  const c = coverage(msgs);
  assert.equal(c.elapsed, 30);
  assert.ok(c.ok, JSON.stringify(c.seen));
  assert.equal(msgs.filter((m) => m.type === 'missing').length, 0);
  const sample = msgs.find((m) => m.type === 'sample');
  assert.deepEqual(Object.keys(sample.values), ['cloudflare', 'google']);
  assert.ok(sample.values.cloudflare >= 0);
  // 暖身 2 個＋每秒每個網站 2 個請求
  assert.equal(calls, 2 + 30 * 2 * 2);
});

test('計時器晚了很久（被暫停）：跳過的秒數標成沒量到', async () => {
  offset = 0;
  fetchPlan = () => ({ delay: 1 });
  let jumped = false;
  const msgs = await run(60, {
    onTick: (ms) => {
      if (!jumped && ms > 150) { // 大約第 15 秒時，時間往前跳 20 秒
        jumped = true;
        offset += 200;
      }
    },
  });
  const c = coverage(msgs);
  assert.equal(c.elapsed, 60);
  assert.ok(c.ok, JSON.stringify(c.seen));
  const missing = msgs.filter((m) => m.type === 'missing');
  assert.equal(missing.length, 1);
  assert.ok(missing[0].to - missing[0].from + 1 >= 15, JSON.stringify(missing[0]));
});

test('請求送出後裝置睡著了：那一秒是 null（沒量到），不是沒回應', async () => {
  offset = 0;
  // 第 10 秒的第一個請求送出後，時間往前跳 3 秒（超過逾時＋2 秒）
  fetchPlan = (url, i) => ({ delay: 1, jump: i === 2 + 10 * 4 ? 3000 : 0 });
  const msgs = await run(400);
  const nulls = msgs.filter((m) => m.type === 'sample' && Object.values(m.values).includes(null));
  assert.equal(nulls.length, 1);
  assert.ok(coverage(msgs).ok);
  assert.ok(msgs.some((m) => m.type === 'missing'));
});

test('連送兩個請求取比較快的；第一個就失敗時是 -1', async () => {
  offset = 0;
  // Google 一直失敗；Cloudflare 每一對裡第一個慢（20 ms）、第二個快（暖身那一個也算，所以從第 2 個開始配對）。
  // 每秒間隔 50 ms，一對請求在下一秒開始前就做完，不會和下一秒的請求交錯
  let cf = 0;
  fetchPlan = (url) => (url === 'gg' ? { delay: 1, fail: true } : { delay: cf++ % 2 ? 20 : 2 });
  const msgs = await run(8, { intervalMs: 50 });
  const samples = msgs.filter((m) => m.type === 'sample');
  assert.equal(samples.length, 8);
  assert.ok(samples.every((m) => m.values.google === -1));
  assert.ok(samples.every((m) => m.values.cloudflare >= 0 && m.values.cloudflare < 15), JSON.stringify(samples.map((m) => m.values)));
});

test('提前結束：等還沒回來的請求，elapsed 是已經開始量的秒數', async () => {
  offset = 0;
  fetchPlan = () => ({ delay: 1 });
  const msgs = await run(600, { stopAfterMs: 120 });
  const c = coverage(msgs);
  assert.ok(c.elapsed > 3 && c.elapsed < 600, `elapsed ${c.elapsed}`);
  assert.ok(c.ok, JSON.stringify(c.seen));
});

test('還在暖身就按結束：elapsed 是 0', async () => {
  offset = 0;
  fetchPlan = () => ({ delay: 30 });
  const msgs = await run(60, { stopAfterMs: 5 });
  assert.deepEqual(msgs.map((m) => m.type), ['done']);
  assert.equal(msgs[0].elapsed, 0);
});
