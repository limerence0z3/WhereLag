// 公開統計頁：台灣各電信（Cloudflare Radar）和 WhereLag 使用者的統計。
// 資料整理在 stats.js，這裡只負責畫面。

import { fetchStats } from './api.js';
import { drawLineChart, taiwanTimeText } from './chart.js';
import { describeIspNow } from './compare.js';
import { formatValue } from './diagnosis.js';
import { el, fillTable } from './diagnosis-view.js';
import { rememberFolds, setFoldHint } from './folds.js';
import { browserStorage, loadHistory } from './history.js';
import {
  RADAR_HEADERS, SITE_ISP_HEADERS, chartTableRows, chartTooltip, defaultChartAsn, radarOverview, siteOverview,
} from './stats.js';

const $ = (id) => document.getElementById(id);

// ---------- Cloudflare Radar ----------

function renderRadar(radar) {
  const view = radarOverview(radar);
  $('radar-section').hidden = view.status !== 'ok';
  $('radar-unavailable').hidden = view.status === 'ok';
  if (view.status !== 'ok') {
    $('radar-unavailable').textContent = view.note;
    return;
  }

  fillTable($('isp-table'), RADAR_HEADERS, view.rows.map((r) => [
    { text: r.name, sub: r.tests },
    { text: r.download, num: true },
    { text: r.upload, num: true },
    { text: r.latency, num: true },
    { text: r.now.text, className: ['nowrap', r.now.className].filter(Boolean).join(' ') },
  ]), [1, 2, 3]);
  $('isp-source').textContent = view.source ?? '';
  $('isp-note').textContent = view.note;

  // 過去 24 小時的延遲：可以切換電信
  const charts = view.charts;
  $('chart-block').hidden = !charts.length;
  if (!charts.length) return;
  const select = $('chart-isp');
  select.replaceChildren(...charts.map((c) => {
    const option = el('option', c.name);
    option.value = String(c.asn);
    return option;
  }));
  select.value = String(defaultChartAsn(charts, loadHistory(browserStorage())));
  const show = () => renderChart(charts.find((c) => String(c.asn) === select.value) ?? charts[0]);
  select.onchange = show; // 用 onchange（不是 addEventListener），重新讀資料時才不會重複綁定
  show();
}

function renderChart(chart) {
  $('chart-title').textContent = `${chart.name}過去 24 小時的延遲`;
  const now = describeIspNow(chart.now, chart.name);
  const nowBox = $('chart-now');
  nowBox.hidden = !now;
  if (now) {
    nowBox.textContent = now.text;
    nowBox.className = `isp-now tone-${now.tone}`;
  }
  const last = chart.points.filter((p) => Number.isFinite(p.y)).at(-1);
  drawLineChart($('latency-chart'), {
    points: chart.points,
    formatY: (v) => formatValue('latency', v),
    formatTick: (v) => `${v} ms`,
    tooltip: chartTooltip,
    ariaLabel: `${chart.name}過去 24 小時的延遲中位數折線圖，最新一筆是 ${taiwanTimeText(last.x)} 的 ${formatValue('latency', last.y)}`,
    emptyText: '這家電信最近 24 小時沒有資料。',
  });
  fillTable($('chart-table'), ['時間（台灣）', '中位數', '25%', '75%'], chartTableRows(chart.points), [1, 2, 3]);
}

// ---------- WhereLag 使用者 ----------

// 橫條圖：名稱在上、長條在下，數值緊接在長條尾端
function fillBars(list, bars) {
  list.replaceChildren(...bars.map((b) => {
    const li = el('li', null, 'bar-row');
    const track = el('div', null, 'bar-track');
    const bar = el('span', null, 'bar');
    bar.style.setProperty('--ratio', String(b.ratio));
    track.append(bar, el('span', b.value, 'bar-value'));
    li.append(el('div', b.label, 'bar-label'), track);
    return li;
  }));
}

function renderSite(site) {
  const view = siteOverview(site);
  $('site-section').hidden = !view;
  if (!view) return;

  $('site-totals').replaceChildren(...view.totals.map((t) => {
    const box = el('div', null, 'stat-tile');
    box.append(el('dt', t.label), el('dd', t.value));
    return box;
  }));
  $('site-connections').textContent = view.connections ?? '';

  $('diag-note').textContent = view.diagnoses.note;
  setFoldHint($('diag-fold'), view.diagnoses.hint);
  fillBars($('diag-bars'), view.diagnoses.bars);

  $('observe-stats').hidden = !view.observations;
  if (view.observations) {
    $('observe-stats-note').textContent = view.observations.note;
    setFoldHint($('observe-stats'), view.observations.hint);
    fillBars($('observe-bars'), view.observations.bars);
  }

  $('site-isp-note').textContent = view.isps.note;
  setFoldHint($('site-isp-fold'), view.isps.hint);
  fillTable($('site-isp-table'), SITE_ISP_HEADERS, view.isps.rows, [1, 2, 3, 4]);
  $('site-isp-table').hidden = !view.isps.rows.length;

  $('retest-note').textContent = view.retests.note;
  setFoldHint($('retest-fold'), view.retests.hint);
  fillTable($('retest-table'), ['動作', '重測次數', '有改善', '改善比例'], view.retests.rows, [1, 2, 3]);
  $('retest-table').hidden = !view.retests.rows.length;
}

// ---------- 讀資料 ----------

const FAILURE_TEXT = {
  no_backend: '這個網址還沒有接上 WhereLag 的伺服器，看不到統計。',
  timeout: '伺服器太久沒有回應，請稍後再試。',
  rate_limited: '請求太頻繁，請稍等一下再試。',
};

async function load() {
  const status = $('stats-status');
  status.hidden = false;
  status.textContent = '讀取中…（伺服器剛醒來時要等大約 1 分鐘）';
  $('stats-retry').hidden = true;
  let data;
  try {
    data = await fetchStats();
  } catch (err) {
    status.textContent = FAILURE_TEXT[err.code] ?? '讀不到統計資料，請稍後再試。';
    $('stats-retry').hidden = err.code === 'no_backend';
    return;
  }
  status.hidden = true;
  renderRadar(data.radar);
  renderSite(data.site);
  const at = Date.parse(data.generated_at);
  $('stats-updated').textContent = Number.isFinite(at) ? `統計時間：${taiwanTimeText(at)}（台灣時間）` : '';
}

$('stats-retry').addEventListener('click', load);
rememberFolds();
load();
