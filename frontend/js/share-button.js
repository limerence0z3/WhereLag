// 分享連結的按鈕（M7）：結果頁、觀察結果頁（renderShareBox）和「我的紀錄」（shareLink）共用。
// 手機（以觸控為主）打開系統的分享選單，可以直接傳到 LINE；電腦複製連結。都不行時顯示連結，讓使用者自己複製。
// 連結是 share.html?id=分享代碼，任何一次檢測或持續觀察的代碼都會打開整輪（見 backend/app/share.py）。

import { el } from './diagnosis-view.js';

export const SHARE_TITLE = 'WhereLag 網路檢測結果';
export const SHARE_KEEP_DAYS = 90; // 後端保存 90 天，之後連結就打不開
// 拿到連結的人看得到什麼（結果頁、觀察結果頁、「我的紀錄」都顯示這一段，後面接「完整說明」連結）。
// 只寫重點（2026-12-05 使用者要求說明在 100 字以內）；逐項清單在隱私頁 privacy.html 的「分享連結誰看得到」
export const SHARE_VISIBLE_NOTE = '拿到連結的人看得到這一輪的所有內容（含你選和填的資料）、電信業者和縣市，看不到你的 IP；連結 90 天後失效。';
export const SHARE_DETAIL_HREF = 'privacy.html#sharing';

// 分享說明後面的「完整說明」連結（連到隱私頁的逐項清單）
export function shareDetailLink() {
  const a = el('a', '完整說明');
  a.href = SHARE_DETAIL_HREF;
  return a;
}
// 分享選單裡的文字。不寫某一次的結論：連結打開的是整輪，最上面是最後一次檢測，可能和分享的那一筆不同
export const SHARE_TEXT = '我用 WhereLag 檢測了網路，結果在這裡：';

export function shareUrl(shareId, base = location.href) {
  const url = new URL('share.html', base);
  url.search = new URLSearchParams({ id: shareId }).toString();
  return url.toString();
}

// 這筆紀錄的連結還打得開嗎（還沒超過保存期限）
export function shareable(entry, now = Date.now()) {
  if (!entry?.share_id) return false;
  const created = Date.parse(entry.created_at);
  return Number.isFinite(created) && now - created < SHARE_KEEP_DAYS * 86400e3;
}

// 以觸控為主的裝置、而且瀏覽器有分享選單
function prefersShareSheet() {
  return typeof navigator !== 'undefined' && typeof navigator.share === 'function'
    && typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;
}

export function shareButtonLabel() {
  return prefersShareSheet() ? '分享結果連結' : '複製結果連結';
}

// 分享或複製。要在按鈕的 click 裡直接呼叫（瀏覽器規定要使用者剛操作過）。
// 回傳 'shared'（開了分享選單）、'cancelled'（使用者關掉選單）、'copied'、'manual'（要使用者自己複製）
export async function shareLink(url, text) {
  if (prefersShareSheet()) {
    try {
      await navigator.share({ title: SHARE_TITLE, text, url });
      return 'shared';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelled';
      // 其他錯誤（例如不允許）就改用複製
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    return 'copied';
  } catch {
    return 'manual';
  }
}

export const SHARE_RESULT_TEXT = {
  shared: '',
  cancelled: '',
  copied: '已複製連結，可以貼到 LINE 或其他訊息裡。',
  manual: '沒辦法自動複製，請複製這個連結。',
};

// 選取連結讓使用者自己複製（iOS Safari 對唯讀欄位的 select() 沒反應，要再設定選取範圍）
export function selectLink(input) {
  input.focus();
  input.select();
  input.setSelectionRange(0, input.value.length);
}

let boxCount = 0;

// 在 container 裡放「分享這個結果」：說明誰看得到、按鈕、連結欄位、狀態。
// shareId：有分享代碼才能分享；沒有時 disabledReason 說明為什麼（例如還在儲存、沒存成功）
// text：分享選單裡的文字
export function renderShareBox(container, { shareId = null, disabledReason = '', text = SHARE_TEXT } = {}) {
  const n = ++boxCount;
  const note = el('p', SHARE_VISIBLE_NOTE, 'muted');
  note.append(shareDetailLink());
  note.id = `share-note-${n}`;
  const button = el('button', shareButtonLabel(), 'button secondary');
  button.type = 'button';
  const status = el('p', null, 'share-status');
  status.id = `share-status-${n}`;
  status.setAttribute('role', 'status');
  button.setAttribute('aria-describedby', `${note.id} ${status.id}`);

  const field = el('div', null, 'field share-link');
  field.hidden = true;
  const label = el('label', '分享連結');
  const input = document.createElement('input');
  input.type = 'text';
  input.readOnly = true;
  input.id = `share-url-${n}`;
  label.htmlFor = input.id;
  field.append(label, input);

  if (!shareId) {
    button.disabled = true;
    status.textContent = disabledReason;
  } else {
    const url = shareUrl(shareId);
    input.value = url;
    button.addEventListener('click', async () => {
      const result = await shareLink(url, text);
      status.textContent = SHARE_RESULT_TEXT[result];
      if (result === 'copied' || result === 'manual') {
        field.hidden = false;
        if (result === 'manual') selectLink(input);
      }
    });
  }
  // 狀態寫在連結欄位上面（「請複製這個連結」緊接著連結）
  container.replaceChildren(el('h3', '分享這個結果'), note, button, status, field);
  container.hidden = false;
}
