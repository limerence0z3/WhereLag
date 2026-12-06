"""M9 實驗結果整理：讀 raw.json（frontend/dev/experiment.html 匯出的紀錄），算診斷準確率、各情境的數字，畫報告用的圖。

用法（在 WhereLag 資料夾）：
    python3 docs/experiments/analyze.py
輸出：
    docs/experiments/summary.md   表格（貼進報告）
    docs/experiments/fig-*.png    圖
需要 matplotlib（系統的 python3 有；backend 的 .venv 沒有裝，也不需要裝）。
"""

import json
import statistics as st
from collections import Counter
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib import font_manager  # noqa: E402

HERE = Path(__file__).parent
RAW = json.loads((HERE / "raw.json").read_text(encoding="utf-8"))

# 中文字型：macOS 內建的蘋方
for path in ["/System/Library/Fonts/PingFang.ttc", "/System/Library/Fonts/STHeiti Medium.ttc"]:
    if Path(path).exists():
        font_manager.fontManager.addfont(path)
        plt.rcParams["font.family"] = font_manager.FontProperties(fname=path).get_name()
        break
plt.rcParams.update({
    "font.size": 9, "axes.spines.top": False, "axes.spines.right": False,
    "axes.edgecolor": "#888", "axes.labelcolor": "#222", "xtick.color": "#444", "ytick.color": "#444",
    "axes.grid": True, "grid.color": "#e4e4e4", "grid.linewidth": 0.6, "savefig.dpi": 300,
})
INK = "#222"
MUTED = "#8a8a8a"

# 情境的顯示順序和名稱（和 experiment.html 的 SCENARIOS 一致）
SCENARIOS = {
    "normal": "Wi-Fi 在路由器旁",
    "wired": "有線（網路線）",
    "wifi_weak": "Wi-Fi 訊號差",
    "saturated": "頻寬被占滿",
    "latency_loss": "延遲高、掉封包",
    "site_slow": "單一網站慢",
    "intermittent": "時好時壞（第一輪：只有上傳干擾）",
    "intermittent_v2": "時好時壞（重測：上傳＋下載干擾）",
    "observe_quiet": "觀察對照（無干擾）",
}

# 圖上的短名稱（雙欄報告一欄只有 8.6 公分寬）
SHORT = {**SCENARIOS, "intermittent": "時好時壞（第一輪）", "intermittent_v2": "時好時壞（重測）", "observe_quiet": "觀察對照"}

LABELS = {
    "looks_fine": "正常", "mostly_fine": "大致正常", "below_plan_wifi": "速度不到方案一半（Wi-Fi）",
    "below_plan_wired": "速度不到方案一半（網路線）", "bufferbloat": "網路塞車", "wifi_unstable": "Wi-Fi 訊號不穩",
    "line_quality": "數據機或電信業者", "overall_slow": "整體偏慢", "site_slow": "某個網站特別慢",
    "site_unreachable": "某個網站連不上", "site_ok_now": "網站現在連得上", "incomplete": "量測不完整",
    "mobile_signal": "行動網路訊號不好",
    "obs_unstable": "延遲不穩", "obs_one_spike": "大致穩定，偶爾飆高", "obs_drops": "會斷線",
    "obs_stable": "很穩", "obs_app_side": "卡頓可能在 App 端", "obs_too_short": "觀察太短",
    "obs_mostly_missing": "大部分時間沒量到",
}


def by_scenario():
    groups = {}
    for r in RAW:
        groups.setdefault(r["scenario"], []).append(r)
    return {k: groups[k] for k in SCENARIOS if k in groups}


def mean_sd(values):
    v = [x for x in values if x is not None]
    if not v:
        return "—"
    if len(v) == 1:
        return f"{v[0]:.1f}"
    return f"{st.mean(v):.1f} ± {st.stdev(v):.1f}"


def summary_md(groups):
    lines = ["# M9 實驗結果（自動產生，不要手動改）", ""]
    lines += ["## 診斷準確率", "", "| 情境 | 次數 | 正確 | 寬鬆標準 | 診斷結果（次數） |", "|---|---|---|---|---|"]
    for k, rows in groups.items():
        n = len(rows)
        ok = sum(r["correct"] for r in rows)
        lenient = sum(r["lenient"] for r in rows)
        codes = "、".join(f"{LABELS.get(c, c)} {m}" for c, m in Counter(r["code"] for r in rows).most_common())
        lines.append(f"| {SCENARIOS[k]} | {n} | {ok}/{n} | {lenient}/{n} | {codes} |")

    tests = {k: v for k, v in groups.items() if v[0].get("mode") != "observe"}
    lines += ["", "## 各情境的量測數字（平均 ± 標準差）", "",
              "| 情境 | 下載 Mbps | 上傳 Mbps | 延遲 ms | 抖動 ms | 網路塞車 ms | 網站延遲中位數 ms | 自訂網址 ms |",
              "|---|---|---|---|---|---|---|---|"]
    for k, rows in tests.items():
        col = lambda key: mean_sd([r.get(key) for r in rows])  # noqa: E731
        lines.append(f"| {SCENARIOS[k]} | {col('download_mbps')} | {col('upload_mbps')} | {col('latency_ms')} | "
                     f"{col('jitter_ms')} | {col('bloat_ms')} | {col('sites_median_ms')} | {col('custom_ms')} |")

    obs = {k: v for k, v in groups.items() if v[0].get("mode") == "observe"}
    if obs:
        lines += ["", "## 持續觀察", "",
                  "| 情境 | 次數 | 抓到干擾 | 干擾外的誤報（次） | 平常延遲 ms | 第 95 百分位 ms |", "|---|---|---|---|---|---|"]
        for k, rows in obs.items():
            det = sum(r["detected"] for r in rows) if rows[0]["interfere_from_s"] is not None else "—"
            lines.append(f"| {SCENARIOS[k]} | {len(rows)} | {det if det == '—' else f'{det}/{len(rows)}'} | "
                         f"{sum(r['false_events'] for r in rows)} | {mean_sd([r['baseline_ms'] for r in rows])} | "
                         f"{mean_sd([r['p95_ms'] for r in rows])} |")

    all_tests = [r for v in tests.values() for r in v]
    if all_tests:
        # 測速程式庫會依速度決定要不要跑大檔案，所以流量和時間要分情境看
        mb = lambda rows, key: mean_sd([r[key] / 1e6 for r in rows if r.get(key) is not None])  # noqa: E731
        lines += ["", "## 流量與時間（一次檢測，測速程式庫統計的資料量，平均 ± 標準差）", "",
                  "| 情境 | 下載 MB | 上傳 MB | 秒 |", "|---|---|---|---|"]
        for k, rows in tests.items():
            lines.append(f"| {SCENARIOS[k]} | {mb(rows, 'bytes_down')} | {mb(rows, 'bytes_up')} | "
                         f"{mean_sd([r['elapsed_s'] for r in rows])} |")
        lines.append(f"| 全部（{len(all_tests)} 次） | {mb(all_tests, 'bytes_down')} | {mb(all_tests, 'bytes_up')} | "
                     f"{mean_sd([r['elapsed_s'] for r in all_tests])} |")
    return "\n".join(lines) + "\n"


def fig_accuracy(groups):
    keys = list(groups)
    names = [SHORT[k] for k in keys]
    strict = [sum(r["correct"] for r in groups[k]) / len(groups[k]) * 100 for k in keys]
    lenient = [sum(r["lenient"] for r in groups[k]) / len(groups[k]) * 100 for k in keys]
    fig, ax = plt.subplots(figsize=(3.4, 0.24 * len(keys) + 0.8))
    y = list(range(len(keys)))[::-1]
    ax.barh(y, lenient, height=0.6, color="#d6d6d6", label="寬鬆標準")
    ax.barh(y, strict, height=0.6, color=INK, label="正確")
    for yi, s, l, k in zip(y, strict, lenient, keys):
        n = len(groups[k])
        ok, ok_l = round(s / 100 * n), round(l / 100 * n)
        text = f"{ok}/{n}" + (f"（寬鬆 {ok_l}/{n}）" if ok_l != ok else "")
        ax.text(max(s, l) + 2, yi, text, va="center", fontsize=7, color=INK)
    ax.set_yticks(y, names)
    ax.set_xlim(0, 150)
    ax.set_xticks([0, 25, 50, 75, 100])
    ax.set_xlabel("判斷正確的比例（%）")
    ax.grid(axis="y", visible=False)
    ax.legend(loc="lower left", bbox_to_anchor=(0, 1.0), ncol=2, frameon=False, fontsize=7, borderaxespad=0.2)
    fig.tight_layout()
    fig.savefig(HERE / "fig-accuracy.png")
    plt.close(fig)


def fig_speed(groups):
    # 上下兩張（下載速度、閒置延遲），一欄寬（雙欄報告的一欄約 3.4 吋）
    tests = {k: v for k, v in groups.items() if v[0].get("mode") != "observe"}
    keys = list(tests)
    fig, axes = plt.subplots(2, 1, figsize=(3.4, 0.36 * len(keys) + 1.0))
    y = list(range(len(keys)))[::-1]
    for ax, key, label in [(axes[0], "download_mbps", "下載速度（Mbps）"), (axes[1], "latency_ms", "閒置延遲（ms）")]:
        for yi, k in zip(y, keys):
            vals = [r[key] for r in tests[k] if r.get(key) is not None]
            ax.scatter(vals, [yi] * len(vals), s=9, color=INK, alpha=0.5, linewidths=0)
            if vals:
                ax.plot([st.median(vals)] * 2, [yi - 0.32, yi + 0.32], color=INK, linewidth=1.8)
        ax.set_xlabel(label)
        ax.set_yticks(y, [SHORT[k] for k in keys])
        ax.grid(axis="y", visible=False)
    axes[0].axvline(100, color=MUTED, linewidth=0.8, linestyle="--")
    axes[0].text(98, y[-1] - 0.1, "方案 100", fontsize=6.5, color=MUTED, ha="right", va="center")
    axes[0].set_xlim(0, 105)
    axes[1].set_xlim(left=0)
    fig.tight_layout(h_pad=0.8)
    fig.savefig(HERE / "fig-speed.png")
    plt.close(fig)


def fig_observe(groups):
    rows = groups.get("intermittent_v2") or groups.get("intermittent")  # 有重測就畫重測
    if not rows:
        return
    # 不挑某一次：10 次都畫成淡灰線，粗線是每一秒 10 次的中位數
    n = max(len(r["seconds_ms"]) for r in rows)
    fig, ax = plt.subplots(figsize=(3.4, 1.8))
    frm, to = rows[0]["interfere_from_s"], rows[0]["interfere_to_s"]
    ax.axvspan(frm, to, color="#ececec", linewidth=0)
    for r in rows:
        xs = [i for i, v in enumerate(r["seconds_ms"]) if v is not None]
        ax.plot(xs, [r["seconds_ms"][i] for i in xs], color=MUTED, linewidth=0.5, alpha=0.5)
    med = []
    for i in range(n):
        v = [r["seconds_ms"][i] for r in rows if i < len(r["seconds_ms"]) and r["seconds_ms"][i] is not None]
        med.append(st.median(v) if v else None)
    xs = [i for i, v in enumerate(med) if v is not None]
    ax.plot(xs, [med[i] for i in xs], color=INK, linewidth=1.6, label=f"{len(rows)} 次的中位數")
    ax.set_yscale("log")
    ax.set_yticks([20, 50, 100, 200, 500, 1000], ["20", "50", "100", "200", "500", "1000"])
    ax.minorticks_off()
    ax.set_ylim(15, 2500)
    ax.text(to - 0.8, 1800, "製造干擾", ha="right", va="center", fontsize=7, color="#555")
    ax.set_xlabel("觀察開始後的秒數")
    ax.set_ylabel("延遲（ms）")
    ax.set_xlim(0, n)
    ax.legend(loc="upper left", frameon=False, fontsize=7, borderaxespad=0.1)
    fig.tight_layout()
    fig.savefig(HERE / "fig-observe.png")
    plt.close(fig)


def main():
    groups = by_scenario()
    (HERE / "summary.md").write_text(summary_md(groups), encoding="utf-8")
    fig_accuracy(groups)
    fig_speed(groups)
    fig_observe(groups)
    print((HERE / "summary.md").read_text(encoding="utf-8"))


if __name__ == "__main__":
    main()
