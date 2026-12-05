// 「我的紀錄」頁：列出存在這個瀏覽器的檢測和持續觀察摘要（history.js），可以全部清除。
// 用卡片列出（不用表格）：欄位多，表格在手機上會被擠成一個字一行。
// 有存到伺服器、還沒超過 90 天的紀錄可以分享連結（M7，見 share-button.js）。

import { CONNECTION_TYPES } from './config.js';
import { SCORE_LABELS, formatValue, scoreGrade } from './diagnosis.js';
import { el } from './diagnosis-view.js';
import { HISTORY_KEY, browserStorage, clearHistory, loadHistory } from './history.js';
import { OBSERVE_LABELS, durationText } from './observe.js';
import { RETEST_ACTIONS } from './retest.js';
import {
  SHARE_RESULT_TEXT, SHARE_TEXT, SHARE_VISIBLE_NOTE, selectLink, shareDetailLink, shareLink, shareUrl, shareable,
} from './share-button.js';

const $ = (id) => document.getElementById(id);
const storage = browserStorage();

const connectionLabel = (id) => CONNECTION_TYPES.find((c) => c.id === id)?.label ?? id ?? '—';

function timeText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('zh-TW', {
    year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  });
}

// 分享按鈕：按了打開分享選單或複製連結，結果寫在按鈕旁邊；沒辦法自動複製時顯示連結
function shareActions(e) {
  if (!shareable(e)) return null;
  const box = el('div', null, 'history-actions');
  const button = el('button', '分享', 'button secondary small');
  button.type = 'button';
  button.setAttribute('aria-label', `分享 ${timeText(e.created_at)} 的${e.kind === 'observe' ? '持續觀察' : '檢測'}結果`);
  const status = el('span', null, 'history-share-status');
  status.setAttribute('role', 'status');
  const url = shareUrl(e.share_id);
  button.addEventListener('click', async () => {
    const result = await shareLink(url, SHARE_TEXT);
    status.textContent = SHARE_RESULT_TEXT[result];
    if (result === 'manual' && !box.querySelector('input')) {
      const input = document.createElement('input');
      input.type = 'text';
      input.readOnly = true;
      input.value = url;
      input.setAttribute('aria-label', '分享連結');
      input.className = 'history-share-url';
      box.append(input);
      selectLink(input);
    }
  });
  box.append(button, status);
  return box;
}

// 結論標籤的顏色（和觀察結果頁一樣）
const OBSERVE_GRADE = { obs_stable: 'good', obs_app_side: 'good', obs_one_spike: 'fair', obs_unstable: 'poor', obs_drops: 'bad' };

// 一筆持續觀察的卡片
function observeItem(e) {
  const li = el('li', null, 'history-item');
  const top = el('div', null, 'history-top');
  top.append(el('span', timeText(e.created_at), 'history-time'));
  const grade = OBSERVE_GRADE[e.code];
  top.append(el('span', OBSERVE_LABELS[e.code] ?? '—', grade ? `history-score grade-text grade-${grade}` : 'history-score muted'));
  li.append(
    top,
    el('p', e.headline ?? '—', 'history-headline'),
    el('p', [`持續觀察 ${durationText(e.elapsed_s ?? 0)}`, connectionLabel(e.connection_type), e.isp].filter(Boolean).join(' · '), 'history-meta'),
    el('p', [
      `平常延遲 ${formatValue('latency', e.baseline)}`,
      `飆高 ${e.spike_count ?? 0} 次`,
      `斷線 ${e.drop_count ?? 0} 次`,
    ].join(' · '), 'history-numbers'),
  );
  const share = shareActions(e);
  if (share) li.append(share);
  return li;
}

// 一筆檢測的卡片
function historyItem(e) {
  if (e.kind === 'observe') return observeItem(e);
  const li = el('li', null, 'history-item');
  const top = el('div', null, 'history-top');
  top.append(el('span', timeText(e.created_at), 'history-time'));
  if (e.score != null) {
    const grade = scoreGrade(e.score);
    top.append(el('span', `${e.score} 分（${SCORE_LABELS[grade]}）`, `history-score grade-text grade-${grade}`));
  }
  const action = e.action ? RETEST_ACTIONS[e.action]?.phrase ?? e.action : '第一次檢測';
  li.append(
    top,
    el('p', e.headline ?? '—', 'history-headline'),
    el('p', [connectionLabel(e.connection_type), e.isp, action].filter(Boolean).join(' · '), 'history-meta'),
    el('p', [
      `下載 ${formatValue('download', e.download)}`,
      `延遲 ${formatValue('latency', e.latency)}`,
      `塞車 ${formatValue('bloat', e.bloat)}`,
    ].join(' · '), 'history-numbers'),
  );
  const share = shareActions(e);
  if (share) li.append(share);
  return li;
}

function render() {
  const list = loadHistory(storage).sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
  const empty = $('history-empty');
  $('history-clear').hidden = !list.length;
  empty.hidden = list.length > 0;
  if (!list.length) {
    $('history-summary').textContent = '';
    $('history-list').replaceChildren();
    empty.replaceChildren(
      storage
        ? '還沒有紀錄。做一次檢測後，結果會出現在這裡。'
        : '這個瀏覽器不允許儲存資料（可能是無痕模式），所以沒有紀錄。',
      ' ',
    );
    const link = el('a', '去檢測');
    link.href = 'index.html';
    empty.append(link);
    return;
  }

  const tests = list.filter((e) => e.kind !== 'observe');
  const observed = list.length - tests.length;
  const counts = CONNECTION_TYPES
    .map((c) => [c.label, tests.filter((e) => e.connection_type === c.id).length])
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${label} ${n} 筆`);
  $('history-summary').textContent = `共 ${list.length} 筆紀錄：檢測 ${tests.length} 筆${counts.length ? `（${counts.join('、')}）` : ''}`
    + `${observed ? `、持續觀察 ${observed} 筆` : ''}。`;

  $('history-list').replaceChildren(...list.map(historyItem));
}

$('history-clear').addEventListener('click', () => {
  // 清除後無法復原，先確認
  if (!window.confirm('確定要清除這個瀏覽器裡的全部檢測紀錄嗎？清除後無法復原。')) return;
  clearHistory(storage);
  render();
});

// 在別的分頁做完檢測時，這一頁也跟著更新。
// 只看「我的紀錄」的資料（別的分頁收合區塊也會觸發 storage）；使用者正在複製某一筆的連結時先不重畫，免得連結不見
let pendingRender = false;
const copying = () => $('history-list').contains(document.activeElement);
window.addEventListener('storage', (event) => {
  if (event.key !== HISTORY_KEY && event.key !== null) return; // null：別的分頁清空了全部資料
  if (copying()) pendingRender = true;
  else render();
});
$('history-list').addEventListener('focusout', () => {
  setTimeout(() => {
    if (pendingRender && !$('history-list').contains(document.activeElement)) {
      pendingRender = false;
      render();
    }
  });
});

$('history-share-note').textContent = SHARE_VISIBLE_NOTE;
$('history-share-note').append(shareDetailLink());
render();
