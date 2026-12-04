// 多網站對照：量瀏覽器到各網站的延遲，以及連不連得上
//
// 做法（M0 驗證過，見 docs/m0-技術驗證.md）：
//   1. 先送 1 次「暖機」請求：包含 DNS 查詢、TCP 交握、TLS 交握，所以比較慢，另外記錄
//   2. 再連續送 warmCount 次，取中位數，作為這個網站的延遲
// 使用 no-cors 模式：看不到回應內容和狀態碼，但量得到時間，也知道網路層有沒有失敗。

import { SITE_TEST } from './config.js';

function median(values) {
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

const round1 = (v) => (v == null ? null : Math.round(v * 10) / 10);

// 送一次請求並計時。回傳 { ok, ms, reason }，reason 是 'timeout' 或 'error'。
async function timedFetch(url, timeoutMs) {
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, timeoutMs);
  const start = performance.now();
  try {
    // fetch 在收到回應標頭時就會完成，所以量到的是「送出請求到開始收到回應」的時間
    await fetch(url, {
      mode: 'no-cors',
      cache: 'no-store',          // 不用瀏覽器快取，每次都真的送出請求
      credentials: 'omit',        // 不帶 cookie，所有請求共用同一組連線
      referrerPolicy: 'no-referrer',
      signal: ctrl.signal,
    });
    return { ok: true, ms: performance.now() - start };
  } catch {
    return { ok: false, ms: performance.now() - start, reason: timedOut ? 'timeout' : 'error' };
  } finally {
    clearTimeout(timer);
    ctrl.abort(); // 只需要時間，取消後續的內容下載，省流量
  }
}

// 量一個網站
async function measureSite(target, timeoutMs) {
  const result = {
    id: target.id,
    name: target.name,
    url: target.url,
    kind: target.kind,
    status: 'ok',        // ok／timeout／error／maybe_blocked
    cold_ms: null,       // 第一次（含建立連線）
    warm_median_ms: null,
    warm_min_ms: null,
    warm_max_ms: null,
    samples_ms: [],
  };

  const cold = await timedFetch(target.url, timeoutMs);
  result.cold_ms = round1(cold.ms);
  if (!cold.ok) {
    result.status = cold.reason;
    return result;
  }

  const times = [];
  for (let i = 0; i < SITE_TEST.warmCount; i++) {
    const r = await timedFetch(target.url, timeoutMs);
    if (r.ok) times.push(r.ms);
  }
  if (times.length === 0) {
    result.status = 'timeout';
    return result;
  }
  result.warm_median_ms = round1(median(times));
  result.warm_min_ms = round1(Math.min(...times));
  result.warm_max_ms = round1(Math.max(...times));
  result.samples_ms = times.map(round1);
  return result;
}

// 把使用者輸入的網址整理成可以量測的 https 網址；不合法就回傳 null。
// 正式網站會放在 https 頁面上，瀏覽器會擋掉 http 請求（混合內容），所以一律改成 https。
export function normalizeCustomUrl(input) {
  let text = (input || '').trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'https://' + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!url.hostname.includes('.')) return null;   // 擋掉 localhost、打錯的單字
  if (isLocalAddress(url.hostname)) return null;   // 公開網站不應該去量使用者家裡的區網裝置
  url.protocol = 'https:';
  return url.toString();
}

// 判斷是不是區網或本機位址（IPv4 私有網段、本機、IPv6 本機與區網）
function isLocalAddress(hostname) {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h.endsWith('.local') || h.endsWith('.localhost')) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 10 || a === 127 || a === 0 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127); // 電信業者共用的 CGNAT 網段
  }
  if (!h.includes(':')) return false; // 不是 IPv6 位址，就是一般網域名稱
  return h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80');
}

// 依序量所有網站（一個一個量，避免互相搶頻寬影響延遲）
// targets：SITE_TARGETS 的陣列；customUrl：使用者自訂網址（可省略）
// onProgress({ done, total, current })：每量完一個就通知
export async function measureSites(targets, customUrl, onProgress) {
  const list = targets.map((t) => ({ ...t, timeoutMs: SITE_TEST.timeoutMs }));
  if (customUrl) {
    const host = new URL(customUrl).hostname;
    list.push({ id: 'custom', name: host, url: customUrl, kind: 'custom', timeoutMs: SITE_TEST.customTimeoutMs });
  }

  const results = [];
  for (let i = 0; i < list.length; i++) {
    onProgress?.({ done: i, total: list.length, current: list[i].name });
    results.push(await measureSite(list[i], list[i].timeoutMs));
  }
  onProgress?.({ done: list.length, total: list.length, current: null });

  // 可能被廣告阻擋外掛攔截的網站：如果其他一般網站大多正常，就標成「可能被擋」，
  // 避免誤判成「連不上」。
  const normal = results.filter((r, i) => !list[i].blockable && r.id !== 'custom');
  const normalOk = normal.filter((r) => r.status === 'ok').length;
  results.forEach((r, i) => {
    if (list[i].blockable && r.status === 'error' && normalOk >= Math.ceil(normal.length / 2)) {
      r.status = 'maybe_blocked';
    }
  });
  return results;
}
