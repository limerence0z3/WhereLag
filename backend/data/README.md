# IP 資料庫（DB-IP Lite）

這個資料夾放後端用來查「電信業者」和「縣市」的離線資料庫。檔案很大（約 135 MB），不放進 Git，用腳本下載：

```bash
backend/.venv/bin/python backend/scripts/download_ipdb.py
```

| 檔案 | 內容 | 大小（2026-12 版） |
|---|---|---|
| `dbip-city-lite.mmdb` | IP → 國家、城市、經緯度 | 約 125 MB |
| `dbip-asn-lite.mmdb` | IP → ASN（自治系統編號）、業者英文名稱 | 約 10 MB |
| `VERSION.txt` | 資料版本（年-月） | — |

- 來源：<https://db-ip.com/db/lite.php>，每月初更新
- 授權：CC BY 4.0，網頁上必須附上 `IP Geolocation by DB-IP` 連結（已放在網頁頁尾）

## 2026-12 版資料檢查結果

用來決定怎麼把資料轉成中文（檢查方式：逐筆讀取資料庫，統計國家是 TW 的紀錄）。

- 台灣共 64,933 筆網段。一級行政區（subdivision）幾乎都只寫 `Taiwan`（53,818 筆），少數是 `Taipei`、`Kaohsiung`，**無法用來分縣市**
- 城市（city）共 140 個名稱，有些是縣市（Taichung），有些是區或村里（Neihu District、Buzi），其中 `Taipei` 就占了 33,220 筆。
  程式依每個名稱的經緯度對照到縣市（`app/iplookup.py` 的 `CITY_TO_COUNTY`），位置在縣市交界、無法確定的不對照
- 資料庫沒有繁體中文名稱；電信業者的中文名稱由我們對照（`ISP_NAMES_ZH`）
- 台灣網段最多的業者：中華電信 AS3462、中華電信行動網路 AS17421、遠傳 AS9674、台灣大哥大 AS24158、台灣固網 AS9924

IP 定位本來就不準（例如很多中華電信的 IP 都被定在臺北），所以網頁上標示「依 IP 推估，可能不準」。
