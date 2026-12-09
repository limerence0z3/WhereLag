# WhereLag 前端

純 HTML、CSS、JavaScript（ES module），不用框架、不需要建置。

## 本機執行

在 `WhereLag` 資料夾啟動任何靜態檔案伺服器，例如：

```bash
python3 -m http.server 8765 --bind 127.0.0.1
```

打開 <http://127.0.0.1:8765/frontend/index.html>。要儲存結果、查電信業者，需要同時啟動後端（見 `backend/README.md`）；
沒有後端時，檢測和診斷照常進行。

網頁連哪個後端寫在 `js/config.js`：在 localhost、127.0.0.1 開啟時連本機的 `http://127.0.0.1:8000`，
其他時候（GitHub Pages）連 Render 上的 `https://wherelag-api.onrender.com`。
正式網址由 GitHub Actions 發布（`.github/workflows/pages.yml`），推送到 `main` 後約 1 分鐘更新。
每一頁都有 Content-Security-Policy，只允許執行這個網站自己的程式（`dev/` 裡的預覽頁沒有，因為用了內嵌的程式）。

## 測試

```bash
cd frontend
node --test tests/*.test.js
```

使用 Node.js 內建的測試工具，不需要安裝套件。持續觀察的 Worker 用假的 fetch 和可以往前跳的時鐘測試（`tests/observe-worker.test.js`），
幾秒內跑完，也測得到「網頁被暫停」的情況。

開發時可以打開：

- `dev/diagnosis-preview.html`：每一種診斷結果和重測結論的畫面
- `dev/observe-preview.html`：每一種持續觀察結論的畫面（時間軸圖、事件表、前後測速）

分享頁要有後端的資料：在結果頁按「複製結果連結」，或打開 `share.html?id=分享代碼`（分享代碼在「我的紀錄」的分享按鈕、或後端資料庫裡）。

## 檔案

| 檔案 | 內容 |
|---|---|
| `index.html` | 檢測頁：選擇 → 檢測中 → 結果（→ 重測前的準備 → 檢測中 → 結果；→ 持續觀察的準備 → 觀察中 → 觀察結果） |
| `history.html` | 我的紀錄：這個瀏覽器做過的檢測和持續觀察（存在 localStorage） |
| `stats.html` | 網路統計：台灣各電信（Cloudflare Radar）與 WhereLag 使用者的統計 |
| `share.html` | 分享頁（M7）：用 `?id=分享代碼` 向後端讀整輪的資料，用現在的規則重新判斷；不讓搜尋引擎收錄，可以列印 |
| `privacy.html` | 隱私與資料來源（每一頁的頁尾都有連結） |
| `favicon.svg` | 網站圖示 |
| `sitemap.xml` | 給搜尋引擎的頁面清單（首頁、網路統計、隱私說明），在 Google Search Console 提交 |
| `css/style.css` | 樣式（只有白底黑字；手機優先） |
| `js/config.js` | 症狀、連線方式、對照網站、測速參數、後端網址 |
| `js/main.js` | 流程控制、結果頁、這一輪檢測的暫存（含這一輪的密鑰） |
| `js/sites.js` | 多網站延遲量測 |
| `js/speed.js` | 包裝 Cloudflare 測速程式庫 |
| `js/diagnosis.js` | 診斷規則（規則說明見 `docs/診斷規則.md`） |
| `js/retest.js` | 引導重測：建議的動作、前後比較、比較結論 |
| `js/result-tables.js` | 結果頁和分享頁共用的表格：速度與延遲、各網站延遲、檢測資訊、前後比較、這一輪的檢測 |
| `js/share.js` | 分享頁的資料整理：後端的資料轉成結果頁的格式、重新診斷、規則版本是否不同 |
| `js/share-page.js` | 分享頁的畫面 |
| `js/share-button.js` | 分享按鈕（結果頁、觀察結果頁、我的紀錄共用）：手機用系統分享選單、電腦複製連結 |
| `js/observe.js` | 持續觀察的判斷規則、結論文字、圖表和表格資料、要存的資料（規則說明見 `docs/診斷規則.md`） |
| `js/observe-worker.js` | 持續觀察的量測（Web Worker）：每秒量 Cloudflare 和 Google、偵測被暫停的時間 |
| `js/observer.js` | 啟動 Worker、收集每秒的結果 |
| `js/observe-flow.js` | 持續觀察的流程：準備 → 觀察中 → 結束測速 → 結果、螢幕保持開啟、儲存 |
| `js/observe-view.js` | 把觀察結果畫成畫面（結論卡、時間軸圖、事件表、前後測速） |
| `js/diagnosis-view.js` | 把診斷畫成畫面（先寫重點：結論卡、建議；判斷依據另外畫）、填表格 |
| `js/folds.js` | 收起來的區塊：只寫標題，點開或收起的狀態記在瀏覽器 |
| `js/compare.js` | 「和別人比」「和你之前比」的文字（規則見 `docs/比較規則.md`） |
| `js/history.js` | 瀏覽器裡的歷史紀錄（最多 100 筆）、和自己之前比 |
| `js/history-page.js` | 「我的紀錄」頁 |
| `js/stats.js` | 統計頁的資料整理 |
| `js/stats-page.js` | 統計頁的畫面 |
| `js/chart.js` | 自己用 SVG 畫的折線圖（統計頁的走勢、持續觀察的時間軸共用；可以畫色帶和標記） |
| `js/api.js` | 呼叫後端 |
| `vendor/` | Cloudflare 測速程式庫 1.17.0（MIT） |
| `tests/` | 單元測試與測試用資料 |
| `dev/` | 開發用頁面 |
