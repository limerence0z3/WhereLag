"""單元測試：IP 資料整理、User-Agent、次數限制、設定。"""

import pytest
from starlette.requests import Request

from app.config import BACKEND_DIR, Settings, normalize_database_url
from app.iplookup import CITY_TO_COUNTY, IpLookup, describe
from app.main import client_ip, is_loopback
from app.ratelimit import RateLimiter
from app.useragent import browser_family, device_type, parse

# ---------- IP 資料整理 ----------


def city_record(city_en, iso="TW", country_en="Taiwan"):
    return {"country": {"iso_code": iso, "names": {"en": country_en}}, "city": {"names": {"en": city_en}}}


def test_describe_taiwan_city_to_county():
    info = describe(city_record("Banqiao District"), {"autonomous_system_number": 3462,
                                                       "autonomous_system_organization": "Chunghwa Telecom Co., Ltd."})
    assert (info.asn, info.isp_name, info.country_code, info.country_name, info.region) == \
        (3462, "中華電信", "TW", "臺灣", "新北市")


def test_describe_unknown_city_and_isp():
    info = describe(city_record("Somewhere"), {"autonomous_system_number": 64512,
                                                "autonomous_system_organization": "Example ISP"})
    assert info.region is None
    assert info.isp_name == "Example ISP"  # 沒有中文名稱就用英文


def test_describe_other_country_has_no_region():
    info = describe(city_record("Tokyo", "JP", "Japan"), None)
    assert (info.country_code, info.country_name, info.region, info.asn) == ("JP", "Japan", None, None)


def test_county_names_are_valid():
    counties = {"臺北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣", "臺中市", "彰化縣", "南投縣",
                "雲林縣", "嘉義市", "嘉義縣", "臺南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "臺東縣", "澎湖縣",
                "金門縣", "連江縣"}
    assert set(CITY_TO_COUNTY.values()) <= counties


def test_lookup_without_files(tmp_path):
    lookup = IpLookup(tmp_path)
    assert not lookup.loaded
    assert lookup.lookup("8.8.8.8").asn is None
    assert lookup.lookup("not-an-ip").asn is None


REAL_IPDB = BACKEND_DIR / "data" / "dbip-asn-lite.mmdb"


@pytest.mark.skipif(not REAL_IPDB.exists(), reason="沒有下載 DB-IP 資料庫")
def test_lookup_real_database():
    """用真的 DB-IP 資料查中華電信 HiNet 的 DNS 伺服器（168.95.1.1）。"""
    lookup = IpLookup(BACKEND_DIR / "data")
    try:
        info = lookup.lookup("168.95.1.1")
        assert info.asn == 3462 and info.isp_name == "中華電信" and info.country_code == "TW"
    finally:
        lookup.close()


# ---------- User-Agent ----------

UAS = {
    "iphone_safari": ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
                      "(KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1", "mobile", "safari"),
    "iphone_chrome": ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
                      "(KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1", "mobile", "chrome"),
    "iphone_line": ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 "
                    "(KHTML, like Gecko) Mobile/15E148 Safari Line/14.19.0", "mobile", "line"),
    "android_samsung": ("Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 (KHTML, like Gecko) "
                        "SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36", "mobile", "samsung"),
    "android_tablet": ("Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) "
                       "Chrome/131.0.0.0 Safari/537.36", "tablet", "chrome"),
    "mac_chrome": ("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) "
                   "Chrome/131.0.0.0 Safari/537.36", "desktop", "chrome"),
    "win_edge": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) "
                 "Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0", "desktop", "edge"),
    "win_firefox": ("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0",
                    "desktop", "firefox"),
    "fb_inapp": ("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) "
                 "Mobile/15E148 [FBAN/FBIOS;FBAV/490.0.0]", "mobile", "facebook"),
}


@pytest.mark.parametrize("name", UAS)
def test_user_agent(name):
    ua, device, browser = UAS[name]
    assert device_type(ua) == device
    assert browser_family(ua) == browser


def test_user_agent_missing():
    assert parse(None) == (None, None)
    assert parse("curl/8.0") == ("desktop", "other")


# ---------- 次數限制 ----------


def test_rate_limiter_window():
    now = [0.0]
    limiter = RateLimiter(limit=2, window_seconds=3600, clock=lambda: now[0])
    assert limiter.allow("1.2.3.4") and limiter.allow("1.2.3.4")
    assert not limiter.allow("1.2.3.4")
    assert limiter.allow("5.6.7.8")       # 不同 IP 分開計算
    now[0] = 3600                         # 一小時後重新計算
    assert limiter.allow("1.2.3.4")


def test_rate_limiter_does_not_keep_raw_ip():
    limiter = RateLimiter(limit=5)
    limiter.allow("203.0.113.9")
    assert "203.0.113.9" not in repr(limiter._hits)


def test_rate_limiter_zero_means_unlimited():
    limiter = RateLimiter(limit=0)
    assert all(limiter.allow("1.1.1.1") for _ in range(100))


# ---------- 設定與 IP 取得 ----------


def test_normalize_database_url():
    assert normalize_database_url("postgres://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_database_url("postgresql://u:p@h/db?sslmode=require") == \
        "postgresql+psycopg://u:p@h/db?sslmode=require"
    assert normalize_database_url("sqlite:///x.db") == "sqlite:///x.db"


def make_request(headers=None, client=("10.0.0.5", 1234)):
    scope = {"type": "http", "headers": [(k.lower().encode(), v.encode()) for k, v in (headers or {}).items()],
             "client": client}
    return Request(scope)


def test_client_ip_from_connection():
    assert client_ip(make_request(), Settings()) == "10.0.0.5"


def test_client_ip_from_header():
    settings = Settings(client_ip_header="x-forwarded-for")
    req = make_request({"X-Forwarded-For": "203.0.113.9, 10.0.0.1"})
    assert client_ip(req, settings) == "203.0.113.9"
    assert client_ip(make_request(), settings) == "10.0.0.5"  # 沒有標頭就用連線來源


def test_is_loopback():
    assert is_loopback("127.0.0.1") and is_loopback("::1")
    assert not is_loopback("10.0.0.5") and not is_loopback("testclient") and not is_loopback(None)
