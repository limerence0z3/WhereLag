"""從瀏覽器的 User-Agent 字串判斷裝置類型與瀏覽器種類。

只記錄粗略的分類（手機／平板／電腦、哪一種瀏覽器），不存完整的 User-Agent 字串，
避免留下可以辨識個人裝置的細節。

已知限制：iPadOS 的 Safari 預設會偽裝成 Mac 電腦版，所以 iPad 常被判斷成「電腦」。
"""


def device_type(ua: str) -> str:
    """回傳 'mobile'、'tablet' 或 'desktop'。"""
    if "iPad" in ua or "Tablet" in ua or ("Android" in ua and "Mobile" not in ua):
        return "tablet"
    if "Mobi" in ua or "iPhone" in ua or "Android" in ua:
        return "mobile"
    return "desktop"


# 判斷順序很重要：很多瀏覽器的 User-Agent 都會包含 Chrome、Safari 字樣，要先比對比較特別的。
_BROWSER_RULES = [
    ("line", ("Line/",)),                            # LINE 內建瀏覽器（台灣很常見）
    ("facebook", ("FBAN", "FBAV", "Instagram")),     # Facebook、Instagram 內建瀏覽器
    ("samsung", ("SamsungBrowser",)),
    ("opera", ("OPR/", "Opera")),
    ("edge", ("Edg/", "EdgA/", "EdgiOS/")),
    ("firefox", ("Firefox/", "FxiOS/")),
    ("chrome", ("CriOS/", "Chrome/")),
    ("safari", ("Safari/",)),
]


def browser_family(ua: str) -> str:
    """回傳瀏覽器種類，認不出來就回傳 'other'。"""
    for name, markers in _BROWSER_RULES:
        if any(m in ua for m in markers):
            return name
    return "other"


def parse(ua: str | None) -> tuple[str | None, str | None]:
    """回傳 (裝置類型, 瀏覽器種類)；沒有 User-Agent 就回傳 (None, None)。"""
    if not ua:
        return None, None
    return device_type(ua), browser_family(ua)
