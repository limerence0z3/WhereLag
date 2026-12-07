"""API 的資料格式與檢查規則（用 pydantic）。

前端送來的資料不能完全相信：每個欄位都限制型別、範圍、長度，不合規定就回 422 錯誤。
多出來、不認得的欄位直接忽略（extra="ignore"），讓前端之後加欄位時舊版後端不會壞掉。
"""

from datetime import datetime
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .sites import clean_host

# 要和前端 frontend/js/config.js 的 SYMPTOMS、CONNECTION_TYPES 一致
Symptom = Literal["slow_web", "video_buffering", "game_lag", "call_choppy", "site_down", "slow_download", "unstable"]
ConnectionType = Literal["wifi", "wired", "mobile"]
SiteStatus = Literal["ok", "timeout", "error", "maybe_blocked"]
# 要和前端 frontend/js/diagnosis.js 的 DIAGNOSIS_CODES 一致（tests/test_api.py 會檢查）
DiagnosisCode = Literal[
    "incomplete", "site_unreachable", "site_slow", "bufferbloat", "wifi_unstable", "mobile_signal",
    "line_quality", "route_slow", "below_plan_wired", "below_plan_wifi", "overall_slow", "site_ok_now", "mostly_fine", "looks_fine",
]
# 要和前端 frontend/js/retest.js 的 RETEST_ACTIONS 一致（tests/test_api.py 會檢查）
RetestAction = Literal[
    "near_router", "wired", "mobile_data", "pause_downloads", "restart_router", "better_signal", "switch_wifi", "same",
]

# 要和前端 frontend/js/observe.js 的 OBSERVE_CODES 一致（tests/test_observations.py 會檢查）
ObserveCode = Literal[
    "obs_too_short", "obs_mostly_missing", "obs_drops", "obs_unstable", "obs_one_spike", "obs_app_side", "obs_stable",
]
# 要和前端 frontend/js/config.js 的 OBSERVE_TARGETS 一致
ObserveTarget = Literal["cloudflare", "google"]
OBSERVE_MAX_SECONDS = 600  # 最長 10 分鐘

# 常用的數值範圍（可以是 None，代表沒量到）
Ms = Annotated[float | None, Field(ge=0, le=600_000)]      # 毫秒：最多 10 分鐘
Mbps = Annotated[float | None, Field(ge=0, le=100_000)]    # 速度：最多 100 Gbps

SHARE_ID = r"^[A-Za-z0-9_-]{8,16}$"
# 這一輪的密鑰（M7）：前端每一輪隨機產生，重測、持續觀察都帶同一把；後端只存它的雜湊，見 db.py 的 round_hash
RoundToken = Annotated[str | None, Field(default=None, pattern=r"^[A-Za-z0-9_-]{16,64}$")]


class Lenient(BaseModel):
    model_config = ConfigDict(extra="ignore")


class SpeedIn(Lenient):
    download_mbps: Mbps = None
    upload_mbps: Mbps = None
    latency_idle_ms: Ms = None
    jitter_idle_ms: Ms = None
    latency_loaded_down_ms: Ms = None
    jitter_loaded_down_ms: Ms = None
    latency_loaded_up_ms: Ms = None
    jitter_loaded_up_ms: Ms = None


class ScoreIn(Lenient):
    """Cloudflare 測速程式庫算的情境分數（影音串流、遊戲、視訊通話）。"""
    points: float | None = Field(default=None, ge=0, le=1000)
    classificationIdx: int | None = Field(default=None, ge=0, le=10)
    classificationName: str | None = Field(default=None, max_length=20)


class ScoresIn(Lenient):
    streaming: ScoreIn | None = None
    gaming: ScoreIn | None = None
    rtc: ScoreIn | None = None


class SiteIn(Lenient):
    id: str = Field(max_length=32, pattern=r"^[a-z0-9_]+$")
    name: str = Field(max_length=255)
    url: str = Field(max_length=2048)
    kind: Literal["cdn", "origin", "custom"]
    status: SiteStatus
    cold_ms: Ms = None
    warm_median_ms: Ms = None
    warm_min_ms: Ms = None
    warm_max_ms: Ms = None
    samples_ms: list[Annotated[float, Field(ge=0, le=600_000)]] = Field(default_factory=list, max_length=20)


class SpeedtestErrorIn(Lenient):
    message: str = Field(max_length=500)
    status: int | str | None = None

    @field_validator("message", mode="before")
    @classmethod
    def truncate(cls, v):
        # 錯誤訊息可能很長，只留前 500 個字，不要因為這樣讓整筆資料存不進去
        return str(v)[:500]


class MetaIn(Lenient):
    elapsed_s: float | None = Field(default=None, ge=0, le=3600)
    speed_elapsed_s: float | None = Field(default=None, ge=0, le=3600)
    bytes_down: int | None = Field(default=None, ge=0, le=10**11)
    bytes_up: int | None = Field(default=None, ge=0, le=10**11)
    speedtest_lib_version: str | None = Field(default=None, max_length=20)
    speedtest_errors: list[SpeedtestErrorIn] = Field(default_factory=list, max_length=100)


class DiagnosisIn(Lenient):
    """前端算好的診斷結果（只存代碼和分數，白話說明由前端依代碼產生）。"""
    rules_version: str = Field(max_length=10, pattern=r"^[0-9a-z.]+$")
    score: int | None = Field(default=None, ge=0, le=100)
    code: DiagnosisCode
    confidence: Literal["high", "medium", "low"]


class RetestIn(Lenient):
    """引導重測：這次是照哪個動作做的重測，和第一次檢測的分享代碼（用來把同一輪連起來）。"""
    parent_share_id: str | None = Field(default=None, pattern=SHARE_ID)
    action: RetestAction
    improved: bool | None = None  # 和上一次比，有沒有明顯變好；None 代表比不出來


class MeasurementIn(Lenient):
    """前端送來的一次檢測結果。前端送的 created_at 會被忽略，以伺服器時間為準。"""
    schema_version: Literal[1]
    app_version: str = Field(max_length=20)
    symptom: Symptom
    connection_type: ConnectionType
    custom_url: str | None = Field(default=None, max_length=2048)
    plan_mbps: int | None = Field(default=None, ge=1, le=100_000)  # 使用者選填的方案速度
    speed: SpeedIn
    cloudflare_scores: ScoresIn | None = None
    sites: list[SiteIn] = Field(max_length=12)
    meta: MetaIn
    diagnosis: DiagnosisIn | None = None
    retest: RetestIn | None = None
    round_token: RoundToken = None

    def custom_host(self) -> str | None:
        """自訂網址只留網域名稱（路徑、查詢字串可能含有個人資料，不存）。不像網域的文字當作沒有（見 sites.py）。"""
        if not self.custom_url:
            return None
        try:
            host = urlsplit(self.custom_url).hostname
        except ValueError:
            return None
        return clean_host(host)


# ---------- 持續觀察（M6） ----------

# 每秒的延遲：毫秒、-1（沒回應）或 None（沒量到）
ObserveSample = Annotated[float | None, Field(ge=-1, le=600_000)]
ObserveCount = Annotated[int, Field(ge=0, le=OBSERVE_MAX_SECONDS)]


def _check_samples(values: list[float | None]) -> list[float | None]:
    for v in values:
        if v is not None and v < 0 and v != -1:
            raise ValueError("延遲只能是 0 以上、-1（沒回應）或 null（沒量到）")
    return values


class ObserveSamplesIn(Lenient):
    cloudflare: list[ObserveSample] = Field(max_length=OBSERVE_MAX_SECONDS)
    google: list[ObserveSample] = Field(max_length=OBSERVE_MAX_SECONDS)

    _valid = field_validator("cloudflare", "google")(_check_samples)


class ObserveSummaryIn(Lenient):
    baseline_ms: Ms = None
    p95_ms: Ms = None
    spike_count: ObserveCount
    spike_seconds: ObserveCount
    drop_count: ObserveCount
    drop_seconds: ObserveCount
    longest_drop_s: ObserveCount
    missing_seconds: ObserveCount
    marks_matched: ObserveCount = 0
    site_issues: list[ObserveTarget] = Field(default_factory=list, max_length=2)


class ObservationIn(Lenient):
    """前端送來的一次持續觀察（格式見 frontend/js/observe.js 的 observationPayload）。"""
    schema_version: Literal[1]
    app_version: str = Field(max_length=20)
    rules_version: str = Field(max_length=10, pattern=r"^[0-9a-z.]+$")
    measurement_share_id: str | None = Field(default=None, pattern=SHARE_ID)
    round_token: RoundToken = None
    # 幾毫秒前開始觀察（M7）：送相對時間，使用者電腦的時鐘不準也沒關係。最多 2 小時（觀察 10 分鐘加上結束時的測速綽綽有餘）
    started_ago_ms: int | None = Field(default=None, ge=0, le=7_200_000)
    symptom: Symptom
    connection_type: ConnectionType
    duration_s: Literal[60, 180, 600]
    elapsed_s: ObserveCount
    interval_ms: int = Field(ge=500, le=5000)
    samples: ObserveSamplesIn
    marks: list[Annotated[int, Field(ge=0, lt=OBSERVE_MAX_SECONDS)]] = Field(default_factory=list, max_length=200)
    conclusion: ObserveCode
    summary: ObserveSummaryIn
    end_speed: SpeedIn | None = None

    @model_validator(mode="after")
    def consistent(self):
        if self.elapsed_s > self.duration_s:
            raise ValueError("觀察的秒數不能超過選的長度")
        if len(self.samples.cloudflare) != self.elapsed_s or len(self.samples.google) != self.elapsed_s:
            raise ValueError("每個網站都要有每一秒的資料")
        if any(t >= self.elapsed_s for t in self.marks):
            raise ValueError("「剛剛卡了」的時間超出觀察範圍")
        return self


class IspOut(BaseModel):
    asn: int | None
    name: str | None


class RegionOut(BaseModel):
    country_code: str | None
    country: str | None
    name: str | None          # 縣市；查不到是 None
    approximate: bool = True  # 依 IP 推估，可能不準


class MeasurementCreated(BaseModel):
    share_id: str
    created_at: datetime
    isp: IspOut | None
    region: RegionOut | None
