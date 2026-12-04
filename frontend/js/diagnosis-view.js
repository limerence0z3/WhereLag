// 把診斷結果畫成畫面，先寫重點（M7）：
//   renderDiagnosis：結論卡（卡在哪、原因、網路路徑、分數）＋建議 → 結果頁最上面
//   renderBasis：判斷依據（把握程度的說明、和你的情況有關的數字）→ 放在收起來的區塊裡
// 結果頁（main.js）和診斷預覽頁（dev/diagnosis-preview.html）共用。

import { CONFIDENCE_LABELS, GRADE_LABELS, SCORE_LABELS } from './diagnosis.js';

// 建立元素並設定文字（一律用 textContent，避免內容被當成 HTML 執行）
export function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

// 填表格。headers：字串或 { text, sub } 的陣列；rows：每列是 [{ text, num, className, sub }]，可加 rows[i].rowClass；
// sub：寫在同一格第二行的小字（例如單位、次數）；numericCols：哪幾欄是數字（標題和內容都靠右對齊）
export function fillTable(table, headers, rows, numericCols = []) {
  const thead = el('thead');
  const headRow = el('tr');
  headers.forEach((h, i) => {
    const { text, sub } = typeof h === 'string' ? { text: h } : h; // 字串本身有 .sub 方法，不能直接讀 h.sub
    const th = el('th', text, numericCols.includes(i) ? 'num' : null);
    if (sub) th.append(el('span', sub, 'cell-sub'));
    headRow.append(th);
  });
  thead.append(headRow);
  const tbody = el('tbody');
  rows.forEach((cells) => {
    const tr = el('tr');
    if (cells.rowClass) tr.className = cells.rowClass;
    cells.forEach((cell) => {
      const td = el('td', cell.text, [cell.num ? 'num' : '', cell.className || ''].join(' ').trim() || null);
      if (cell.sub) td.append(el('span', cell.sub, 'cell-sub'));
      tr.append(td);
    });
    tbody.append(tr);
  });
  table.replaceChildren(thead, tbody);
}

const PATH_STATE_TEXT = { ok: '正常', bad: '問題在這', maybe: '可能在這', unknown: '不確定' };
const PATH_ICONS = { ok: '✓', bad: '✕', maybe: '?', unknown: '–' };

// 網路路徑：裝置 → 家裡網路 → 電信業者 → 網站，一排小標籤，標出卡在哪一段。
// 正常的段只顯示 ✓（「正常」兩字留給螢幕閱讀器）；全部不確定（量測不完整）時不畫。
function pathView(d) {
  if (d.path.every((seg) => seg.state === 'unknown')) return null;
  const list = el('ol', null, 'path');
  list.setAttribute('aria-label', '網路的路徑，以及問題可能在哪一段');
  for (const seg of d.path) {
    const item = el('li', null, `seg seg-${seg.state}`);
    const icon = el('span', PATH_ICONS[seg.state], 'seg-icon');
    icon.setAttribute('aria-hidden', 'true');
    item.append(
      icon,
      el('span', seg.label, 'seg-label'),
      el('span', PATH_STATE_TEXT[seg.state], seg.state === 'ok' ? 'seg-state visually-hidden' : 'seg-state'),
    );
    list.append(item);
  }
  return list;
}

// 分數和把握程度：放在結論卡最下面的一行小字
function scoreLine(d) {
  const line = el('p', null, 'score-line');
  const caption = d.score_caption || '網路分數';
  if (d.score == null) {
    line.append(`${caption}：無法評分`);
  } else {
    line.append(`${caption} `, el('strong', String(d.score), 'score-num'), ` / 100（${SCORE_LABELS[d.score_grade]}）`);
  }
  line.append(`・把握程度：${CONFIDENCE_LABELS[d.confidence]}`);
  return line;
}

// 結論卡：卡在哪（標題）→ 原因 → 路徑 → 分數
function conclusionCard(d) {
  const card = el('div', null, `verdict-card grade-${d.score_grade || 'none'}`);
  const reasons = el('div', null, 'verdict-reasons');
  d.reasons.forEach((r) => reasons.append(el('p', r)));
  card.append(el('p', d.headline, 'headline'), reasons);
  const path = pathView(d);
  if (path) card.append(path);
  card.append(scoreLine(d));
  return card;
}

function itemsTable(d) {
  const wrap = el('div', null, 'table-wrap');
  const table = el('table', null, 'numbers');
  const head = el('tr');
  head.append(el('th', '項目'), el('th', '數值', 'num'), el('th', '等級'));
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  for (const item of d.items) {
    const tr = el('tr');
    tr.append(
      el('td', item.label),
      el('td', item.display, 'num'),
      el('td', item.grade ? GRADE_LABELS[item.grade] : '沒量到', item.grade ? `grade-text grade-${item.grade}` : 'muted'),
    );
    tbody.append(tr);
  }
  table.append(thead, tbody);
  wrap.append(table);
  return wrap;
}

// 結論卡和建議畫進 container（會清掉原本的內容）
export function renderDiagnosis(container, d) {
  const suggestions = el('ol', null, 'suggestions');
  d.suggestions.forEach((s) => suggestions.append(el('li', s)));
  container.replaceChildren(conclusionCard(d), el('h3', '建議你這樣做'), suggestions);
}

// 判斷依據：把握程度的說明、和你的情況有關的數字（分數依你選的情況加權計算）
export function renderBasis(container, d) {
  const confidence = el('p', null, 'confidence');
  confidence.append(el('strong', `把握程度：${CONFIDENCE_LABELS[d.confidence]}`), document.createTextNode(`　${d.confidence_note}`));
  container.replaceChildren(
    confidence,
    el('h4', '和你的情況有關的數字'),
    itemsTable(d),
    el('p', '網路分數只看這些數字，依你選的情況給不同的比重（例如遊戲最看重延遲）。', 'muted'),
  );
}

// 判斷依據收起來時，標題列寫的重點
export function basisHint(d) {
  return `把握程度：${CONFIDENCE_LABELS[d.confidence]}・相關數字 ${d.items.length} 項`;
}
