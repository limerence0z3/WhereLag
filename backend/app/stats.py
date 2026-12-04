"""本站使用者的比較與統計。

- 和本站使用者比：同電信＋同縣市＋同時段，樣本不夠就放寬（先不分時段，再不分縣市），至少 10 筆才顯示。
- 只算「第一次檢測」：不算重測（避免同一個人被算好幾次），也不算量測不完整的。
- 個別紀錄只保留 90 天（見 retention.py），更早的只剩每日統計（daily_stats）。
- 持續觀察（M6）：統計頁列出各種結論的次數；「觀察太短」「大部分時間沒量到」沒有結論，另外計算。
"""

import statistics
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone

from sqlalchemy import select

from .db import DailyObservationStat, DailyStat, Measurement, Observation

MIN_SAMPLES = 10
RECENT_DAYS = 90
MAX_ROWS = 20_000  # 一次最多讀幾筆來計算（資料很多時再改用資料庫計算）
TAIWAN = timezone(timedelta(hours=8))

# 沒有下結論的觀察（見 frontend/js/observe.js）
OBSERVE_INCONCLUSIVE = {"obs_too_short", "obs_mostly_missing"}

# 時段（台灣時間）：(代碼, 開始小時, 結束小時)
SLOTS = [("night", 0, 7), ("day", 7, 18), ("evening", 18, 24)]


def as_utc(dt: datetime) -> datetime:
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


def slot_of(dt: datetime) -> str:
    hour = as_utc(dt).astimezone(TAIWAN).hour
    return next(code for code, start, end in SLOTS if start <= hour < end)


def positive(value: float | None) -> float | None:
    """0 或負數當成沒量到（和前端 diagnosis.js 一樣）。"""
    return value if value is not None and value > 0 else None


def bloat_of(row: Measurement) -> float | None:
    """網路塞車：下載中、上傳中較大的延遲 − 閒置延遲（和前端 diagnosis.js 一樣）。"""
    idle = positive(row.latency_idle_ms)
    loaded = [v for v in (positive(row.latency_loaded_down_ms), positive(row.latency_loaded_up_ms)) if v]
    if idle is None or not loaded:
        return None
    return max(0.0, max(loaded) - idle)


def values_of(row: Measurement) -> dict[str, float | None]:
    return {
        "download": positive(row.download_mbps),
        "upload": positive(row.upload_mbps),
        "latency": positive(row.latency_idle_ms),
        "bloat": bloat_of(row),
    }


def is_first_complete(row: Measurement) -> bool:
    """第一次檢測，而且量測完整。"""
    return (row.parent_id is None and row.retest_action is None
            and positive(row.download_mbps) is not None and positive(row.latency_idle_ms) is not None
            and row.diagnosis_code != "incomplete")


def _median(values) -> float | None:
    values = [v for v in values if v is not None]
    return round(statistics.median(values), 1) if values else None


def medians(rows: list[Measurement], names=("download", "latency", "bloat")) -> dict[str, float | None]:
    all_values = [values_of(r) for r in rows]
    return {name: _median(v[name] for v in all_values) for name in names}


def _recent(session, now: datetime, *conditions) -> list[Measurement]:
    since = now - timedelta(days=RECENT_DAYS)
    query = (select(Measurement).where(Measurement.created_at >= since, *conditions)
             .order_by(Measurement.created_at.desc()).limit(MAX_ROWS))
    return list(session.scalars(query))


def site_comparison(session, m: Measurement, now: datetime) -> dict:
    """和本站同電信的使用者比（排除這筆自己）。"""
    you = {k: v for k, v in values_of(m).items() if k != "upload"}
    if not m.isp_asn:
        return {"status": "no_isp", "you": you}
    rows = [r for r in _recent(session, now, Measurement.isp_asn == m.isp_asn, Measurement.id != m.id,
                               Measurement.parent_id.is_(None), Measurement.retest_action.is_(None))
            if is_first_complete(r)]
    slot = slot_of(m.created_at)
    levels = []
    if m.region:
        levels.append(("isp_region_slot", lambda r: r.region == m.region and slot_of(r.created_at) == slot))
        levels.append(("isp_region", lambda r: r.region == m.region))
    levels.append(("isp", lambda r: True))
    for level, keep in levels:
        group = [r for r in rows if keep(r)]
        if len(group) >= MIN_SAMPLES:
            return {"status": "ok", "level": level, "region": m.region, "slot": slot,
                    "count": len(group), "medians": medians(group), "you": you}
    return {"status": "too_few", "count": len(rows), "min_count": MIN_SAMPLES, "you": you}


def observation_stats(session, now: datetime) -> dict:
    """持續觀察的結論分布。次數合計全部時間（含每日統計）；counted 是有下結論的次數（統計頁至少 10 次才顯示分布）。"""
    since = now - timedelta(days=RECENT_DAYS)
    codes = list(session.scalars(select(Observation.conclusion_code)
                                 .where(Observation.created_at >= since).limit(MAX_ROWS)))
    conclusions = Counter(codes)
    total = len(codes)
    for d in session.scalars(select(DailyObservationStat)):
        conclusions.update(d.conclusion_counts or {})
        total += d.count
    counted = {code: n for code, n in conclusions.items() if code not in OBSERVE_INCONCLUSIVE}
    return {
        "total": total,
        "counted": sum(counted.values()),
        "conclusions": [{"code": code, "count": n} for code, n in Counter(counted).most_common()],
    }


def site_stats(session, now: datetime) -> dict:
    """統計頁的本站部分。次數類合計全部時間（含每日統計），中位數只看最近 90 天。"""
    rows = _recent(session, now)
    daily = list(session.scalars(select(DailyStat)))
    first = [r for r in rows if is_first_complete(r)]

    diagnoses = Counter(r.diagnosis_code for r in first if r.diagnosis_code)
    connections = Counter(r.connection_type for r in rows)
    retests: dict[str, Counter] = defaultdict(Counter)
    for r in rows:
        if r.retest_action and r.retest_action != "same" and r.retest_improved is not None:
            retests[r.retest_action]["count"] += 1
            retests[r.retest_action]["improved"] += int(r.retest_improved)
    for d in daily:
        diagnoses.update(d.diagnosis_counts or {})
        connections[d.connection_type] += d.count
        for action, c in (d.retest_counts or {}).items():
            retests[action]["count"] += c.get("count", 0)
            retests[action]["improved"] += c.get("improved", 0)

    by_isp: dict[int, list[Measurement]] = defaultdict(list)
    for r in first:
        if r.isp_asn:
            by_isp[r.isp_asn].append(r)
    isps = [
        {"asn": asn, "name": group[0].isp_name, "count": len(group), **medians(group, ("download", "upload", "latency", "bloat"))}
        for asn, group in sorted(by_isp.items(), key=lambda kv: -len(kv[1]))
        if len(group) >= MIN_SAMPLES
    ]
    return {
        "min_count": MIN_SAMPLES,
        "recent_days": RECENT_DAYS,
        "total": len(rows) + sum(d.count for d in daily),
        "recent_total": len(rows),
        "first_total": sum(diagnoses.values()),
        "diagnoses": [{"code": code, "count": n} for code, n in diagnoses.most_common()],
        "connections": [{"type": t, "count": n} for t, n in connections.most_common()],
        "retests": sorted(
            ({"action": a, "count": c["count"], "improved": c["improved"]} for a, c in retests.items()),
            key=lambda x: -x["count"]),
        "isps": isps,
        "observations": observation_stats(session, now),
    }
