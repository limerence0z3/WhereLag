"""M0 驗證：用 Python 量同一批主機的延遲，當作瀏覽器量測的對照組。

量兩種：
1. TCP 連線時間：建立 TCP 連線（三向交握）所花的時間，約等於 1 個來回時間（RTT）。
2. ping（ICMP）：作業系統內建的 ping 指令，部分主機可能不回應。

用法：
    python3 spikes/m0/reference_latency.py
只用到 Python 標準函式庫，不用另外安裝套件。
"""

import json
import re
import socket
import statistics
import subprocess
import time

# 和 latency.html 相同的主機清單
HOSTS = {
    "Google": "www.google.com",
    "YouTube": "www.youtube.com",
    "Cloudflare": "www.cloudflare.com",
    "Facebook": "www.facebook.com",
    "Instagram": "www.instagram.com",
    "蝦皮": "shopee.tw",
    "PTT": "www.ptt.cc",
}

SAMPLES = 7        # 每個主機量幾次
TIMEOUT_S = 5      # 單次連線逾時秒數


def tcp_connect_ms(host: str, port: int = 443) -> list[float]:
    """量 TCP 連線時間。先查好 IP，讓計時只包含三向交握，不含 DNS 查詢。"""
    ip = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)[0][4][0]
    times = []
    for _ in range(SAMPLES):
        start = time.perf_counter()
        try:
            with socket.create_connection((ip, port), timeout=TIMEOUT_S):
                times.append((time.perf_counter() - start) * 1000)
        except OSError:
            pass
        time.sleep(0.1)
    return times


def ping_ms(host: str) -> float | None:
    """用系統的 ping 指令量平均延遲；沒有回應就回傳 None。"""
    try:
        out = subprocess.run(
            ["ping", "-c", "5", "-i", "0.3", host],
            capture_output=True, text=True, timeout=15,
        ).stdout
    except subprocess.TimeoutExpired:
        return None
    # macOS 的結果格式：round-trip min/avg/max/stddev = 4.1/5.2/6.3/0.7 ms
    match = re.search(r"= [\d.]+/([\d.]+)/", out)
    return float(match.group(1)) if match else None


def main() -> None:
    results = []
    for name, host in HOSTS.items():
        tcp = tcp_connect_ms(host)
        results.append({
            "name": name,
            "host": host,
            "tcp_median_ms": round(statistics.median(tcp), 1) if tcp else None,
            "tcp_samples_ms": [round(t, 1) for t in tcp],
            "ping_avg_ms": ping_ms(host),
        })
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
