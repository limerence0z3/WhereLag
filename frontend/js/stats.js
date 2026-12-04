// 公開統計頁（stats.html）：把後端 /api/stats 的回應整理成表格、圖表要用的文字和數字。
// 不碰畫面（畫面在 stats-page.js），方便寫單元測試（tests/stats.test.js）。
// 統計方法見 docs/比較規則.md。

import { taiwanTimeText } from './chart.js';
import { dateText } from './compare.js';
import { CONNECTION_TYPES } from './config.js';
import { DIAGNOSIS_LABELS, formatValue } from './diagnosis.js';
import { OBSERVE_LABELS } from './observe.js';
import { RETEST_ACTIONS } from './retest.js';

const DEFAULT_CHART_ASN = 3462; // 預設畫中華電信（使用者最多）

// 電信業者現在的狀態（和過去 7 天同一時段比）
export const NOW_TEXT = {
  worse: { text: '比平常慢', className: 'status-bad' },
  normal: { text: '正常', className: null },
  better: { text: '比平常順', className: null },
  unknown: { text: '資料不足', className: 'muted' },
};

const toNumber = (v) => (v == null || v === '' ? NaN : Number(v));
const countText = (n) => Number(n ?? 0).toLocaleString('zh-TW');
// 表格裡的數字不帶單位（單位寫在欄位標題），手機上才放得下
const numberOnly = (name, v) => formatValue(name, v).replace(/ (Mbps|ms)$/, '');

// 表格欄位標題（數字欄的單位寫在這裡）
const MBPS = (text) => ({ text, sub: 'Mbps' });
const MS = (text) => ({ text, sub: 'ms' });
export const RADAR_HEADERS = ['電信', MBPS('下載'), MBPS('上傳'), MS('延遲'), '現在'];
export const SITE_ISP_HEADERS = ['電信', MBPS('下載'), MBPS('上傳'), MS('延遲'), MS('塞車')];

// ---------- Cloudflare Radar：台灣各電信 ----------

// Radar 每小時的延遲 → 折線圖的點 [{ x, y, low, high }]
export function seriesFrom(last24h) {
  if (!last24h?.timestamps) return [];
  return last24h.timestamps
    .map((t, i) => ({
      x: Date.parse(t),
      y: toNumber(last24h.p50?.[i]),
      low: toNumber(last24h.p25?.[i]),
      high: toNumber(last24h.p75?.[i]),
    }))
    .filter((p) => Number.isFinite(p.x));
}

// 回傳 { status: 'unavailable', note } 或 { status: 'ok', rows, source, note, charts }
export function radarOverview(radar) {
  if (!radar || radar.status !== 'ok' || !radar.isps?.length) {
    return { status: 'unavailable', note: '暫時拿不到 Cloudflare Radar 的資料，請稍後再試。' };
  }
  const rows = radar.isps.map((r) => {
    const ok = r.status === 'ok';
    return {
      asn: r.asn,
      name: r.name,
      tests: ok ? `${countText(r.tests)} 次測速` : null,
      download: ok ? numberOnly('download', r.download) : '—',
      upload: ok ? numberOnly('upload', r.upload) : '—',
      latency: ok ? numberOnly('latency', r.latency) : '—',
      now: NOW_TEXT[r.now?.status] ?? { text: '—', className: 'muted' },
    };
  });
  const period = radar.isps.find((r) => r.status === 'ok')?.period;
  const tooFew = radar.isps.filter((r) => r.status === 'too_few').map((r) => r.name);
  const notes = ['下載、上傳速度和每個人的方案有關（從 100M 到 1G 都有），只能看出大概；延遲比較不受方案影響。'];
  if (tooFew.length) notes.push(`${tooFew.join('、')}的測速次數太少，不顯示數字。`);
  return {
    status: 'ok',
    rows,
    source: period
      ? `資料來源：Cloudflare Radar，${dateText(period.start)}～${dateText(period.end)} 在台灣的測速（和 WhereLag 用同一套測速程式），每家電信取中位數。`
      : null,
    note: notes.join(''),
    charts: radar.isps
      .map((r) => ({ asn: r.asn, name: r.name, now: r.now, points: seriesFrom(r.last_24h) }))
      .filter((c) => c.points.some((p) => Number.isFinite(p.y))),
  };
}

// 圖表預設畫哪一家：使用者最近一次檢測的電信 → 中華電信 → 第一家
export function defaultChartAsn(charts, history = []) {
  const latestIsp = history.find((e) => e.isp)?.isp;
  const pick = charts.find((c) => latestIsp && c.name === latestIsp)
    ?? charts.find((c) => c.asn === DEFAULT_CHART_ASN)
    ?? charts[0];
  return pick?.asn ?? null;
}

// 滑鼠移到圖上時的提示框
export function chartTooltip(p) {
  const hasBand = Number.isFinite(p.low) && Number.isFinite(p.high);
  return {
    value: formatValue('latency', p.y),
    label: '中位數',
    lines: hasBand ? [`中間一半的人：${formatValue('latency', p.low)}～${formatValue('latency', p.high)}`] : [],
    time: `${taiwanTimeText(p.x)}（台灣時間）`,
  };
}

// 圖表下方「看數字」的表格（新的在上面）
export function chartTableRows(points) {
  return [...points].reverse().map((p) => [
    { text: taiwanTimeText(p.x) },
    { text: formatValue('latency', Number.isFinite(p.y) ? p.y : null), num: true },
    { text: formatValue('latency', Number.isFinite(p.low) ? p.low : null), num: true },
    { text: formatValue('latency', Number.isFinite(p.high) ? p.high : null), num: true },
  ]);
}

// ---------- WhereLag 使用者 ----------

// 長條圖收起來時的重點：最多的那一項
function topHint(bars, note) {
  if (!bars.length) return note;
  const top = bars.reduce((a, b) => (b.ratio > a.ratio ? b : a));
  return `最多：${top.label}，${top.value}`;
}

// 回傳 null（沒有資料）或各區塊要顯示的內容；樣本不夠的區塊只給 note。
// hint：區塊收起來時，標題列寫的一行重點（M7「先寫重點」）
export function siteOverview(site) {
  if (!site) return null;
  const min = site.min_count;
  const days = site.recent_days;

  const totals = [
    { label: '累計檢測', value: countText(site.total) },
    { label: `最近 ${days} 天`, value: countText(site.recent_total) },
    { label: '第一次檢測（完整）', value: countText(site.first_total) },
  ];

  // 最常見的問題：只算第一次、量測完整的檢測
  let diagnoses;
  if (site.first_total >= min) {
    const max = Math.max(...site.diagnoses.map((d) => d.count), 1);
    diagnoses = {
      note: `${countText(site.first_total)} 次第一次檢測的診斷結果（不含重測和量測不完整的）。`,
      bars: site.diagnoses.map((d) => ({
        code: d.code,
        label: DIAGNOSIS_LABELS[d.code] ?? d.code,
        ratio: d.count / max,
        value: `${countText(d.count)} 次（${Math.round((d.count / site.first_total) * 100)}%）`,
      })),
    };
  } else {
    diagnoses = { note: `第一次檢測還不到 ${min} 次（目前 ${site.first_total} 次），累積夠了才顯示。`, bars: [] };
  }

  const connections = CONNECTION_TYPES
    .map((c) => [c.label, site.connections.find((x) => x.type === c.id)?.count ?? 0])
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${label} ${countText(n)} 次`);

  const isps = site.isps.length
    ? {
      note: `最近 ${days} 天、第一次檢測的中位數；至少 ${min} 次檢測的電信才列出。`,
      rows: site.isps.map((r) => [
        { text: r.name ?? `AS${r.asn}`, sub: `${countText(r.count)} 次檢測` },
        { text: numberOnly('download', r.download), num: true },
        { text: numberOnly('upload', r.upload), num: true },
        { text: numberOnly('latency', r.latency), num: true },
        { text: numberOnly('bloat', r.bloat), num: true },
      ]),
    }
    : { note: `還沒有電信業者累積到 ${min} 次第一次檢測，累積夠了才顯示。`, rows: [] };

  isps.hint = isps.rows.length ? `${isps.rows.length} 家電信累積了 ${min} 次以上的檢測` : isps.note;
  diagnoses.hint = topHint(diagnoses.bars, diagnoses.note);

  // 重測動作：次數夠才算改善比例
  const retests = site.retests.length
    ? {
      note: `「有改善」是重測後關鍵數字明顯變好的次數；某個動作重測不到 ${min} 次時不算比例。`,
      rows: site.retests.map((r) => [
        { text: RETEST_ACTIONS[r.action]?.phrase ?? r.action },
        { text: countText(r.count), num: true },
        { text: countText(r.improved), num: true },
        { text: r.count >= min ? `${Math.round((r.improved / r.count) * 100)}%` : '次數還不夠', num: true },
      ]),
    }
    : { note: '還沒有人使用引導重測。', rows: [] };
  const counted = site.retests.filter((r) => r.count >= min);
  if (counted.length) {
    const best = counted.reduce((a, b) => (b.improved / b.count > a.improved / a.count ? b : a));
    retests.hint = `改善比例最高：${RETEST_ACTIONS[best.action]?.phrase ?? best.action}（${Math.round((best.improved / best.count) * 100)}%）`;
  } else {
    retests.hint = site.retests.length ? `每個動作的重測都還不到 ${min} 次，還不能比較` : retests.note;
  }

  // 持續觀察（M6）的結論：舊版後端沒有這一項就不顯示
  const obs = site.observations;
  let observations = null;
  if (obs && obs.counted >= min) {
    const max = Math.max(...obs.conclusions.map((c) => c.count), 1);
    const inconclusive = obs.total - obs.counted;
    observations = {
      note: `${countText(obs.counted)} 次持續觀察的結論${inconclusive ? `（另外 ${countText(inconclusive)} 次觀察太短或大部分時間沒量到，沒有結論）` : ''}。`,
      bars: obs.conclusions.map((c) => ({
        code: c.code,
        label: OBSERVE_LABELS[c.code] ?? c.code,
        ratio: c.count / max,
        value: `${countText(c.count)} 次（${Math.round((c.count / obs.counted) * 100)}%）`,
      })),
    };
  } else if (obs) {
    observations = { note: `有結論的持續觀察還不到 ${min} 次（目前 ${obs.counted} 次），累積夠了才顯示。`, bars: [] };
  }
  if (observations) observations.hint = topHint(observations.bars, observations.note);

  return {
    totals,
    diagnoses,
    observations,
    connections: connections.length ? `連線方式（最近 ${days} 天）：${connections.join('、')}。` : null,
    isps,
    retests,
  };
}
