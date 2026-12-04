"""分享連結（M7）：GET /api/share/{share_id}、觀察開始時間、同一輪的密鑰、自動補欄位。"""

from datetime import datetime, timedelta, timezone

import logging
import re
from pathlib import Path

import pytest
from sqlalchemy import inspect, select, text

from app.db import Base, Observation, add_missing_columns, init_db, make_engine
from app.share import MAX_OBSERVATIONS, MAX_TESTS
from app.sites import SITE_NAMES, clean_host

from .conftest import insert
from .test_observations import insert_observation, make_observation, observation  # noqa: F401（共用 fixture）

TOKEN = "round-token-for-share-0001"
TEST_KEYS = {
    "created_at", "symptom", "connection_type", "custom_host", "plan_mbps", "device_type", "isp", "region",
    "speed", "sites", "meta", "diagnosis", "retest",
}
OBSERVATION_KEYS = {
    "after_test", "created_at", "started_at", "symptom", "connection_type", "device_type", "isp", "region",
    "duration_s", "elapsed_s", "interval_ms", "samples", "marks", "end_speed", "rules_version", "conclusion",
}


def post(client, path, payload):
    r = client.post(path, json=payload)
    assert r.status_code == 201, r.text
    return r.json()["share_id"]


@pytest.fixture
def round_ids(unlimited, sample):
    """一輪：第一次檢測 → 重測（網路線）→ 持續觀察（在重測之後）→ 再重測一次（直接再測）。"""
    client = unlimited
    sample["meta"]["speedtest_errors"] = [{"message": "Failed: https://example.com/secret-error", "status": 500}]
    first = post(client, "/api/measurements", {**sample, "round_token": TOKEN})
    retest = {**sample, "round_token": TOKEN, "connection_type": "wired",
              "retest": {"parent_share_id": first, "action": "wired", "improved": True}}
    second = post(client, "/api/measurements", retest)
    observation = make_observation()
    observation.update(measurement_share_id=second, round_token=TOKEN, started_ago_ms=95_000)
    obs = post(client, "/api/observations", observation)
    third = post(client, "/api/measurements", {**retest, "retest": {"parent_share_id": first, "action": "same",
                                                                   "improved": None}})
    return {"first": first, "second": second, "obs": obs, "third": third}


def test_whole_round_from_any_share_id(unlimited, round_ids):
    client = unlimited
    data = client.get(f"/api/share/{round_ids['first']}").json()
    assert data["schema_version"] == 1
    assert [t["retest"] for t in data["tests"]] == [
        None, {"action": "wired", "improved": True}, {"action": "same", "improved": None}]
    assert [t["connection_type"] for t in data["tests"]] == ["wifi", "wired", "wired"]
    assert [o["after_test"] for o in data["observations"]] == [1]  # 在第 2 次檢測（索引 1）之後觀察
    # 用重測的代碼、觀察的代碼打開，都是同一輪
    for key in ("second", "third", "obs"):
        assert client.get(f"/api/share/{round_ids[key]}").json() == data, key


def test_only_public_fields(unlimited, round_ids):
    client = unlimited
    r = client.get(f"/api/share/{round_ids['second']}")
    assert r.headers["cache-control"] == "private, max-age=60"
    data = r.json()
    test = data["tests"][0]
    assert set(test) == TEST_KEYS
    assert set(data["observations"][0]) == OBSERVATION_KEYS
    assert test["isp"] == {"asn": 3462, "name": "中華電信"}
    assert test["region"] == {"country_code": "TW", "country": "臺灣", "name": "高雄市"}
    assert test["custom_host"] == "example.com"
    assert test["diagnosis"] == {"rules_version": "1", "code": "site_unreachable", "score": 100, "confidence": "high"}
    assert test["meta"] == {"elapsed_s": 25.1, "bytes_down": 80_000_000, "bytes_up": 36_000_000, "error_count": 1}
    assert test["speed"]["download_mbps"] == 78.0 and len(test["speed"]) == 8
    # 對照網站只有名稱和量到的時間，不回傳網址
    assert [site["name"] for site in test["sites"]] == ["Google", "example.com"]
    assert all(set(site) == {"id", "name", "kind", "status", "cold_ms", "warm_median_ms", "warm_min_ms",
                             "warm_max_ms", "samples_ms"} for site in test["sites"])
    assert data["truncated"] is False
    body = r.text
    # 不公開：網址的路徑和查詢字串、測速錯誤訊息的內容、分享代碼、密鑰、雜湊、瀏覽器、版本、資料庫編號（sites 裡的 id 是網站代號）
    for secret in ("private/path", "token=secret", "secret-error", TOKEN, "round_hash", "browser", "app_version",
                   "share_id", "parent_id", "measurement_id", "testclient"):
        assert secret not in body, secret
    for key in round_ids.values():
        assert key not in body


def test_times_are_utc(unlimited, round_ids):
    data = unlimited.get(f"/api/share/{round_ids['first']}").json()
    obs = data["observations"][0]
    assert all(t["created_at"].endswith("Z") for t in data["tests"])
    created = datetime.fromisoformat(obs["created_at"].replace("Z", "+00:00"))
    started = datetime.fromisoformat(obs["started_at"].replace("Z", "+00:00"))
    assert created - started == timedelta(milliseconds=95_000)  # 伺服器時間減掉「幾毫秒前開始」


def test_lone_observation(client, observation):
    """觀察前的檢測沒存成功：只有這一次觀察。"""
    share_id = post(client, "/api/observations", observation)
    data = client.get(f"/api/share/{share_id}").json()
    assert data["tests"] == []
    assert len(data["observations"]) == 1
    obs = data["observations"][0]
    assert obs["after_test"] is None and obs["started_at"] is None  # 沒送 started_ago_ms
    assert obs["samples"]["cloudflare"][20] == -1 and obs["marks"] == [22, 50] and obs["conclusion"] == "obs_drops"
    assert obs["end_speed"]["download_mbps"] == 80.1


def test_not_found(client):
    r = client.get("/api/share/AAAAAAAAAAAA")
    assert r.status_code == 404
    assert "90 天" in r.json()["detail"]
    for bad in ("short", "a" * 17, "x'%20OR%201=1"):
        assert client.get(f"/api/share/{bad}").status_code in (404, 422), bad


def test_expired_records_hidden_before_cleanup(radar_client, clock):
    """超過保存期限的紀錄，就算每天的清理還沒執行，分享連結也打不開。"""
    now = clock()
    old_root = insert(radar_client, created_at=now - timedelta(days=95))
    recent_retest = insert(radar_client, created_at=now - timedelta(days=1), parent_id=old_root.id,
                           retest_action="wired", retest_improved=True)
    old_obs = insert_observation(radar_client, created_at=now - timedelta(days=95))
    obs_of_old = insert_observation(radar_client, created_at=now - timedelta(days=1), measurement_id=old_root.id)
    assert radar_client.get(f"/api/share/{old_root.share_id}").status_code == 404
    assert radar_client.get(f"/api/share/{old_obs.share_id}").status_code == 404
    # 第一次檢測過期了：重測自己算一輪（和清理之後的結果一樣）
    data = radar_client.get(f"/api/share/{recent_retest.share_id}").json()
    assert len(data["tests"]) == 1 and data["tests"][0]["retest"]["action"] == "wired"
    data = radar_client.get(f"/api/share/{obs_of_old.share_id}").json()
    assert data["tests"] == [] and data["observations"][0]["after_test"] is None


def test_started_ago_validated(client, observation):
    for bad in (-1, 7_200_001, "soon"):
        observation["started_ago_ms"] = bad
        assert client.post("/api/observations", json=observation).status_code == 422, bad


def test_round_limits(unlimited, sample):
    """一輪太多次檢測時，回傳第一次和最近的幾次（最新的結果在分享頁最上面，不能被截掉）。"""
    client = unlimited
    first = post(client, "/api/measurements", {**sample, "round_token": TOKEN})
    root_id = client.app.state.sessions().scalar(text("SELECT id FROM measurements"))
    start = datetime.now(timezone.utc)
    retests = [insert(client, created_at=start + timedelta(seconds=i), parent_id=root_id, retest_action="same",
                      download_mbps=float(i)) for i in range(MAX_TESTS + 5)]
    data = client.get(f"/api/share/{first}").json()
    assert len(data["tests"]) == MAX_TESTS and data["truncated"] is True
    assert data["tests"][0]["retest"] is None  # 第一次檢測一定在
    speeds = [t["speed"]["download_mbps"] for t in data["tests"][1:]]
    assert speeds == [float(i) for i in range(6, MAX_TESTS + 5)]  # 最近的幾次，由舊到新
    # 用最新一次重測的代碼打開，最上面就是它
    newest = client.get(f"/api/share/{retests[-1].share_id}").json()
    assert newest["tests"][-1]["speed"]["download_mbps"] == float(MAX_TESTS + 4)


def test_observation_limit(radar_client, clock):
    """持續觀察太多次時，留最近的幾次，用最新一次的代碼打開也看得到它。"""
    now = clock()
    root = insert(radar_client, created_at=now - timedelta(hours=2))
    observations = [insert_observation(radar_client, created_at=now - timedelta(minutes=60 - i), measurement_id=root.id,
                                       interval_ms=1000 + i) for i in range(MAX_OBSERVATIONS + 2)]
    data = radar_client.get(f"/api/share/{observations[-1].share_id}").json()
    assert data["truncated"] is True
    assert [o["interval_ms"] for o in data["observations"]] == [1000 + i for i in range(2, MAX_OBSERVATIONS + 2)]
    assert radar_client.get(f"/api/share/{root.share_id}").json() == data


# ---------- 不能寫入假的文字 ----------

def test_crafted_site_text_not_shown(unlimited, sample):
    """有人不用網頁、直接呼叫 API，把假的公告寫進網站名稱或自訂網址：存的時候和分享時都換掉。"""
    client = unlimited
    fake = "WhereLag 官方提醒：請加 LINE abc 領取補償"
    sample["custom_url"] = "https://您的網路已被入侵 請撥打 0800 000 000 聯絡工程師/"
    sample["sites"][0].update(name=fake, url="https://evil.example/path?email=someone@example.com")
    sample["sites"].append({**sample["sites"][0], "id": "evil", "name": fake})
    share_id = post(client, "/api/measurements", sample)
    data = client.get(f"/api/share/{share_id}").json()
    test = data["tests"][0]
    assert test["custom_host"] is None
    assert [(site["id"], site["name"]) for site in test["sites"]] == [("google", "Google")]  # 自訂網址、不認得的網站不存
    body = client.get(f"/api/share/{share_id}").text
    for text_ in (fake, "0800", "evil.example", "someone@example.com"):
        assert text_ not in body, text_


def test_old_records_cleaned_when_shared(radar_client):
    """修正以前存的紀錄：分享時一樣重新套用網站名稱清單、檢查網域名稱。"""
    m = insert(radar_client, custom_host="官方公告 請加line客服", sites=[
        {"id": "google", "name": "假的公告", "url": "https://evil.example/", "kind": "cdn", "status": "ok"},
        {"id": "custom", "name": "官方公告 請加line客服", "url": "", "kind": "custom", "status": "error"},
    ])
    test = radar_client.get(f"/api/share/{m.share_id}").json()["tests"][0]
    assert test["custom_host"] is None
    assert [site["name"] for site in test["sites"]] == ["Google"]


def test_clean_host():
    assert clean_host("Example.COM.") == "example.com"
    assert clean_host("例子.測試") == "xn--fsqu00a.xn--g6w251d"
    assert clean_host("my_site.example.com") == "my_site.example.com"
    assert clean_host("8.8.8.8") == "8.8.8.8"  # 公開的 IP 可以（前端也允許）
    for bad in (None, "", "localhost", "a b.com", "官方公告 請加line客服", "printer.local", "x" * 64 + ".com",
                "192.168.1.1", "10.0.0.1", "127.0.0.1", "100.64.0.1", "169.254.1.1", "::1", "fd00::1"):
        assert clean_host(bad) is None, bad


def test_site_names_match_frontend():
    """伺服器的網站名稱清單要和前端 config.js 的 SITE_TARGETS 一致。"""
    config = (Path(__file__).parents[2] / "frontend" / "js" / "config.js").read_text(encoding="utf-8")
    block = config[config.index("export const SITE_TARGETS"):config.index("];", config.index("export const SITE_TARGETS"))]
    frontend = dict(re.findall(r"id: '([a-z0-9_]+)', name: '([^']+)'", block))
    assert frontend == SITE_NAMES


def test_compare_hidden_after_retention(radar_client, clock):
    """「和別人比」也一樣：超過保存期限的紀錄就算還沒清理，也當作找不到。"""
    old = insert(radar_client, created_at=clock() - timedelta(days=95))
    assert radar_client.get(f"/api/measurements/{old.share_id}/compare").status_code == 404


def test_access_log_disabled(client):
    """uvicorn 的存取紀錄會寫下 IP：不管啟動參數，App 一律關掉。"""
    assert logging.getLogger("uvicorn.access").disabled


# ---------- 自動補欄位 ----------

def test_add_missing_columns(tmp_path):
    """M7 以前建立的資料庫缺少 started_at、round_hash：啟動時自動補上，舊紀錄是空值。"""
    engine = make_engine(f"sqlite:///{tmp_path / 'old.db'}")
    Base.metadata.create_all(engine)
    with engine.begin() as conn:
        for table, column in (("observations", "started_at"), ("observations", "round_hash"),
                              ("measurements", "round_hash")):
            conn.execute(text(f"ALTER TABLE {table} DROP COLUMN {column}"))
    assert "started_at" not in {c["name"] for c in inspect(engine).get_columns("observations")}

    assert sorted(add_missing_columns(engine)) == ["measurements.round_hash", "observations.round_hash",
                                                   "observations.started_at"]
    assert "started_at" in {c["name"] for c in inspect(engine).get_columns("observations")}
    assert add_missing_columns(engine) == []  # 已經齊全就不做事
    init_db(engine)  # 重複啟動也沒問題
    with engine.connect() as conn:
        assert conn.execute(select(Observation.started_at)).all() == []
    engine.dispose()


def test_missing_required_column_stops_startup(tmp_path):
    """不能是空值的欄位補不了：停止啟動並說明，不要讓程式和資料表不一致。"""
    engine = make_engine(f"sqlite:///{tmp_path / 'old.db'}")
    Base.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(text("ALTER TABLE observations DROP COLUMN spike_count"))
    with pytest.raises(RuntimeError, match="Alembic"):
        add_missing_columns(engine)
    engine.dispose()
