"""90 天後刪除個別檢測紀錄和持續觀察紀錄，只留每日統計（規格書：個別紀錄保存 90 天，之後只留統計數字）。

Render 免費方案沒有排程功能，所以改成「每天第一次有人使用時」在背景執行（回應送出之後才做，不會拖慢使用者）。
以「台灣時間的整天」為單位處理：90 天前那一天以前的紀錄，一天一天彙整成統計後刪除。
"""

import threading
from collections import Counter, defaultdict
from datetime import datetime, time, timedelta, timezone

from sqlalchemy import delete, select, update

from .db import AppState, DailyObservationStat, DailyStat, Measurement, Observation
from .stats import TAIWAN, as_utc, is_first_complete, medians

RETENTION_DAYS = 90
STATE_KEY = "retention_last_day"
CHUNK = 500  # 一次刪幾筆（避免 SQL 參數太多）


def cutoff_of(now: datetime) -> datetime:
    """這個時間以前的紀錄要刪除：台灣時間「今天往前 90 天」那天的 0 點。"""
    today = as_utc(now).astimezone(TAIWAN).date()
    return datetime.combine(today - timedelta(days=RETENTION_DAYS), time(0), TAIWAN).astimezone(timezone.utc)


def _summarize(rows: list[Measurement]) -> dict:
    first = [r for r in rows if is_first_complete(r)]
    m = medians(first, ("download", "upload", "latency", "bloat"))
    retests: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        if r.retest_action and r.retest_action != "same" and r.retest_improved is not None:
            retests[r.retest_action]["count"] += 1
            retests[r.retest_action]["improved"] += int(r.retest_improved)
    return {
        "count": len(rows),
        "first_count": len(first),
        "median_download_mbps": m["download"],
        "median_upload_mbps": m["upload"],
        "median_latency_ms": m["latency"],
        "median_bloat_ms": m["bloat"],
        "diagnosis_counts": dict(Counter(r.diagnosis_code for r in first if r.diagnosis_code)),
        "retest_counts": {a: dict(c) for a, c in retests.items()},
    }


def _day_key(row) -> tuple:
    return (as_utc(row.created_at).astimezone(TAIWAN).date(), row.isp_asn, row.region, row.connection_type)


def _find_daily(session, model, day, asn, region, connection):
    return session.scalar(select(model).where(
        model.day == day, model.isp_asn.is_(None) if asn is None else model.isp_asn == asn,
        model.region.is_(None) if region is None else model.region == region,
        model.connection_type == connection))


def _retain_observations(session, cutoff: datetime) -> int:
    """持續觀察：每天、每個電信／縣市／連線方式彙整成結論次數，再刪除。"""
    rows = list(session.scalars(select(Observation).where(Observation.created_at < cutoff)))
    groups: dict[tuple, list[Observation]] = defaultdict(list)
    for r in rows:
        groups[_day_key(r)].append(r)
    for (day, asn, region, connection), group in groups.items():
        counts = Counter(r.conclusion_code for r in group)
        existing = _find_daily(session, DailyObservationStat, day, asn, region, connection)
        if existing is None:
            session.add(DailyObservationStat(day=day, isp_asn=asn, isp_name=group[0].isp_name, region=region,
                                             connection_type=connection, count=len(group),
                                             conclusion_counts=dict(counts)))
        else:
            existing.count += len(group)
            existing.conclusion_counts = dict(Counter(existing.conclusion_counts) + counts)
    ids = [r.id for r in rows]
    for i in range(0, len(ids), CHUNK):
        session.execute(delete(Observation).where(Observation.id.in_(ids[i:i + CHUNK])))
    return len(ids)


def run_retention(session, now: datetime) -> int:
    """彙整並刪除超過 90 天的檢測和觀察紀錄，回傳刪除幾筆。"""
    cutoff = cutoff_of(now)
    deleted = _retain_observations(session, cutoff)
    rows = list(session.scalars(select(Measurement).where(Measurement.created_at < cutoff)))
    if not rows:
        session.commit()
        return deleted
    groups: dict[tuple, list[Measurement]] = defaultdict(list)
    for r in rows:
        groups[_day_key(r)].append(r)

    for (day, asn, region, connection), group in groups.items():
        summary = _summarize(group)
        existing = _find_daily(session, DailyStat, day, asn, region, connection)
        if existing is None:
            session.add(DailyStat(day=day, isp_asn=asn, isp_name=group[0].isp_name, region=region,
                                  connection_type=connection, **summary))
        else:
            # 正常不會發生（整天一起處理）；萬一發生，次數相加，中位數保留樣本多的那一份
            if summary["first_count"] > existing.first_count:
                for key in ("median_download_mbps", "median_upload_mbps", "median_latency_ms", "median_bloat_ms"):
                    setattr(existing, key, summary[key])
            existing.count += summary["count"]
            existing.first_count += summary["first_count"]
            existing.diagnosis_counts = dict(Counter(existing.diagnosis_counts) + Counter(summary["diagnosis_counts"]))
            merged = defaultdict(Counter, {a: Counter(c) for a, c in (existing.retest_counts or {}).items()})
            for a, c in summary["retest_counts"].items():
                merged[a].update(c)
            existing.retest_counts = {a: dict(c) for a, c in merged.items()}

    ids = [r.id for r in rows]
    for i in range(0, len(ids), CHUNK):
        chunk = ids[i:i + CHUNK]
        # 還沒到期的重測、觀察如果連到要刪的檢測，先把連結拿掉（例如檢測在 23:59、觀察在隔天 00:02）
        session.execute(update(Measurement).where(Measurement.parent_id.in_(chunk)).values(parent_id=None))
        session.execute(update(Observation).where(Observation.measurement_id.in_(chunk)).values(measurement_id=None))
    for i in range(0, len(ids), CHUNK):
        session.execute(delete(Measurement).where(Measurement.id.in_(ids[i:i + CHUNK])))
    session.commit()
    return deleted + len(ids)


class Retention:
    """每天（台灣時間）最多執行一次清理。"""

    def __init__(self, session_factory, now=None):
        self._sessions = session_factory
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._done_day: str | None = None  # 已經執行過的日期（台灣時間）
        self._lock = threading.Lock()

    def maybe_run(self) -> int:
        now = self._now()
        today = as_utc(now).astimezone(TAIWAN).date().isoformat()
        if self._done_day == today:
            return 0
        if not self._lock.acquire(blocking=False):
            return 0  # 另一個請求正在清理
        try:
            with self._sessions() as session:
                state = session.get(AppState, STATE_KEY)
                deleted = 0
                if state is None or state.value != today:
                    deleted = run_retention(session, now)
                    session.merge(AppState(key=STATE_KEY, value=today))
                    session.commit()
            self._done_day = today
            return deleted
        finally:
            self._lock.release()
