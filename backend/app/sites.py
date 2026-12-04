"""對照網站（多網站延遲）的名稱和自訂網址的網域檢查（M7）。

分享連結會把存下來的資料給別人看，所以畫面上的網站名稱不能直接用前端送來的文字：
有人可以不用網頁、直接呼叫 API，把假的公告（例如「請撥打某支電話」）寫進網站名稱，再用 WhereLag 的網址分享出去。
- 固定清單的網站：名稱用這裡的清單（依 id）；不認得的 id 不存、也不顯示。
  要和前端 frontend/js/config.js 的 SITE_TARGETS 一致（tests/test_share.py 會檢查）。
- 自訂網址：只留網域名稱，而且要像真的網域（英文字母、數字、連字號、底線、點）；
  和前端（frontend/js/sites.js）一樣擋掉區網、本機位址。
"""

import ipaddress
import re

SITE_NAMES = {
    "google": "Google",
    "youtube": "YouTube",
    "cloudflare": "Cloudflare",
    "facebook": "Facebook",
    "instagram": "Instagram",
    "shopee": "蝦皮",
    "ptt": "PTT",
}

# 每一段 1～63 個字、全部最多 253 個字，至少要有一個點（和前端一樣，擋掉 localhost 這類單字）
HOST_PATTERN = re.compile(r"^(?=.{1,253}$)[a-z0-9_-]{1,63}(\.[a-z0-9_-]{1,63})+$")

# 分享頁需要的欄位（不回傳網址：只有網站名稱和量到的時間）
SITE_RESULT_FIELDS = ("status", "cold_ms", "warm_median_ms", "warm_min_ms", "warm_max_ms", "samples_ms")


def clean_host(host: str | None) -> str | None:
    """整理自訂網址的網域名稱；不像網域、或是區網和本機位址就回傳 None。"""
    if not host:
        return None
    h = host.strip().rstrip(".").lower()
    if h.startswith("[") and h.endswith("]"):
        h = h[1:-1]
    try:
        ip = ipaddress.ip_address(h)
    except ValueError:
        ip = None
    if ip is not None:
        # 公開的 IP 可以（前端也允許）；私有網段、本機、電信業者共用的 CGNAT 網段等都不行
        return str(ip) if ip.is_global else None
    if not h.isascii():
        try:
            h = h.encode("idna").decode("ascii")  # 中文網域轉成 xn-- 開頭的寫法（瀏覽器送來的通常已經轉好）
        except UnicodeError:
            return None
    if not HOST_PATTERN.match(h) or h.endswith((".local", ".localhost")):
        return None
    return h


def site_name(site: dict, custom_host: str | None) -> str | None:
    """畫面上要顯示的網站名稱；不認得的網站回傳 None（不存、不顯示）。"""
    if site.get("kind") == "custom":
        return custom_host or None
    return SITE_NAMES.get(site.get("id"))


def stored_sites(sites: list[dict], custom_host: str | None) -> list[dict]:
    """儲存前整理：名稱改用伺服器的清單，自訂網址只留網域名稱，不認得的網站不存。"""
    result = []
    for site in sites:
        name = site_name(site, custom_host)
        if name is None:
            continue
        site = {**site, "name": name}
        if site["kind"] == "custom":
            site["url"] = f"https://{custom_host}/"  # 路徑、查詢字串可能含有個人資料，不存
        result.append(site)
    return result


def public_sites(sites: list[dict] | None, custom_host: str | None) -> list[dict]:
    """分享頁用：重新套用名稱清單（舊紀錄也一樣），只回傳名稱和量到的時間，不回傳網址。"""
    host = clean_host(custom_host)
    result = []
    for site in sites or []:
        name = site_name(site, host)
        if name is None:
            continue
        result.append({"id": site.get("id"), "name": name, "kind": site.get("kind"),
                       **{f: site.get(f) for f in SITE_RESULT_FIELDS}})
    return result
