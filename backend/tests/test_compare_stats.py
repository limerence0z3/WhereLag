"""和別人比（/api/measurements/{share_id}/compare）與統計頁（/api/stats）。"""

from datetime import timedelta

from app import radar, stats

from .conftest import insert


def test_compare_not_found_and_bad_id(client):
    assert client.get("/api/measurements/AAAAAAAAAAAA/compare").status_code == 404
    assert client.get("/api/measurements/bad!id/compare").status_code == 422


def test_compare_with_radar(radar_client, clock):
    m = insert(radar_client, created_at=clock(), download_mbps=46.4, latency_idle_ms=4.3)
    r = radar_client.get(f"/api/measurements/{m.share_id}/compare")
    assert r.status_code == 200
    body = r.json()
    assert body["isp"] == {"asn": 3462, "name": "中華電信"}
    assert body["radar"]["status"] == "ok"
    assert body["radar"]["metrics"]["download"]["you"] == 46.4
    assert body["isp_now"]["status"] in {"normal", "worse", "better"}
    assert body["site"] == {"status": "too_few", "count": 0, "min_count": 10,
                            "you": {"download": 46.4, "latency": 4.3, "bloat": 25.7}}  # 塞車 = 30 − 4.3


def test_compare_without_radar_token(client):
    m = insert(client)
    body = client.get(f"/api/measurements/{m.share_id}/compare").json()
    assert body["radar"] == {"status": "unavailable"}
    assert body["isp_now"] == {"status": "unavailable"}


def test_compare_unknown_isp(radar_client, clock, fake_radar):
    m = insert(radar_client, created_at=clock(), isp_asn=None, isp_name=None)
    body = radar_client.get(f"/api/measurements/{m.share_id}/compare").json()
    assert body["isp"] is None
    assert body["radar"]["status"] == "no_isp" and body["site"]["status"] == "no_isp"
    assert fake_radar.calls == []


def test_site_comparison_levels(radar_client, clock):
    now = clock()
    me = insert(radar_client, created_at=now)
    other_slot = now + timedelta(hours=12)  # 隔 12 小時一定是不同時段
    # 同縣市、不同時段 9 筆 + 同時段 1 筆 → 同縣市同時段不夠 10 筆，放寬成同縣市
    for _ in range(9):
        insert(radar_client, created_at=other_slot - timedelta(days=1), download_mbps=200.0)
    insert(radar_client, created_at=now - timedelta(days=1), download_mbps=50.0)
    site = radar_client.get(f"/api/measurements/{me.share_id}/compare").json()["site"]
    assert site["status"] == "ok" and site["level"] == "isp_region" and site["count"] == 10
    assert site["medians"]["download"] == 200.0
    assert site["slot"] == stats.slot_of(now)

    # 再加同縣市同時段 9 筆 → 同時段剛好 10 筆
    for _ in range(9):
        insert(radar_client, created_at=now - timedelta(days=2), download_mbps=80.0)
    site = radar_client.get(f"/api/measurements/{me.share_id}/compare").json()["site"]
    assert site["level"] == "isp_region_slot" and site["count"] == 10


def test_site_comparison_excludes_retests_incomplete_others(radar_client, clock):
    now = clock()
    me = insert(radar_client, created_at=now, region="臺北市")
    parent = insert(radar_client, created_at=now - timedelta(days=1), region="高雄市")
    for _ in range(5):
        insert(radar_client, created_at=now - timedelta(days=1), region="高雄市")
    insert(radar_client, created_at=now - timedelta(days=1), parent_id=parent.id, retest_action="wired")  # 重測
    insert(radar_client, created_at=now - timedelta(days=1), diagnosis_code="incomplete")              # 不完整
    insert(radar_client, created_at=now - timedelta(days=1), download_mbps=None)                       # 沒有速度
    insert(radar_client, created_at=now - timedelta(days=1), isp_asn=24158)                            # 別家電信
    insert(radar_client, created_at=now - timedelta(days=100))                                         # 超過 90 天
    site = radar_client.get(f"/api/measurements/{me.share_id}/compare").json()["site"]
    assert site["status"] == "too_few" and site["count"] == 6  # parent + 5 筆


def test_stats_without_radar(client):
    for code in ("looks_fine", "looks_fine", "bufferbloat"):
        insert(client, diagnosis_code=code)
    insert(client, retest_action="pause_downloads", retest_improved=True)
    insert(client, retest_action="pause_downloads", retest_improved=False)
    insert(client, retest_action="same", retest_improved=None)
    r = client.get("/api/stats")
    assert r.status_code == 200
    assert r.headers["cache-control"] == "public, max-age=300"
    body = r.json()
    assert body["radar"] == {"status": "unavailable", "isps": []}
    site = body["site"]
    assert site["total"] == 6 and site["first_total"] == 3
    assert site["diagnoses"] == [{"code": "looks_fine", "count": 2}, {"code": "bufferbloat", "count": 1}]
    assert site["retests"] == [{"action": "pause_downloads", "count": 2, "improved": 1}]
    assert site["isps"] == []  # 不到 10 筆不顯示


def test_stats_isp_medians_need_10(client):
    for i in range(10):
        insert(client, download_mbps=100.0 + i)
    isps = client.get("/api/stats").json()["site"]["isps"]
    assert len(isps) == 1
    assert isps[0]["asn"] == 3462 and isps[0]["count"] == 10 and isps[0]["download"] == 104.5


def test_stats_with_radar(radar_client):
    body = radar_client.get("/api/stats").json()
    assert body["radar"]["status"] == "ok"
    rows = body["radar"]["isps"]
    assert [r["asn"] for r in rows] == radar.MAJOR_TW_ASNS
    first = rows[0]
    assert first["name"] == "中華電信" and first["status"] == "ok" and first["download"] > 0
    assert len(first["last_24h"]["p50"]) == 24
    assert first["now"]["status"] in {"normal", "worse", "better"}


def test_health_reports_radar(client, radar_client):
    assert client.get("/api/health").json()["radar"] == {"configured": False}
    assert radar_client.get("/api/health").json()["radar"] == {"configured": True}
