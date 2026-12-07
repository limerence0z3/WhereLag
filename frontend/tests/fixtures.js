// 測試用的檢測紀錄。單元測試（diagnosis.test.js）和預覽頁（dev/diagnosis-preview.html）共用。

const site = (id, name, warm, cold, status = 'ok', kind = 'cdn') => ({
  id, name, url: `https://${id}.example/`, kind, status,
  cold_ms: cold, warm_median_ms: status === 'ok' ? warm : null,
  warm_min_ms: null, warm_max_ms: null, samples_ms: [],
});

// 一筆「什麼都正常」的紀錄（數字接近 M2 實測：租屋處 Wi-Fi、中華電信）
export function makeMeasurement(overrides = {}) {
  const base = {
    schema_version: 1,
    app_version: 'test',
    created_at: '2026-12-03T05:00:00.000Z',
    symptom: 'slow_web',
    connection_type: 'wifi',
    plan_mbps: null,
    custom_url: null,
    speed: {
      download_mbps: 81.8, upload_mbps: 37.4,
      latency_idle_ms: 4.0, jitter_idle_ms: 2.8,
      latency_loaded_down_ms: 22.5, jitter_loaded_down_ms: 12.6,
      latency_loaded_up_ms: 3.0, jitter_loaded_up_ms: 2.6,
    },
    sites: [
      site('google', 'Google', 10.2, 40),
      site('youtube', 'YouTube', 10.4, 42),
      site('cloudflare', 'Cloudflare', 16.1, 50),
      site('facebook', 'Facebook', 14.4, 60),
      site('instagram', 'Instagram', 12.7, 55),
      site('shopee', '蝦皮', 70.1, 150),
      site('ptt', 'PTT', 77.4, 160, 'ok', 'origin'),
    ],
    meta: { elapsed_s: 30, speedtest_errors: [] },
  };
  const m = { ...base, ...overrides, speed: { ...base.speed, ...(overrides.speed || {}) } };
  if (overrides.sites) m.sites = overrides.sites;
  return m;
}

export function withCustomSite(m, status, warm = 70) {
  return {
    ...m,
    custom_url: 'https://example.com/',
    sites: [...m.sites, site('custom', 'example.com', warm, 150, status, 'custom')],
  };
}

export function withSiteStatus(m, id, status) {
  return { ...m, sites: m.sites.map((s) => (s.id === id ? { ...s, status, warm_median_ms: null } : s)) };
}

// 預覽頁用：每個診斷結果各一個例子
export const SCENARIOS = [
  { title: '看起來正常（遊戲）', m: makeMeasurement({ symptom: 'game_lag' }) },
  { title: '大致正常（影片，速度普通）', m: makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 12 } }) },
  { title: '網路塞車（遊戲，網路線）', m: makeMeasurement({ symptom: 'game_lag', connection_type: 'wired', speed: { latency_loaded_down_ms: 240 } }) },
  { title: '網路正在被使用（閒置延遲就偏高）', m: makeMeasurement({ symptom: 'video_buffering', speed: { latency_idle_ms: 42, jitter_idle_ms: 16, latency_loaded_down_ms: 60, latency_loaded_up_ms: 75 } }) },
  { title: 'Wi-Fi 訊號弱（一傳資料延遲就暴增）', m: makeMeasurement({ speed: { latency_idle_ms: 14, jitter_idle_ms: 5, latency_loaded_down_ms: 45, latency_loaded_up_ms: 320 } }) },
  { title: 'Wi-Fi 訊號差（視訊）', m: makeMeasurement({ symptom: 'call_choppy', speed: { latency_idle_ms: 65, jitter_idle_ms: 42, latency_loaded_down_ms: 90 } }) },
  { title: '行動網路訊號差', m: makeMeasurement({ symptom: 'game_lag', connection_type: 'mobile', speed: { latency_idle_ms: 80, jitter_idle_ms: 35, latency_loaded_down_ms: 110 } }) },
  { title: '往部分網站的路徑慢（行動網路）', m: makeMeasurement({
    symptom: 'slow_web', connection_type: 'mobile',
    speed: { latency_idle_ms: 310, jitter_idle_ms: 8, latency_loaded_down_ms: 330, latency_loaded_up_ms: 340 },
    sites: [
      site('google', 'Google', 311, 900), site('youtube', 'YouTube', 305, 900), site('cloudflare', 'Cloudflare', 300, 900),
      site('facebook', 'Facebook', 38, 150), site('instagram', 'Instagram', 35, 140), site('shopee', '蝦皮', 60, 200),
      site('ptt', 'PTT', 75, 220, 'ok', 'origin'),
    ],
  }) },
  { title: '網路線延遲高', m: makeMeasurement({ symptom: 'game_lag', connection_type: 'wired', speed: { latency_idle_ms: 70, latency_loaded_down_ms: 90 } }) },
  { title: '網路線速度不到方案一半', m: makeMeasurement({ symptom: 'slow_download', connection_type: 'wired', plan_mbps: 300, speed: { download_mbps: 90 } }) },
  { title: 'Wi-Fi 速度不到方案一半', m: makeMeasurement({ symptom: 'slow_download', plan_mbps: 500, speed: { download_mbps: 120 } }) },
  { title: '整體偏慢（影片）', m: makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 2 } }) },
  { title: '網站連不上', m: withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error') },
  { title: '網站比較慢', m: withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok', 400) },
  { title: '網站現在連得上', m: withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok') },
  { title: '量測不完整', m: makeMeasurement({ speed: { download_mbps: null, upload_mbps: null } }) },
];

// ---------- 引導重測的例子（單元測試和 dev/diagnosis-preview.html 共用） ----------

const asWired = (m) => ({ ...m, connection_type: 'wired' });
const asMobile = (m) => ({ ...m, connection_type: 'mobile', plan_mbps: null });
const wifiBad = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 65, jitter_idle_ms: 42, latency_loaded_down_ms: 90 } });
const wifiGood = makeMeasurement({ symptom: 'game_lag', speed: { latency_idle_ms: 12, jitter_idle_ms: 5, latency_loaded_down_ms: 30 } });
const bloated = asWired(makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 240 } }));
const unbloated = asWired(makeMeasurement({ symptom: 'game_lag', speed: { latency_loaded_down_ms: 25 } }));
const slowVideo = makeMeasurement({ symptom: 'video_buffering', speed: { download_mbps: 2 } });
const siteDown = withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'error');

// { title, prev, curr, action }：prev 是上一次、curr 是照 action 做完後的重測
export const RETEST_SCENARIOS = [
  { title: '走到路由器旁邊就變好', prev: wifiBad, curr: wifiGood, action: 'near_router' },
  { title: '走到路由器旁邊還是一樣', prev: wifiBad, curr: wifiBad, action: 'near_router' },
  { title: '改接網路線就變好', prev: wifiBad, curr: asWired(wifiGood), action: 'wired' },
  { title: '改接網路線還是一樣', prev: wifiBad, curr: asWired(wifiBad), action: 'wired' },
  { title: '暫停其他下載就不塞車', prev: bloated, curr: unbloated, action: 'pause_downloads' },
  { title: '暫停其他下載還是塞車', prev: bloated, curr: bloated, action: 'pause_downloads' },
  { title: '重開數據機就好了', prev: asWired(wifiBad), curr: asWired(wifiGood), action: 'restart_router' },
  { title: '重開數據機沒用', prev: asWired(wifiBad), curr: asWired(wifiBad), action: 'restart_router' },
  { title: '改用行動網路就變好', prev: slowVideo, curr: asMobile(makeMeasurement({ symptom: 'video_buffering' })), action: 'mobile_data' },
  { title: '改用行動網路還是一樣', prev: slowVideo, curr: asMobile(slowVideo), action: 'mobile_data' },
  { title: '移到訊號好的地方就變好', prev: asMobile(wifiBad), curr: asMobile(wifiGood), action: 'better_signal' },
  { title: '移到訊號好的地方還是一樣', prev: asMobile(wifiBad), curr: asMobile(wifiBad), action: 'better_signal' },
  { title: '行動網路改連 Wi-Fi 就變好', prev: asMobile(wifiBad), curr: wifiGood, action: 'switch_wifi' },
  { title: '網站：換網路就連得上', prev: siteDown, curr: asMobile(withCustomSite(makeMeasurement({ symptom: 'site_down' }), 'ok')), action: 'mobile_data' },
  { title: '網站：換網路還是連不上', prev: siteDown, curr: asMobile(siteDown), action: 'mobile_data' },
  { title: '重測沒有完成', prev: wifiBad, curr: makeMeasurement({ speed: { download_mbps: null } }), action: 'near_router' },
];

// ---------- 持續觀察（M6）的例子（單元測試和 dev/observe-preview.html 共用） ----------

// 每秒的資料：平常 base 毫秒左右（加一點起伏），可以指定飆高、斷線、沒量到、只有某個網站沒回應
//   spikes：[[開始秒, 秒數, 毫秒]]（兩個網站同時變慢）
//   drops：[[開始秒, 秒數]]（兩個網站都沒回應）
//   missing：[[開始秒, 秒數]]（網頁被暫停）
//   siteFails：[[網站 id, 開始秒, 秒數]]（只有這個網站沒回應）
//   siteSlow：[[網站 id, 開始秒, 秒數, 毫秒]]（只有這個網站變慢）
export function makeSamples(seconds, { base = 12, spikes = [], drops = [], missing = [], siteFails = [], siteSlow = [] } = {}) {
  const s = {
    cloudflare: Array.from({ length: seconds }, (_, t) => Math.round((base + (t % 5) * 0.4) * 10) / 10),
    google: Array.from({ length: seconds }, (_, t) => Math.round((base + 3 + (t % 3) * 0.5) * 10) / 10),
  };
  const fill = (ids, start, len, value) => {
    for (let t = start; t < Math.min(seconds, start + len); t++) for (const id of ids) s[id][t] = value;
  };
  const both = ['cloudflare', 'google'];
  for (const [start, len, ms] of spikes) {
    fill(['cloudflare'], start, len, ms);
    fill(['google'], start, len, ms + 5);
  }
  for (const [start, len] of drops) fill(both, start, len, -1);
  for (const [start, len] of missing) fill(both, start, len, null);
  for (const [id, start, len] of siteFails) fill([id], start, len, -1);
  for (const [id, start, len, ms] of siteSlow) fill([id], start, len, ms);
  return s;
}

// 預覽頁用：每種觀察結論各一個例子（3 分鐘）
export const OBSERVE_SCENARIOS = [
  { title: '很穩', samples: makeSamples(180), connection: 'wifi' },
  { title: '大致穩定，飆高一次', samples: makeSamples(180, { spikes: [[72, 3, 180]] }), connection: 'wifi' },
  { title: '延遲不穩（Wi-Fi）', samples: makeSamples(180, { spikes: [[20, 2, 150], [61, 4, 260], [118, 3, 210], [150, 1, 120]] }), marks: [64, 121], connection: 'wifi' },
  { title: '延遲不穩，網路塞車', samples: makeSamples(180, { spikes: [[30, 12, 240], [100, 15, 320]] }), connection: 'wired', bloatPoor: true },
  { title: '會斷線（行動網路）', samples: makeSamples(180, { drops: [[44, 6]], spikes: [[130, 2, 200]] }), marks: [48], connection: 'mobile' },
  { title: '網路正常，卡頓在 App 端', samples: makeSamples(180), marks: [40, 95, 150], connection: 'wifi' },
  { title: '只有 Google 有問題', samples: makeSamples(180, { siteFails: [['google', 60, 25]] }), connection: 'wifi' },
  { title: '中間被暫停 40 秒', samples: makeSamples(180, { missing: [[80, 40]] }), connection: 'wifi' },
  { title: '大部分時間沒量到', samples: makeSamples(180, { missing: [[30, 120]] }), connection: 'mobile' },
  { title: '延遲一直偏高（很穩）', samples: makeSamples(180, { base: 140 }), connection: 'mobile' },
  { title: '觀察太短', samples: makeSamples(40), connection: 'wifi' },
];
