# @cloudflare/speedtest 1.17.0（第三方程式庫）

這個資料夾是 Cloudflare 的開源測速程式庫，原封不動放進專案，網頁直接從這裡載入，不依賴外部 CDN。

- 來源：npm 套件 `@cloudflare/speedtest` 1.17.0（2026-11-09 發布）
- 原始碼：https://github.com/cloudflare/speedtest
- 授權：MIT，見同資料夾的 `LICENSE`
- 檔案：`speedtest.js` 取自套件裡的 `dist/speedtest.js`，沒有修改
- 套件檢查碼（npm registry 的 shasum，已比對一致）：`99753041071219275c9aa6caf374368e46bb68f0`

注意：這個程式庫測完會把結果送到 `https://speed.cloudflare.com/__results`，Cloudflare 用來計算整體網路品質統計。WhereLag 保留這個行為，並在網頁的隱私說明中告知使用者。

升級版本時：換掉 `speedtest.js` 和 `LICENSE`，把資料夾名稱和本文件的版本號、檢查碼一起更新。
