"""Cloudflare Radar 的計算與快取（不連網路，用存下來的回應或自己造的資料）。"""

from datetime import datetime, timedelta, timezone

import pytest

from app import radar
from app.db import Base, make_engine, make_session_factory
from app.radar import RadarClient, RadarError

from .conftest import IQI_LAST, Clock, FakeRadar, load_radar


# ---------- 分布的計算 ----------

def test_median_and_share_below_simple():
    # 0～10：10 筆、10～20：30 筆、20～30：60 筆
    mins, counts, bucket = [0.0, 10.0, 20.0], [10.0, 30.0, 60.0], 10.0
    assert radar.share_below(mins, counts, bucket, 10) == pytest.approx(0.10)
    assert radar.share_below(mins, counts, bucket, 15) == pytest.approx(0.25)  # 10 + 30 的一半
    assert radar.share_below(mins, counts, bucket, 100) == pytest.approx(1.0)
    assert radar.share_below(mins, counts, bucket, -5) == pytest.approx(0.0)
    # 中位數：第 50 筆在 20～30 這格的 1/6 處
    assert radar.median_from_histogram(mins, counts, bucket) == pytest.approx(20 + 10 / 60 * 10)
    assert radar.median_from_histogram(mins, [0, 0, 0], bucket) is None


def test_speed_comparison_with_real_data():
    bw, lat = load_radar("histogram_bandwidth_3462.json"), load_radar("histogram_latency_3462.json")
    r = radar.speed_comparison(bw, lat, {"download": 46.4, "upload": None, "latency": 4.3})
    assert r["status"] == "ok"
    assert r["tests"] > 10_000
    assert r["period"]["start"] and r["period"]["end"]
    d, u, l = r["metrics"]["download"], r["metrics"]["upload"], r["metrics"]["latency"]
    assert 80 < d["median"] < 130          # 實測約 101 Mbps（不是 summary 的 141）
    assert 10 < d["better_than_pct"] < 40  # 46 Mbps 比約 1/4 的測速結果快
    assert u["better_than_pct"] is None and u["median"] > 0
    assert 10 < l["median"] < 25           # 延遲中位數約 17 ms
    assert l["better_than_pct"] > 85       # 延遲 4.3 ms 比大部分的結果好（越低越好）


def test_percent_is_clamped_between_1_and_99():
    bw, lat = load_radar("histogram_bandwidth_3462.json"), load_radar("histogram_latency_3462.json")
    r = radar.speed_comparison(bw, lat, {"download": 5000, "upload": 0.01, "latency": 0.1})
    assert r["metrics"]["download"]["better_than_pct"] == 99
    assert r["metrics"]["upload"]["better_than_pct"] == 1
    assert r["metrics"]["latency"]["better_than_pct"] == 99


def test_too_few_tests():
    bw, lat = load_radar("histogram_bandwidth_3462.json"), load_radar("histogram_latency_3462.json")
    bw["meta"]["totalTests"] = [50]
    assert radar.speed_comparison(bw, lat, {})["status"] == "too_few"


# ---------- 現在和平常比 ----------

def make_iqi(values: list[float], end: datetime) -> dict:
    """自己造一段每小時的延遲資料，最後一筆在 end。"""
    start = end - timedelta(hours=len(values) - 1)
    ts = [(start + timedelta(hours=i)).isoformat().replace("+00:00", "Z") for i in range(len(values))]
    text = [str(v) for v in values]
    return {"serie_0": {"timestamps": ts, "p25": text, "p50": text, "p75": text}}


END = datetime(2026, 12, 3, 12, 0, tzinfo=timezone.utc)


def test_isp_now_worse_normal_better():
    hours = 24 * 7 + 1
    for last, status in ((40.0, "worse"), (17.0, "normal"), (8.0, "better")):
        r = radar.isp_now(make_iqi([16.0] * (hours - 1) + [last], END), END + timedelta(minutes=20))
        assert r["status"] == status, last
        assert r["latency_usual"] == 16.0 and r["latency_now"] == last
    assert radar.isp_now(make_iqi([16.0] * (hours - 1) + [40.0], END), END)["ratio"] == 2.5


def test_isp_now_unknown_when_data_old_or_short():
    data = make_iqi([16.0] * (24 * 7 + 1), END)
    assert radar.isp_now(data, END + timedelta(hours=4))["status"] == "unknown"  # 最新資料離檢測太久
    assert radar.isp_now(data, END - timedelta(days=30))["status"] == "unknown"  # 檢測時間比資料早
    assert radar.isp_now(make_iqi([16.0] * 30, END), END)["status"] == "unknown"  # 不到 3 天的同時段資料


def test_isp_now_with_real_data():
    r = radar.isp_now(load_radar("iqi_latency_3462.json"), IQI_LAST + timedelta(minutes=30))
    assert r["status"] in {"normal", "worse", "better"}
    assert r["latency_now"] > 0 and r["latency_usual"] > 0


def test_last_hours():
    r = radar.last_hours(load_radar("iqi_latency_3462.json"), 24)
    assert len(r["timestamps"]) == 24 and len(r["p50"]) == 24
    assert r["timestamps"][-1] == IQI_LAST.isoformat().replace("+00:00", "Z")


# ---------- 快取 ----------

@pytest.fixture
def sessions(tmp_path):
    engine = make_engine(f"sqlite:///{tmp_path / 'radar.db'}")
    Base.metadata.create_all(engine)
    return make_session_factory(engine)


def test_cache_within_ttl_and_refresh_after(sessions):
    fake, clock = FakeRadar(), Clock(END)
    client = RadarClient(None, sessions, fetch=fake, now=clock)
    for _ in range(3):
        client.iqi_latency(3462, "TW")
    assert len(fake.calls) == 1  # 一小時內只呼叫一次
    clock.advance(minutes=61)
    client.iqi_latency(3462, "TW")
    assert len(fake.calls) == 2
    client.speed_histogram(3462, "TW", "BANDWIDTH")
    clock.advance(hours=23)
    client.speed_histogram(3462, "TW", "BANDWIDTH")
    assert len(fake.calls) == 3  # 測速資料一天才更新一次


def test_stale_cache_used_when_api_fails(sessions):
    fake, clock = FakeRadar(), Clock(END)
    client = RadarClient(None, sessions, fetch=fake, now=clock)
    first = client.iqi_latency(3462, "TW")
    clock.advance(hours=5)
    fake.fail = True
    assert client.iqi_latency(3462, "TW") == first  # API 失敗時用舊資料
    with pytest.raises(RadarError):
        client.iqi_latency(9924, "TW")  # 沒有舊資料就只能失敗


def test_not_configured(sessions):
    client = RadarClient(None, sessions)
    assert client.configured is False
    with pytest.raises(RadarError):
        client.iqi_latency(3462, "TW")
    r = radar.compare_isp(client, 3462, "TW", {}, END)
    assert r == {"radar": {"status": "unavailable"}, "isp_now": {"status": "unavailable"}}


def test_compare_isp_handles_failures(sessions):
    fake = FakeRadar()
    fake.fail = True
    client = RadarClient(None, sessions, fetch=fake, now=Clock(END))
    assert radar.compare_isp(client, 3462, "TW", {}, END)["radar"]["status"] == "unavailable"
    assert radar.compare_isp(client, None, "TW", {}, END)["radar"]["status"] == "no_isp"
