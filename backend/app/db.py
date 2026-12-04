"""資料庫：資料表定義與連線。

本機開發用 SQLite（一個檔案），正式上線用 Neon 的 PostgreSQL；兩者用同一套 SQLAlchemy 程式。
資料表在後端啟動時自動建立（create_all）。create_all 只會建立還沒有的資料表、不會修改已經有的資料表，
所以舊資料表只能「加可以是空值的新欄位」：啟動時 add_missing_columns 會自動補上（M7 的 started_at、round_hash）。
改名、改型別、加不能是空值的欄位，要另外加上 Alembic 做資料庫遷移。

隱私：資料表裡沒有 IP 欄位。電信業者、縣市是用 IP 查出來之後才存，IP 本身用完就丟掉。
"""

from datetime import date, datetime

from sqlalchemy import (
    JSON, Boolean, Date, DateTime, Float, ForeignKey, Integer, String, UniqueConstraint, create_engine, inspect, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

# PostgreSQL 用 JSONB（之後做統計時可以直接查詢 JSON 內容），SQLite 用一般的 JSON
JsonType = JSON().with_variant(JSONB(), "postgresql")


class Base(DeclarativeBase):
    pass


class Measurement(Base):
    """一次檢測一筆紀錄。"""

    __tablename__ = "measurements"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    share_id: Mapped[str] = mapped_column(String(16), unique=True, index=True)  # 分享連結用的隨機代碼
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)  # 伺服器收到的時間（UTC）
    schema_version: Mapped[int] = mapped_column(Integer)
    app_version: Mapped[str] = mapped_column(String(20))

    # 使用者的選擇
    symptom: Mapped[str] = mapped_column(String(32))
    connection_type: Mapped[str] = mapped_column(String(16))
    custom_host: Mapped[str | None] = mapped_column(String(255))  # 自訂網址只存網域名稱，不存路徑
    plan_mbps: Mapped[int | None] = mapped_column(Integer)  # 使用者選填的方案速度

    # 由 IP 查出來的資訊（不存 IP）
    isp_asn: Mapped[int | None] = mapped_column(Integer, index=True)
    isp_name: Mapped[str | None] = mapped_column(String(120))
    country_code: Mapped[str | None] = mapped_column(String(2))
    region: Mapped[str | None] = mapped_column(String(16))  # 縣市

    # 由 User-Agent 判斷的粗略分類
    device_type: Mapped[str | None] = mapped_column(String(16))
    browser: Mapped[str | None] = mapped_column(String(16))

    # 速度與延遲（Mbps、毫秒）
    download_mbps: Mapped[float | None] = mapped_column(Float)
    upload_mbps: Mapped[float | None] = mapped_column(Float)
    latency_idle_ms: Mapped[float | None] = mapped_column(Float)
    jitter_idle_ms: Mapped[float | None] = mapped_column(Float)
    latency_loaded_down_ms: Mapped[float | None] = mapped_column(Float)
    jitter_loaded_down_ms: Mapped[float | None] = mapped_column(Float)
    latency_loaded_up_ms: Mapped[float | None] = mapped_column(Float)
    jitter_loaded_up_ms: Mapped[float | None] = mapped_column(Float)

    # 其他量測細節（JSON）
    cloudflare_scores: Mapped[dict | None] = mapped_column(JsonType)
    sites: Mapped[list] = mapped_column(JsonType)
    meta: Mapped[dict] = mapped_column(JsonType)

    # 診斷結果（在前端計算，見 frontend/js/diagnosis.js）
    rules_version: Mapped[str | None] = mapped_column(String(10))
    score: Mapped[int | None] = mapped_column(Integer)
    diagnosis_code: Mapped[str | None] = mapped_column(String(40), index=True)
    confidence: Mapped[str | None] = mapped_column(String(16))

    # 引導重測（M4）：第一次檢測的 id、使用者做了什麼動作、和上一次比有沒有明顯變好
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("measurements.id"), index=True)
    retest_action: Mapped[str | None] = mapped_column(String(40))
    retest_improved: Mapped[bool | None] = mapped_column(Boolean)

    # 這一輪的密鑰（前端每一輪隨機產生，不會出現在分享連結裡）的 SHA-256（M7）。
    # 重測、持續觀察要帶同一把密鑰才連得進這一輪，拿到分享連結的人沒辦法往別人的結果裡加資料。
    round_hash: Mapped[str | None] = mapped_column(String(64))


class Observation(Base):
    """一次持續觀察（M6）一筆紀錄：開著網頁 1／3／10 分鐘，每秒量一次延遲。

    每秒的延遲存成 JSON（3 分鐘約 3 KB）。結論和摘要在前端計算（見 frontend/js/observe.js）。
    """

    __tablename__ = "observations"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    share_id: Mapped[str] = mapped_column(String(16), unique=True, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)  # 伺服器收到的時間（UTC）
    schema_version: Mapped[int] = mapped_column(Integer)
    app_version: Mapped[str] = mapped_column(String(20))
    rules_version: Mapped[str] = mapped_column(String(10))
    # 觀察前最後一次檢測（開始時的速度沿用它）；那次沒存成功就是 None
    measurement_id: Mapped[int | None] = mapped_column(ForeignKey("measurements.id"), index=True)

    symptom: Mapped[str] = mapped_column(String(32))
    connection_type: Mapped[str] = mapped_column(String(16))
    duration_s: Mapped[int] = mapped_column(Integer)   # 選的長度：60、180、600
    elapsed_s: Mapped[int] = mapped_column(Integer)    # 實際觀察了幾秒（可以提前結束）
    interval_ms: Mapped[int] = mapped_column(Integer)
    # 開始觀察的時間（UTC，M7）：用伺服器時間減掉前端送來的「幾毫秒前開始」，不受使用者電腦時鐘不準影響。
    # 分享頁的時間軸要用；M7 以前的紀錄是 None
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    # 由 IP 查出來的資訊（不存 IP）、由 User-Agent 判斷的粗略分類
    isp_asn: Mapped[int | None] = mapped_column(Integer, index=True)
    isp_name: Mapped[str | None] = mapped_column(String(120))
    country_code: Mapped[str | None] = mapped_column(String(2))
    region: Mapped[str | None] = mapped_column(String(16))
    device_type: Mapped[str | None] = mapped_column(String(16))
    browser: Mapped[str | None] = mapped_column(String(16))

    # 結論和摘要
    conclusion_code: Mapped[str] = mapped_column(String(40), index=True)
    baseline_ms: Mapped[float | None] = mapped_column(Float)   # 延遲的中位數
    p95_ms: Mapped[float | None] = mapped_column(Float)
    spike_count: Mapped[int] = mapped_column(Integer)
    spike_seconds: Mapped[int] = mapped_column(Integer)
    drop_count: Mapped[int] = mapped_column(Integer)
    drop_seconds: Mapped[int] = mapped_column(Integer)
    longest_drop_s: Mapped[int] = mapped_column(Integer)
    missing_seconds: Mapped[int] = mapped_column(Integer)      # 網頁被暫停、沒量到的秒數
    marks_count: Mapped[int] = mapped_column(Integer)          # 按了幾次「剛剛卡了」
    marks_matched: Mapped[int] = mapped_column(Integer)        # 其中幾次同時量到延遲飆高或斷線
    site_issues: Mapped[list] = mapped_column(JsonType)        # 只有某個網站有問題：網站 id 的清單

    # 原始資料：{網站 id: [每秒的延遲（毫秒）；-1 是沒回應；null 是沒量到]}、按「剛剛卡了」的秒數、結束時的測速
    samples: Mapped[dict] = mapped_column(JsonType)
    marks: Mapped[list] = mapped_column(JsonType)
    end_speed: Mapped[dict | None] = mapped_column(JsonType)

    round_hash: Mapped[str | None] = mapped_column(String(64))  # 同 Measurement.round_hash


class RadarCache(Base):
    """Cloudflare Radar 回應的快取：同一個查詢在有效期限內不重複呼叫 API。

    存在資料庫（不是記憶體），因為 Render 免費方案閒置會休眠，重新啟動後記憶體會清空。
    """

    __tablename__ = "radar_cache"

    key: Mapped[str] = mapped_column(String(300), primary_key=True)  # 查詢路徑加參數
    data: Mapped[dict] = mapped_column(JsonType)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class DailyStat(Base):
    """超過 90 天的檢測紀錄刪除前，先彙整成每日統計（只有數字，沒有個別紀錄）。"""

    __tablename__ = "daily_stats"
    __table_args__ = (UniqueConstraint("day", "isp_asn", "region", "connection_type"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    day: Mapped[date] = mapped_column(Date, index=True)  # 台灣時間的日期
    isp_asn: Mapped[int | None] = mapped_column(Integer)
    isp_name: Mapped[str | None] = mapped_column(String(120))
    region: Mapped[str | None] = mapped_column(String(16))
    connection_type: Mapped[str] = mapped_column(String(16))
    count: Mapped[int] = mapped_column(Integer)          # 全部檢測（含重測）
    first_count: Mapped[int] = mapped_column(Integer)    # 第一次檢測（不含重測、不含量測不完整）
    # 以下是「第一次檢測」的中位數
    median_download_mbps: Mapped[float | None] = mapped_column(Float)
    median_upload_mbps: Mapped[float | None] = mapped_column(Float)
    median_latency_ms: Mapped[float | None] = mapped_column(Float)
    median_bloat_ms: Mapped[float | None] = mapped_column(Float)
    diagnosis_counts: Mapped[dict] = mapped_column(JsonType)  # {診斷代碼: 次數}（第一次檢測）
    retest_counts: Mapped[dict] = mapped_column(JsonType)     # {重測動作: {"count": 次數, "improved": 明顯變好的次數}}


class DailyObservationStat(Base):
    """超過 90 天的觀察紀錄刪除前，先彙整成每日統計（只有次數）。"""

    __tablename__ = "daily_observation_stats"
    __table_args__ = (UniqueConstraint("day", "isp_asn", "region", "connection_type"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    day: Mapped[date] = mapped_column(Date, index=True)  # 台灣時間的日期
    isp_asn: Mapped[int | None] = mapped_column(Integer)
    isp_name: Mapped[str | None] = mapped_column(String(120))
    region: Mapped[str | None] = mapped_column(String(16))
    connection_type: Mapped[str] = mapped_column(String(16))
    count: Mapped[int] = mapped_column(Integer)
    conclusion_counts: Mapped[dict] = mapped_column(JsonType)  # {結論代碼: 次數}


class AppState(Base):
    """後端自己用的小型設定值，例如上次清理舊資料的日期。"""

    __tablename__ = "app_state"

    key: Mapped[str] = mapped_column(String(64), primary_key=True)
    value: Mapped[str] = mapped_column(String(255))


def make_engine(database_url: str):
    if database_url.startswith("sqlite"):
        # SQLite 預設只允許建立連線的執行緒使用；FastAPI 會在不同執行緒處理請求，所以要關掉這個檢查
        return create_engine(database_url, connect_args={"check_same_thread": False})
    # Neon 閒置 5 分鐘會暫停，pool_pre_ping 會先確認連線還活著，斷掉就自動重連
    return create_engine(database_url, pool_pre_ping=True, pool_size=5, max_overflow=5)


def make_session_factory(engine) -> sessionmaker:
    return sessionmaker(bind=engine, expire_on_commit=False)


def add_missing_columns(engine) -> list[str]:
    """舊資料表缺少的欄位（之後才加進程式的）用 ALTER TABLE 補上，回傳補了哪些（「資料表.欄位」）。

    只補「可以是空值、沒有預設值、沒有外鍵和索引」的欄位：舊的紀錄這個欄位就是空值，不需要搬資料。
    其他種類的欄位補不了，直接停止啟動並說明原因（要用 Alembic 做資料庫遷移），避免程式和資料表不一致。
    """
    existing = inspect(engine)
    tables = set(existing.get_table_names())
    quote = engine.dialect.identifier_preparer.quote
    added = []
    for table in Base.metadata.sorted_tables:
        if table.name not in tables:
            continue  # create_all 剛建立的資料表，欄位一定齊全
        have = {c["name"] for c in existing.get_columns(table.name)}
        for column in table.columns:
            if column.name in have:
                continue
            if not column.nullable or column.foreign_keys or column.index or column.default is not None \
                    or column.server_default is not None:
                raise RuntimeError(f"資料表 {table.name} 缺少欄位 {column.name}，這種欄位沒辦法自動補上，請用 Alembic 遷移資料庫。")
            column_type = column.type.compile(dialect=engine.dialect)
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {quote(table.name)} ADD COLUMN {quote(column.name)} {column_type}"))
            added.append(f"{table.name}.{column.name}")
    return added


def init_db(engine) -> None:
    Base.metadata.create_all(engine)
    add_missing_columns(engine)
