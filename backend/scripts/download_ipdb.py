"""下載 DB-IP Lite 免費 IP 資料庫（縣市＋電信業者），存到 backend/data/。

DB-IP Lite 授權：CC BY 4.0，網頁上必須附上 DB-IP 的來源連結。
每月初更新一次，這個腳本會先試本月的檔案，找不到再試上個月。

用法（在 WhereLag 資料夾執行）：
    backend/.venv/bin/python backend/scripts/download_ipdb.py
部署到 Render 時，也會在建置階段執行這個腳本（檔案太大，不放進 git）。
"""

import datetime as dt
import gzip
import shutil
import ssl
import sys
import urllib.error
import urllib.request
from pathlib import Path

import certifi  # 用 certifi 的憑證清單：macOS 上 python.org 版的 Python 預設找不到系統憑證

DATA_DIR = Path(__file__).resolve().parent.parent / "data"
BASE_URL = "https://download.db-ip.com/free"
DATABASES = {
    "city": "dbip-city-lite-{month}.mmdb.gz",
    "asn": "dbip-asn-lite-{month}.mmdb.gz",
}


def candidate_months(today: dt.date) -> list[str]:
    """本月與上個月，格式 YYYY-MM。"""
    first = today.replace(day=1)
    previous = first - dt.timedelta(days=1)
    return [first.strftime("%Y-%m"), previous.strftime("%Y-%m")]


def download(url: str, target: Path) -> None:
    """下載 .gz 檔並解壓縮到 target；先寫到暫存檔，成功後才取代舊檔。"""
    tmp = target.with_suffix(target.suffix + ".part")
    request = urllib.request.Request(url, headers={"User-Agent": "WhereLag-ipdb-downloader"})
    context = ssl.create_default_context(cafile=certifi.where())
    with urllib.request.urlopen(request, timeout=120, context=context) as response, gzip.open(response) as gz, open(tmp, "wb") as out:
        shutil.copyfileobj(gz, out)
    tmp.replace(target)


def main() -> int:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    for month in candidate_months(dt.date.today()):
        try:
            for kind, pattern in DATABASES.items():
                url = f"{BASE_URL}/{pattern.format(month=month)}"
                target = DATA_DIR / f"dbip-{kind}-lite.mmdb"
                print(f"下載 {url}")
                download(url, target)
                print(f"  → {target.name}（{target.stat().st_size / 1e6:.1f} MB）")
        except urllib.error.HTTPError as err:
            print(f"  {month} 的檔案還沒發布（HTTP {err.code}），改試上個月")
            continue
        (DATA_DIR / "VERSION.txt").write_text(f"{month}\n", encoding="utf-8")
        print(f"完成，資料版本 {month}")
        return 0
    print("下載失敗：本月和上個月的檔案都找不到", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
