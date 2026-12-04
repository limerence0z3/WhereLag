// 速度與延遲：包裝 Cloudflare 測速程式庫，讓它可以用 await 等待結果
//
// 量到的東西：
//   下載、上傳速度
//   閒置時的延遲與抖動
//   下載中、上傳中的延遲與抖動（用來判斷 bufferbloat：網路被塞滿時路由器排隊太久）

import SpeedTest from '../vendor/cloudflare-speedtest-1.17.0/speedtest.js';
import { SPEEDTEST_CONFIG } from './config.js';

const toMbps = (bps) => (bps == null || Number.isNaN(bps) ? null : Math.round((bps / 1e6) * 10) / 10);
const toMs = (v) => (v == null || Number.isNaN(v) ? null : Math.round(v * 10) / 10);
const sumBytes = (points) => (points || []).reduce((s, p) => s + (p.bytes || 0), 0);

// 把程式庫的摘要轉成我們自己的欄位名稱（單位：Mbps、毫秒）
export function summarize(summary = {}) {
  return {
    download_mbps: toMbps(summary.download),
    upload_mbps: toMbps(summary.upload),
    latency_idle_ms: toMs(summary.latency),
    jitter_idle_ms: toMs(summary.jitter),
    latency_loaded_down_ms: toMs(summary.downLoadedLatency),
    jitter_loaded_down_ms: toMs(summary.downLoadedJitter),
    latency_loaded_up_ms: toMs(summary.upLoadedLatency),
    jitter_loaded_up_ms: toMs(summary.upLoadedJitter),
  };
}

// 執行一次測速。
// onProgress({ fraction, phase, live })：fraction 是 0～1 的進度，phase 是 latency／download／upload，
//   live 是目前為止的摘要（數值會隨測速更新）
// signal：AbortController 的 signal，用來取消測速
export function runSpeedTest({ onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    // 每次都複製一份設定，避免程式庫修改到共用的設定物件
    const config = { ...SPEEDTEST_CONFIG, measurements: SPEEDTEST_CONFIG.measurements.map((m) => ({ ...m })) };
    const total = config.measurements.length;
    const test = new SpeedTest(config);
    const errors = [];
    const start = performance.now();
    let phase = 'latency';
    let fraction = 0;

    const report = () => {
      let live = {};
      try {
        live = summarize(test.results.getSummary());
      } catch {
        // 剛開始還沒有任何結果時，取摘要可能會失敗，忽略即可
      }
      onProgress?.({ fraction, phase, live });
    };

    // onPhaseChange 不在官方文件裡，但 1.17.0 有提供（我們已鎖定版本）。
    // 只用來顯示進度，沒有它也不影響測速結果。
    test.onPhaseChange = ({ measurementId, measurement }) => {
      fraction = Math.min(1, measurementId / total);
      phase = measurement?.type || phase;
      report();
    };
    test.onResultsChange = report;
    test.onError = (err, status) => errors.push({ message: String(err), status: status ?? null });

    test.onFinish = (results) => {
      const down = results.getDownloadBandwidthPoints();
      const up = results.getUploadBandwidthPoints();
      let scores = null;
      try {
        scores = results.getScores();
      } catch {
        scores = null;
      }
      resolve({
        ...summarize(results.getSummary()),
        scores,
        bytes_down: sumBytes(down),
        bytes_up: sumBytes(up),
        elapsed_s: Math.round((performance.now() - start) / 100) / 10,
        errors,
      });
    };

    signal?.addEventListener('abort', () => {
      test.pause();
      reject(new DOMException('使用者取消', 'AbortError'));
    });

    test.play();
  });
}
