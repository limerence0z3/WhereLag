"""簡單的流量限制：同一個 IP 一小時內最多儲存幾次檢測結果。

- 計數只放在伺服器記憶體裡，重新啟動就清空（Render 免費方案本來就會休眠重啟，這樣已經夠用）。
- 記憶體裡也不留原始 IP：先加上每次啟動時隨機產生的「鹽」再做雜湊，只用雜湊值計數。
"""

import hashlib
import secrets
import threading
import time
from collections import deque


class RateLimiter:
    def __init__(self, limit: int, window_seconds: float = 3600, clock=time.monotonic):
        self.limit = limit
        self.window = window_seconds
        self._clock = clock
        self._salt = secrets.token_bytes(16)
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def _key(self, ip: str) -> str:
        return hashlib.sha256(self._salt + ip.encode()).hexdigest()

    def allow(self, ip: str | None) -> bool:
        """記錄一次請求；超過上限就回傳 False（超過的那次不計入）。"""
        if self.limit <= 0:  # 設成 0 代表不限制
            return True
        key = self._key(ip or "unknown")
        now = self._clock()
        with self._lock:
            hits = self._hits.setdefault(key, deque())
            while hits and now - hits[0] >= self.window:
                hits.popleft()
            if len(hits) >= self.limit:
                return False
            hits.append(now)
            if len(self._hits) > 10_000:  # 偶爾清掉已經沒有紀錄的 IP，避免記憶體一直變大
                self._cleanup(now)
            return True

    def _cleanup(self, now: float) -> None:
        for key in [k for k, v in self._hits.items() if not v or now - v[-1] >= self.window]:
            del self._hits[key]
