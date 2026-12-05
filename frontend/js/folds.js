// 收起來的區塊（M7「先寫重點」）：<details class="fold">，標題列只寫標題，點開才看完整內容。
// （2026-12-05 起標題下面不再寫一行灰字重點：要看說明的人自己點開）
//
// HTML 寫法：
//   <details class="fold" data-fold="名稱">
//     <summary><span class="fold-title">標題</span></summary>
//     <div class="fold-body">完整內容</div>
//   </details>
//
// 每個區塊點開或收起的狀態記在這個瀏覽器（localStorage），下次照使用者上次的選擇顯示；
// 瀏覽器不允許存資料時（例如某些無痕模式）一律預設收起，不影響使用。

import { el } from './diagnosis-view.js';

const STORAGE_KEY = 'wherelag-folds-v1';

function loadState() {
  try {
    const data = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    return data && typeof data === 'object' ? data : {};
  } catch {
    return {};
  }
}

function saveOpen(name, open) {
  try {
    const state = loadState();
    state[name] = open;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // 存不了就算了，只是下次不會記得
  }
}

// 套用記住的狀態，之後使用者點開或收起時記下來（同一個區塊只設定一次）
export function rememberFold(details) {
  const name = details.dataset.fold;
  if (!name || details.dataset.foldReady) return details;
  details.dataset.foldReady = '1';
  const state = loadState();
  if (name in state) details.open = Boolean(state[name]);
  details.addEventListener('toggle', () => saveOpen(name, details.open));
  return details;
}

// 頁面上所有寫在 HTML 裡的區塊
export function rememberFolds(root = document) {
  root.querySelectorAll('details.fold[data-fold]').forEach(rememberFold);
}

// 用程式建立一個區塊（觀察結果頁、統計頁用）
export function makeFold(name, title, ...content) {
  const details = el('details', null, 'fold');
  details.dataset.fold = name;
  const summary = el('summary');
  summary.append(el('span', title, 'fold-title'));
  const body = el('div', null, 'fold-body');
  body.append(...content);
  details.append(summary, body);
  return rememberFold(details);
}
