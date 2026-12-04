"""持續觀察（M6）：儲存、資料檢查、和前端代碼一致、統計、90 天後刪除。"""

import copy
import re
import secrets
from datetime import timedelta
from pathlib import Path
from typing import get_args

import pytest
from sqlalchemy import inspect, select

from app.db import DailyObservationStat, Observation
from app.retention import run_retention
from app.schemas import ObserveCode, ObserveTarget

from .conftest import insert

FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "js"


def seconds(n: int, base: float = 12.0) -> list:
    return [round(base + (t % 5) * 0.4, 1) for t in range(n)]


# 一筆 1 分鐘的觀察（格式和前端 observe.js 的 observationPayload 一樣）：第 20～24 秒斷線、第 40～41 秒沒量到
def make_observation() -> dict:
    cf, gg = seconds(60), seconds(60, 15.0)
    for t in range(20, 25):
        cf[t] = gg[t] = -1
    for t in (40, 41):
        cf[t] = gg[t] = None
    return {
        "schema_version": 1,
        "app_version": "0.6.0",
        "rules_version": "1",
        "measurement_share_id": None,
        "symptom": "unstable",
        "connection_type": "wifi",
        "duration_s": 180,
        "elapsed_s": 60,
        "interval_ms": 1000,
        "samples": {"cloudflare": cf, "google": gg},
        "marks": [22, 22, 50],
        "conclusion": "obs_drops",
        "summary": {
            "baseline_ms": 12.8, "p95_ms": 13.6, "spike_count": 0, "spike_seconds": 0,
            "drop_count": 1, "drop_seconds": 5, "longest_drop_s": 5, "missing_seconds": 2,
            "marks_matched": 1, "site_issues": [],
        },
        "end_speed": {"download_mbps": 80.1, "upload_mbps": 36.0, "latency_idle_ms": 4.2},
    }


@pytest.fixture
def observation():
    return copy.deepcopy(make_observation())


def observations(client):
    with client.app.state.sessions() as session:
        return session.scalars(select(Observation).order_by(Observation.id)).all()


def insert_observation(client, **overrides) -> Observation:
    values = dict(
        share_id=secrets.token_urlsafe(9), created_at=client.app.state.retention._now(), schema_version=1,
        app_version="test", rules_version="1", symptom="unstable", connection_type="wifi", duration_s=180,
        elapsed_s=180, interval_ms=1000, isp_asn=3462, isp_name="中華電信", country_code="TW", region="高雄市",
        conclusion_code="obs_stable", spike_count=0, spike_seconds=0, drop_count=0, drop_seconds=0,
        longest_drop_s=0, missing_seconds=0, marks_count=0, marks_matched=0, site_issues=[],
        samples={"cloudflare": [], "google": []}, marks=[],
    )
    values.update(overrides)
    row = Observation(**values)
    with client.app.state.sessions() as session:
        session.add(row)
        session.commit()
    return row


def test_save_observation(client, observation):
    r = client.post("/api/observations", json=observation)
    assert r.status_code == 201
    body = r.json()
    assert len(body["share_id"]) >= 12
    assert body["isp"] == {"asn": 3462, "name": "中華電信"}
    assert body["region"]["name"] == "高雄市"

    [row] = observations(client)
    assert row.share_id == body["share_id"]
    assert (row.symptom, row.connection_type, row.duration_s, row.elapsed_s) == ("unstable", "wifi", 180, 60)
    assert (row.conclusion_code, row.drop_count, row.longest_drop_s, row.missing_seconds) == ("obs_drops", 1, 5, 2)
    assert row.samples["cloudflare"][20] == -1 and row.samples["google"][40] is None
    assert len(row.samples["google"]) == 60
    assert row.marks == [22, 50]  # 重複的秒數只留一個
    assert (row.marks_count, row.marks_matched) == (3, 1)
    assert row.end_speed["download_mbps"] == 80.1
    assert row.measurement_id is None
    assert row.isp_asn == 3462 and row.region == "高雄市"


def test_linked_to_measurement(unlimited, sample, observation):
    client = unlimited
    token = "round-token-for-tests-0001"
    m = client.post("/api/measurements", json={**sample, "round_token": token}).json()
    observation.update(measurement_share_id=m["share_id"], round_token=token)
    assert client.post("/api/observations", json=observation).status_code == 201
    observation["measurement_share_id"] = "AAAAAAAAAAAA"  # 找不到就不連結
    assert client.post("/api/observations", json=observation).status_code == 201
    # 不是同一輪（沒有密鑰或密鑰不同）也不連結：拿到分享連結的人不能把觀察加進別人的結果
    for other in (None, "someone-else-token-0002"):
        observation.update(measurement_share_id=m["share_id"], round_token=other)
        assert client.post("/api/observations", json=observation).status_code == 201
    linked, *unlinked = observations(client)
    assert linked.measurement_id is not None
    assert [o.measurement_id for o in unlinked] == [None] * 3


def test_ten_minutes_fits_body_limit(client, observation):
    observation.update(duration_s=600, elapsed_s=600, marks=list(range(0, 600, 3)),
                       samples={"cloudflare": [123.4] * 600, "google": [1234.5] * 600})
    assert client.post("/api/observations", json=observation).status_code == 201


@pytest.mark.parametrize("change", [
    {"duration_s": 120},                                   # 只能選 1／3／10 分鐘
    {"elapsed_s": 200},                                    # 超過選的長度
    {"conclusion": "hack"},
    {"symptom": "hack"},
    {"rules_version": "<script>"},
    {"measurement_share_id": "x' OR 1=1 --"},
    {"marks": [60]},                                       # 超出觀察範圍
    {"marks": [1] * 201},
    {"interval_ms": 10},
    {"end_speed": {"download_mbps": -5}},
])
def test_invalid_observation_rejected(client, observation, change):
    observation.update(change)
    assert client.post("/api/observations", json=observation).status_code == 422


@pytest.mark.parametrize("value", [-0.5, -2, 700_000, "fast"])
def test_invalid_sample_rejected(client, observation, value):
    observation["samples"]["cloudflare"][3] = value
    assert client.post("/api/observations", json=observation).status_code == 422


def test_samples_must_cover_every_second(client, observation):
    observation["samples"]["google"] = observation["samples"]["google"][:59]
    assert client.post("/api/observations", json=observation).status_code == 422
    observation["samples"]["google"] = [12.0] * 601
    assert client.post("/api/observations", json=observation).status_code == 422
    del observation["samples"]["google"]
    assert client.post("/api/observations", json=observation).status_code == 422


def test_invalid_summary_rejected(client, observation):
    for bad in ({"spike_count": -1}, {"drop_seconds": 601}, {"site_issues": ["evil"]}, {"baseline_ms": -3}):
        payload = copy.deepcopy(observation)
        payload["summary"].update(bad)
        assert client.post("/api/observations", json=payload).status_code == 422, bad


def test_no_ip_column(client, observation):
    columns = {c["name"] for c in inspect(client.app.state.engine).get_columns("observations")}
    assert not any("ip" == c or c.endswith("_ip") or c.startswith("ip_") for c in columns)
    client.post("/api/observations", json=observation)
    [row] = observations(client)
    assert "testclient" not in repr({c: getattr(row, c) for c in columns})


def test_rate_limit_shared_with_measurements(client, sample, observation):
    # conftest 把上限設成每小時 3 次，檢測和觀察一起算
    assert client.post("/api/measurements", json=sample).status_code == 201
    assert client.post("/api/observations", json=observation).status_code == 201
    assert client.post("/api/measurements", json=sample).status_code == 201
    r = client.post("/api/observations", json=observation)
    assert r.status_code == 429
    assert "觀察結果仍會顯示" in r.json()["detail"]


def test_observe_codes_match_frontend():
    """後端接受的結論代碼要和前端 observe.js 的 OBSERVE_CODES 一模一樣。"""
    js = (FRONTEND / "observe.js").read_text(encoding="utf-8")
    block = re.search(r"export const OBSERVE_CODES = \[(.*?)\];", js, re.S).group(1)
    assert re.findall(r"'([a-z_]+)'", block) == list(get_args(ObserveCode))


def test_observe_targets_match_frontend():
    js = (FRONTEND / "config.js").read_text(encoding="utf-8")
    block = re.search(r"export const OBSERVE_TARGETS = \[(.*?)\];", js, re.S).group(1)
    assert re.findall(r"id: '([a-z_]+)'", block) == list(get_args(ObserveTarget))


def test_stats_include_observations(radar_client, clock):
    for code in ["obs_stable"] * 3 + ["obs_drops"] * 2 + ["obs_too_short", "obs_mostly_missing"]:
        insert_observation(radar_client, conclusion_code=code, created_at=clock())
    insert_observation(radar_client, conclusion_code="obs_unstable", created_at=clock() - timedelta(days=95))
    with radar_client.app.state.sessions() as session:
        run_retention(session, clock())  # 舊的那筆變成每日統計

    obs = radar_client.get("/api/stats").json()["site"]["observations"]
    assert obs["total"] == 8
    assert obs["counted"] == 6  # 不含「觀察太短」「大部分時間沒量到」
    assert obs["conclusions"] == [
        {"code": "obs_stable", "count": 3}, {"code": "obs_drops", "count": 2}, {"code": "obs_unstable", "count": 1},
    ]


def test_old_observations_summarized_then_deleted(radar_client, clock):
    now = clock()
    old = now - timedelta(days=95)
    insert_observation(radar_client, created_at=old, conclusion_code="obs_drops")
    insert_observation(radar_client, created_at=old, conclusion_code="obs_drops")
    insert_observation(radar_client, created_at=old, conclusion_code="obs_stable", connection_type="mobile")
    # 觀察還沒到期，但它連到的檢測已經到期（檢測在前一天深夜）
    m = insert(radar_client, created_at=old)
    recent = insert_observation(radar_client, created_at=now, measurement_id=m.id)

    with radar_client.app.state.sessions() as session:
        assert run_retention(session, now) == 4  # 3 筆觀察＋1 筆檢測

    [left] = observations(radar_client)
    assert left.id == recent.id and left.measurement_id is None
    with radar_client.app.state.sessions() as session:
        daily = {d.connection_type: d for d in session.scalars(select(DailyObservationStat))}
    assert (daily["wifi"].count, daily["wifi"].conclusion_counts) == (2, {"obs_drops": 2})
    assert (daily["mobile"].count, daily["mobile"].conclusion_counts) == (1, {"obs_stable": 1})
