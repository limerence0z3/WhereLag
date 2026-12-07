// 引導重測：依診斷建議 1～2 個動作，重測後比較前後差異，把結論更新成更有把握的說法
//
// 例如：第一次診斷「可能是 Wi-Fi 訊號」→ 使用者走到路由器旁邊重測 → 延遲從 65 降到 12 ms
//       → 結論更新成「確定是 Wi-Fi 訊號不夠」（把握程度：高）
//
// 和 diagnosis.js 一樣不能使用瀏覽器專用的東西，才能在 Node.js 跑測試（tests/retest.test.js）。
// 規則說明見 docs/診斷規則.md 的「引導重測」。

import { CONFIDENCE_LABELS, PATH_LABELS, diagnose, formatValue, gradeOf, scoreGrade } from './diagnosis.js';

// ---------- 動作 ----------

// connection：重測時預設的連線方式（null＝跟上一次一樣；'home'＝回到家裡的網路）
export const RETEST_ACTIONS = {
  near_router: {
    label: '走到路由器旁邊再測', phrase: '走到路由器旁邊', connection: 'wifi',
    how: ['拿著裝置走到路由器旁邊（1～2 公尺內，中間不要隔牆）', '保持連同一個 Wi-Fi'],
  },
  wired: {
    label: '改接網路線再測', phrase: '改接網路線', connection: 'wired',
    how: ['用網路線把電腦接到路由器或數據機', '關掉電腦的 Wi-Fi，確定是用網路線連線'],
  },
  mobile_data: {
    label: '改用手機行動網路再測', phrase: '改用行動網路', connection: 'mobile',
    how: ['用手機測：關掉 Wi-Fi，改用 4G／5G', '用電腦測：打開手機的「個人熱點」，讓電腦連過去'],
  },
  pause_downloads: {
    label: '暫停其他下載再測', phrase: '暫停其他下載', connection: null,
    how: ['暫停家裡其他裝置的下載、系統更新、雲端備份和影片', '這台裝置也先關掉其他正在播影片或下載的分頁'],
  },
  restart_router: {
    label: '重開數據機和路由器再測', phrase: '重開數據機和路由器', connection: 'home',
    how: ['拔掉數據機和路由器的電源，等 30 秒再插回去', '等燈號恢復正常（大約 2～3 分鐘），網路連上之後再開始', '這個頁面不用關，網路恢復後按下面的按鈕就好'],
  },
  better_signal: {
    label: '移到訊號好的地方再測', phrase: '移到訊號好的地方', connection: 'mobile',
    how: ['移到窗邊或室外，手機訊號格數比較多的地方'],
  },
  switch_wifi: {
    label: '改連 Wi-Fi 再測', phrase: '改連 Wi-Fi', connection: 'wifi',
    how: ['打開 Wi-Fi，連上家裡或學校的 Wi-Fi'],
  },
  same: {
    label: '直接再測一次', phrase: '再測一次', connection: null,
    how: ['測的時候先不要切換分頁或讓手機休眠'],
  },
};

export const RETEST_ACTION_IDS = Object.keys(RETEST_ACTIONS);

// 依診斷建議的動作（表 1，最多 2 個，第一個是主要建議）
const SUGGESTED = {
  bufferbloat: ['pause_downloads'],
  wifi_unstable: ['near_router', 'wired'],
  mobile_signal: ['better_signal', 'switch_wifi'],
  line_quality: ['restart_router', 'mobile_data'],
  below_plan_wired: ['restart_router'],
  below_plan_wifi: ['near_router', 'wired'],
  incomplete: ['same'],
};

// ctx：{ connection: 上一次的連線方式, homeConnection: 這一輪用過的家裡網路（wifi／wired），沒有就是 null }
function applicable(action, ctx) {
  const { connection, homeConnection } = ctx;
  const home = homeConnection || (connection !== 'mobile' ? connection : null);
  switch (action) {
    case 'near_router': return connection === 'wifi' || home === 'wifi';
    case 'wired': return connection !== 'wired';
    case 'mobile_data': return connection !== 'mobile';
    case 'restart_router': return home != null;
    case 'better_signal': return connection === 'mobile';
    case 'switch_wifi': return connection !== 'wifi';
    default: return true;
  }
}

export function suggestedActions(code, ctx) {
  let list = SUGGESTED[code];
  if (code === 'overall_slow') {
    list = ctx.connection === 'mobile' ? ['switch_wifi', 'better_signal'] : ['mobile_data', 'restart_router'];
  }
  if (code === 'site_unreachable' || code === 'site_slow' || code === 'route_slow') {
    list = ctx.connection === 'mobile' ? ['switch_wifi'] : ['mobile_data'];
  }
  return (list || []).filter((a) => applicable(a, ctx));
}

// 建議以外、但在目前情況可以做的動作（放在「其他動作」裡）
export function otherActions(exclude, ctx) {
  return RETEST_ACTION_IDS.filter((a) => !exclude.includes(a) && applicable(a, ctx));
}

// 重測時預設的連線方式
export function targetConnection(action, ctx) {
  const c = RETEST_ACTIONS[action]?.connection;
  if (c === 'home') return ctx.homeConnection || (ctx.connection !== 'mobile' ? ctx.connection : 'wifi');
  return c || ctx.connection;
}

// ---------- 前後比較 ----------

const HIGHER_IS_BETTER = new Set(['score', 'download', 'upload', 'planRatio']);
const IMPROVE_RATIO = 0.3;   // 「明顯變好」：改善 30% 以上
const CHANGE_RATIO = 0.1;    // 表格標示變好／變差：差 10% 以上
// 差距小於這個值就算「差不多」（在量測誤差的範圍內），例如延遲從 3.5 ms 變 4.3 ms 不算變差
export const MIN_DELTA = { score: 5, download: 1, upload: 0.5, planRatio: 0.05, latency: 5, jitter: 3, bloat: 10, firstConnect: 50 };
// 上一次沒有發現明顯問題的診斷：「沒有變好」不代表什麼，只有明顯變好才下比較結論
const NO_PROBLEM_CODES = new Set(['looks_fine', 'mostly_fine', 'site_ok_now']);

const METRIC_LABELS = {
  score: '網路分數', download: '下載速度', upload: '上傳速度', latency: '延遲', jitter: '延遲抖動',
  bloat: '網路塞車（忙碌時多出的延遲）', firstConnect: '網站第一次連線', planRatio: '達到方案速度',
};

function valueOf(name, metrics, d) {
  return name === 'score' ? d.score : metrics[name];
}

function gradeOfValue(name, value) {
  return name === 'score' ? scoreGrade(value) : gradeOf(name, value);
}

// 改善的比例：正數是變好，負數是變差
function improvement(name, before, after) {
  if (before == null || after == null) return null;
  if (before === 0) return after === 0 ? 0 : (HIGHER_IS_BETTER.has(name) ? 1 : -1);
  const r = (after - before) / Math.abs(before);
  return HIGHER_IS_BETTER.has(name) ? r : -r;
}

function bigEnough(name, before, after) {
  return Math.abs(after - before) >= (MIN_DELTA[name] ?? 0);
}

function display(name, value) {
  if (value == null) return '—';
  return name === 'score' ? `${value} 分` : formatValue(name, value);
}

function siteIsSlow(metrics) {
  const c = metrics.sites.custom;
  const others = metrics.sites.warmMedian;
  return c?.status === 'ok' && c.warm_median_ms != null && others != null &&
    c.warm_median_ms > others * 3 && c.warm_median_ms - others > 150;
}

const SITE_STATUS_TEXT = { ok: '連得上', timeout: '逾時', error: '連不上', maybe_blocked: '無法量測' };

function siteText(metrics) {
  const c = metrics.sites.custom;
  if (!c) return '—';
  if (c.status === 'ok') return `${SITE_STATUS_TEXT.ok}（${formatValue('latency', c.warm_median_ms)}）`;
  return SITE_STATUS_TEXT[c.status] || c.status;
}

// 依第一次的診斷決定要看哪些「關鍵指標」
function keyMetrics(prevD, prevMetrics, currMetrics) {
  // 同一個代碼的另一種情況：問題出在忙碌時的延遲（Wi-Fi 排隊），或閒置時就偏高的延遲（有人在用網路）
  if (prevD.variant === 'wifi_queue') return ['bloat'];
  if (prevD.variant === 'idle_busy') return ['latency', 'jitter'];
  switch (prevD.code) {
    case 'bufferbloat': return ['bloat'];
    case 'wifi_unstable': case 'mobile_signal': case 'line_quality': return ['latency', 'jitter'];
    case 'route_slow': return ['latency'];
    case 'below_plan_wired': case 'below_plan_wifi':
      return prevMetrics.planRatio != null && currMetrics.planRatio != null ? ['planRatio'] : ['download'];
    case 'site_unreachable': case 'site_slow': return ['site'];
    default: return ['score'];
  }
}

// 比較表格的列
function compareRows(prev, curr, keys) {
  const names = ['score', 'download', 'upload', 'latency', 'jitter', 'bloat', 'firstConnect'];
  if (prev.metrics.planRatio != null && curr.metrics.planRatio != null) names.splice(3, 0, 'planRatio');
  const rows = names.map((name) => {
    const before = valueOf(name, prev.metrics, prev.d);
    const after = valueOf(name, curr.metrics, curr.d);
    const r = improvement(name, before, after);
    let change = null;
    if (r != null) {
      change = !bigEnough(name, before, after) ? 'same' : r >= CHANGE_RATIO ? 'better' : r <= -CHANGE_RATIO ? 'worse' : 'same';
    }
    return {
      name, label: METRIC_LABELS[name], key: keys.includes(name),
      before: display(name, before), after: display(name, after),
      change, pct: r == null ? null : Math.round(Math.abs(r) * 100),
    };
  });
  if (prev.metrics.sites.custom || curr.metrics.sites.custom) {
    const host = (curr.metrics.sites.custom || prev.metrics.sites.custom).name;
    const okBefore = prev.metrics.sites.custom?.status === 'ok' && !siteIsSlow(prev.metrics);
    const okAfter = curr.metrics.sites.custom?.status === 'ok' && !siteIsSlow(curr.metrics);
    rows.push({
      name: 'site', label: host, key: keys.includes('site'),
      before: siteText(prev.metrics), after: siteText(curr.metrics),
      change: okBefore === okAfter ? 'same' : okAfter ? 'better' : 'worse', pct: null,
    });
  }
  return rows;
}

// 「明顯變好」：所有關鍵指標的等級都是好或普通，而且至少一個改善 30% 以上（差距也要超過 MIN_DELTA）。
// 網站：輸入的網站現在連得上，而且不會特別慢。
function judge(keys, prev, curr) {
  if (keys.includes('site')) {
    return curr.metrics.sites.custom?.status === 'ok' && !siteIsSlow(curr.metrics);
  }
  let anyBig = false;
  for (const name of keys) {
    const before = valueOf(name, prev.metrics, prev.d);
    const after = valueOf(name, curr.metrics, curr.d);
    const r = improvement(name, before, after);
    if (r == null) return null; // 少了數字，沒辦法判斷
    if (!['good', 'fair'].includes(gradeOfValue(name, after))) return false;
    if (r >= IMPROVE_RATIO && bigEnough(name, before, after)) anyBig = true;
  }
  return anyBig;
}

// 前後只各測一次，延遲的改善可能只是波動（M11）。
// 關鍵指標裡的延遲、忙碌時多出的延遲，改善的幅度都不超過第一次量到的延遲抖動時，算「在波動範圍內」。
// 概念同 TCP 估計逾時時間要加上 RTT 的變動（DevRTT）：變動越大，要差越多才算數。
// 只有抖動變好（延遲沒變）時也會算在波動範圍內：寧可少說一次「確定」。
function withinNoise(keys, prev, curr) {
  const noise = prev.metrics.jitter;
  const delays = keys.filter((k) => k === 'latency' || k === 'bloat');
  if (noise == null || !delays.length) return false;
  return delays.every((k) => {
    const before = prev.metrics[k];
    const after = curr.metrics[k];
    return before == null || after == null || Math.abs(before - after) <= noise;
  });
}

// ---------- 比較後的結論（表 2） ----------

const DEVICE_SUGGESTIONS = ['關掉 VPN、代理伺服器或防毒軟體的網路防護再測', '重新開機再測', '用另一台裝置測一次比較看看'];

function conclusionFor(action, improved, keys, ctx) {
  const phrase = RETEST_ACTIONS[action].phrase;
  if (keys.includes('site')) {
    const host = ctx.host || '這個網站';
    if (improved) {
      const changedNetwork = ctx.prevConnection !== ctx.currConnection;
      return {
        code: 'rt_site_route', confidence: 'medium',
        headline: `${phrase}後，${host} 就連得上了`,
        explain: changedNetwork
          ? `網站本身是正常的，是原本的網路連不到它，可能是 DNS（查網址的服務）或電信業者線路的問題。`
          : '剛剛可能是網路或網站暫時出狀況，現在已經恢復。',
        suggestions: changedNetwork
          ? ['把裝置或路由器的 DNS 改成 1.1.1.1 或 8.8.8.8 再試試', '重開數據機和路由器', '還是不行的話，可以告訴電信業者是哪個網站連不到']
          : ['重新整理那個網頁試試看'],
        path: changedNetwork ? { home: 'maybe', isp: 'bad' } : {},
        next: [],
      };
    }
    return {
      code: 'rt_site_confirmed', confidence: 'high',
      headline: `確定是 ${host} 本身的問題`,
      explain: `${phrase}後還是一樣，換了條件都連不好，代表是網站本身的問題。`,
      suggestions: ['過一段時間再試', '你的網路是正常的，不需要調整'],
      path: { site: 'bad' }, next: [],
    };
  }

  const table = {
    near_router: improved ? {
      code: 'rt_wifi_signal', confidence: 'high', headline: '確定是 Wi-Fi 訊號不夠',
      explain: '靠近路由器就變好，代表原本的位置 Wi-Fi 訊號太弱（距離太遠或隔太多牆）。',
      suggestions: ['把路由器放在家裡中間、高一點、沒有東西擋住的地方', '家裡比較大或隔間多，可以加裝 mesh 或 Wi-Fi 延伸器', '常用的電腦可以改接網路線'],
      path: { device: 'bad' }, next: [],
    } : {
      code: 'rt_not_distance', confidence: 'medium', headline: '不是距離的問題',
      explain: '靠近路由器還是一樣，代表不是訊號太弱；可能是 Wi-Fi 受到干擾、路由器本身，或更上游的網路。',
      suggestions: ['改接網路線再測，就能分出是不是 Wi-Fi 的問題'],
      path: { device: 'maybe', home: 'maybe', isp: 'maybe' }, next: ['wired', 'mobile_data'],
    },
    wired: improved ? {
      code: 'rt_wifi_confirmed', confidence: 'high', headline: '確定是 Wi-Fi 的問題',
      explain: '改接網路線就變好，代表數據機和電信業者都正常，問題出在 Wi-Fi。',
      suggestions: ['靠近路由器、改連 5GHz 的 Wi-Fi', '路由器太舊的話，可以考慮換支援 Wi-Fi 6 的新路由器', '常用的電腦可以一直接網路線'],
      path: { device: 'bad' }, next: [],
    } : {
      code: 'rt_not_wifi', confidence: 'medium', headline: 'Wi-Fi 沒問題，問題在數據機或電信業者',
      explain: '接網路線還是一樣，已經排除 Wi-Fi，問題比較可能在數據機、路由器或電信業者。',
      suggestions: ['重開數據機和路由器再測一次'],
      path: { home: 'maybe', isp: 'bad' }, next: ['restart_router'],
    },
    pause_downloads: improved ? {
      code: 'rt_other_devices', confidence: 'high', headline: '確定是其他裝置占用頻寬',
      explain: '暫停其他下載後，忙碌時的延遲就降下來了，代表是家裡其他裝置大量傳資料，把網路塞滿了。',
      suggestions: ['大檔案下載、系統更新、雲端備份改到半夜或沒人用網路的時候', '數據機或路由器如果有 QoS（頻寬管理）功能，可以打開，讓遊戲和視訊優先', '常常這樣的話，可以考慮升級網路方案，或換支援 SQM 的路由器'],
      path: { home: 'bad' }, next: [],
    } : {
      code: 'rt_router_bloat', confidence: 'medium', headline: '沒人用也會塞車：路由器或線路的問題',
      explain: '暫停其他下載後還是一樣，代表不是別人在用網路，而是路由器或數據機本身讓資料排隊太久（bufferbloat）。',
      suggestions: ['重開數據機和路由器再測一次', '可以考慮換支援 SQM 的路由器，專門解決這個問題'],
      path: { home: 'bad', isp: 'maybe' }, next: ['restart_router'],
    },
    restart_router: improved ? {
      code: 'rt_restart_fixed', confidence: 'high', headline: '重開就好了：數據機或路由器暫時異常',
      explain: '重開數據機和路由器後就恢復正常，代表剛剛是設備暫時出狀況（例如過熱或開機太久）。',
      suggestions: ['如果常常要重開才會好，數據機可能太舊或過熱，可以請電信業者換一台', '把數據機和路由器放在通風的地方'],
      path: { home: 'bad' }, next: [],
    } : {
      code: 'rt_restart_no_help', confidence: 'medium', headline: '重開沒用，偏向電信業者的問題',
      explain: '重開數據機和路由器後還是一樣，家裡的設備比較沒有嫌疑，問題比較可能在電信業者那一段。',
      suggestions: ['帶著這次的檢測結果聯絡電信業者，客服可以從遠端檢查線路', '也可以改用手機行動網路測一次，比較看看'],
      path: { home: 'maybe', isp: 'bad' }, next: ['mobile_data'],
    },
    mobile_data: improved ? {
      code: 'rt_home_or_isp', confidence: 'medium', headline: '問題在家裡的網路或固網業者',
      explain: '改用手機行動網路就變好，代表這台裝置本身沒問題，問題在家裡的網路或固網的電信業者。',
      suggestions: ['回到家裡的網路，重開數據機和路由器再測', '用 Wi-Fi 的話，也可以走到路由器旁邊再測，縮小範圍'],
      path: { home: 'maybe', isp: 'maybe' }, next: ['restart_router', 'near_router'],
    } : {
      code: 'rt_device', confidence: 'medium', headline: '換了網路還是一樣，可能是裝置本身',
      explain: '改用行動網路還是一樣，代表問題可能在這台裝置本身（例如 VPN、防毒軟體的網路防護，或太多程式在背景用網路）。',
      suggestions: DEVICE_SUGGESTIONS, path: { device: 'bad' }, next: [],
    },
    better_signal: improved ? {
      code: 'rt_signal_confirmed', confidence: 'high', headline: '確定是訊號的問題',
      explain: '移到訊號好的地方就變好，代表原本的位置行動網路訊號太弱。',
      suggestions: ['在訊號不好的地方改用 Wi-Fi', '室內深處訊號常常比較差，可以靠近窗戶'],
      path: { home: 'bad' }, next: [],
    } : {
      code: 'rt_cell_congested', confidence: 'low', headline: '可能是基地台太擠',
      explain: '移到訊號好的地方還是一樣，可能是附近使用的人太多、基地台太擠，或電信業者的網路比較忙。',
      suggestions: ['改連 Wi-Fi 再測', '換個時段再測，比較看看是不是尖峰時間'],
      path: { home: 'maybe', isp: 'maybe' }, next: ['switch_wifi'],
    },
    switch_wifi: improved ? {
      code: 'rt_mobile_confirmed', confidence: 'high', headline: '確定是行動網路的問題',
      explain: '改連 Wi-Fi 就變好，代表這台裝置正常，問題在行動網路（訊號或基地台）。',
      suggestions: ['在這個地方盡量使用 Wi-Fi', '移到訊號好的地方也可能改善'],
      path: { home: 'bad', isp: 'maybe' }, next: [],
    } : {
      code: 'rt_device', confidence: 'medium', headline: '換了網路還是一樣，可能是裝置本身',
      explain: '改連 Wi-Fi 還是一樣，代表問題可能在這台裝置本身（例如 VPN、防毒軟體的網路防護，或太多程式在背景用網路）。',
      suggestions: DEVICE_SUGGESTIONS, path: { device: 'bad' }, next: [],
    },
  };
  return table[action] || null;
}

// 所有可能的比較結論代碼（測試用）
export const RETEST_CONCLUSION_CODES = [
  'rt_incomplete', 'rt_site_route', 'rt_site_confirmed', 'rt_wifi_signal', 'rt_not_distance', 'rt_wifi_confirmed',
  'rt_not_wifi', 'rt_other_devices', 'rt_router_bloat', 'rt_restart_fixed', 'rt_restart_no_help', 'rt_home_or_isp',
  'rt_device', 'rt_signal_confirmed', 'rt_cell_congested', 'rt_mobile_confirmed',
];

function describeKeyChange(keys, rows) {
  return rows.filter((r) => keys.includes(r.name))
    .map((r) => `${r.label}從 ${r.before} 變成 ${r.after}`)
    .join('、');
}

// ---------- 主函式 ----------

// 重測時，分數是「這次重測」的分數，不是問題的嚴重程度，標題要寫清楚
function scoreCaption(action) {
  return `${RETEST_ACTIONS[action]?.phrase ?? '重測'}後的網路分數`;
}

// prevM、currM：前後兩次的檢測紀錄；action：使用者做的動作；homeConnection：這一輪用過的家裡網路
// 這一輪最近用過的家裡網路（Wi-Fi 或網路線）；measurements：依時間排列的檢測紀錄。結果頁和分享頁共用
export function homeConnectionOf(measurements) {
  for (let i = measurements.length - 1; i >= 0; i--) {
    const c = measurements[i].connection_type;
    if (c !== 'mobile') return c;
  }
  return null;
}

// 回傳 { action, keys, improved, rows, conclusion, view, next }
//   improved：true／false；沒辦法比較時是 null
//   view：給 renderDiagnosis 用的物件（有結論時，標題、原因、建議、路徑換成比較後的結論）
//   next：下一步建議的動作
export function compareRetest(prevM, currM, action, { homeConnection = null } = {}) {
  const prev = { d: diagnose(prevM) };
  const curr = { d: diagnose(currM) };
  prev.metrics = prev.d.metrics;
  curr.metrics = curr.d.metrics;
  const keys = keyMetrics(prev.d, prev.metrics, curr.metrics);
  const rows = compareRows(prev, curr, keys);
  const ctx = { connection: currM.connection_type, homeConnection };
  const labels = PATH_LABELS[prevM.connection_type] || PATH_LABELS.wifi;
  const makePath = (states) => ['device', 'home', 'isp', 'site'].map((id) => ({ id, label: labels[id], state: states[id] || 'ok' }));

  // 重測沒有完成
  if (curr.d.code === 'incomplete') {
    const view = {
      ...curr.d, code: 'rt_incomplete', confidence: 'low', score_caption: scoreCaption(action),
      headline: '重測沒有完成，沒辦法比較',
      reasons: ['這次重測沒有量到完整的數字。'],
      suggestions: ['再試一次，測的時候先不要切換分頁或讓手機休眠'],
      confidence_note: '缺少重要的數字，沒辦法判斷。',
      path: makePath({ device: 'unknown', home: 'unknown', isp: 'unknown', site: 'unknown' }),
    };
    return { action, keys, improved: null, rows, conclusion: view, view, next: [action] };
  }

  // 直接再測一次、或第一次就沒有數字：不做比較結論，用這次的診斷
  const improved = action === 'same' ? null : judge(keys, prev, curr);
  const prevNoProblem = NO_PROBLEM_CODES.has(prev.d.code);
  let conclusion = improved == null || (prevNoProblem && !improved) ? null : conclusionFor(action, improved, keys, {
    host: (currM.sites || []).find((s) => s.kind === 'custom')?.name,
    prevConnection: prevM.connection_type,
    currConnection: currM.connection_type,
  });
  // 改善的幅度沒有超過第一次量到的抖動：可能只是波動，不說「確定」
  const noisy = Boolean(improved && conclusion?.confidence === 'high' && withinNoise(keys, prev, curr));
  if (noisy) {
    conclusion = { ...conclusion, confidence: 'medium', headline: conclusion.headline.replace(/^確定是/, '可能是') };
  }
  const phrase = RETEST_ACTIONS[action].phrase;
  if (!conclusion) {
    const next = suggestedActions(curr.d.code, ctx);
    const view = { ...curr.d, score_caption: scoreCaption(action) };
    if (prevNoProblem && action !== 'same') {
      // 先寫這次的原因（重點），再補充為什麼沒有前後比較的結論
      view.reasons = [...curr.d.reasons, `上一次測起來就沒有明顯的問題，所以沒辦法用「${phrase}」前後的差異找出問題，上面是這次檢測的結果。`];
    }
    return { action, keys, improved, rows, conclusion: null, view, next };
  }

  const change = describeKeyChange(keys, rows);
  const reasons = [
    change ? `${phrase}後，${change}。` : `${phrase}後重測。`,
    conclusion.explain,
  ];
  if (noisy) {
    reasons.push(`不過改善的幅度沒有超過第一次量到的延遲抖動（${formatValue('jitter', prev.metrics.jitter)}），` +
      '也可能只是剛好碰到波動；同樣的條件再測一次結果一樣，就比較確定。');
  }
  const worse = rows.some((r) => r.key && r.change === 'worse');
  if (worse) reasons.push('關鍵的數字反而變差了，也可能是剛好遇到網路比較忙的時候，可以再測一次確認。');

  const view = {
    ...curr.d,
    code: conclusion.code,
    confidence: conclusion.confidence,
    score_caption: scoreCaption(action),
    headline: conclusion.headline,
    reasons,
    suggestions: conclusion.suggestions,
    confidence_note: `比較了${phrase}前後的結果（把握程度${CONFIDENCE_LABELS[conclusion.confidence]}）。` +
      (conclusion.confidence === 'high' ? '前後差異很明顯。' : '還有其他可能，照建議再測可以更確定。'),
    path: makePath(conclusion.path),
  };
  const next = conclusion.next.filter((a) => applicable(a, ctx));
  return { action, keys, improved, rows, conclusion: view, view, next };
}
