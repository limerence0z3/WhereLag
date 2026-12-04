"""測試共用的設定：每個測試用自己的暫存 SQLite 資料庫和假的 IP 查詢，不需要下載 DB-IP 檔案。"""

import copy
import json
import secrets
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.db import Measurement
from app.iplookup import IpInfo
from app.main import create_app
from app.radar import RadarError
from app.ratelimit import RateLimiter

RADAR_DIR = Path(__file__).parent / "fixtures" / "radar"


def load_radar(name: str) -> dict:
    """tests/fixtures/radar 裡是 2026-12-03 實際呼叫 Radar API 存下來的回應（中華電信 AS3462）。"""
    return json.loads((RADAR_DIR / name).read_text(encoding="utf-8"))


# 網路品質指數最後一筆資料的時間；測試時鐘預設在它之後 30 分鐘
IQI_LAST = datetime.fromisoformat(load_radar("iqi_latency_3462.json")["serie_0"]["timestamps"][-1].replace("Z", "+00:00"))


class FakeRadar:
    """假的 Radar API：回傳存下來的回應，並記錄被呼叫了哪些查詢。fail=True 時模擬 API 失敗。"""

    def __init__(self):
        self.calls: list[tuple[str, dict]] = []
        self.fail = False

    def __call__(self, path, params):
        self.calls.append((path, dict(params)))
        if self.fail:
            raise RadarError("測試：API 失敗")
        if path == "/quality/speed/histogram":
            group = "bandwidth" if params["metricGroup"] == "BANDWIDTH" else "latency"
            return load_radar(f"histogram_{group}_3462.json")
        if path == "/quality/iqi/timeseries_groups":
            return load_radar("iqi_latency_3462.json")
        raise AssertionError(f"沒有準備這個查詢：{path}")


class Clock:
    """可以手動往前調的時鐘。"""

    def __init__(self, t: datetime):
        self.t = t

    def __call__(self) -> datetime:
        return self.t

    def advance(self, **kwargs):
        self.t += timedelta(**kwargs)


def insert(client, **overrides) -> Measurement:
    """直接在資料庫新增一筆檢測（不經過 API，不受次數限制）。"""
    values = dict(
        share_id=secrets.token_urlsafe(9), created_at=datetime.now(timezone.utc), schema_version=1, app_version="test",
        symptom="game_lag", connection_type="wifi", isp_asn=3462, isp_name="中華電信", country_code="TW", region="高雄市",
        download_mbps=100.0, upload_mbps=40.0, latency_idle_ms=10.0, jitter_idle_ms=2.0,
        latency_loaded_down_ms=30.0, latency_loaded_up_ms=20.0, sites=[], meta={},
        rules_version="1", score=100, diagnosis_code="looks_fine", confidence="high",
    )
    values.update(overrides)
    row = Measurement(**values)
    with client.app.state.sessions() as session:
        session.add(row)
        session.commit()
    return row


class FakeLookup:
    """假的 IP 查詢：記錄被查了哪些 IP，回傳固定結果。"""

    loaded = True
    version = "test"

    def __init__(self, info: IpInfo | None = None):
        self.info = info or IpInfo(asn=3462, isp_name="中華電信", country_code="TW", country_name="臺灣", region="高雄市")
        self.queried: list[str | None] = []

    def lookup(self, ip):
        self.queried.append(ip)
        return self.info

    def close(self):
        pass


# 一筆合理的檢測結果（格式和前端 main.js 送出的一樣）
SAMPLE = {
    "schema_version": 1,
    "app_version": "0.2.0",
    "created_at": "2026-12-03T05:00:00.000Z",
    "symptom": "site_down",
    "connection_type": "wifi",
    "custom_url": "https://example.com/private/path?token=secret",
    "plan_mbps": 300,
    "speed": {
        "download_mbps": 78.0, "upload_mbps": 37.1,
        "latency_idle_ms": 3.5, "jitter_idle_ms": 0.4,
        "latency_loaded_down_ms": 26.0, "jitter_loaded_down_ms": 5.1,
        "latency_loaded_up_ms": 12.3, "jitter_loaded_up_ms": 2.2,
    },
    "cloudflare_scores": {
        "streaming": {"points": 70, "classificationIdx": 4, "classificationName": "great"},
        "gaming": {"points": 40, "classificationIdx": 3, "classificationName": "good"},
        "rtc": {"points": 40, "classificationIdx": 3, "classificationName": "good"},
    },
    "sites": [
        {"id": "google", "name": "Google", "url": "https://www.google.com/generate_204", "kind": "cdn",
         "status": "ok", "cold_ms": 40.2, "warm_median_ms": 8.1, "warm_min_ms": 7.5, "warm_max_ms": 9.9,
         "samples_ms": [8.1, 7.5, 9.9, 8.0, 8.3]},
        {"id": "custom", "name": "example.com", "url": "https://example.com/private/path?token=secret",
         "kind": "custom", "status": "error", "cold_ms": 70.0, "warm_median_ms": None, "warm_min_ms": None,
         "warm_max_ms": None, "samples_ms": []},
    ],
    "meta": {
        "elapsed_s": 25.1, "speed_elapsed_s": 21.0, "bytes_down": 80_000_000, "bytes_up": 36_000_000,
        "speedtest_lib_version": "1.17.0", "speedtest_errors": [],
    },
    "diagnosis": {"rules_version": "1", "score": 100, "code": "site_unreachable", "confidence": "high"},
}


@pytest.fixture
def sample():
    return copy.deepcopy(SAMPLE)


@pytest.fixture
def settings(tmp_path):
    return Settings(
        database_url=f"sqlite:///{tmp_path / 'test.db'}",
        ipdb_dir=tmp_path,
        rate_limit_per_hour=3,
        dev_public_ip_lookup=False,  # 測試不連外網
    )


@pytest.fixture
def lookup():
    return FakeLookup()


@pytest.fixture
def client(settings, lookup):
    app = create_app(settings, ip_lookup=lookup)
    with TestClient(app) as c:  # 用 with 才會執行啟動流程（建立資料表）
        yield c


@pytest.fixture
def unlimited(client):
    """這個測試要存超過 3 次：拿掉次數限制。"""
    client.app.state.rate_limiter = RateLimiter(0)
    return client


@pytest.fixture
def clock():
    return Clock(IQI_LAST + timedelta(minutes=30))


@pytest.fixture
def fake_radar():
    return FakeRadar()


@pytest.fixture
def radar_client(settings, lookup, fake_radar, clock):
    """有 Radar（假的）和固定時鐘的 App。"""
    app = create_app(settings, ip_lookup=lookup, radar_fetch=fake_radar, clock=clock)
    with TestClient(app) as c:
        yield c
