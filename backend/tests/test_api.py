"""API 測試：儲存檢測結果、資料檢查、隱私、次數限制。"""

import re
from pathlib import Path
from typing import get_args

from sqlalchemy import inspect, select

from app.db import Measurement
from app.iplookup import IpInfo
from app.schemas import DiagnosisCode, RetestAction

CHROME_ANDROID = ("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
                  "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36")


def rows(client):
    with client.app.state.sessions() as session:
        return session.scalars(select(Measurement)).all()


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["database"] is True
    assert body["ipdb"] == {"loaded": True, "version": "test"}


def test_slow_test_url(client, monkeypatch):
    import time

    from app import main
    monkeypatch.setattr(main, "SLOW_TEST_MS", 100)
    t0 = time.perf_counter()
    r = client.get("/api/test/slow")
    assert r.status_code == 204
    assert r.headers["cache-control"] == "no-store"
    assert time.perf_counter() - t0 >= 0.09


def test_save_measurement(client, sample):
    r = client.post("/api/measurements", json=sample, headers={"User-Agent": CHROME_ANDROID})
    assert r.status_code == 201
    body = r.json()
    assert len(body["share_id"]) >= 12
    assert body["isp"] == {"asn": 3462, "name": "中華電信"}
    assert body["region"] == {"country_code": "TW", "country": "臺灣", "name": "高雄市", "approximate": True}

    [row] = rows(client)
    assert row.share_id == body["share_id"]
    assert row.symptom == "site_down" and row.connection_type == "wifi"
    assert row.download_mbps == 78.0 and row.latency_loaded_down_ms == 26.0
    assert row.isp_asn == 3462 and row.region == "高雄市"
    assert row.device_type == "mobile" and row.browser == "chrome"
    assert row.cloudflare_scores["gaming"]["classificationName"] == "good"
    assert row.meta["bytes_down"] == 80_000_000
    assert row.plan_mbps == 300
    assert (row.rules_version, row.score, row.diagnosis_code, row.confidence) == ("1", 100, "site_unreachable", "high")


def test_diagnosis_optional(client, sample):
    """舊版前端沒有送診斷結果，也要能儲存。"""
    del sample["diagnosis"]
    del sample["plan_mbps"]
    assert client.post("/api/measurements", json=sample).status_code == 201
    [row] = rows(client)
    assert row.diagnosis_code is None and row.plan_mbps is None


def test_invalid_diagnosis_rejected(client, sample):
    for bad in ({"code": "hacked"}, {"score": 101}, {"confidence": "sure"}, {"rules_version": "<script>"}):
        payload = {**sample, "diagnosis": {**sample["diagnosis"], **bad}}
        assert client.post("/api/measurements", json=payload).status_code == 422, bad


def test_diagnosis_codes_match_frontend():
    """後端接受的診斷代碼要和前端 diagnosis.js 的清單一模一樣。"""
    js = (Path(__file__).resolve().parents[2] / "frontend" / "js" / "diagnosis.js").read_text(encoding="utf-8")
    block = re.search(r"export const DIAGNOSIS_CODES = \[(.*?)\];", js, re.S).group(1)
    frontend_codes = re.findall(r"'([a-z_]+)'", block)
    assert frontend_codes == list(get_args(DiagnosisCode))


def test_retest_action_ids_match_frontend():
    """後端接受的重測動作要和前端 retest.js 的 RETEST_ACTIONS 一模一樣。"""
    js = (Path(__file__).resolve().parents[2] / "frontend" / "js" / "retest.js").read_text(encoding="utf-8")
    block = re.search(r"export const RETEST_ACTIONS = \{(.*?)\n\};", js, re.S).group(1)
    frontend_actions = re.findall(r"^  ([a-z_]+): \{", block, re.M)
    assert frontend_actions == list(get_args(RetestAction))


ROUND_TOKEN = "round-token-for-tests-0001"


def test_retest_linked_to_first_test(client, sample):
    first = client.post("/api/measurements", json={**sample, "round_token": ROUND_TOKEN}).json()
    retest = {**sample, "round_token": ROUND_TOKEN,
              "retest": {"parent_share_id": first["share_id"], "action": "wired", "improved": True}}
    assert client.post("/api/measurements", json=retest).status_code == 201

    parent, child = sorted(rows(client), key=lambda r: r.id)
    assert parent.parent_id is None and parent.retest_action is None and parent.retest_improved is None
    assert child.parent_id == parent.id
    assert (child.retest_action, child.retest_improved) == ("wired", True)
    assert parent.round_hash == child.round_hash and ROUND_TOKEN not in parent.round_hash  # 只存雜湊


def test_retest_needs_same_round_token(unlimited, sample):
    client = unlimited
    """拿到分享連結的人知道分享代碼、不知道這一輪的密鑰：沒辦法把自己的檢測加進別人的結果。"""
    first = client.post("/api/measurements", json={**sample, "round_token": ROUND_TOKEN}).json()
    for token in (None, "someone-else-token-0002"):
        payload = {**sample, "round_token": token,
                   "retest": {"parent_share_id": first["share_id"], "action": "wired", "improved": True}}
        assert client.post("/api/measurements", json=payload).status_code == 201
    # 第一次檢測沒帶密鑰（M7 以前的資料），之後的重測也連不上
    old = client.post("/api/measurements", json=sample).json()
    payload = {**sample, "round_token": ROUND_TOKEN,
               "retest": {"parent_share_id": old["share_id"], "action": "same", "improved": None}}
    assert client.post("/api/measurements", json=payload).status_code == 201
    assert [r.parent_id for r in rows(client)] == [None] * 5


def test_invalid_round_token_rejected(client, sample):
    for bad in ("short", "x" * 65, "has space in token!!", 12345678901234567):
        assert client.post("/api/measurements", json={**sample, "round_token": bad}).status_code == 422, bad


def test_retest_without_parent(client, sample):
    """第一次檢測沒存成功（沒有分享代碼）或代碼找不到時，重測照樣儲存，只是不連結。"""
    for parent_share_id in (None, "AAAAAAAAAAAA"):
        payload = {**sample, "retest": {"parent_share_id": parent_share_id, "action": "same", "improved": None}}
        assert client.post("/api/measurements", json=payload).status_code == 201
    assert [(r.parent_id, r.retest_action, r.retest_improved) for r in rows(client)] == [(None, "same", None)] * 2


def test_invalid_retest_rejected(client, sample):
    for bad in ({"action": "hack"}, {"parent_share_id": "x' OR 1=1 --"}, {"parent_share_id": "a" * 40},
                {"improved": "maybe"}):
        payload = {**sample, "retest": {"parent_share_id": None, "action": "wired", "improved": True, **bad}}
        assert client.post("/api/measurements", json=payload).status_code == 422, bad


def test_server_sets_created_at(client, sample):
    sample["created_at"] = "1999-01-01T00:00:00Z"  # 前端送的時間不採用
    r = client.post("/api/measurements", json=sample)
    assert not r.json()["created_at"].startswith("1999")


def test_no_ip_column_and_ip_not_stored(client, sample):
    """資料表沒有 IP 欄位，任何欄位內容也找不到 IP。"""
    columns = {c["name"] for c in inspect(client.app.state.engine).get_columns("measurements")}
    assert not any("ip" == c or c.endswith("_ip") or c.startswith("ip_") for c in columns)

    client.post("/api/measurements", json=sample)
    [row] = rows(client)
    stored = repr({c: getattr(row, c) for c in columns})
    assert "testclient" not in stored  # TestClient 的連線來源名稱


def test_custom_url_keeps_only_hostname(client, sample):
    client.post("/api/measurements", json=sample)
    [row] = rows(client)
    assert row.custom_host == "example.com"
    custom = [s for s in row.sites if s["kind"] == "custom"][0]
    assert custom["url"] == "https://example.com/"
    assert "secret" not in repr(row.sites)


def test_invalid_symptom_rejected(client, sample):
    sample["symptom"] = "hack"
    assert client.post("/api/measurements", json=sample).status_code == 422


def test_out_of_range_values_rejected(client, sample):
    sample["speed"]["download_mbps"] = -1
    assert client.post("/api/measurements", json=sample).status_code == 422
    sample["speed"]["download_mbps"] = 10**9
    assert client.post("/api/measurements", json=sample).status_code == 422


def test_too_many_sites_rejected(client, sample):
    sample["sites"] = sample["sites"][:1] * 13
    assert client.post("/api/measurements", json=sample).status_code == 422


def test_null_values_allowed(client, sample):
    """測速中途失敗時，有些數值會是 null，仍然要能儲存。"""
    for key in sample["speed"]:
        sample["speed"][key] = None
    sample["cloudflare_scores"] = None
    assert client.post("/api/measurements", json=sample).status_code == 201


def test_unknown_fields_ignored(client, sample):
    sample["future_field"] = {"anything": 1}
    sample["speed"]["packet_loss"] = 0.1
    assert client.post("/api/measurements", json=sample).status_code == 201


def test_long_error_message_truncated(client, sample):
    sample["meta"]["speedtest_errors"] = [{"message": "x" * 5000, "status": None}]
    assert client.post("/api/measurements", json=sample).status_code == 201
    [row] = rows(client)
    assert len(row.meta["speedtest_errors"][0]["message"]) == 500


def test_body_too_large(client, sample):
    sample["app_version"] = "x" * 100_000
    assert client.post("/api/measurements", json=sample).status_code == 413


def test_rate_limit(client, sample):
    # conftest 把上限設成每小時 3 次
    codes = [client.post("/api/measurements", json=sample).status_code for _ in range(4)]
    assert codes == [201, 201, 201, 429]
    assert "太多" in client.post("/api/measurements", json=sample).json()["detail"]
    assert len(rows(client)) == 3


def test_unknown_isp_returns_null(settings, sample):
    from fastapi.testclient import TestClient

    from app.main import create_app
    from tests.conftest import FakeLookup

    app = create_app(settings, ip_lookup=FakeLookup(IpInfo()))
    with TestClient(app) as c:
        r = c.post("/api/measurements", json=sample)
    assert r.status_code == 201
    assert r.json()["isp"] is None and r.json()["region"] is None


def test_cors_allows_local_frontend(client):
    r = client.options("/api/measurements", headers={
        "Origin": "http://127.0.0.1:8765", "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type"})
    assert r.headers["access-control-allow-origin"] == "http://127.0.0.1:8765"


def test_cors_rejects_other_sites(client):
    r = client.post("/api/measurements", json={}, headers={"Origin": "https://evil.example"})
    assert "access-control-allow-origin" not in r.headers
