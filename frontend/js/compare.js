// 「和別人比」：把後端 /api/measurements/{share_id}/compare 的回應整理成畫面要顯示的文字和表格。
// 比較規則見 docs/比較規則.md。這裡只產生文字，不碰畫面，方便寫單元測試。
// short：區塊收起來時，標題列寫的一行重點（M7「先寫重點」）。

import { formatValue } from './diagnosis.js';
import { changeOf } from './history.js';

export const SLOT_LABELS = { night: '深夜（0～7 點）', day: '白天（7～18 點）', evening: '晚上（18～24 點）' };

const METRIC_LABELS = { download: '下載速度', upload: '上傳速度', latency: '延遲', bloat: '網路塞車' };

const ispLabel = (name) => name || '你的電信業者';

export function dateText(iso) {
  if (!iso) return '?';
  const d = new Date(iso);
  return `${d.getUTCFullYear()}/${d.getUTCMonth() + 1}/${d.getUTCDate()}`;
}

// ---------- 和同電信的一般使用者比（Cloudflare Radar 測速資料，過去 90 天） ----------

// 回傳 { status, note } 或 { status: 'ok', summary, rows, source, note }
export function describeRadar(radar, ispName) {
  const isp = ispLabel(ispName);
  if (!radar || radar.status === 'unavailable') {
    return { status: 'unavailable', note: '暫時拿不到 Cloudflare Radar 的資料，沒辦法和其他使用者比較。' };
  }
  if (radar.status === 'no_isp') return { status: 'no_isp', note: '查不到你的電信業者，沒辦法比較。' };
  if (radar.status === 'too_few') {
    return { status: 'too_few', note: `Cloudflare Radar 上${isp}的測速次數太少，沒辦法比較。` };
  }
  const m = radar.metrics;
  const rows = ['download', 'upload', 'latency'].map((name) => {
    const x = m[name] || {};
    const p = x.better_than_pct;
    return {
      name,
      label: METRIC_LABELS[name],
      you: formatValue(name, x.you),
      median: formatValue(name, x.median),
      better: p == null ? '—' : `贏過 ${p}%`, // 表格要放得進手機畫面；完整說法在 summary
    };
  });
  const parts = [];
  const shortParts = [];
  if (m.download?.better_than_pct != null) {
    parts.push(`下載速度比約 ${m.download.better_than_pct}% 的測速結果快`);
    shortParts.push(`下載贏過 ${m.download.better_than_pct}%`);
  }
  if (m.latency?.better_than_pct != null) {
    parts.push(`延遲比約 ${m.latency.better_than_pct}% 的結果低`);
    shortParts.push(`延遲贏過 ${m.latency.better_than_pct}%`);
  }
  return {
    status: 'ok',
    summary: parts.length ? `和${isp}的使用者比，你的${parts.join('，')}。` : null,
    short: shortParts.length ? `和${isp}的測速比：${shortParts.join('、')}` : null,
    rows,
    source: `Cloudflare Radar：${isp}在 ${dateText(radar.period?.start)}～${dateText(radar.period?.end)} 的 ` +
      `${Number(radar.tests).toLocaleString('zh-TW')} 次測速（和 WhereLag 用同一套測速程式）`,
    note: '下載、上傳速度和每個人的方案有關（從 100M 到 1G 都有），只能當參考；延遲比較不受方案影響，比較有參考價值。',
  };
}

// ---------- 電信業者現在正常嗎（Cloudflare Radar 網路品質指數，每小時） ----------

// 回傳 { tone: ok／warn／muted, text, short } 或 null（不顯示）
export function describeIspNow(now, ispName) {
  const isp = ispLabel(ispName);
  if (!now || now.status === 'unavailable' || now.status === 'no_isp') return null;
  if (now.status === 'unknown') {
    return { tone: 'muted', text: `Cloudflare Radar 目前沒有${isp}這個時段的資料，沒辦法判斷電信業者現在是否正常。`, short: null };
  }
  const values = `延遲約 ${formatValue('latency', now.latency_now)}，平常這個時段約 ${formatValue('latency', now.latency_usual)}`;
  if (now.status === 'worse') {
    return { tone: 'warn', text: `${isp}整體現在比平常慢（${values}）。問題可能出在電信業者，不一定是你家的網路。`, short: `${isp}現在比平常慢` };
  }
  if (now.status === 'better') {
    return { tone: 'ok', text: `${isp}整體現在比平常順（${values}），電信業者這一段看起來沒有問題。`, short: `${isp}現在正常` };
  }
  return { tone: 'ok', text: `${isp}整體現在和平常這個時段差不多（${values}），電信業者這一段看起來沒有問題。`, short: `${isp}現在正常` };
}

// 「和別人比」收起來時的重點：電信業者現在正常嗎＋和同電信的測速比
export function othersHint(now, radar, site) {
  const parts = [now?.short, radar?.short].filter(Boolean);
  if (parts.length) return parts.join('；');
  if (site?.status === 'ok') return `和 WhereLag 上${site.title}比`;
  return '目前沒有可以比較的資料';
}

// ---------- 和 WhereLag 的使用者比 ----------

const CHANGE_WORDS = {
  download: { better: '比較快', worse: '比較慢' },
  upload: { better: '比較快', worse: '比較慢' },
  latency: { better: '比較低', worse: '比較高' },
  bloat: { better: '比較少', worse: '比較多' },
};

// 「比較快（差 25%）」「差不多」；觀察模式的開始／結束速度比較也用這個
export function changeText(name, change, pct) {
  if (change == null) return '—';
  if (change === 'same') return '差不多';
  return `${CHANGE_WORDS[name][change]}（差 ${pct}%）`;
}

function levelText(site) {
  if (site.level === 'isp_region_slot') return `同電信、${site.region}、${SLOT_LABELS[site.slot] ?? ''}`;
  if (site.level === 'isp_region') return `同電信、${site.region}（不分時段）`;
  return '同電信（不分縣市、時段）';
}

// 回傳 null（不顯示）、{ status: 'too_few', note } 或 { status: 'ok', title, rows }
export function describeSite(site, ispName) {
  if (!site || site.status === 'no_isp') return null;
  if (site.status !== 'ok') {
    return {
      status: 'too_few',
      note: `WhereLag 上${ispLabel(ispName)}的檢測還不到 ${site.min_count} 筆（目前 ${site.count} 筆），暫時沒辦法比較。`,
    };
  }
  const rows = ['download', 'latency', 'bloat'].map((name) => {
    const you = site.you?.[name] ?? null;
    const others = site.medians?.[name] ?? null;
    const { change, pct } = changeOf(name, others, you);
    return {
      name, label: METRIC_LABELS[name],
      you: formatValue(name, you), median: formatValue(name, others),
      change, text: changeText(name, change, pct),
    };
  });
  return { status: 'ok', title: `${levelText(site)}的 ${site.count} 次檢測`, rows };
}

// ---------- 和你之前比（瀏覽器裡的紀錄） ----------

const CONNECTION_WORDS = { wifi: 'Wi-Fi', wired: '網路線', mobile: '行動網路' };

// result 是 history.js 的 compareWithHistory 結果；回傳 { text, short, usualLabel, rows } 或 { text, short }（沒有可以比的）
export function describeHistory(result, connection) {
  const word = CONNECTION_WORDS[connection] ?? connection;
  const conn = /^[A-Za-z]/.test(word) ? ` ${word} ` : word; // 中英文之間空一格：「用 Wi-Fi 檢測」
  if (!result) {
    return { text: `這是你在這個瀏覽器第一次用${conn}檢測，之後再測就能和這次比較。`, short: `第一次用${conn}檢測，還沒有可以比的紀錄` };
  }
  const rows = result.rows.map((r) => ({
    name: r.name, label: METRIC_LABELS[r.name],
    usual: formatValue(r.name, r.usual), now: formatValue(r.name, r.now),
    change: r.change, text: changeText(r.name, r.change, r.pct),
  }));
  const usual = result.used === 1 ? '上一次' : '你平常';
  const changed = rows.filter((r) => r.change && r.change !== 'same');
  const short = changed.length
    ? `比${usual}：${changed.map((r) => `${r.label}${r.text}`).join('、')}`
    : `和${usual}差不多`;
  if (result.used === 1) return { text: `和你上一次用${conn}的檢測比：`, short, usualLabel: '上一次', rows };
  return { text: `和你之前用${conn}的 ${result.used} 次檢測（中位數）比：`, short, usualLabel: '你平常', rows };
}
