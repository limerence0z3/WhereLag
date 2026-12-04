// WhereLag 前端設定
// 症狀、連線方式、對照網站、測速參數都集中在這裡，之後要調整只改這個檔案。

export const APP_VERSION = '0.8.0';
export const SPEEDTEST_LIB_VERSION = '1.17.0';

// 後端 API 網址。在本機開發（localhost）時連本機的後端，其他時候（GitHub Pages）連 Render 上的正式後端（M8）。
// 後端連不上時，檢測照常進行，只是不會儲存結果、查不到電信業者。
// 在 Node.js 跑單元測試時沒有 location，要先判斷
const IS_LOCAL = typeof location !== 'undefined' && ['localhost', '127.0.0.1'].includes(location.hostname);
export const PRODUCTION_API = 'https://wherelag-api.onrender.com';
export const API_BASE = IS_LOCAL ? 'http://127.0.0.1:8000' : PRODUCTION_API;
export const API_SAVE_TIMEOUT_MS = 60000; // Render 免費方案休眠後喚醒約 1 分鐘

// 症狀（單選）。id 會存進資料庫，不要隨便改；label、hint 是畫面上的文字。
export const SYMPTOMS = [
  { id: 'slow_web', label: '網頁開很慢', hint: '點開網頁要等很久才出來' },
  { id: 'video_buffering', label: '影片一直緩衝', hint: '影片卡住轉圈圈，或畫質突然變差' },
  { id: 'game_lag', label: '遊戲 lag', hint: '延遲很高、角色瞬移、操作慢半拍' },
  { id: 'call_choppy', label: '視訊斷斷續續', hint: '視訊或語音通話畫面卡、聲音斷掉' },
  { id: 'site_down', label: '某個網站連不上', hint: '其他網站正常，就某一個打不開', needsUrl: true },
  { id: 'slow_download', label: '下載很慢', hint: '下載檔案、更新遊戲或 App 很久' },
  { id: 'unstable', label: '時好時壞', hint: '一下正常一下卡住，抓不到規律' },
];

// 連線方式（單選）。瀏覽器無法可靠偵測，所以請使用者自己選（見 docs/m0-技術驗證.md）。
export const CONNECTION_TYPES = [
  { id: 'wifi', label: 'Wi-Fi' },
  { id: 'wired', label: '網路線' },
  { id: 'mobile', label: '行動網路', hint: '4G／5G' },
];

// 網路方案的下載速度（選填，Mbps）。台灣常見的固網方案；行動網路沒有固定速度，所以不顯示。
export const PLAN_OPTIONS = [50, 100, 300, 500, 1000, 2000];

// 多網站對照清單。
// 量到的時間 = 網路來回時間 + 對方伺服器處理時間，所以盡量挑「CDN 直接回應的小檔案」。
// kind：
//   'cdn'    由 CDN 邊緣節點回應，接近純網路延遲
//   'origin' 由網站自己的伺服器回應，會包含一點伺服器處理時間
// blockable：可能被廣告阻擋外掛攔截（失敗時不一定代表連不上）
// Facebook、Instagram 要用 CDN 的網域（static.xx.fbcdn.net、static.cdninstagram.com）：
// www.facebook.com 這類主網域、或 CDN 上的 robots.txt 會轉到主機，延遲多 100 ms 以上，會把「其他網站的中位數」拉高。
// Facebook 的 rsrc.php 檔名會定期更換；換掉後 CDN 回 404，但回應還是來自邊緣節點，延遲照樣量得準
// （只是瀏覽器主控台會出現 404 訊息，看到時再換成新的檔名即可）。
// 2026-12-03：M0 的 Facebook、Instagram 網址和 PTT 的 favicon 已經變成 404，換成下面的網址（在瀏覽器實測 200）。
export const SITE_TARGETS = [
  { id: 'google', name: 'Google', url: 'https://www.google.com/generate_204', kind: 'cdn' },
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com/generate_204', kind: 'cdn' },
  { id: 'cloudflare', name: 'Cloudflare', url: 'https://www.cloudflare.com/cdn-cgi/trace', kind: 'cdn' },
  { id: 'facebook', name: 'Facebook', url: 'https://static.xx.fbcdn.net/rsrc.php/y1/r/ay1hV6OlegS.ico', kind: 'cdn', blockable: true },
  { id: 'instagram', name: 'Instagram', url: 'https://static.cdninstagram.com/favicon.ico', kind: 'cdn', blockable: true },
  { id: 'shopee', name: '蝦皮', url: 'https://shopee.tw/favicon.ico', kind: 'cdn' },
  { id: 'ptt', name: 'PTT', url: 'https://www.ptt.cc/robots.txt', kind: 'origin' },
];

// 多網站量測參數
export const SITE_TEST = {
  warmCount: 5,            // 暖機（建立連線）後再量幾次，取中位數
  timeoutMs: 5000,         // 固定清單的單次逾時
  customTimeoutMs: 10000,  // 使用者自訂網址的單次逾時（可能是比較慢的網站）
};

// 持續觀察（M6）：每秒同時量這兩個地方的延遲。兩邊同時變慢或沒回應，才算是你這端的網路有問題；
// 只有一邊有問題，就是那個服務自己的問題。都用很小的回應（Cloudflare 回 0 byte、Google 回 204 沒有內容），省流量。
export const OBSERVE_TARGETS = [
  { id: 'cloudflare', name: 'Cloudflare', url: 'https://speed.cloudflare.com/__down?bytes=0' }, // 和測速同一台伺服器
  { id: 'google', name: 'Google', url: 'https://www.google.com/generate_204' },
];

export const OBSERVE_CONFIG = {
  durations: [   // 可以選的觀察時間（秒）；預設 3 分鐘（2026-12-04 決定，原本規劃固定 10 分鐘太久）
    { id: '60', label: '1 分鐘', hint: '快速看看' },
    { id: '180', label: '3 分鐘', hint: '建議' },
    { id: '600', label: '10 分鐘', hint: '比較容易抓到' },
  ],
  defaultDuration: 180,
  intervalMs: 1000,  // 每秒量一次
  timeoutMs: 3000,   // 超過 3 秒沒回應，算「沒有回應」
};

// Cloudflare 測速程式庫的設定。
// measurements 是程式庫 1.17.0 的預設順序，但拿掉了「下載 250 MB」和「上傳 50 MB」兩組，
// 讓單一檔案最大為下載 100 MB、上傳 25 MB（2026-12-03 決定，見規格書決定紀錄）。
// 程式庫會依網速逐步加大檔案，單一請求超過 1 秒就不再加大，所以慢的網路用不到大檔案。
export const SPEEDTEST_CONFIG = {
  autoStart: false,
  abortRequestDuration: 15000, // 單一請求超過 15 秒就放棄，避免卡住
  abortTestDuration: 90000,    // 整個測速最多 90 秒，超過就用目前量到的結果
  measurements: [
    { type: 'latency', numPackets: 2 },
    { type: 'download', bytes: 1e5, count: 1, bypassMinDuration: true },
    { type: 'latency', numPackets: 20 },
    { type: 'download', bytes: 1e5, count: 9 },
    { type: 'latency', numPackets: 2 },
    { type: 'download', bytes: 1e6, count: 8 },
    { type: 'latency', numPackets: 2 },
    { type: 'upload', bytes: 1e5, count: 8 },
    { type: 'latency', numPackets: 2 },
    { type: 'upload', bytes: 1e6, count: 6 },
    { type: 'latency', numPackets: 2 },
    { type: 'download', bytes: 1e7, count: 6 },
    { type: 'latency', numPackets: 2 },
    { type: 'upload', bytes: 1e7, count: 4 },
    { type: 'latency', numPackets: 2 },
    { type: 'download', bytes: 25e6, count: 4 },
    { type: 'latency', numPackets: 2 },
    { type: 'upload', bytes: 25e6, count: 4 },
    { type: 'latency', numPackets: 2 },
    { type: 'download', bytes: 1e8, count: 3 },
    { type: 'latency', numPackets: 2 },
  ],
};
