// WhereLag 診斷規則：從量測數字判斷「總分、卡在哪一段、原因、建議、把握程度」
//
// - 只用規則判斷，不用 AI：同樣的數字一定得到同樣的結果，每條規則都有單元測試（tests/diagnosis.test.js）
// - 在瀏覽器裡計算：測完馬上有結果，後端沒回應也能診斷
// - 這個檔案不能使用瀏覽器專用的東西（document、location），才能在 Node.js 跑測試
// - 門檻和出處整理在 docs/診斷規則.md；改門檻時兩邊要一起改，並把 RULES_VERSION 加 1

// 2（M11）：用 Wi-Fi 且閒置延遲正常時，忙碌延遲暴增改判 Wi-Fi；閒置就偏高時判網路正在被使用；
//            有網站比測速伺服器快很多時，判往部分網站的路徑慢
export const RULES_VERSION = '2';

// 所有可能的診斷代碼（會存進資料庫；後端也會檢查是不是這幾個）
export const DIAGNOSIS_CODES = [
  'incomplete',        // 量測不完整
  'site_unreachable',  // 只有某個網站連不上
  'site_slow',         // 某個網站比其他網站慢很多
  'bufferbloat',       // 網路塞車：下載或上傳時延遲暴增
  'wifi_unstable',     // Wi-Fi 訊號弱或干擾
  'mobile_signal',     // 行動網路訊號或基地台太擠
  'line_quality',      // 用網路線延遲仍高：數據機或電信業者
  'route_slow',        // 往部分網站的路徑慢：有些網站比測速伺服器快很多（電信業者）
  'below_plan_wired',  // 用網路線速度不到方案一半
  'below_plan_wifi',   // 用 Wi-Fi 速度不到方案一半
  'overall_slow',      // 整體偏慢，分不出在哪一段
  'site_ok_now',       // 使用者說連不上的網站，現在連得上
  'mostly_fine',       // 大致正常，有些指標普通
  'looks_fine',        // 看起來正常
];

// 診斷的簡短名稱（統計頁「最常見的問題」用）
export const DIAGNOSIS_LABELS = {
  incomplete: '量測不完整',
  site_unreachable: '某個網站連不上',
  site_slow: '某個網站特別慢',
  bufferbloat: '網路塞車',
  wifi_unstable: 'Wi-Fi 訊號不穩',
  mobile_signal: '行動網路訊號不好',
  line_quality: '數據機或電信業者（延遲高）',
  route_slow: '往部分網站的路徑慢（電信業者）',
  below_plan_wired: '速度不到方案一半（網路線）',
  below_plan_wifi: '速度不到方案一半（Wi-Fi）',
  overall_slow: '整體偏慢，分不出在哪一段',
  site_ok_now: '說連不上的網站現在連得上',
  mostly_fine: '大致正常',
  looks_fine: '正常',
};

// ---------- 指標與門檻（見 docs/診斷規則.md） ----------
//
// grades：等級門檻（都含等號）。數值越小越好的指標，依序是「好」「普通」「差」的上限（≤），
//         超過最後一個就是「很差」；數值越大越好的指標（higherIsBetter），依序是「好」「普通」的下限（≥），
//         低於就是「差」。
// anchors：計分用的 [數值, 分數] 點，兩點之間按比例給分，分數不會因為差一點點就突然跳一級。
export const METRICS = {
  download: {
    label: '下載速度', unit: 'Mbps', higherIsBetter: true,
    grades: [25, 5], anchors: [[0, 0], [5, 60], [25, 100]],
  },
  upload: {
    label: '上傳速度', unit: 'Mbps', higherIsBetter: true,
    grades: [4, 1.2], anchors: [[0, 0], [1.2, 60], [4, 100]],
  },
  latency: {
    label: '延遲', unit: 'ms',
    grades: [20, 50, 100], anchors: [[20, 100], [50, 60], [100, 40], [500, 0]],
  },
  jitter: {
    label: '延遲抖動', unit: 'ms',
    grades: [10, 30], anchors: [[10, 100], [30, 60], [100, 0]],
  },
  bloat: {
    label: '網路塞車（忙碌時多出的延遲）', unit: 'ms',
    grades: [30, 60, 200], anchors: [[30, 100], [60, 60], [200, 20], [400, 0]],
  },
  firstConnect: {
    label: '網站第一次連線', unit: 'ms',
    grades: [300, 1000], anchors: [[300, 100], [1000, 60], [3000, 0]],
  },
  planRatio: {
    label: '達到方案速度', unit: '%', higherIsBetter: true,
    grades: [0.8, 0.5], anchors: [[0, 0], [0.5, 60], [0.8, 100]],
  },
};

// 各症狀要看的指標與權重（加起來是 1）
export const SYMPTOM_WEIGHTS = {
  slow_web: { firstConnect: 0.4, latency: 0.3, download: 0.3 },
  video_buffering: { download: 0.6, bloat: 0.2, jitter: 0.2 },
  game_lag: { latency: 0.4, jitter: 0.3, bloat: 0.3 },
  call_choppy: { upload: 0.3, jitter: 0.3, latency: 0.2, bloat: 0.2 },
  site_down: { firstConnect: 0.4, latency: 0.3, download: 0.3 },
  slow_download: { download: 0.7, bloat: 0.3 }, // 有填方案時，download 改看 planRatio
  unstable: { jitter: 0.4, bloat: 0.4, latency: 0.2 },
};

export const GRADE_LABELS = { good: '好', fair: '普通', poor: '差', bad: '很差' };
export const SCORE_LABELS = { good: '良好', fair: '普通', poor: '偏差', bad: '很差' };
export const CONFIDENCE_LABELS = { high: '高', medium: '中', low: '低' };

// ---------- 小工具 ----------

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const positiveOrNull = (v) => (isNum(v) && v > 0 ? v : null);

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function formatValue(name, value) {
  if (value == null) return '—';
  const unit = METRICS[name]?.unit;
  if (unit === '%') return `${Math.round(value * 100)}%`;
  if (unit === 'Mbps') return `${value.toFixed(1)} Mbps`;
  return value < 10 ? `${value.toFixed(1)} ms` : `${Math.round(value)} ms`;
}

// 依門檻給等級：good／fair／poor／bad
export function gradeOf(name, value) {
  if (value == null) return null;
  const { grades, higherIsBetter } = METRICS[name];
  if (higherIsBetter) {
    if (value >= grades[0]) return 'good';
    if (value >= grades[1]) return 'fair';
    return 'poor';
  }
  const levels = ['good', 'fair', 'poor'];
  for (let i = 0; i < grades.length; i++) {
    if (value <= grades[i]) return levels[i];
  }
  return grades.length === 3 ? 'bad' : 'poor';
}

// 依 anchors 計分（0～100），兩點之間線性內插
export function scoreOf(name, value) {
  if (value == null) return null;
  const points = METRICS[name].anchors;
  if (value <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (value <= x1) return y0 + ((value - x0) / (x1 - x0)) * (y1 - y0);
  }
  return points[points.length - 1][1];
}

export function scoreGrade(score) {
  if (score == null) return null;
  if (score >= 80) return 'good';
  if (score >= 60) return 'fair';
  if (score >= 40) return 'poor';
  return 'bad';
}

// ---------- 從量測結果算出指標 ----------

// m：前端整理好的一筆檢測紀錄（見 main.js）
export function extractMetrics(m) {
  const s = m.speed || {};
  const latency = positiveOrNull(s.latency_idle_ms);
  // 測速中途失敗時，程式庫可能把沒量到的延遲回報成 0，所以 0 當成「沒量到」
  const loaded = [positiveOrNull(s.latency_loaded_down_ms), positiveOrNull(s.latency_loaded_up_ms)].filter((v) => v != null);
  const plan = positiveOrNull(m.plan_mbps);
  const download = positiveOrNull(s.download_mbps);

  const sites = Array.isArray(m.sites) ? m.sites : [];
  // 被廣告阻擋外掛擋掉的網站量不到，不列入判斷
  const standard = sites.filter((x) => x.kind !== 'custom' && x.status !== 'maybe_blocked');
  const okSites = standard.filter((x) => x.status === 'ok');

  return {
    download,
    upload: positiveOrNull(s.upload_mbps),
    latency,
    jitter: latency != null && isNum(s.jitter_idle_ms) && s.jitter_idle_ms >= 0 ? s.jitter_idle_ms : null,
    bloat: latency != null && loaded.length ? Math.max(0, Math.max(...loaded) - latency) : null,
    loadedLatency: loaded.length ? Math.max(...loaded) : null,
    firstConnect: median(okSites.map((x) => x.cold_ms).filter(isNum)),
    planRatio: plan && download != null ? download / plan : null,
    plan,
    sites: {
      total: standard.length,
      ok: okSites.length,
      failed: standard.filter((x) => x.status === 'timeout' || x.status === 'error'),
      warmMedian: median(okSites.map((x) => x.warm_median_ms).filter(isNum)),
      // 各網站重用連線後的延遲（找「比測速伺服器快很多的網站」用）
      okList: okSites.filter((x) => isNum(x.warm_median_ms)).map((x) => ({ name: x.name, ms: x.warm_median_ms })),
      custom: sites.find((x) => x.kind === 'custom') || null,
    },
  };
}

// ---------- 總分 ----------

function weightsFor(symptom, metrics) {
  const weights = { ...(SYMPTOM_WEIGHTS[symptom] || SYMPTOM_WEIGHTS.slow_web) };
  if (symptom === 'slow_download' && metrics.planRatio != null) {
    weights.planRatio = weights.download;
    delete weights.download;
  }
  return weights;
}

// 最差的指標決定總分上限：有「差」最多 79 分（不會是良好），有「很差」最多 59 分（偏差以下）。
// 網路體驗由最弱的一環決定，例如延遲很高時，下載再快玩遊戲還是會卡。
const SCORE_CAP = { poor: 79, bad: 59 };

// 回傳 { score, items }；items 是這個症狀相關的指標（含數值、等級、分數）。
// 缺少的指標不計，其餘權重重新分配；缺超過一半權重時，總分是 null。
export function computeScore(symptom, metrics) {
  const weights = weightsFor(symptom, metrics);
  let sum = 0;
  let used = 0;
  const items = Object.entries(weights).map(([name, weight]) => {
    const value = metrics[name];
    const score = scoreOf(name, value);
    if (score != null) {
      sum += score * weight;
      used += weight;
    }
    return { name, label: METRICS[name].label, value, display: formatValue(name, value), grade: gradeOf(name, value), score, weight };
  });
  if (used < 0.5) return { score: null, items };
  let score = Math.round(sum / used);
  for (const item of items) {
    if (SCORE_CAP[item.grade] != null) score = Math.min(score, SCORE_CAP[item.grade]);
  }
  return { score, items };
}

// ---------- 卡在哪一段（由上往下，符合就停） ----------

// 路徑的四段；不同連線方式顯示不同名稱
export const PATH_LABELS = {
  wifi: { device: '你的裝置／Wi-Fi', home: '家裡網路（路由器）', isp: '電信業者', site: '網站' },
  wired: { device: '你的裝置／網路線', home: '家裡網路（路由器）', isp: '電信業者', site: '網站' },
  mobile: { device: '你的手機', home: '基地台訊號', isp: '電信業者', site: '網站' },
};

// 各診斷代碼要標示的路段：bad＝問題在這段，maybe＝可能在這段
const PATH_STATES = {
  incomplete: { device: 'unknown', home: 'unknown', isp: 'unknown', site: 'unknown' },
  site_unreachable: { site: 'bad' },
  site_slow: { site: 'bad' },
  bufferbloat: { home: 'bad' },
  wifi_unstable: { device: 'bad' },
  mobile_signal: { home: 'bad' },
  line_quality: { home: 'maybe', isp: 'bad' },
  route_slow: { isp: 'bad' },
  below_plan_wired: { home: 'maybe', isp: 'bad' },
  below_plan_wifi: { device: 'bad' },
  overall_slow: { device: 'maybe', home: 'maybe', isp: 'maybe' },
  site_ok_now: {},
  mostly_fine: {},
  looks_fine: {},
};

// 閒置延遲的「正常」上限（ms）：台灣固網到最近的 Cloudflare 機房通常在 20 ms 內
// （M9 實驗：有線 11 ms、Wi-Fi 13～19 ms；有其他裝置在大量下載時 33～58 ms）
const IDLE_NORMAL_MS = 30;

// 比測速伺服器快很多的網站：延遲不到測速伺服器的 1/3，而且少 100 ms 以上。
// 這些網站和測速伺服器共用你到電信業者的那一段，所以這段沒問題，慢的是往其他網路的路徑。
function fastSites(metrics) {
  return metrics.sites.okList.filter((x) => x.ms <= metrics.latency / 3 && metrics.latency - x.ms >= 100);
}

function decide(symptom, connection, metrics, score, items) {
  const { sites } = metrics;
  const custom = sites.custom;

  // 1. 量測不完整
  if (metrics.download == null || metrics.latency == null || score == null) {
    return { code: 'incomplete', confidence: 'low' };
  }

  // 2. 只有使用者輸入的網站有問題，其他網站都正常
  const othersFine = sites.total >= 3 && sites.failed.length === 0;
  if (symptom === 'site_down' && custom && othersFine) {
    if (custom.status === 'error' || custom.status === 'timeout') {
      return { code: 'site_unreachable', confidence: 'high' };
    }
    if (custom.status === 'ok' && isNum(custom.warm_median_ms) && sites.warmMedian != null &&
        custom.warm_median_ms > sites.warmMedian * 3 && custom.warm_median_ms - sites.warmMedian > 150) {
      return { code: 'site_slow', confidence: 'medium' };
    }
  }

  // 3. 下載或上傳時延遲暴增（等級是「差」或「很差」）
  if (metrics.bloat != null && metrics.bloat > 60) {
    // 用 Wi-Fi、而且閒置時延遲正常：沒有別人在用網路，自己一傳資料延遲就暴增，
    // 比較像 Wi-Fi 訊號弱（降速、重送，封包在自己的裝置排隊）。M9 實驗的「Wi-Fi 訊號差」10 次都是這樣
    if (connection === 'wifi' && metrics.latency <= IDLE_NORMAL_MS) {
      return { code: 'wifi_unstable', confidence: 'medium', variant: 'wifi_queue' };
    }
    return { code: 'bufferbloat', confidence: metrics.bloat > 200 ? 'high' : 'medium' };
  }

  // 3b. 還沒測速，閒置延遲和抖動就已經偏高（都是「普通」）：檢測前網路就在忙，可能有其他裝置在大量傳資料。
  //     延遲 > 50 或抖動 > 30（差）留給第 4 條：那比較像 Wi-Fi 干擾或線路的問題
  const idleBusy = connection !== 'mobile' && metrics.latency > IDLE_NORMAL_MS && metrics.latency <= 50 &&
    metrics.jitter != null && metrics.jitter > 10 && metrics.jitter <= 30;
  if (idleBusy) {
    return { code: 'bufferbloat', confidence: 'low', variant: 'idle_busy' };
  }

  // 4. 沒有塞車，但延遲或抖動偏高
  const latencyBad = metrics.latency > 50;
  const jitterBad = metrics.jitter != null && metrics.jitter > 30;
  if (latencyBad || jitterBad) {
    // 有至少 2 個網站比測速伺服器快很多：不是訊號或家裡網路的問題，是往部分網站的路徑慢
    if (latencyBad && fastSites(metrics).length >= 2) return { code: 'route_slow', confidence: 'medium' };
    if (connection === 'wifi') return { code: 'wifi_unstable', confidence: 'medium' };
    if (connection === 'mobile') return { code: 'mobile_signal', confidence: 'medium' };
    return { code: 'line_quality', confidence: 'medium' };
  }

  // 5. 速度不到方案的一半（行動網路沒有方案速度）
  if (metrics.planRatio != null && metrics.planRatio < 0.5 && connection !== 'mobile') {
    return { code: connection === 'wired' ? 'below_plan_wired' : 'below_plan_wifi', confidence: 'medium' };
  }

  // 6. 整體偏慢，或很多網站連不上
  const manySitesFailing = sites.total > 0 && sites.failed.length > sites.total / 2;
  if (score < 60 || manySitesFailing) {
    return { code: 'overall_slow', confidence: 'low' };
  }

  // 7. 看起來正常
  if (symptom === 'site_down' && custom?.status === 'ok') {
    return { code: 'site_ok_now', confidence: 'medium' };
  }
  const allGood = items.every((item) => item.grade == null || item.grade === 'good');
  return allGood ? { code: 'looks_fine', confidence: 'high' } : { code: 'mostly_fine', confidence: 'medium' };
}

// ---------- 白話說明 ----------

const fmt = formatValue;

// 依症狀補充一句「這個數字對你的情況夠不夠」
function symptomNote(symptom, metrics) {
  const d = metrics.download;
  const u = metrics.upload;
  if (symptom === 'video_buffering' && d != null) {
    if (d >= 20) return `下載 ${fmt('download', d)}，看 4K 影片也夠（YouTube 建議 4K 要 20 Mbps）。`;
    if (d >= 5) return `下載 ${fmt('download', d)}，看 1080p 沒問題，4K 可能不夠（YouTube 建議 4K 要 20 Mbps）。`;
    if (d >= 2.5) return `下載 ${fmt('download', d)}，720p 勉強可以，1080p 可能會緩衝（YouTube 建議 1080p 要 5 Mbps）。`;
    return `下載只有 ${fmt('download', d)}，連 720p 都可能緩衝（YouTube 建議 720p 要 2.5 Mbps）。`;
  }
  if (symptom === 'call_choppy' && u != null) {
    if (u >= 3.8) return `上傳 ${fmt('upload', u)}，1080p 視訊也夠（Zoom 建議一對一 1080p 要 3.8 Mbps）。`;
    if (u >= 1.2) return `上傳 ${fmt('upload', u)}，720p 視訊夠用，1080p 可能不夠（Zoom 建議 3.8 Mbps）。`;
    return `上傳只有 ${fmt('upload', u)}，對方看到的畫面可能會卡（Zoom 建議 720p 要 1.2 Mbps）。`;
  }
  if (symptom === 'game_lag' && metrics.latency != null) {
    return '這裡的延遲是到最近的 Cloudflare 機房的時間，到遊戲伺服器（例如在日本、香港）還會再多一些。';
  }
  if (symptom === 'slow_download' && metrics.plan != null && metrics.planRatio != null) {
    return `你的方案是 ${metrics.plan} Mbps，實測 ${fmt('download', d)}，大約是方案的 ${fmt('planRatio', metrics.planRatio)}。`;
  }
  return null;
}

function explain(code, confidence, symptom, connection, metrics, items, variant) {
  const { sites } = metrics;
  const host = sites.custom?.name || '這個網站';
  const pct = fmt('planRatio', metrics.planRatio);
  // 往部分網站的路徑慢：列出最快的 3 個網站
  const fast = code === 'route_slow' ? [...fastSites(metrics)].sort((a, b) => a.ms - b.ms).slice(0, 3) : [];
  const fastRange = fast.length
    ? (fast.length > 1 ? `${fmt('latency', fast[0].ms).replace(' ms', '')}～${fmt('latency', fast[fast.length - 1].ms)}` : fmt('latency', fast[0].ms))
    : '';
  const poorList = ['download', 'upload', 'latency', 'jitter', 'firstConnect']
    .filter((n) => ['poor', 'bad'].includes(gradeOf(n, metrics[n])))
    .map((n) => `${METRICS[n].label} ${fmt(n, metrics[n])}`);
  // 「大致正常」時直接寫出哪幾項只有普通或偏差（先寫重點，不用再去翻表格）
  const weak = { fair: [], poor: [], bad: [] };
  for (const item of items) weak[item.grade]?.push(`${item.label} ${item.display}`);
  const weakText = [
    weak.fair.length && `${weak.fair.join('、')} 只有「普通」`,
    weak.poor.length && `${weak.poor.join('、')} 偏差`,
    weak.bad.length && `${weak.bad.join('、')} 很差`,
  ].filter(Boolean).join('，');

  const texts = {
    incomplete: {
      headline: '這次量測不完整，還沒辦法判斷',
      reason: '測速沒有完成，缺少速度或延遲的數字（可能是網路中斷、分頁被切到背景，或被外掛擋掉）。',
      suggestions: ['重新整理頁面，再測一次', '測的時候先不要切換分頁或讓手機休眠'],
    },
    site_unreachable: {
      headline: `問題在 ${host} 這個網站，不是你的網路`,
      reason: `其他 ${sites.ok} 個網站都正常，只有 ${host} ${sites.custom?.status === 'timeout' ? '一直沒有回應' : '連不上'}。` +
        '可能是網站本身故障、擋掉了台灣的連線，或網址打錯。',
      suggestions: ['確認網址有沒有打錯', '過一段時間再試', '不需要重開路由器，你的網路是正常的'],
    },
    site_slow: {
      headline: `${host} 比其他網站慢很多`,
      reason: `${host} 的延遲是 ${fmt('latency', sites.custom?.warm_median_ms)}，其他網站大約 ${fmt('latency', sites.warmMedian)}。` +
        '你的網路本身正常，可能是網站的伺服器在國外或比較忙。',
      suggestions: ['過一段時間再試', '你的網路是正常的，不需要調整'],
    },
    bufferbloat: {
      headline: '網路被塞滿了：有東西在大量傳資料時，延遲會暴增',
      reason: `平常延遲 ${fmt('latency', metrics.latency)}，下載或上傳時變成 ${fmt('latency', metrics.loadedLatency)}，` +
        `多了 ${fmt('bloat', metrics.bloat)}。網路被塞滿時，路由器讓資料排隊太久（bufferbloat），` +
        '這時候玩遊戲、視訊就會卡。',
      suggestions: [
        '暫停其他裝置的下載、更新、雲端備份或 4K 影片，再測一次',
        '數據機或路由器如果有 QoS（頻寬管理）功能，可以打開',
        '常常這樣的話，可以考慮換支援 SQM 的路由器',
      ],
    },
    wifi_unstable: {
      headline: '問題可能在 Wi-Fi 訊號',
      reason: `延遲 ${fmt('latency', metrics.latency)}、抖動 ${fmt('jitter', metrics.jitter)} 偏高，但網路沒有被塞滿，` +
        '比較像是 Wi-Fi 訊號弱、隔太多牆，或受到附近其他 Wi-Fi 干擾。',
      suggestions: ['走到路由器旁邊再測一次，比較看看', '改連 5GHz 的 Wi-Fi（名稱常有「5G」）', '可以的話改接網路線測一次'],
    },
    mobile_signal: {
      headline: '問題可能在行動網路訊號',
      reason: `延遲 ${fmt('latency', metrics.latency)}、抖動 ${fmt('jitter', metrics.jitter)} 偏高，` +
        '比較像是手機訊號不好，或附近使用的人太多、基地台太擠。',
      suggestions: ['移到窗邊或室外訊號比較好的地方再測', '改連 Wi-Fi 測一次，比較看看'],
    },
    line_quality: {
      headline: '用網路線延遲仍然偏高，可能是數據機或電信業者',
      reason: `你用網路線連線，延遲 ${fmt('latency', metrics.latency)}、抖動 ${fmt('jitter', metrics.jitter)} 仍然偏高，` +
        '已經排除 Wi-Fi，問題比較可能在數據機或電信業者那一段。',
      suggestions: ['重開數據機和路由器（拔掉電源等 30 秒再插回去），再測一次', '重開後還是一樣，可以帶著這次的結果聯絡電信業者'],
    },
    route_slow: {
      headline: '你的網路本身不慢，是往部分網站的路徑慢',
      reason: `測速伺服器的延遲是 ${fmt('latency', metrics.latency)}，但 ${fast.map((x) => x.name).join('、')} 只要 ${fastRange}。` +
        `${connection === 'mobile' ? '手機到基地台' : '你的裝置到電信業者'}這一段是所有網站共用的，` +
        `所以問題不在${connection === 'mobile' ? '手機訊號' : '你的裝置或家裡的網路'}，而在電信業者往部分網路的路徑。`,
      suggestions: connection === 'mobile'
        ? ['這不是訊號的問題，換位置沒有幫助', '改連 Wi-Fi 測一次，比較看看', '過一段時間再測；常常這樣的話，可以帶著這次的結果問電信業者']
        : ['這不是家裡設備的問題', '改用手機行動網路測一次，比較看看', '過一段時間再測；常常這樣的話，可以帶著這次的結果聯絡電信業者'],
    },
    below_plan_wired: {
      headline: `速度只有方案的 ${pct}，可能是數據機或電信業者`,
      reason: `你的方案是 ${metrics.plan} Mbps，用網路線實測只有 ${fmt('download', metrics.download)}。` +
        '用網路線還不到一半，問題比較可能在數據機或電信業者。',
      suggestions: ['重開數據機和路由器，再測一次', '確認網路線和電腦的網路孔支援 1 Gbps（舊的網路線可能只有 100 Mbps）', '重開後還是一樣，可以帶著這次的結果聯絡電信業者'],
    },
    below_plan_wifi: {
      headline: `速度只有方案的 ${pct}，可能卡在 Wi-Fi`,
      reason: `你的方案是 ${metrics.plan} Mbps，用 Wi-Fi 實測只有 ${fmt('download', metrics.download)}。` +
        'Wi-Fi 常常跑不到方案的上限，尤其是離路由器遠或用 2.4GHz 的時候。',
      suggestions: ['走到路由器旁邊再測一次', '改連 5GHz 的 Wi-Fi', '可以的話改接網路線測一次，網路線正常就是 Wi-Fi 的限制'],
    },
    overall_slow: {
      headline: '網路整體偏慢，還分不出是 Wi-Fi 還是電信業者',
      reason: (poorList.length > 1 ? `${poorList.join('、')}，都偏差。` : poorList.length ? `${poorList[0]}，偏差。` : '多項數字偏差。') +
        (sites.failed.length ? `另外有 ${sites.failed.length} 個網站連不上。` : '') +
        '只測一次還分不出問題在哪一段。',
      suggestions: connection === 'mobile'
        ? ['改連 Wi-Fi 測一次，比較看看', '移到訊號比較好的地方再測']
        : ['改用手機行動網路測一次，比較看看', '重開數據機和路由器，再測一次'],
    },
    site_ok_now: {
      headline: `${host} 現在連得上`,
      reason: `這次測試 ${host} 可以正常連線，你的網路也正常。剛剛連不上可能是暫時的問題。`,
      suggestions: ['重新整理那個網頁試試看', '如果還是打不開，可能是瀏覽器外掛或快取的問題，換一個瀏覽器試試'],
    },
    mostly_fine: {
      headline: '網路大致正常，有些地方普通',
      reason: weakText ? `沒有嚴重的問題，不過${weakText}。` : '和你的情況有關的數字都在可以接受的範圍。',
      suggestions: ['在問題發生的當下再測一次，比較容易抓到原因'],
    },
    looks_fine: {
      headline: '這次測起來網路正常',
      reason: '和你的情況有關的數字都在「好」的範圍。',
      suggestions: ['在問題發生的當下再測一次，比較容易抓到原因', '如果是特定的 App 或遊戲卡，可能是那個服務本身的問題'],
    },
  };

  // 同一個代碼的另一種情況：第 3 條的 Wi-Fi（閒置正常、忙碌暴增）、第 3b 條（閒置就偏高）
  const variants = {
    wifi_queue: {
      headline: '問題可能在 Wi-Fi 訊號：一傳資料延遲就暴增',
      reason: `閒置時延遲只有 ${fmt('latency', metrics.latency)}，下載或上傳時卻變成 ${fmt('latency', metrics.loadedLatency)}，` +
        `多了 ${fmt('bloat', metrics.bloat)}。沒有別人在用網路、自己一傳資料就這樣，比較像 Wi-Fi 訊號弱：` +
        '傳輸要降速、重送，資料在你的裝置排隊。也可能是路由器讓資料排隊太久（網路塞車），' +
        '走到路由器旁邊或改接網路線再測，就能分出是哪一個。',
      suggestions: ['走到路由器旁邊再測一次，比較看看', '可以的話改接網路線測一次', '改連 5GHz 的 Wi-Fi（名稱常有「5G」）'],
    },
    idle_busy: {
      headline: '網路可能正在被其他裝置使用',
      reason: `還沒開始測速，延遲就已經 ${fmt('latency', metrics.latency)}、抖動 ${fmt('jitter', metrics.jitter)}` +
        '（有線或 Wi-Fi 平常多半在 20 ms 內）。這通常代表檢測前網路就在忙、資料已經在排隊，' +
        '例如家裡有人在下載、更新或看影片' + (connection === 'wifi' ? '；也可能是 Wi-Fi 受到干擾。' : '。'),
      suggestions: [
        '暫停其他裝置的下載、更新、雲端備份或影片，再測一次',
        '暫停後就變好，代表是其他裝置占用頻寬',
        '數據機或路由器如果有 QoS（頻寬管理）功能，可以打開',
      ],
    },
  };

  const t = (variant && variants[variant]) || texts[code];
  const reasons = [t.reason];
  const note = symptomNote(symptom, metrics);
  if (note && !['incomplete', 'below_plan_wired', 'below_plan_wifi'].includes(code)) reasons.push(note);
  // 不是「網站連不上」的症狀，但有某個網站連不上：補充說明
  if (symptom !== 'site_down' && sites.failed.length && code !== 'overall_slow') {
    reasons.push(`另外，${sites.failed.map((x) => x.name).join('、')} 這次連不上，可能是那個網站暫時有問題。`);
  }
  if (symptom === 'unstable' && ['looks_fine', 'mostly_fine'].includes(code)) {
    // 時好時壞：重點是「這次可能剛好沒碰到」，不是「網路沒問題」
    t.headline = `這次測起來${code === 'looks_fine' ? '' : '大致'}正常，可能剛好沒碰到網路變差的時候`;
    t.suggestions = ['時好時壞的問題，要在變差的當下測才抓得到，下次覺得卡的時候馬上再測一次'];
  }
  return { headline: t.headline, reasons, suggestions: t.suggestions, confidenceNote: confidenceNote(code, confidence, variant, connection) };
}

// 把握程度的白話說明
function confidenceNote(code, confidence, variant, connection) {
  if (variant === 'idle_busy') {
    return `閒置時延遲就偏高，比較像有其他裝置在用網路${connection === 'wifi' ? '，但也可能是 Wi-Fi 干擾' : ''}；暫停其他下載再測一次就能確認。`;
  }
  if (variant === 'wifi_queue') return '比較像 Wi-Fi 訊號，但路由器塞車也會這樣；走到路由器旁邊或接網路線再測就能確認。';
  const notes = {
    route_slow: '有網站比測速伺服器快很多，代表你這一端沒問題；路徑慢可能是暫時的，過一段時間再測可以確認。',
    looks_fine: '各項數字都正常。',
    mostly_fine: '大部分數字正常，有些只有普通；在問題發生的當下測，結果會比較準。',
    site_ok_now: '這次連得上，剛剛的問題可能是暫時的，現在測不出來。',
    site_unreachable: '其他網站都正常，只有這個網站有問題。',
    incomplete: '缺少重要的數字，沒辦法判斷。',
  };
  if (notes[code]) return notes[code];
  if (code === 'bufferbloat') return confidence === 'high' ? '忙碌時延遲暴增非常明顯，幾乎可以確定。' : '忙碌時延遲有明顯增加；暫停其他下載再測一次就能確認。';
  return {
    bufferbloat: null,
    overall_slow: '資訊還不夠，先照建議做，再測一次比較。',
  }[code] || '有明顯的線索，但還有其他可能；照建議做完再測一次就能確認。';
}

// ---------- 主函式 ----------

// m：一筆檢測紀錄（symptom、connection_type、plan_mbps、speed、sites）
// 回傳診斷結果；會存進資料庫的只有 rules_version、score、code、confidence
export function diagnose(m) {
  const symptom = m.symptom;
  const connection = m.connection_type;
  const metrics = extractMetrics(m);
  const { score, items } = computeScore(symptom, metrics);
  const { code, confidence, variant = null } = decide(symptom, connection, metrics, score, items);
  const text = explain(code, confidence, symptom, connection, metrics, items, variant);
  const finalScore = code === 'incomplete' ? null : score;

  const labels = PATH_LABELS[connection] || PATH_LABELS.wifi;
  // 「網路可能正在被使用」把握程度低：家裡網路（用 Wi-Fi 時還有 Wi-Fi）只標「可能在這」
  const states = variant === 'idle_busy'
    ? { home: 'maybe', ...(connection === 'wifi' ? { device: 'maybe' } : {}) }
    : PATH_STATES[code];
  const path = ['device', 'home', 'isp', 'site'].map((id) => ({ id, label: labels[id], state: states[id] || 'ok' }));

  return {
    rules_version: RULES_VERSION,
    score: finalScore,
    score_grade: scoreGrade(finalScore),
    code,
    variant,   // 同一個代碼的哪一種情況（wifi_queue、idle_busy；不存進資料庫）
    confidence,
    confidence_note: text.confidenceNote,
    path,
    headline: text.headline,
    reasons: text.reasons,
    suggestions: text.suggestions,
    items,     // 這個症狀相關的指標
    metrics,   // 所有算出來的指標（除錯用）
  };
}
