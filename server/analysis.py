"""会话离线分析：情绪分布、时间轴、峰值、心率联动与中文总结（纯函数，便于单测）。"""
from __future__ import annotations

import math
from typing import Any

EMOTIONS: list[tuple[str, str]] = [
    ("focus", "专注"),
    ("calm", "平静"),
    ("curious", "好奇"),
    ("confused", "疑惑"),
    ("surprised", "惊讶"),
    ("amused", "笑意"),
    ("relaxed", "放松"),
    ("tired", "疲惫"),
]
KEYS = [k for k, _ in EMOTIONS]
ZH = dict(EMOTIONS)

DISCLAIMER = "以上结果由面部表情与心率信号估算得出，仅用于自我观察与娱乐，不构成心理或医学诊断，也不能用于判断他人真实想法。"

SUMMARY_STYLES = ("detailed", "simple")


def _approx_share(v: float) -> str:
    """把百分比写成生活化约数，避免统计口径堆砌。"""
    p = max(0.0, min(100.0, float(v or 0)))
    if p >= 85:
        return "几乎全程"
    if p >= 60:
        return "大部分时间"
    if p >= 40:
        return "约一半时间"
    if p >= 25:
        return "约三成时间"
    if p >= 12:
        return "有时"
    return "偶尔"


def build_simple_summary(
    duration: float,
    face_samples: list[dict[str, Any]],
    distribution: dict[str, float],
    dominant: str | None,
    int_mean: float | None,
    int_max: float | None,
    peak_t: float | None,
    hr_stats: dict[str, Any] | None,
    coupling: dict[str, Any] | None,
    focus: list[str] | None = None,
) -> str:
    """生活化回看口吻：只讲看到了什么，不出现采样点、窗口、均值、相关系数等术语。"""
    parts: list[str] = []
    focus_keys = [k for k in (focus or []) if k in ZH]
    if face_samples:
        dist_items = sorted(distribution.items(), key=lambda kv: kv[1], reverse=True)
        named = [(k, v) for k, v in dist_items if v >= 8][:3]
        if focus_keys:
            focus_txt = "、".join(f"「{ZH[k]}」{_approx_share(distribution.get(k, 0))}" for k in focus_keys[:3])
            parts.append(f"这 {fmt_t(duration)} 里，你关注的 {focus_txt}。")
        if named:
            desc = "、".join(f"{_approx_share(v)}是{ZH[k]}" for k, v in named)
            if focus_keys:
                parts.append(f"整体看下来，{desc}。")
            else:
                parts.append(f"这 {fmt_t(duration)} 里，{desc}。")
        elif dominant:
            parts.append(f"这 {fmt_t(duration)} 里，大多数时候看起来是{ZH.get(dominant, dominant)}。")
        if int_mean is not None and int_max is not None:
            if int_max - int_mean >= 15:
                when = f"，最明显的一次大约在 {fmt_t(peak_t)}" if peak_t is not None else ""
                parts.append(f"表情起伏比较明显{when}。")
            else:
                parts.append("整体表情比较平稳。")
    elif hr_stats:
        parts.append(f"这次没采到面部表情，只记到了心率，大约在 {hr_stats['min']:.0f} 到 {hr_stats['max']:.0f} 次/分之间。")

    if hr_stats:
        corr = (coupling or {}).get("corr")
        if face_samples and corr is not None and abs(corr) >= 0.35:
            if corr > 0:
                parts.append("表情起伏大的时候，心跳也跟着快了一些。")
            else:
                parts.append("这次表情起伏与心跳变化方向不太一致，可能只是各自波动。")
        elif face_samples:
            parts.append(f"心率大约 {hr_stats['mean']:.0f} 次/分，和表情变化看不出明显联动。")
    elif face_samples:
        parts.append("这次没连心率设备，所以只看了表情变化。")

    if not parts:
        parts.append("这次没有采到有效的表情或心率数据，可以重新来一次。")
    return "".join(parts)


def fmt_t(sec: float | None) -> str:
    if sec is None:
        return "--:--"
    sec = max(0, int(round(sec)))
    return f"{sec // 60:02d}:{sec % 60:02d}"


def fmt_window(sec: float) -> str:
    """把分段窗口秒数写成人话：60 -> 1 分钟，90 -> 90 秒，3600 -> 60 分钟。"""
    sec = float(sec)
    if sec >= 60 and abs(sec % 60) < 1e-6:
        return f"{int(sec // 60)} 分钟"
    return f"{sec:g} 秒"


def _pearson(xs: list[float], ys: list[float]) -> float | None:
    n = len(xs)
    if n < 3:
        return None
    mx = sum(xs) / n
    my = sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    syy = sum((y - my) ** 2 for y in ys)
    if sxx <= 1e-9 or syy <= 1e-9:
        return None
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    return sxy / math.sqrt(sxx * syy)


def _norm_probs(probs: Any, label: str | None = None) -> dict[str, float]:
    if isinstance(probs, dict) and probs:
        vals = {k: max(0.0, float(probs.get(k, 0.0) or 0.0)) for k in KEYS}
        s = sum(vals.values())
        if s > 1e-9:
            return {k: v / s for k, v in vals.items()}
    if label in ZH:
        return {k: (1.0 if k == label else 0.0) for k in KEYS}
    return {k: 1.0 / len(KEYS) for k in KEYS}


def _merge_short_runs(runs: list[dict[str, Any]], min_len: int = 2) -> list[dict[str, Any]]:
    """把过短的主导情绪段并入相邻较长段，避免抖动造成的碎片。"""
    if len(runs) <= 1:
        return runs
    out: list[dict[str, Any]] = []
    for run in runs:
        if out and run["label"] == out[-1]["label"]:
            out[-1]["t1"] = run["t1"]
        else:
            out.append(dict(run))
    changed = True
    while changed and len(out) > 1:
        changed = False
        for i, run in enumerate(out):
            if run["t1"] - run["t0"] < min_len:
                if i > 0 and (i == len(out) - 1 or
                              (out[i - 1]["t1"] - out[i - 1]["t0"]) >= (out[i + 1]["t1"] - out[i + 1]["t0"])):
                    out[i - 1]["t1"] = run["t1"]
                elif i < len(out) - 1:
                    out[i + 1]["t0"] = run["t0"]
                else:
                    break
                out.pop(i)
                changed = True
                break
        merged: list[dict[str, Any]] = []
        for run in out:
            if merged and merged[-1]["label"] == run["label"]:
                merged[-1]["t1"] = run["t1"]
            else:
                merged.append(dict(run))
        out = merged
    for run in out:
        run["t0"] = round(run["t0"], 2)
        run["t1"] = round(run["t1"], 2)
        run["p"] = round(run.get("p", 0.0), 3)
    return out


def _pick_peaks(ts: list[float], vals: list[float | None], min_gap: float,
                min_value: float, max_n: int) -> list[int]:
    """在 1Hz 分箱序列上找显著局部极大值，返回索引（按时间排序）。"""
    valid = [(i, v) for i, v in enumerate(vals) if v is not None]
    if not valid:
        return []
    arr = dict(valid)
    mean_v = sum(v for _, v in valid) / len(valid)
    var = sum((v - mean_v) ** 2 for _, v in valid) / len(valid)
    std_v = math.sqrt(var)
    threshold = max(min_value, mean_v + 0.8 * std_v)
    cands: list[tuple[float, float, int]] = []
    for i, v in valid:
        if v < threshold:
            continue
        window = [arr[j] for j in range(i - 2, i + 3) if j in arr]
        if v >= max(window) - 1e-9:
            cands.append((v, ts[i], i))
    cands.sort(key=lambda c: c[0], reverse=True)
    picked: list[tuple[float, int]] = []
    for v, t, i in cands:
        if all(abs(t - pt) >= min_gap for pt, _ in picked):
            picked.append((t, i))
        if len(picked) >= max_n:
            break
    return [i for _, i in sorted(picked, key=lambda p: p[0])]


def analyze(
    emotion_samples: list[dict[str, Any]],
    hr_samples: list[dict[str, Any]],
    notes: list[dict[str, Any]] | None = None,
    duration: float | None = None,
    bin_sec: float = 1.0,
    segment_sec: float | None = None,
    summary_style: str = "detailed",
    focus: list[str] | None = None,
) -> dict[str, Any]:
    """segment_sec 为空：按主导情绪变化自动分段（含短段合并）；
    segment_sec > 0：固定窗口分段，每 segment_sec 秒统计一段的主导情绪与占比。
    summary_style：detailed=详细统计（默认，兼容旧测试），simple=生活化回看。
    focus：用户关注 / 选中的情绪 key 列表，simple 总结会优先叙述这些情绪。"""
    notes = notes or []
    fixed = bool(segment_sec and float(segment_sec) > 0)
    win_sec = float(segment_sec) if fixed else 0.0
    win_acc: dict[int, dict[str, Any]] = {}
    face_samples = [s for s in emotion_samples if s.get("face", 1) and s.get("probs")]
    all_t = [float(s["t"]) for s in emotion_samples] + [float(h["t"]) for h in hr_samples]
    max_t = max(all_t) + bin_sec * 0.5 if all_t else 0.0
    duration = float(max(duration or 0.0, max_t, 0.0))
    n_bins = max(1, int(math.ceil(duration / bin_sec))) if duration > 0 else 0

    prob_acc: list[dict[str, float]] = [{k: 0.0 for k in KEYS} for _ in range(n_bins)]
    prob_cnt = [0] * n_bins
    int_acc = [0.0] * n_bins
    int_cnt = [0] * n_bins
    hr_acc = [0.0] * n_bins
    hr_cnt = [0] * n_bins

    for s in face_samples:
        b = min(n_bins - 1, max(0, int(float(s["t"]) / bin_sec))) if n_bins else 0
        if not n_bins:
            break
        p = _norm_probs(s.get("probs"), s.get("label"))
        for k in KEYS:
            prob_acc[b][k] += p[k]
        prob_cnt[b] += 1
        int_acc[b] += float(s.get("intensity") or 0.0)
        int_cnt[b] += 1
        if fixed:
            w = max(0, int(float(s["t"]) // win_sec))
            slot = win_acc.get(w)
            if slot is None:
                slot = {"probs": {k: 0.0 for k in KEYS}, "n": 0, "int": 0.0}
                win_acc[w] = slot
            for k in KEYS:
                slot["probs"][k] += p[k]
            slot["n"] += 1
            slot["int"] += float(s.get("intensity") or 0.0)

    hr_values: list[float] = []
    rr_all: list[float] = []
    for h in hr_samples:
        bpm = float(h.get("bpm") or 0.0)
        if bpm <= 0:
            continue
        hr_values.append(bpm)
        if n_bins:
            b = min(n_bins - 1, max(0, int(float(h["t"]) / bin_sec)))
            hr_acc[b] += bpm
            hr_cnt[b] += 1
        for rr in (h.get("rr") or []):
            try:
                if float(rr) > 0:
                    rr_all.append(float(rr))
            except (TypeError, ValueError):
                pass

    bin_probs: list[dict[str, float] | None] = []
    bin_int: list[float | None] = []
    bin_hr: list[float | None] = []
    for b in range(n_bins):
        if prob_cnt[b]:
            raw = {k: prob_acc[b][k] / prob_cnt[b] for k in KEYS}
            tot = sum(raw.values()) or 1.0
            bin_probs.append({k: raw[k] / tot for k in KEYS})
            bin_int.append(int_acc[b] / int_cnt[b])
        else:
            bin_probs.append(None)
            bin_int.append(None)
        bin_hr.append(hr_acc[b] / hr_cnt[b] if hr_cnt[b] else None)

    # ---------------- 情绪分布
    distribution = {k: 0.0 for k in KEYS}
    for s in face_samples:
        p = _norm_probs(s.get("probs"), s.get("label"))
        for k in KEYS:
            distribution[k] += p[k]
    if face_samples:
        tot = sum(distribution.values()) or 1.0
        distribution = {k: round(100.0 * v / tot, 1) for k, v in distribution.items()}
        dominant = max(KEYS, key=lambda k: distribution[k])
    else:
        distribution = {k: 0.0 for k in KEYS}
        dominant = None

    int_series = [float(s.get("intensity") or 0.0) for s in face_samples]
    int_mean = sum(int_series) / len(int_series) if int_series else None
    int_max = max(int_series) if int_series else None
    int_min = min(int_series) if int_series else None
    peak_t = None
    if int_series:
        peak_idx = max(range(len(int_series)), key=lambda i: int_series[i])
        peak_t = round(float(face_samples[peak_idx]["t"]), 2)

    # ---------------- 情绪分段
    if fixed:
        # 固定窗口：每 win_sec 秒一段，按该窗口内的均值判定主导情绪
        segments = []
        for w in sorted(win_acc):
            slot = win_acc[w]
            avg = {k: slot["probs"][k] / slot["n"] for k in KEYS}
            tot = sum(avg.values()) or 1.0
            avg = {k: v / tot for k, v in avg.items()}
            lab = max(KEYS, key=lambda k: avg[k])
            t0 = w * win_sec
            t1 = (w + 1) * win_sec
            if duration > 0:
                t1 = min(t1, duration)
            segments.append({
                "t0": round(t0, 2), "t1": round(t1, 2), "label": lab,
                "p": round(avg[lab], 3), "intensity": round(slot["int"] / slot["n"], 1),
                "samples": slot["n"],
            })
        switches = sum(1 for a, b in zip(segments, segments[1:]) if a["label"] != b["label"])
    else:
        runs: list[dict[str, Any]] = []
        for b in range(n_bins):
            if bin_probs[b] is None:
                continue
            lab = max(KEYS, key=lambda k: bin_probs[b][k])  # type: ignore[index]
            p = bin_probs[b][lab]  # type: ignore[index]
            t0, t1 = b * bin_sec, (b + 1) * bin_sec
            if runs and runs[-1]["label"] == lab and abs(runs[-1]["t1"] - t0) < 1e-6:
                runs[-1]["t1"] = t1
                runs[-1]["p"] = p
            else:
                runs.append({"t0": t0, "t1": t1, "label": lab, "p": p})
        segments = _merge_short_runs(runs, min_len=max(2.0, 2 * bin_sec)) if runs else []
        for seg in segments:
            seg["p"] = round(float(seg.get("p", 0.0)), 2)
        switches = max(0, len(segments) - 1)

    # ---------------- 情绪峰值
    bin_ts = [b * bin_sec + bin_sec / 2 for b in range(n_bins)]
    peak_indices = _pick_peaks(bin_ts, bin_int, min_gap=6.0, min_value=42.0, max_n=8) if n_bins else []
    peaks: list[dict[str, Any]] = []
    for i in peak_indices:
        bp = bin_probs[i]
        lab = max(KEYS, key=lambda k: bp[k]) if bp else None  # type: ignore[index]
        peaks.append({
            "t": round(bin_ts[i], 1),
            "label": lab,
            "label_zh": ZH.get(lab or "", "未知"),
            "p": round(float(bp[lab]) if bp and lab else 0.0, 2),
            "intensity": round(float(bin_int[i] or 0.0), 1),
        })

    # ---------------- 心率统计
    hr_stats = None
    if hr_values:
        rmssd = None
        if len(rr_all) >= 4:
            diffs = [rr_all[i + 1] - rr_all[i] for i in range(len(rr_all) - 1)]
            rmssd = round(math.sqrt(sum(d * d for d in diffs) / len(diffs)), 1)
        hr_stats = {
            "samples": len(hr_values),
            "mean": round(sum(hr_values) / len(hr_values), 1),
            "min": round(min(hr_values), 1),
            "max": round(max(hr_values), 1),
            "rmssd": rmssd,
        }

    # ---------------- 情绪 × 心率 耦合
    coupling = None
    int_bins = [(i, bin_int[i], bin_probs[i]) for i in range(n_bins)
                if bin_int[i] is not None and bin_hr[i] is not None]
    if len(int_bins) >= 8:
        xs = [float(v) for _, v, _ in int_bins]
        ys = [float(bin_hr[i]) for i, _, _ in int_bins]  # type: ignore[arg-type]
        best: dict[str, Any] | None = None
        for lag in range(0, 6):
            if len(xs) - lag < 8:
                break
            r = _pearson(xs[: len(xs) - lag], ys[lag:])
            if r is None:
                continue
            if best is None or abs(r) > abs(best["r"]) + 1e-9:
                best = {"r": round(r, 3), "lag_sec": lag, "n": len(xs) - lag}
        hi = sorted(int_bins, key=lambda x: x[1], reverse=True)  # type: ignore[arg-type,return-value]
        k = max(1, len(int_bins) // 4)
        hr_high = sum(float(bin_hr[i]) for i, _, _ in hi[:k]) / k  # type: ignore[arg-type]
        hr_low = sum(float(bin_hr[i]) for i, _, _ in hi[-k:]) / k  # type: ignore[arg-type]
        coupling = {
            "corr": best["r"] if best else None,
            "lag_sec": best["lag_sec"] if best else None,
            "n": best["n"] if best else 0,
            "hr_high_intensity": round(hr_high, 1),
            "hr_low_intensity": round(hr_low, 1),
            "delta": round(hr_high - hr_low, 1),
        }

    # ---------------- 事件
    events: list[dict[str, Any]] = []
    for p in peaks:
        events.append({
            "t": p["t"], "kind": "peak", "label": p["label"],
            "text": f"情绪峰值：{p['label_zh']} {int(p['p'] * 100)}%（强度 {p['intensity']:.0f}）",
        })

    hr_bins = [(i, bin_hr[i]) for i in range(n_bins) if bin_hr[i] is not None]
    if len(hr_bins) >= 3:
        rises: list[tuple[float, int, float]] = []
        for idx, (i, bpm) in enumerate(hr_bins):
            prev = [bin_hr[j] for j in range(max(0, i - 8), i)
                    if bin_hr[j] is not None]
            if not prev:
                continue
            delta = float(bpm) - min(prev)  # type: ignore[arg-type]
            if delta < 12:
                continue
            neigh = [bin_hr[j] for j in range(i - 2, i + 3) if 0 <= j < n_bins and bin_hr[j] is not None]
            if float(bpm) < max(neigh) - 1e-9:  # type: ignore[arg-type]
                continue
            rises.append((delta, i, float(bpm)))  # type: ignore[arg-type]
        rises.sort(key=lambda r: r[0], reverse=True)
        picked: list[tuple[float, int, float]] = []
        for r in rises:
            if all(abs(r[1] - p[1]) >= 15 for p in picked):
                picked.append(r)
            if len(picked) >= 4:
                break
        for delta, i, bpm in sorted(picked, key=lambda r: r[1]):
            events.append({
                "t": round(bin_ts[i], 1), "kind": "hr_rise",
                "text": f"心率骤升：{bpm:.0f} bpm（较前 8 秒最低 +{delta:.0f}）",
            })

    if coupling and coupling["corr"] is not None and len(int_bins) >= 8:
        xs = [float(v) for _, v, _ in int_bins]
        ys = [float(bin_hr[i]) for i, _, _ in int_bins]  # type: ignore[arg-type]
        mx, my = sum(xs) / len(xs), sum(ys) / len(ys)
        sx = math.sqrt(sum((v - mx) ** 2 for v in xs) / len(xs)) or 1.0
        sy = math.sqrt(sum((v - my) ** 2 for v in ys) / len(ys)) or 1.0
        sync_c: list[tuple[float, int]] = []
        for k, (i, v, bp) in enumerate(int_bins):
            zi = (float(v) - mx) / sx  # type: ignore[arg-type]
            zy = (ys[k] - my) / sy
            if zi > 0.8 and zy > 0.8:
                lab = max(KEYS, key=lambda key: bp[key]) if bp else None  # type: ignore[index]
                sync_c.append((zi + zy, i))
        sync_c.sort(key=lambda c: c[0], reverse=True)
        picked_sync: list[int] = []
        for _, i in sync_c:
            if all(abs(i - j) >= 8 for j in picked_sync):
                picked_sync.append(i)
            if len(picked_sync) >= 4:
                break
        for i in sorted(picked_sync):
            bp = bin_probs[i]
            lab = max(KEYS, key=lambda key: bp[key]) if bp else None  # type: ignore[index]
            events.append({
                "t": round(bin_ts[i], 1), "kind": "sync",
                "text": f"情绪与心率同步上升：{ZH.get(lab or '', '情绪波动')}，心率 {float(bin_hr[i]):.0f} bpm",  # type: ignore[arg-type]
            })

    for n in notes:
        events.append({"t": round(float(n.get("t", 0.0)), 1), "kind": "note",
                       "id": n.get("id"), "text": f"备注：{n.get('text', '')}"})
    events.sort(key=lambda e: e["t"])

    # ---------------- 时间轴（降采样，供前端画图）
    timeline: list[dict[str, Any]] = []
    if n_bins:
        step = max(1, int(math.ceil(n_bins / 480)))
        for start in range(0, n_bins, step):
            idxs = range(start, min(n_bins, start + step))
            p_vals = [bin_probs[i] for i in idxs if bin_probs[i] is not None]
            i_vals = [bin_int[i] for i in idxs if bin_int[i] is not None]
            h_vals = [bin_hr[i] for i in idxs if bin_hr[i] is not None]
            point: dict[str, Any] = {"t": round(start * bin_sec + step * bin_sec / 2, 2)}
            if p_vals:
                avg = {k: sum(p[k] for p in p_vals) / len(p_vals) for k in KEYS}  # type: ignore[index]
                tot = sum(avg.values()) or 1.0
                point["probs"] = {k: round(v / tot, 4) for k, v in avg.items()}
                point["intensity"] = round(sum(i_vals) / len(i_vals), 1)  # type: ignore[arg-type]
            else:
                point["probs"] = None
                point["intensity"] = None
            point["bpm"] = round(sum(h_vals) / len(h_vals), 1) if h_vals else None  # type: ignore[arg-type]
            timeline.append(point)

    # ---------------- 中文总结
    parts: list[str] = []
    if face_samples:
        dist_items = sorted(distribution.items(), key=lambda kv: kv[1], reverse=True)
        top_txt = "、".join(f"{ZH[k]} {v:.0f}%" for k, v in dist_items[:3] if v > 0)
        parts.append(
            f"本次共记录 {fmt_t(duration)}、{len(face_samples)} 个面部采样点，主导情绪为“{ZH[dominant]}”，"
            f"分布为 {top_txt}；情绪强度均值 {int_mean:.0f}%、峰值 {int_max:.0f}%（出现在 {fmt_t(peak_t)}）。"
            if int_mean is not None else
            f"本次共记录 {fmt_t(duration)}，主导情绪为“{ZH[dominant]}”。"
        )
        if fixed and segments:
            best = max(segments, key=lambda sg: sg["p"])
            if len(segments) > 1:
                extra = (f"，相邻窗口主导情绪变化 {switches} 次；占比最高的一段为 "
                         f"{fmt_t(best['t0'])}–{fmt_t(best['t1'])}（{ZH[best['label']]}，均值 {round(best['p'] * 100)}%）")
            else:
                extra = f"，该时段主导情绪为 {ZH[best['label']]}（均值 {round(best['p'] * 100)}%）"
            parts.append(f"按每 {fmt_window(win_sec)}固定窗口分段，共 {len(segments)} 段{extra}。")
        elif switches and segments:
            longest = max(segments, key=lambda sg: sg["t1"] - sg["t0"])
            parts.append(f"全程主导情绪切换 {switches} 次，最长一段为“{ZH[longest['label']]}”"
                         f"（{fmt_t(longest['t1'] - longest['t0'])}）。")
        elif segments:
            parts.append(f"全程主导情绪为“{ZH[segments[0]['label']]}”，没有发生切换。")
        if peaks:
            last = peaks[-1]
            parts.append(f"共检测到 {len(peaks)} 次显著情绪峰值，最强一次出现在 {fmt_t(peaks[0]['t'] if len(peaks) == 1 else max(peaks, key=lambda p: p['intensity'])['t'])}（{max(peaks, key=lambda p: p['intensity'])['label_zh']}，强度 {max(peaks, key=lambda p: p['intensity'])['intensity']:.0f}）。")
    elif hr_values:
        parts.append(f"本次未采集到面部情绪数据，仅记录心率 {len(hr_values)} 个点。")

    if hr_stats:
        rm = f"，RMSSD≈{hr_stats['rmssd']:.0f} ms" if hr_stats.get("rmssd") else ""
        parts.append(f"心率均值 {hr_stats['mean']:.0f} bpm（{hr_stats['min']:.0f}–{hr_stats['max']:.0f} bpm{rm}）。")
    elif face_samples:
        parts.append("本次未连接心率设备，未做心率联动分析。")

    if coupling and coupling["corr"] is not None:
        r = coupling["corr"]
        strength = "几乎无关" if abs(r) < 0.2 else "弱相关" if abs(r) < 0.4 else "中等相关" if abs(r) < 0.6 else "强相关"
        direction = "同向" if r > 0 else "反向"
        lag = coupling["lag_sec"] or 0
        lag_txt = "同期" if lag == 0 else f"滞后 {lag} 秒"
        parts.append(
            f"情绪强度与心率最佳相关出现在{lag_txt}（r = {r:.2f}，{strength}，{direction}）；"
            f"高情绪强度时段平均心率 {coupling['hr_high_intensity']:.0f} bpm，"
            f"低强度时段 {coupling['hr_low_intensity']:.0f} bpm（{coupling['delta']:+.0f}）。"
        )

    if not parts and notes:
        parts.append(f"本次共记录 {fmt_t(duration)}，没有采集到面部表情或心率数据，仅保留了 {len(notes)} 条备注。")
    if not parts:
        parts.append("本次没有采集到有效的面部表情或心率数据，无法生成统计结论。")

    summary_text = "".join(parts)
    style = "simple" if summary_style == "simple" else "detailed"
    focus_keys = [k for k in (focus or []) if k in ZH]
    if style == "simple":
        summary_text = build_simple_summary(
            duration, face_samples, distribution, dominant, int_mean, int_max, peak_t, hr_stats, coupling, focus_keys,
        )

    return {
        "summary_style": style,
        "focus": focus_keys,
        "duration": round(duration, 2),
        "segmentation": {
            "mode": "fixed" if fixed else "auto",
            "window_sec": win_sec if fixed else None,
            "window_label": fmt_window(win_sec) if fixed else None,
        },
        "emotion": {
            "samples": len(face_samples),
            "distribution": distribution,
            "dominant": dominant,
            "dominant_label": ZH.get(dominant or "", None),
            "intensity": {
                "mean": round(int_mean, 1) if int_mean is not None else None,
                "max": round(int_max, 1) if int_max is not None else None,
                "min": round(int_min, 1) if int_min is not None else None,
                "peak_t": peak_t,
            },
            "switches": switches,
            "segments": segments,
            "peaks": peaks,
        },
        "hr": hr_stats,
        "coupling": coupling,
        "events": events,
        "timeline": timeline,
        "summary": summary_text,
        "disclaimer": DISCLAIMER,
    }
