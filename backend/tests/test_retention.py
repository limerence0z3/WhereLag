"""90 天後刪除個別紀錄，只留每日統計。"""

from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from app.db import AppState, DailyStat, Measurement
from app.retention import STATE_KEY, cutoff_of, run_retention

from .conftest import insert

TAIWAN = timezone(timedelta(hours=8))


def all_rows(client, model):
    with client.app.state.sessions() as session:
        return list(session.scalars(select(model)))


def test_cutoff_is_taiwan_midnight_90_days_ago():
    now = datetime(2026, 12, 3, 20, 0, tzinfo=timezone.utc)  # 台灣時間 12/4 凌晨 4 點
    assert cutoff_of(now) == datetime(2026, 9, 5, 0, 0, tzinfo=TAIWAN)


def test_old_rows_summarized_then_deleted(radar_client, clock):
    now = clock()
    old = now - timedelta(days=95)
    parent = insert(radar_client, created_at=old, download_mbps=100.0, diagnosis_code="wifi_unstable")
    insert(radar_client, created_at=old, download_mbps=300.0, diagnosis_code="looks_fine")
    insert(radar_client, created_at=old, parent_id=parent.id, retest_action="near_router", retest_improved=True)
    insert(radar_client, created_at=old, connection_type="wired")
    recent_retest = insert(radar_client, created_at=now, parent_id=parent.id, retest_action="wired",
                           retest_improved=False)
    recent = insert(radar_client, created_at=now)

    with radar_client.app.state.sessions() as session:
        assert run_retention(session, now) == 4

    remaining = {r.id: r for r in all_rows(radar_client, Measurement)}
    assert set(remaining) == {recent_retest.id, recent.id}
    assert remaining[recent_retest.id].parent_id is None  # 連到已刪除的第一次檢測，連結拿掉

    daily = {(d.connection_type): d for d in all_rows(radar_client, DailyStat)}
    wifi = daily["wifi"]
    assert wifi.day == old.astimezone(TAIWAN).date()
    assert (wifi.count, wifi.first_count) == (3, 2)
    assert wifi.median_download_mbps == 200.0
    assert wifi.diagnosis_counts == {"wifi_unstable": 1, "looks_fine": 1}
    assert wifi.retest_counts == {"near_router": {"count": 1, "improved": 1}}
    assert daily["wired"].count == 1

    # 統計頁的次數包含每日統計
    site = radar_client.get("/api/stats").json()["site"]
    assert site["total"] == 2 + 4
    assert sorted(site["retests"], key=lambda x: x["action"]) == [
        {"action": "near_router", "count": 1, "improved": 1},  # 來自每日統計
        {"action": "wired", "count": 1, "improved": 0},        # 還沒到期的紀錄
    ]


def test_runs_once_per_day_after_saving(radar_client, clock, sample):
    insert(radar_client, created_at=clock() - timedelta(days=100))
    assert radar_client.post("/api/measurements", json=sample).status_code == 201  # 背景執行清理
    assert len(all_rows(radar_client, Measurement)) == 1
    with radar_client.app.state.sessions() as session:
        today = clock().astimezone(TAIWAN).date().isoformat()
        assert session.get(AppState, STATE_KEY).value == today

    # 同一天不再執行
    insert(radar_client, created_at=clock() - timedelta(days=100))
    assert radar_client.app.state.retention.maybe_run() == 0
    assert len(all_rows(radar_client, Measurement)) == 2

    # 隔天才會再執行
    clock.advance(days=1)
    assert radar_client.app.state.retention.maybe_run() == 1
