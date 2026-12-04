// 結果頁（main.js）和分享頁（share-page.js）共用的表格：速度與延遲、各網站延遲、檢測資訊、前後比較、這一輪的檢測。
// xxxRows 只產生表格的列（可以在 Node.js 測試）；fillXxx 用 diagnosis-view.js 的 fillTable 填進表格。

import { taiwanParts } from './chart.js';
import { CONNECTION_TYPES } from './config.js';
import { diagnose, formatValue } from './diagnosis.js';
import { fillTable } from './diagnosis-view.js';
import { RETEST_ACTIONS } from './retest.js';

export function fmtMbps(v) {
  return v == null ? '—' : `${v.toFixed(1)} Mbps`;
}

export function fmtMs(v) {
  if (v == null) return '—';
  return v < 10 ? `${v.toFixed(1)} ms` : `${Math.round(v)} ms`;
}

export function fmtMB(bytes) {
  return bytes == null ? '—' : `${(bytes / 1e6).toFixed(1)} MB`;
}

export const connectionLabel = (id) => CONNECTION_TYPES.find((c) => c.id === id)?.label ?? id ?? '—';

// 「2026/12/4 14:05」（台灣時間；分享頁的人可能在別的時區，統一用台灣時間）
export function taiwanDateTimeText(iso) {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const p = taiwanParts(ms);
  const year = new Date(ms + 8 * 3600e3).getUTCFullYear();
  return `${year}/${p.month}/${p.day} ${p.hour}:${String(p.minute).padStart(2, '0')}`;
}

export const SITE_STATUS_TEXT = {
  ok: '連得上',
  timeout: '逾時',
  error: '連不上',
  maybe_blocked: '無法量測（可能被廣告阻擋外掛擋掉）',
};

const CHANGE_TEXT = { better: '變好', worse: '變差', same: '差不多' };

// 速度與延遲
export function speedRows(s = {}) {
  return [
    [{ text: '下載速度' }, { text: fmtMbps(s.download_mbps), num: true }],
    [{ text: '上傳速度' }, { text: fmtMbps(s.upload_mbps), num: true }],
    [{ text: '延遲（閒置時）' }, { text: fmtMs(s.latency_idle_ms), num: true }],
    [{ text: '延遲抖動（閒置時）' }, { text: fmtMs(s.jitter_idle_ms), num: true }],
    [{ text: '延遲（下載中）' }, { text: fmtMs(s.latency_loaded_down_ms), num: true }],
    [{ text: '延遲（上傳中）' }, { text: fmtMs(s.latency_loaded_up_ms), num: true }],
  ];
}

// 各網站延遲
export function siteRows(sites = []) {
  return sites.map((site) => [
    { text: site.name },
    { text: SITE_STATUS_TEXT[site.status] ?? site.status, className: site.status === 'ok' ? '' : 'status-bad' },
    { text: fmtMs(site.warm_median_ms), num: true },
    { text: fmtMs(site.cold_ms), num: true },
  ]);
}

// 檢測資訊。info：{ createdAt, elapsedS, bytesDown, bytesUp, errorCount }
export function metaRows(info) {
  return [
    [{ text: '檢測時間' }, { text: `${taiwanDateTimeText(info.createdAt)}（台灣時間）` }],
    [{ text: '總耗時' }, { text: info.elapsedS == null ? '—' : `${info.elapsedS} 秒` }],
    [{ text: '用掉的流量' }, { text: `下載 ${fmtMB(info.bytesDown)}、上傳 ${fmtMB(info.bytesUp)}` }],
    [{ text: '測速過程的錯誤' }, { text: `${info.errorCount ?? 0} 個` }],
  ];
}

// 前後比較（retest.js 的 compareRetest 結果）
export function comparisonRows(comparison) {
  return comparison.rows.map((r) => {
    const cells = [
      { text: r.label },
      { text: r.before, num: true },
      { text: r.after, num: true },
      {
        text: r.change == null ? '—' : r.change !== 'same' && r.pct != null ? `${CHANGE_TEXT[r.change]} ${r.pct}%` : CHANGE_TEXT[r.change],
        num: true,
        className: r.change ? `change-${r.change}` : '',
      },
    ];
    if (r.key) cells.rowClass = 'key-row';
    return cells;
  });
}

// 這一輪的所有檢測。items：[{ measurement, action }]
export function roundRows(items) {
  return items.map((t, i) => {
    const d = diagnose(t.measurement);
    return [
      { text: `第 ${i + 1} 次` },
      { text: t.action ? RETEST_ACTIONS[t.action]?.phrase ?? t.action : '第一次檢測' },
      { text: connectionLabel(t.measurement.connection_type) },
      { text: d.score == null ? '—' : String(d.score), num: true },
      { text: formatValue('latency', d.metrics.latency), num: true },
      { text: formatValue('bloat', d.metrics.bloat), num: true },
      { text: formatValue('download', d.metrics.download), num: true },
    ];
  });
}

export function fillSpeedTable(table, speed) {
  fillTable(table, ['項目', '數值'], speedRows(speed), [1]);
}

export function fillSitesTable(table, sites) {
  fillTable(table, ['網站', '狀態', '平常', '第一次'], siteRows(sites), [2, 3]);
}

// 檢測資訊有文字也有數字，統一靠左對齊
export function fillMetaTable(table, info) {
  fillTable(table, ['項目', '內容'], metaRows(info));
}

export function fillComparisonTable(table, comparison) {
  fillTable(table, ['項目', '重測前', '重測後', '變化'], comparisonRows(comparison), [1, 2, 3]);
}

export function fillRoundTable(table, items) {
  fillTable(table, ['', '做了什麼', '連線', '分數', '延遲', '塞車', '下載'], roundRows(items), [3, 4, 5, 6]);
}
