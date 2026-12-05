# WhereLag 後端

Python FastAPI。負責：儲存檢測結果、用離線 IP 資料庫查電信業者與縣市（不存 IP）。
診斷規則在前端計算（`frontend/js/diagnosis.js`），後端只儲存規則版本、總分、診斷代碼、把握程度，並檢查格式。
引導重測（`frontend/js/retest.js`）會多送 `retest`：第一次檢測的分享代碼、做了什麼動作、有沒有明顯變好；
後端用分享代碼找到第一次檢測並連結（`parent_id`），找不到就不連結。
M5 加上「和別人比」與公開統計：呼叫 Cloudflare Radar API（token 只放在後端）、計算本站使用者的中位數，
個別紀錄保存 90 天後先彙整成每日統計再刪除。規則見 `docs/比較規則.md`。
M6 加上持續觀察：前端在 1／3／10 分鐘內每秒量一次延遲並自己算出結論，後端儲存每秒的延遲、結論代碼和摘要，
檢查格式（例如每個網站的秒數要剛好等於觀察的秒數），同樣保存 90 天。

## 本機執行

需要 Python 3.12 以上。以下指令都在 `backend` 資料夾執行。

```bash
python3 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/python scripts/download_ipdb.py
cp .env.example .env   # 再把 Cloudflare API token 貼進 .env（可以不填，只是沒有 Radar 比較）
.venv/bin/uvicorn app.main:create_app --factory --port 8000 --no-access-log
```

- `--no-access-log`：uvicorn 的存取紀錄會印出使用者 IP，我們承諾不保存 IP，所以關掉（`create_app` 也會直接關掉 `uvicorn.access`，忘了加這個參數也不會寫下 IP）
- 本機開發時資料存在 `backend/wherelag.db`（SQLite），刪掉就會重建。新增的資料表（例如 M6 的 `observations`）和舊資料表新增的「可以是空值」的欄位（例如 M7 的 `started_at`、`round_hash`）啟動時會自動補上，不用刪；改名、改型別這類變動目前沒有資料庫遷移工具，要刪掉重建（正式上線後要改用 Alembic）
- 前端在 `http://localhost:8765` 或 `http://127.0.0.1:8765` 開啟時，會自動連到 `http://127.0.0.1:8000`
- API 文件：<http://127.0.0.1:8000/api/docs>

## 測試

```bash
.venv/bin/python -m pytest
```

測試用暫存的 SQLite、假的 IP 查詢和存下來的 Cloudflare Radar 回應（`tests/fixtures/radar/`），不需要網路，也不需要 token。如果已經下載 DB-IP 資料庫，會多跑一個查詢真實資料的測試。

## API

| 方法 | 路徑 | 說明 |
|---|---|---|
| GET | `/api/health` | 健康檢查；前端開頁時會先呼叫，把休眠中的 Render 叫醒 |
| POST | `/api/measurements` | 儲存一次檢測結果，回傳 `share_id`、電信業者、地區；重測用 `retest.parent_share_id` 連到第一次檢測 |
| POST | `/api/observations` | 儲存一次持續觀察（每秒延遲、「剛剛卡了」的秒數、結論、結束時的測速、`started_ago_ms`）；用 `measurement_share_id` 連到那一次檢測，回傳格式和上面一樣 |
| GET | `/api/measurements/{share_id}/compare` | 和別人比：同電信的 Radar 測速分布（`radar`）、電信業者現在是否正常（`isp_now`）、本站同電信使用者（`site`） |
| GET | `/api/share/{share_id}` | 分享頁（M7）：任何一次檢測或持續觀察的分享代碼都回傳整輪 `{ schema_version, truncated, tests, observations }`，只有可以公開的欄位（見 `app/share.py`）；一輪最多回傳第一次檢測和最近 19 次重測、最近 10 次持續觀察，超過時 `truncated: true`；超過 90 天回 404；瀏覽器快取 1 分鐘 |
| GET | `/api/stats` | 公開統計頁：台灣主要電信（`radar`）與本站使用者（`site`，含持續觀察的結論分布 `site.observations`）；瀏覽器可快取 5 分鐘 |
| GET | `/api/test/slow` | 實驗用：等 0.8 秒才回 204，用來重現「只有某個網站很慢」（M9） |

`POST /api/measurements` 回應範例：

```json
{
  "share_id": "m9dUeCMRtvA7",
  "created_at": "2026-12-03T04:48:15.829358Z",
  "isp": { "asn": 3462, "name": "中華電信" },
  "region": { "country_code": "TW", "country": "臺灣", "name": "高雄市", "approximate": true }
}
```

錯誤：資料格式不對回 422、同一 IP 一小時內儲存超過上限回 429（檢測和持續觀察一起算）、資料超過 64 KB 回 413、找不到分享代碼回 404。Radar 暫時拿不到資料時不會回錯誤，而是在回應裡標示 `"status": "unavailable"`。

「同一輪」的連結（M7）：前端每一輪隨機產生密鑰，儲存時一起送 `round_token`，後端只存 SHA-256（`round_hash`）。重測和持續觀察要帶同一把密鑰才連得到那次檢測；分享連結裡只有分享代碼、沒有密鑰，所以拿到連結的人沒辦法把資料加進別人的結果。

## 設定（環境變數）

本機開發可以寫在 `backend/.env`（範本是 `.env.example`；`.env` 不會進 Git），真正的環境變數優先。

| 變數 | 說明 | 預設值 |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | Cloudflare Radar API token（只要讀取 Radar 的權限）；沒設定時不做 Radar 比較 | 不設定 |
| `DATABASE_URL` | 資料庫連線字串（Neon 的 `postgres://…` 可以直接貼） | `backend/wherelag.db`（SQLite） |
| `IPDB_DIR` | DB-IP 檔案的資料夾 | `backend/data` |
| `RATE_LIMIT_PER_HOUR` | 同一 IP 每小時最多儲存幾次（0 代表不限制） | 120 |
| `CORS_ORIGINS` | 允許呼叫 API 的網頁來源，逗號分隔 | 本機的 8765 埠 |
| `CLIENT_IP_HEADER` | 在代理伺服器後面時，從哪個標頭讀使用者 IP（Render 上用 `cf-connecting-ip`） | 不設定 |
| `DEV_PUBLIC_IP_LOOKUP` | 連線來源是本機時，改查本機的對外 IP（本機開發才查得到電信業者） | 1 |

## 部署（Render）

依 repo 根目錄的 `render.yaml` 建立（Render 網站 → New → Blueprint → 選這個 repo）：免費方案、新加坡，
建置時安裝套件並下載 DB-IP 資料庫，用 `uvicorn … --host 0.0.0.0 --port $PORT --no-access-log` 啟動，健康檢查是 `/api/health`。
推送到 `main` 時自動重新部署（只有 `backend` 資料夾有改動才會）。

- `DATABASE_URL`（Neon 的連線字串）和 `CLOUDFLARE_API_TOKEN` 是祕密，第一次建立時在 Render 網頁上填，不放進 repo
- `CLIENT_IP_HEADER=cf-connecting-ip`：Render 的公開服務都經過 Cloudflare，這個標頭由 Cloudflare 填入，使用者自己送的會被擋下；
  `X-Forwarded-For` 最左邊的值使用者可以偽造，不用
- 檔案系統不會保留（重新部署、休眠後就清掉），所以資料一定要放在 Neon；IP 資料庫每次建置重新下載
- 閒置 15 分鐘會休眠，下一個請求要等約 1 分鐘；前端打開網頁時會先呼叫 `/api/health` 叫醒它

## 程式結構

| 檔案 | 內容 |
|---|---|
| `app/main.py` | API、取得使用者 IP、請求大小限制 |
| `app/config.py` | 讀取環境變數 |
| `app/db.py` | 資料表定義（SQLAlchemy）；啟動時建立新資料表、補上舊資料表缺少的可空值欄位（`add_missing_columns`） |
| `app/schemas.py` | 前端送來的資料格式與檢查規則（pydantic） |
| `app/iplookup.py` | DB-IP 查詢、縣市與電信業者中文對照 |
| `app/ratelimit.py` | 儲存次數限制（記憶體裡只放 IP 的雜湊值） |
| `app/useragent.py` | 判斷裝置類型與瀏覽器種類 |
| `app/radar.py` | Cloudflare Radar：呼叫 API、資料庫快取、分布的中位數與百分位、電信業者現在是否正常 |
| `app/stats.py` | 和本站使用者比、公開統計頁的本站部分 |
| `app/retention.py` | 90 天保存期限：檢測和持續觀察都先彙整成每日統計再刪除 |
| `app/share.py` | 分享連結：用分享代碼找出整輪，整理成可以公開的資料 |
| `app/sites.py` | 對照網站的名稱清單、自訂網址的網域檢查（分享頁不能顯示別人寫入的文字） |
| `scripts/download_ipdb.py` | 下載 DB-IP 資料庫 |
| `tests/` | 自動測試（`test_observations.py` 是持續觀察、`test_share.py` 是分享連結） |

## 隱私

- 資料表沒有 IP 欄位；IP 只在處理請求的當下用來查電信業者、縣市和計算次數，用完就丟
- 次數限制的計數只在記憶體裡，存的是「IP＋隨機鹽」的雜湊值，重新啟動就清空
- 自訂網址只存網域名稱
- 只存粗略的裝置類型和瀏覽器種類，不存完整 User-Agent
- 個別檢測紀錄和持續觀察紀錄保存 90 天，之後只留每日統計（次數、中位數、結論分布）
- 呼叫 Cloudflare Radar 時只送電信業者代碼（ASN）和國家，不送任何使用者的資料
- 分享連結的回應不含 IP（本來就沒存）、資料庫編號、其他紀錄的分享代碼、密鑰的雜湊、瀏覽器種類、測速錯誤訊息的內容、對照網站的網址；超過 90 天的紀錄就算還沒清掉也回 404（「和別人比」也一樣）
- 分享頁會顯示存下來的文字，所以不用前端送來的網站名稱：固定清單的網站用 `app/sites.py` 的名稱（要和前端 `config.js` 的 `SITE_TARGETS` 一致，測試會檢查），不認得的不存；自訂網址只留像網域的名稱（英數字、連字號、底線、點），區網和本機位址不存。分享時對舊紀錄也重新套用
