// 和 WhereLag 後端溝通：叫醒後端、儲存檢測結果和持續觀察、和別人比、分享頁、統計頁
//
// 後端放在 Render 免費方案，閒置 15 分鐘會休眠，叫醒要約 1 分鐘。
// 所以一打開網頁就先送一個請求把它叫醒，等使用者選完、測完，後端通常已經醒了。

import { API_BASE, API_SAVE_TIMEOUT_MS } from './config.js';

// 儲存失敗的原因：no_backend（沒設定後端）、timeout、network、rate_limited、http_error
export class ApiError extends Error {
  constructor(code, detail = null, status = null) {
    super(detail || code);
    this.code = code;
    this.detail = detail;
    this.status = status;
  }
}

// 叫醒後端：不等結果，失敗也沒關係
export function wake() {
  if (!API_BASE) return;
  fetch(`${API_BASE}/api/health`, { cache: 'no-store' }).catch(() => {});
}

// 送出請求，回傳 JSON；失敗時丟出 ApiError
async function request(path, options = {}, timeoutMs = API_SAVE_TIMEOUT_MS) {
  if (!API_BASE) throw new ApiError('no_backend');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${API_BASE}${path}`, { ...options, signal: ctrl.signal });
    if (!res.ok) {
      let detail = null;
      try {
        const body = await res.json();
        if (typeof body.detail === 'string') detail = body.detail;
      } catch {
        // 回應不是 JSON，就不顯示細節
      }
      throw new ApiError(res.status === 429 ? 'rate_limited' : 'http_error', detail, res.status);
    }
    return await res.json();
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(err.name === 'AbortError' ? 'timeout' : 'network');
  } finally {
    clearTimeout(timer);
  }
}

// 儲存一次檢測結果，成功回傳 { share_id, created_at, isp, region }
export function saveMeasurement(measurement) {
  return request('/api/measurements', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(measurement),
  });
}

// 儲存一次持續觀察（格式見 observe.js 的 observationPayload），成功回傳 { share_id, created_at, isp, region }
export function saveObservation(payload) {
  return request('/api/observations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

// 和別人比：{ isp, radar, isp_now, site }（見 backend/app/main.py）
export function fetchComparison(shareId) {
  return request(`/api/measurements/${encodeURIComponent(shareId)}/compare`);
}

// 分享頁（M7）：整輪的檢測、重測、持續觀察 { schema_version, tests, observations }（見 backend/app/share.py）
export function fetchShared(shareId) {
  return request(`/api/share/${encodeURIComponent(shareId)}`);
}

// 公開統計頁的資料：{ generated_at, radar, site }
export function fetchStats() {
  return request('/api/stats');
}
