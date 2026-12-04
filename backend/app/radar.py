"""Cloudflare Radar：和同電信的一般使用者比較、統計頁用的資料。

用到兩套資料（詳見 docs/比較規則.md）：
1. 測速資料（quality/speed）：來自 Cloudflare 測速，和我們用同一套程式庫，所以可以直接比。
   只有「過去 90 天」的匯總。我們用「測速結果的分布」（histogram）算中位數和百分位，
   不用 summary 的「典型值」：實測發現典型值和分布的中位數差很多（中華電信下載 141 vs 101 Mbps），
   官方文件也沒說明怎麼算，報告裡無法解釋。
2. 網路品質指數（quality/iqi）：每小時的延遲（25／50／75 百分位），量法和測速不同，數字不能直接和使用者比，
   只用來看「這家電信現在和平常同一時段比，有沒有明顯變慢」。

API token 只放在後端（環境變數），前端看不到。回應存在資料庫快取，避免每次都呼叫 API。
"""

import json
import ssl
import statistics
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import certifi

from .db import RadarCache
from .iplookup import ISP_NAMES_ZH

RADAR_BASE = "https://api.cloudflare.com/client/v4/radar"
SPEED_TTL = timedelta(hours=24)  # 測速資料是 90 天匯總，一天更新一次就夠
IQI_TTL = timedelta(hours=1)     # 網路品質指數每小時更新
BANDWIDTH_BUCKET = 10            # 速度分布每一格 10 Mbps
LATENCY_BUCKET = 5               # 延遲分布每一格 5 ms
MIN_RADAR_TESTS = 100            # 測速次數太少的電信不比較
WORSE_RATIO = 1.5                # 延遲到平常同時段的 1.5 倍以上，算「比平常慢」
MIN_USUAL_POINTS = 3             # 至少要有 3 天同一時段的資料才算得出「平常」
NOW_MAX_AGE = timedelta(hours=3) # 最新一筆資料離檢測時間超過 3 小時就不比

# 統計頁固定列出的台灣主要電信。Radar 的排行會混進學校、小型業者，主要電信反而排不進前面。
MAJOR_TW_ASNS = [3462, 17421, 24158, 9924, 9674, 4780, 38841, 131596, 1659]


class RadarError(Exception):
    """Radar API 呼叫失敗（網路錯誤、token 錯誤、回應格式不對）。"""


def http_fetch(token: str, path: str, params: dict) -> dict:
    """呼叫 Radar API，回傳 result 部分。"""
    url = f"{RADAR_BASE}{path}?{urllib.parse.urlencode({**params, 'format': 'json'})}"
    request = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})
    context = ssl.create_default_context(cafile=certifi.where())
    try:
        with urllib.request.urlopen(request, timeout=15, context=context) as resp:
            body = json.loads(resp.read())
    except urllib.error.HTTPError as err:
        # 錯誤訊息不含 token，可以記下狀態碼方便除錯
        raise RadarError(f"HTTP {err.code}") from None
    except (OSError, ValueError) as err:
        raise RadarError(type(err).__name__) from None
    if not body.get("success") or "result" not in body:
        raise RadarError("回應格式不對")
    return body["result"]


def as_utc(dt: datetime) -> datetime:
    """SQLite 讀回來的時間沒有時區，一律當成 UTC。"""
    return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)


class RadarClient:
    """呼叫 Radar API，結果快取在資料庫。API 失敗時，有舊的快取就先用舊的。"""

    def __init__(self, token: str | None, session_factory, fetch=None, now=None):
        self._token = token
        self._sessions = session_factory
        self._fetch = fetch or (lambda path, params: http_fetch(self._token, path, params))
        self.configured = bool(token) or fetch is not None
        self._now = now or (lambda: datetime.now(timezone.utc))
        self._locks: dict[str, threading.Lock] = defaultdict(threading.Lock)
        self._locks_guard = threading.Lock()

    def _lock(self, key: str) -> threading.Lock:
        with self._locks_guard:
            return self._locks[key]

    def get(self, path: str, params: dict, ttl: timedelta) -> dict:
        """取得一個查詢的結果（有快取用快取）。失敗而且沒有快取時丟出 RadarError。"""
        if not self.configured:
            raise RadarError("沒有設定 CLOUDFLARE_API_TOKEN")
        key = f"{path}?{urllib.parse.urlencode(sorted(params.items()))}"
        # 同一個查詢同時只呼叫一次 API，其他請求等它完成後直接用快取
        with self._lock(key):
            with self._sessions() as session:
                cached = session.get(RadarCache, key)
                stale = cached.data if cached else None
                if cached and self._now() - as_utc(cached.fetched_at) < ttl:
                    return stale
            # 呼叫 API 時不佔用資料庫連線（API 最久等 15 秒）
            try:
                data = self._fetch(path, params)
            except RadarError:
                if stale is not None:
                    return stale  # 舊資料總比沒有好
                raise
            with self._sessions() as session:
                session.merge(RadarCache(key=key, data=data, fetched_at=self._now()))
                session.commit()
            return data

    # 常用的查詢
    def speed_histogram(self, asn: int, location: str | None, metric_group: str) -> dict:
        bucket = BANDWIDTH_BUCKET if metric_group == "BANDWIDTH" else LATENCY_BUCKET
        params = {"asn": str(asn), "metricGroup": metric_group, "bucketSize": str(bucket)}
        if location:
            params["location"] = location
        return self.get("/quality/speed/histogram", params, SPEED_TTL)

    def iqi_latency(self, asn: int, location: str | None) -> dict:
        params = {"metric": "LATENCY", "asn": str(asn), "dateRange": "7d", "aggInterval": "1h"}
        if location:
            params["location"] = location
        return self.get("/quality/iqi/timeseries_groups", params, IQI_TTL)


# ---------- 分布的計算 ----------

def _histogram(result: dict, key: str) -> tuple[list[float], list[float], float]:
    h = result["histogram_0"]
    mins = [float(x) for x in h["bucketMin"]]
    counts = [float(x) for x in h[key]]
    bucket = float(result.get("meta", {}).get("bucketSize") or (mins[1] - mins[0] if len(mins) > 1 else 1))
    return mins, counts, bucket


def share_below(mins: list[float], counts: list[float], bucket: float, value: float) -> float | None:
    """有多少比例的測速結果小於 value（同一格裡面當作平均分布，按比例計算）。"""
    total = sum(counts)
    if total <= 0:
        return None
    below = 0.0
    for start, count in zip(mins, counts):
        if value >= start + bucket:
            below += count
        elif value > start:
            below += count * (value - start) / bucket
    return below / total


def median_from_histogram(mins: list[float], counts: list[float], bucket: float) -> float | None:
    """由分布算中位數（同一格裡面按比例內插）。"""
    total = sum(counts)
    if total <= 0:
        return None
    half = total / 2
    acc = 0.0
    for start, count in zip(mins, counts):
        if count > 0 and acc + count >= half:
            return start + (half - acc) / count * bucket
        acc += count
    return mins[-1]


# 要比較的指標：Radar 分布的欄位、哪一組資料、數字越大越好嗎
SPEED_METRICS = {
    "download": ("bandwidthDownload", "BANDWIDTH", True),
    "upload": ("bandwidthUpload", "BANDWIDTH", True),
    "latency": ("latencyIdle", "LATENCY", False),
}


def speed_comparison(bandwidth: dict, latency: dict, you: dict[str, float | None]) -> dict:
    """和同電信過去 90 天的測速結果比：中位數、使用者比幾 % 的結果好。"""
    tests = int((bandwidth.get("meta", {}).get("totalTests") or [0])[0])
    date_range = (bandwidth.get("meta", {}).get("dateRange") or [{}])[0]
    metrics = {}
    for name, (key, group, higher_is_better) in SPEED_METRICS.items():
        result = bandwidth if group == "BANDWIDTH" else latency
        mins, counts, bucket = _histogram(result, key)
        median = median_from_histogram(mins, counts, bucket)
        value = you.get(name)
        better = None
        if value is not None:
            below = share_below(mins, counts, bucket, value)
            if below is not None:
                pct = below if higher_is_better else 1 - below
                better = min(99, max(1, round(pct * 100)))  # 不說 0% 或 100%，分布的格子沒有那麼精確
        metrics[name] = {
            "you": value,
            "median": round(median, 1) if median is not None else None,
            "better_than_pct": better,
        }
    return {
        "status": "ok" if tests >= MIN_RADAR_TESTS else "too_few",
        "tests": tests,
        "period": {"start": date_range.get("startTime"), "end": date_range.get("endTime")},
        "metrics": metrics,
    }


# ---------- 網路品質指數：現在和平常比 ----------

def _iqi_points(result: dict) -> list[tuple[datetime, dict[str, float | None]]]:
    series = result["serie_0"]
    points = []
    for i, ts in enumerate(series["timestamps"]):
        t = as_utc(datetime.fromisoformat(ts.replace("Z", "+00:00")))
        values = {}
        for q in ("p25", "p50", "p75"):
            try:
                values[q] = float(series[q][i])
            except (KeyError, IndexError, TypeError, ValueError):
                values[q] = None
        points.append((t, values))
    return points


def isp_now(result: dict, at: datetime) -> dict:
    """at 這個時間，這家電信的延遲（中位數）和過去幾天同一時段比。"""
    points = [(t, v["p50"]) for t, v in _iqi_points(result) if v["p50"] is not None and v["p50"] > 0]
    at = as_utc(at)
    current = [(t, v) for t, v in points if t <= at and at - t <= NOW_MAX_AGE]
    if not current:
        return {"status": "unknown"}
    now_time, now_value = current[-1]
    usual = [v for t, v in points if t.hour == now_time.hour and t < now_time - timedelta(hours=12)]
    if len(usual) < MIN_USUAL_POINTS:
        return {"status": "unknown"}
    usual_value = statistics.median(usual)
    ratio = now_value / usual_value
    status = "worse" if ratio >= WORSE_RATIO else "better" if ratio <= 1 / WORSE_RATIO else "normal"
    return {
        "status": status,
        "time": now_time.isoformat().replace("+00:00", "Z"),
        "latency_now": round(now_value, 1),
        "latency_usual": round(usual_value, 1),
        "ratio": round(ratio, 2),
    }


def last_hours(result: dict, hours: int = 24) -> dict:
    """最近 hours 小時的延遲（統計頁畫圖用）。"""
    points = _iqi_points(result)[-hours:]
    return {
        "timestamps": [t.isoformat().replace("+00:00", "Z") for t, _ in points],
        **{q: [v[q] for _, v in points] for q in ("p25", "p50", "p75")},
    }


# ---------- 給 API 用的組合 ----------

def compare_isp(client: RadarClient | None, asn: int | None, location: str | None,
                you: dict[str, float | None], at: datetime) -> dict:
    """檢測結果頁的「和同電信比」與「電信業者現在正常嗎」。"""
    if not asn:
        return {"radar": {"status": "no_isp"}, "isp_now": {"status": "no_isp"}}
    if client is None or not client.configured:
        return {"radar": {"status": "unavailable"}, "isp_now": {"status": "unavailable"}}
    with ThreadPoolExecutor(max_workers=3) as pool:
        jobs = {
            "bandwidth": pool.submit(client.speed_histogram, asn, location, "BANDWIDTH"),
            "latency": pool.submit(client.speed_histogram, asn, location, "LATENCY"),
            "iqi": pool.submit(client.iqi_latency, asn, location),
        }
    results = {}
    for name, job in jobs.items():
        try:
            results[name] = job.result()
        except (RadarError, KeyError, ValueError):
            results[name] = None

    radar = {"status": "unavailable"}
    if results["bandwidth"] and results["latency"]:
        try:
            radar = speed_comparison(results["bandwidth"], results["latency"], you)
        except (KeyError, ValueError, IndexError, TypeError):
            radar = {"status": "unavailable"}
    now = {"status": "unavailable"}
    if results["iqi"]:
        try:
            now = isp_now(results["iqi"], at)
        except (KeyError, ValueError, IndexError, TypeError):
            now = {"status": "unavailable"}
    return {"radar": radar, "isp_now": now}


def _isp_overview(client: RadarClient, asn: int, at: datetime) -> dict:
    row = {"asn": asn, "name": ISP_NAMES_ZH.get(asn, f"AS{asn}")}
    try:
        speed = speed_comparison(client.speed_histogram(asn, "TW", "BANDWIDTH"),
                                 client.speed_histogram(asn, "TW", "LATENCY"), {})
        row.update(status=speed["status"], tests=speed["tests"], period=speed["period"],
                   **{name: m["median"] for name, m in speed["metrics"].items()})
    except (RadarError, KeyError, ValueError, IndexError, TypeError):
        row["status"] = "unavailable"
    try:
        iqi = client.iqi_latency(asn, "TW")
        row["now"] = isp_now(iqi, at)
        row["last_24h"] = last_hours(iqi, 24)
    except (RadarError, KeyError, ValueError, IndexError, TypeError):
        row["now"] = {"status": "unavailable"}
        row["last_24h"] = None
    return row


def isps_overview(client: RadarClient | None, at: datetime) -> dict:
    """統計頁：台灣主要電信的速度、延遲（過去 90 天）和最近 24 小時的延遲。"""
    if client is None or not client.configured:
        return {"status": "unavailable", "isps": []}
    with ThreadPoolExecutor(max_workers=6) as pool:
        rows = list(pool.map(lambda asn: _isp_overview(client, asn, at), MAJOR_TW_ASNS))
    if all(r["status"] == "unavailable" for r in rows):
        return {"status": "unavailable", "isps": []}
    return {"status": "ok", "isps": rows}
