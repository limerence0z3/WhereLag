"""分享連結（M7）：用分享代碼找出「一輪」檢測，整理成可以公開的資料。

一輪 = 第一次檢測 + 照建議做的重測（parent_id 連到第一次檢測）+ 這些檢測之後做的持續觀察（measurement_id）。
任何一次檢測或持續觀察的分享代碼都找得到整輪。分享頁（frontend/share.html）用這些資料、以「現在的」診斷規則重新算結果。

公開的：量到的數字、診斷代碼和分數、使用者選的情況、網路方案速度（有填的話）、重測做了什麼、
「剛剛卡了」的時間、電信業者、縣市、連線方式、裝置類型、檢測時間、自訂網址的網域名稱。
不公開的：資料庫內部編號、其他紀錄的分享代碼、這一輪密鑰的雜湊、瀏覽器、版本、測速錯誤訊息的內容（只給個數）、
對照網站的網址（網站名稱用伺服器的清單重新產生，見 sites.py）。
IP 本來就沒有存。超過保存期限（90 天）的紀錄就算還沒被清掉，也當作找不到。
一輪的紀錄太多時，只回傳第一次檢測和最近的幾次，並標記 truncated。
"""

from datetime import datetime

from sqlalchemy import select

from .db import Measurement, Observation
from .iplookup import COUNTRY_NAMES_ZH
from .retention import cutoff_of
from .sites import clean_host, public_sites
from .stats import as_utc

SCHEMA_VERSION = 1
# 一輪最多回傳幾次（正常使用不會超過，只是避免有人灌資料、讓一次回應變得很大）
MAX_TESTS = 20          # 第一次檢測 + 最近的 19 次重測
MAX_OBSERVATIONS = 10   # 最近的 10 次持續觀察（10 分鐘的一筆約 10 KB）

SPEED_FIELDS = (
    "download_mbps", "upload_mbps", "latency_idle_ms", "jitter_idle_ms",
    "latency_loaded_down_ms", "jitter_loaded_down_ms", "latency_loaded_up_ms", "jitter_loaded_up_ms",
)


def iso(dt: datetime | None) -> str | None:
    """UTC 時間的文字（結尾是 Z）。SQLite 讀回來的時間沒有時區，一律當作 UTC。"""
    return as_utc(dt).isoformat().replace("+00:00", "Z") if dt else None


def _isp(row) -> dict | None:
    return {"asn": row.isp_asn, "name": row.isp_name} if row.isp_asn else None


def _region(row) -> dict | None:
    if not row.country_code:
        return None
    return {"country_code": row.country_code, "country": COUNTRY_NAMES_ZH.get(row.country_code), "name": row.region}


def _test(m: Measurement) -> dict:
    meta = m.meta or {}
    return {
        "created_at": iso(m.created_at),
        "symptom": m.symptom,
        "connection_type": m.connection_type,
        "custom_host": clean_host(m.custom_host),
        "plan_mbps": m.plan_mbps,
        "device_type": m.device_type,
        "isp": _isp(m),
        "region": _region(m),
        "speed": {f: getattr(m, f) for f in SPEED_FIELDS},
        "sites": public_sites(m.sites, m.custom_host),
        "meta": {
            "elapsed_s": meta.get("elapsed_s"),
            "bytes_down": meta.get("bytes_down"),
            "bytes_up": meta.get("bytes_up"),
            "error_count": len(meta.get("speedtest_errors") or []),
        },
        "diagnosis": {
            "rules_version": m.rules_version, "code": m.diagnosis_code, "score": m.score, "confidence": m.confidence,
        } if m.diagnosis_code else None,
        "retest": {"action": m.retest_action, "improved": m.retest_improved} if m.retest_action else None,
    }


def _observation(o: Observation, after_test: int | None) -> dict:
    return {
        "after_test": after_test,  # 在第幾次檢測（tests 的索引）之後做的；None：那次檢測不在這裡
        "created_at": iso(o.created_at),
        "started_at": iso(o.started_at),
        "symptom": o.symptom,
        "connection_type": o.connection_type,
        "device_type": o.device_type,
        "isp": _isp(o),
        "region": _region(o),
        "duration_s": o.duration_s,
        "elapsed_s": o.elapsed_s,
        "interval_ms": o.interval_ms,
        "samples": o.samples,
        "marks": o.marks or [],
        "end_speed": o.end_speed,
        "rules_version": o.rules_version,
        "conclusion": o.conclusion_code,
    }


def fresh(row, cutoff: datetime):
    """還在保存期限內的紀錄；超過的當作沒有。"""
    return row if row is not None and as_utc(row.created_at) >= cutoff else None


def public_round(session, share_id: str, now: datetime) -> dict | None:
    """用分享代碼找出整輪，回傳可以公開的資料；找不到或已經超過保存期限回傳 None。"""
    cutoff = cutoff_of(now)
    m = fresh(session.scalar(select(Measurement).where(Measurement.share_id == share_id)), cutoff)
    lone = None
    if m is None:
        lone = fresh(session.scalar(select(Observation).where(Observation.share_id == share_id)), cutoff)
        if lone is None:
            return None
        if lone.measurement_id is not None:
            m = fresh(session.get(Measurement, lone.measurement_id), cutoff)
    if m is None:  # 只有一次持續觀察（觀察前的檢測沒有存成功）
        return {"schema_version": SCHEMA_VERSION, "truncated": False, "tests": [],
                "observations": [_observation(lone, None)]}

    root = m
    if m.parent_id is not None:
        root = fresh(session.get(Measurement, m.parent_id), cutoff) or m
    # 太多時留最近的幾次（多查一筆，才知道有沒有超過）：最新的結果放在分享頁最上面，不能被截掉
    retests = session.scalars(
        select(Measurement)
        .where(Measurement.parent_id == root.id, Measurement.created_at >= cutoff)
        .order_by(Measurement.created_at.desc(), Measurement.id.desc())
        .limit(MAX_TESTS)
    ).all()
    truncated = len(retests) > MAX_TESTS - 1
    tests = [root, *reversed(retests[:MAX_TESTS - 1])]
    index = {t.id: i for i, t in enumerate(tests)}
    observations = session.scalars(
        select(Observation)
        .where(Observation.measurement_id.in_(list(index)), Observation.created_at >= cutoff)
        .order_by(Observation.created_at.desc(), Observation.id.desc())
        .limit(MAX_OBSERVATIONS + 1)
    ).all()
    truncated = truncated or len(observations) > MAX_OBSERVATIONS
    return {
        "schema_version": SCHEMA_VERSION,
        "truncated": truncated,
        "tests": [_test(t) for t in tests],
        "observations": [_observation(o, index[o.measurement_id]) for o in reversed(observations[:MAX_OBSERVATIONS])],
    }
