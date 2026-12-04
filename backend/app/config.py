"""後端設定：全部從環境變數讀取，沒設定就用本機開發用的預設值。

| 環境變數 | 說明 | 預設值 |
|---|---|---|
| DATABASE_URL | 資料庫連線字串（Neon 給的 postgres://… 也可以直接貼） | backend/wherelag.db（SQLite） |
| IPDB_DIR | DB-IP 資料庫檔案的資料夾 | backend/data |
| RATE_LIMIT_PER_HOUR | 同一個 IP 每小時最多可以儲存幾次結果 | 120 |
| CORS_ORIGINS | 允許呼叫 API 的網頁來源，用逗號分隔 | 本機的 http://localhost:8765、http://127.0.0.1:8765 |
| CLIENT_IP_HEADER | 部署在代理伺服器後面時，從哪個標頭讀使用者 IP。Render 上用 cf-connecting-ip（由 Cloudflare 填入，使用者偽造會被擋；見 render.yaml） | 不設定（直接用連線來源） |
| DEV_PUBLIC_IP_LOOKUP | 本機開發時，連線來源是 127.0.0.1，查不到電信業者；設 1 會改查本機的對外 IP | 1 |
| CLOUDFLARE_API_TOKEN | Cloudflare Radar API token（權限：Read Cloudflare Radar data）；沒設定就不顯示 Radar 比較 | 不設定 |

本機開發時，可以把這些變數寫在 backend/.env（不會上傳 GitHub，範本見 .env.example）。
已經在環境變數裡設定的值優先，.env 不會覆蓋。
"""

import os
from dataclasses import dataclass, field
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent.parent

DEFAULT_CORS_ORIGINS = "http://localhost:8765,http://127.0.0.1:8765"


def normalize_database_url(url: str) -> str:
    """把 postgres:// 或 postgresql:// 改成 SQLAlchemy 使用 psycopg 3 的寫法。"""
    for prefix in ("postgres://", "postgresql://"):
        if url.startswith(prefix):
            return "postgresql+psycopg://" + url[len(prefix):]
    return url


def load_env_file(path: Path) -> None:
    """讀取 KEY=VALUE 格式的 .env 檔，放進環境變數（已經存在的不覆蓋）。

    格式很單純，所以自己寫，不另外安裝套件：忽略空行和 # 開頭的註解，值前後的空白和引號會去掉。
    """
    if not path.is_file():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and value:
            os.environ.setdefault(key, value)


def _env_bool(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


@dataclass(frozen=True)
class Settings:
    database_url: str = f"sqlite:///{BACKEND_DIR / 'wherelag.db'}"
    ipdb_dir: Path = BACKEND_DIR / "data"
    rate_limit_per_hour: int = 120
    cors_origins: list[str] = field(default_factory=lambda: DEFAULT_CORS_ORIGINS.split(","))
    client_ip_header: str | None = None
    dev_public_ip_lookup: bool = True
    max_body_bytes: int = 64 * 1024  # 一筆檢測結果約 5 KB，64 KB 已經很寬鬆
    # repr=False：印出設定時不要顯示 token
    cloudflare_api_token: str | None = field(default=None, repr=False)


def load_settings() -> Settings:
    """從環境變數（和 backend/.env）建立設定。"""
    load_env_file(BACKEND_DIR / ".env")
    defaults = Settings()
    origins = os.environ.get("CORS_ORIGINS", DEFAULT_CORS_ORIGINS)
    header = os.environ.get("CLIENT_IP_HEADER", "").strip().lower() or None
    return Settings(
        database_url=normalize_database_url(os.environ.get("DATABASE_URL", defaults.database_url)),
        ipdb_dir=Path(os.environ.get("IPDB_DIR", defaults.ipdb_dir)),
        rate_limit_per_hour=int(os.environ.get("RATE_LIMIT_PER_HOUR", defaults.rate_limit_per_hour)),
        cors_origins=[o.strip() for o in origins.split(",") if o.strip()],
        client_ip_header=header,
        dev_public_ip_lookup=_env_bool("DEV_PUBLIC_IP_LOOKUP", defaults.dev_public_ip_lookup),
        cloudflare_api_token=os.environ.get("CLOUDFLARE_API_TOKEN", "").strip() or None,
    )
