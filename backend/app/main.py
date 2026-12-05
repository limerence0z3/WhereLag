"""WhereLag 後端（FastAPI）。

API：
- GET  /api/health                         健康檢查；前端開頁時會先呼叫一次，把休眠中的 Render 叫醒
- POST /api/measurements                   儲存一次檢測結果，回傳電信業者、縣市（依 IP 推估）與分享代碼
- POST /api/observations                   儲存一次持續觀察（M6），回傳格式同上
- GET  /api/measurements/{share_id}/compare 和同電信的使用者比（Cloudflare Radar、本站使用者）
- GET  /api/share/{share_id}               分享頁（M7）：整輪的檢測、重測、持續觀察（只有可以公開的欄位）
- GET  /api/stats                          公開統計頁的資料
- GET  /api/test/slow                      實驗用：故意等一下才回應的網址（M9「單一網站慢」情境）

啟動（在 backend 資料夾）：
    .venv/bin/uvicorn app.main:create_app --factory --port 8000 --no-access-log
uvicorn 的存取紀錄會印出使用者 IP，而我們承諾不保存 IP：除了 --no-access-log，create_app 也會直接關掉存取紀錄，
部署時忘了加這個參數也不會寫下 IP。
"""

import asyncio
import hashlib
import ipaddress
import json
import logging
import secrets
import ssl
import threading
import time
import urllib.request
from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone

import certifi
from fastapi import BackgroundTasks, FastAPI, HTTPException, Path, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from sqlalchemy import select, text

from . import __version__, radar, share, stats, useragent
from .config import Settings, load_settings
from .db import Measurement, Observation, init_db, make_engine, make_session_factory
from .iplookup import IpInfo, IpLookup
from .ratelimit import RateLimiter
from .retention import Retention, cutoff_of
from .schemas import SHARE_ID, IspOut, MeasurementCreated, MeasurementIn, ObservationIn, RegionOut
from .sites import stored_sites

SHARE_ID_PATTERN = SHARE_ID
SHARE_NOT_FOUND = "找不到這個分享連結的結果：可能已經超過 90 天被刪除了，或是連結不完整。"

RATE_LIMIT_MESSAGE = "這一小時內儲存的檢測次數太多了，請稍後再試。檢測結果仍會顯示在畫面上，只是不會存進資料庫。"
OBSERVE_RATE_LIMIT_MESSAGE = "這一小時內儲存的次數太多了，請稍後再試。觀察結果仍會顯示在畫面上，只是不會存進資料庫。"


# ---------- 取得使用者 IP ----------

def client_ip(request: Request, settings: Settings) -> str | None:
    """取得使用者的 IP。部署在代理伺服器後面時，從設定的標頭讀取（例如 X-Forwarded-For 的第一個）。"""
    if settings.client_ip_header:
        value = request.headers.get(settings.client_ip_header)
        if value:
            return value.split(",")[0].strip()
    return request.client.host if request.client else None


class PublicIpCache:
    """本機開發用：連線來源是 127.0.0.1 時查不到電信業者，改問 Cloudflare 本機的對外 IP 是多少。

    結果快取 10 分鐘。只在連線來源是本機（loopback）時使用，正式上線不會走到這裡。
    """

    URL = "https://www.cloudflare.com/cdn-cgi/trace"
    TTL = 600

    def __init__(self):
        self._ip: str | None = None
        self._fetched_at = 0.0
        self._lock = threading.Lock()

    def get(self) -> str | None:
        with self._lock:
            if self._ip and time.monotonic() - self._fetched_at < self.TTL:
                return self._ip
            try:
                context = ssl.create_default_context(cafile=certifi.where())
                with urllib.request.urlopen(self.URL, timeout=3, context=context) as resp:
                    body = resp.read(4096).decode("utf-8", "replace")
            except OSError:
                return self._ip  # 查不到就沿用上次的結果（可能是 None）
            for line in body.splitlines():
                if line.startswith("ip="):
                    self._ip = line[3:].strip()
                    self._fetched_at = time.monotonic()
            return self._ip


# ---------- 同一輪的紀錄 ----------

def round_hash(token: str | None) -> str | None:
    """這一輪的密鑰只存 SHA-256 雜湊。"""
    return hashlib.sha256(token.encode()).hexdigest() if token else None


def linked_id(session, share_id: str, token_hash: str | None) -> int | None:
    """用分享代碼找同一輪的檢測：代碼要找得到，而且這一輪的密鑰要相同。

    分享代碼會出現在分享連結裡，拿到連結的人知道代碼、但不知道密鑰，所以沒辦法把自己的資料加進別人的結果。
    """
    if not token_hash:
        return None
    row = session.execute(
        select(Measurement.id, Measurement.round_hash).where(Measurement.share_id == share_id)).first()
    if row is None or not row.round_hash or not secrets.compare_digest(row.round_hash, token_hash):
        return None
    return row.id


def is_loopback(ip: str | None) -> bool:
    try:
        return ip is not None and ipaddress.ip_address(ip).is_loopback
    except ValueError:
        return False


# ---------- 限制請求大小 ----------

class BodySizeLimit:
    """請求內容超過上限就回 413，邊收邊算，不會先把整個內容讀進記憶體。"""

    def __init__(self, app, max_bytes: int):
        self.app = app
        self.max_bytes = max_bytes

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        headers = dict(scope.get("headers") or [])
        declared = headers.get(b"content-length")
        if declared is not None and declared.isdigit() and int(declared) > self.max_bytes:
            return await self._reject(send)

        received = 0
        too_large = False

        async def limited_receive():
            nonlocal received, too_large
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > self.max_bytes:
                    too_large = True
                    raise HTTPException(413, "資料太大")
            return message

        try:
            await self.app(scope, limited_receive, send)
        except HTTPException:
            if not too_large:
                raise
            await self._reject(send)

    @staticmethod
    async def _reject(send):
        body = json.dumps({"detail": "資料太大"}, ensure_ascii=False).encode()
        await send({"type": "http.response.start", "status": 413,
                    "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(body)).encode())]})
        await send({"type": "http.response.body", "body": body})


# ---------- 建立 App ----------

# 實驗用測試網址等多久才回應（毫秒）。其他網站的延遲通常 20～50 ms，800 ms 明顯是「這個網站特別慢」
SLOW_TEST_MS = 800


def create_app(settings: Settings | None = None, ip_lookup: IpLookup | None = None,
               radar_fetch=None, clock=None) -> FastAPI:
    """建立 FastAPI App。

    測試時可以傳入：自己的設定、假的 IP 查詢物件、假的 Radar API（radar_fetch(path, params) -> result）、
    固定的時間（clock() -> datetime）。
    """
    settings = settings or load_settings()
    clock = clock or (lambda: datetime.now(timezone.utc))
    # 存取紀錄的每一行都有使用者 IP：不管啟動參數怎麼寫，一律關掉（隱私頁承諾不寫下 IP）
    logging.getLogger("uvicorn.access").disabled = True

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        app.state.engine = make_engine(settings.database_url)
        init_db(app.state.engine)
        app.state.sessions = make_session_factory(app.state.engine)
        app.state.ip_lookup = ip_lookup or IpLookup(settings.ipdb_dir)
        app.state.radar = radar.RadarClient(settings.cloudflare_api_token, app.state.sessions,
                                            fetch=radar_fetch, now=clock)
        app.state.retention = Retention(app.state.sessions, now=clock)
        yield
        if ip_lookup is None:
            app.state.ip_lookup.close()
        app.state.engine.dispose()

    app = FastAPI(title="WhereLag API", version=__version__, lifespan=lifespan,
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")
    app.state.settings = settings
    app.state.rate_limiter = RateLimiter(settings.rate_limit_per_hour)
    app.state.public_ip = PublicIpCache()

    # 後加的中介層在最外層：CORS 放最外面，連「資料太大」的錯誤回應也會帶 CORS 標頭，前端才讀得到
    app.add_middleware(BodySizeLimit, max_bytes=settings.max_body_bytes)
    app.add_middleware(CORSMiddleware, allow_origins=settings.cors_origins,
                       allow_methods=["GET", "POST"], allow_headers=["Content-Type"], max_age=600)

    @app.get("/api/health")
    def health(request: Request):
        """回報後端、資料庫、IP 資料庫的狀態。"""
        database_ok = True
        try:
            with request.app.state.engine.connect() as conn:
                conn.execute(text("SELECT 1"))
        except Exception:
            database_ok = False
        lookup: IpLookup = request.app.state.ip_lookup
        return JSONResponse(
            status_code=200 if database_ok else 503,
            content={
                "status": "ok" if database_ok else "degraded",
                "version": __version__,
                "database": database_ok,
                "ipdb": {"loaded": lookup.loaded, "version": lookup.version},
                "radar": {"configured": request.app.state.radar.configured},  # 只說有沒有設定，不顯示 token
            },
        )

    @app.get("/api/test/slow", status_code=204)
    async def slow_test():
        """實驗用（M9「單一網站慢」）：故意等 SLOW_TEST_MS 才回應，在首頁的「自訂網址」填這個網址，
        就能重現「只有某個網站很慢、其他網站都正常」。不讀資料庫、不看 IP；用 asyncio 等待，不佔住其他請求。"""
        await asyncio.sleep(SLOW_TEST_MS / 1000)
        return Response(status_code=204, headers={"Cache-Control": "no-store"})

    def check_and_lookup(request: Request, limit_message: str) -> IpInfo:
        """限制次數，並用 IP 查電信業者、縣市。IP 只在這裡用，不會存進資料庫，也不會傳出去。"""
        state = request.app.state
        ip = client_ip(request, settings)
        if not state.rate_limiter.allow(ip):
            raise HTTPException(status_code=429, detail=limit_message)
        if settings.dev_public_ip_lookup and is_loopback(ip):
            ip = state.public_ip.get()
        info: IpInfo = state.ip_lookup.lookup(ip)
        ip = None  # 用完就丟
        return info

    def created(share_id: str, now: datetime, info: IpInfo) -> MeasurementCreated:
        return MeasurementCreated(
            share_id=share_id,
            created_at=now,
            isp=IspOut(asn=info.asn, name=info.isp_name) if info.asn else None,
            region=RegionOut(country_code=info.country_code, country=info.country_name, name=info.region)
            if info.country_code else None,
        )

    @app.post("/api/measurements", status_code=201, response_model=MeasurementCreated)
    def create_measurement(body: MeasurementIn, request: Request, background: BackgroundTasks):
        """儲存一次檢測結果。IP 只用來查電信業者、縣市和限制次數，不會存進資料庫。"""
        state = request.app.state
        info = check_and_lookup(request, RATE_LIMIT_MESSAGE)

        device, browser = useragent.parse(request.headers.get("user-agent"))
        custom_host = body.custom_host()
        # 網站名稱用伺服器的清單、自訂網址只留網域名稱：分享頁會顯示這些文字，不能讓人寫入假的公告
        sites = stored_sites([site.model_dump() for site in body.sites], custom_host)

        now = clock()
        retest = body.retest
        row = Measurement(
            share_id=secrets.token_urlsafe(9),
            created_at=now,
            schema_version=body.schema_version,
            app_version=body.app_version,
            symptom=body.symptom,
            connection_type=body.connection_type,
            custom_host=custom_host,
            plan_mbps=body.plan_mbps,
            isp_asn=info.asn,
            isp_name=info.isp_name,
            country_code=info.country_code,
            region=info.region,
            device_type=device,
            browser=browser,
            **body.speed.model_dump(),
            cloudflare_scores=body.cloudflare_scores.model_dump() if body.cloudflare_scores else None,
            sites=sites,
            meta=body.meta.model_dump(),
            rules_version=body.diagnosis.rules_version if body.diagnosis else None,
            score=body.diagnosis.score if body.diagnosis else None,
            diagnosis_code=body.diagnosis.code if body.diagnosis else None,
            confidence=body.diagnosis.confidence if body.diagnosis else None,
            retest_action=retest.action if retest else None,
            retest_improved=retest.improved if retest else None,
            round_hash=round_hash(body.round_token),
        )
        with state.sessions() as session:
            if retest and retest.parent_share_id:
                # 用分享代碼找第一次檢測；找不到（例如第一次沒存成功）或不是同一輪就不連結
                row.parent_id = linked_id(session, retest.parent_share_id, row.round_hash)
            session.add(row)
            session.commit()
        # 每天第一次有人用時，清理超過 90 天的紀錄（回應送出後才執行）
        background.add_task(state.retention.maybe_run)
        return created(row.share_id, now, info)

    @app.post("/api/observations", status_code=201, response_model=MeasurementCreated)
    def create_observation(body: ObservationIn, request: Request, background: BackgroundTasks):
        """儲存一次持續觀察。和檢測共用次數限制；IP 一樣只用來查電信業者、縣市。"""
        state = request.app.state
        info = check_and_lookup(request, OBSERVE_RATE_LIMIT_MESSAGE)
        device, browser = useragent.parse(request.headers.get("user-agent"))
        now = clock()
        s = body.summary
        row = Observation(
            share_id=secrets.token_urlsafe(9),
            created_at=now,
            schema_version=body.schema_version,
            app_version=body.app_version,
            rules_version=body.rules_version,
            symptom=body.symptom,
            connection_type=body.connection_type,
            duration_s=body.duration_s,
            elapsed_s=body.elapsed_s,
            interval_ms=body.interval_ms,
            started_at=now - timedelta(milliseconds=body.started_ago_ms) if body.started_ago_ms is not None else None,
            isp_asn=info.asn,
            isp_name=info.isp_name,
            country_code=info.country_code,
            region=info.region,
            device_type=device,
            browser=browser,
            conclusion_code=body.conclusion,
            baseline_ms=s.baseline_ms,
            p95_ms=s.p95_ms,
            spike_count=s.spike_count,
            spike_seconds=s.spike_seconds,
            drop_count=s.drop_count,
            drop_seconds=s.drop_seconds,
            longest_drop_s=s.longest_drop_s,
            missing_seconds=s.missing_seconds,
            marks_count=len(body.marks),
            marks_matched=min(s.marks_matched, len(body.marks)),
            site_issues=list(s.site_issues),
            samples=body.samples.model_dump(),
            marks=sorted(set(body.marks)),
            end_speed=body.end_speed.model_dump() if body.end_speed else None,
            round_hash=round_hash(body.round_token),
        )
        with state.sessions() as session:
            if body.measurement_share_id:
                row.measurement_id = linked_id(session, body.measurement_share_id, row.round_hash)
            session.add(row)
            session.commit()
        background.add_task(state.retention.maybe_run)
        return created(row.share_id, now, info)

    @app.get("/api/measurements/{share_id}/compare")
    def compare_measurement(request: Request,
                            share_id: str = Path(pattern=SHARE_ID_PATTERN, description="檢測結果的分享代碼")):
        """和同電信的使用者比：Cloudflare Radar（過去 90 天的測速、現在和平常比）與本站使用者。"""
        state = request.app.state
        with state.sessions() as session:
            # 分享代碼會出現在分享連結裡：超過保存期限的紀錄，就算還沒清理也當作找不到（和分享頁一樣）
            m = share.fresh(session.scalar(select(Measurement).where(Measurement.share_id == share_id)),
                            cutoff_of(clock()))
            if m is None:
                raise HTTPException(status_code=404, detail="找不到這筆檢測結果")
            site = stats.site_comparison(session, m, clock())
        you = stats.values_of(m)
        isp = radar.compare_isp(state.radar, m.isp_asn, m.country_code, you, m.created_at)
        return {
            "isp": {"asn": m.isp_asn, "name": m.isp_name} if m.isp_asn else None,
            "radar": isp["radar"],
            "isp_now": isp["isp_now"],
            "site": site,
        }

    @app.get("/api/share/{share_id}")
    def shared_round(request: Request, background: BackgroundTasks,
                     share_id: str = Path(pattern=SHARE_ID_PATTERN, description="任何一次檢測或持續觀察的分享代碼")):
        """分享頁：整輪的檢測、重測、持續觀察。只有可以公開的欄位（見 share.py），沒有 IP（本來就沒存）。"""
        state = request.app.state
        with state.sessions() as session:
            data = share.public_round(session, share_id, clock())
        if data is None:
            raise HTTPException(status_code=404, detail=SHARE_NOT_FOUND)
        background.add_task(state.retention.maybe_run)
        # 之後可能還有重測加進這一輪，所以只快取 1 分鐘；private：只存在看的人自己的瀏覽器
        return JSONResponse(content=data, headers={"Cache-Control": "private, max-age=60"})

    @app.get("/api/stats")
    def public_stats(request: Request, background: BackgroundTasks):
        """公開統計頁：台灣主要電信（Cloudflare Radar）與本站使用者的統計。"""
        state = request.app.state
        now = clock()
        with state.sessions() as session:
            site = stats.site_stats(session, now)
        background.add_task(state.retention.maybe_run)
        return JSONResponse(
            content={
                "generated_at": now.isoformat().replace("+00:00", "Z"),
                "radar": radar.isps_overview(state.radar, now),
                "site": site,
            },
            headers={"Cache-Control": "public, max-age=300"},  # 統計數字 5 分鐘內不會差太多
        )

    return app
