# WhereLag

找出你的網路卡在哪裡。　[English](README.en.md)

**網址：<https://limerence0z3.github.io/WhereLag/>**

Speedtest 告訴你網路多快，WhereLag 告訴你**為什麼慢、該怎麼辦**：
選你遇到的情況（網頁開很慢、影片一直緩衝、遊戲 lag…），量完速度和各網站的延遲，用白話說明問題比較可能卡在哪裡——
你的裝置和 Wi-Fi、家裡的網路、電信業者，還是某個網站自己——並建議下一步。

不用登入、不用 cookie，也不保存你的 IP。

## 功能

- **檢測與診斷**：Cloudflare 測速（下載、上傳、延遲、下載和上傳時的延遲）加上 7 個常用網站的延遲對照，
  依你選的情況算出總分、卡在哪、原因、建議和把握程度
- **照建議重測**：例如「走到路由器旁邊」「改接網路線」「改用手機行動網路」，一次只改一個條件，前後比較看問題在哪
- **持續觀察**：時好時壞時，每秒量一次延遲（1／3／10 分鐘），標出延遲飆高和斷線的時間，可以按「剛剛卡了」做記號
- **比較**：和同電信的使用者比（Cloudflare Radar 公開資料）、和你自己之前的結果比（存在你的瀏覽器）、公開的網路統計頁
- **分享連結**：把整輪檢測傳給家人或電信客服，90 天後失效

## 架構

```text
瀏覽器（GitHub Pages：純 HTML、CSS、JavaScript，不需要建置）
 ├─ 測速：Cloudflare speedtest 程式庫 → speed.cloudflare.com
 ├─ 各網站延遲：瀏覽器直接連 Google、YouTube、蝦皮、PTT…
 ├─ 診斷規則：在瀏覽器裡算（frontend/js/diagnosis.js）
 └─ API：Render（Python FastAPI，新加坡）
      ├─ DB-IP Lite：用 IP 查電信業者和縣市（離線查詢，IP 用完就丟）
      ├─ Cloudflare Radar API：同電信的測速分布、現在是否正常
      └─ Neon PostgreSQL（新加坡）：匿名的檢測結果，保存 90 天後只留每日統計
```

| 資料夾或檔案 | 內容 |
|---|---|
| `frontend/` | 網頁（說明見 [frontend/README.md](frontend/README.md)） |
| `backend/` | 後端 API（說明見 [backend/README.md](backend/README.md)） |
| `docs/` | 設計文件：[診斷規則](docs/診斷規則.md)、[比較規則](docs/比較規則.md)、[M0 技術驗證](docs/m0-技術驗證.md)、[AI 開發紀錄](docs/ai-log.md) |
| `spikes/m0/` | 開發前的技術驗證頁 |
| `render.yaml` | Render 的部署設定 |
| `.github/workflows/` | 自動測試、發布網頁 |

## 在本機執行

需要 Python 3.12 以上和 Node.js（只用來跑前端測試）。

```bash
# 後端（在 backend 資料夾）
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python scripts/download_ipdb.py      # 下載 IP 資料庫（約 135 MB）
.venv/bin/uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8000 --no-access-log

# 網頁（在 WhereLag 資料夾，另開一個終端機）
python3 -m http.server 8765 --bind 127.0.0.1
```

打開 <http://127.0.0.1:8765/frontend/index.html>，網頁會自動連到本機的後端。
Cloudflare Radar 的比較需要 API token（放在 `backend/.env`，範本見 `backend/.env.example`），沒有也能用。

## 測試

```bash
cd frontend && node --test tests/*.test.js          # 前端
cd backend && .venv/bin/python -m pytest            # 後端
```

推送到 GitHub 時也會自動跑（`.github/workflows/tests.yml`）。

## 部署

- **網頁**：推送到 `main` 時，GitHub Actions 先跑前端測試，再把 `frontend/` 發布到 GitHub Pages
- **後端**：Render 依 `render.yaml` 建立（New → Blueprint），推送到 `main` 時自動重新部署；
  資料庫連線字串（`DATABASE_URL`）和 Cloudflare token（`CLOUDFLARE_API_TOKEN`）在 Render 的網頁上填，不放進 repo
- **資料庫**：Neon 免費方案，後端第一次啟動時自動建立資料表

免費方案的後端閒置 15 分鐘會休眠，下一次要等約 1 分鐘喚醒；網頁一打開就會先叫醒它，通常檢測完時已經醒了。

## 隱私

- 檢測結果匿名儲存，用來做統計和「和別人比」；**不存 IP**（只在收到結果的當下用來查電信業者和縣市）
- 個別結果保存 90 天，之後只留每日統計
- 測速結果也會傳給 Cloudflare；量各網站延遲時，那些網站看得到你的 IP（和平常上網一樣）

完整說明見網站上的「[隱私與資料來源](https://limerence0z3.github.io/WhereLag/privacy.html)」。

## 開發方式

網際網路應用研究課程的期末專題。開發時使用 Claude Code（Claude Opus 5.5）協助寫程式、審查和測試，
主要的 prompt 和 AI 做了什麼記錄在 [docs/ai-log.md](docs/ai-log.md)。

## 授權

- WhereLag 的程式碼：[MIT](LICENSE)
- [Cloudflare speedtest](https://github.com/cloudflare/speedtest)（`frontend/vendor/`，未修改）：MIT
- [IP Geolocation by DB-IP](https://db-ip.com)（部署時下載，不在 repo 裡）：CC BY 4.0
- [Cloudflare Radar](https://radar.cloudflare.com) 的資料：CC BY-NC 4.0
