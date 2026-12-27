#!/usr/bin/env python3
"""EmoPulse 情绪规则离线评测（P0 基线）。

做法：用无头 Edge 打开本地应用页，在页面里动态 import 与产品完全相同的
`/static/js/emotion.js`（MediaPipe Face Landmarker）和 `/static/js/scoring.js`，
按 manifest 里的时间窗逐帧（默认每 0.2s）检测并打分，再与人工标注窗口标签比对，
输出 8 类混淆矩阵、每类召回/精确/F1 与覆盖率。

依赖：仅标准库 + websockets（项目 .venv 已有）+ 本机 Microsoft Edge。
视频需为浏览器可解码格式（H.264 / VP9 等）；HEVC 请先用 ffmpeg 转码。
运行前需先启动 EmoPulse 本地服务（默认 http://127.0.0.1:8765）。

用法：
  .venv/Scripts/python.exe tools/eval/emotion_eval.py \
      --manifest data/eval/manifest.json --out data/eval/report
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
EDGE_DEFAULT = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"

# 与 static/js/scoring.js 的 EMOTIONS 保持一致
EMOTIONS = [
    ("focus", "专注"), ("calm", "平静"), ("curious", "好奇"), ("confused", "疑惑"),
    ("surprised", "惊讶"), ("amused", "笑意"), ("relaxed", "放松"), ("tired", "疲惫"),
]
KEYS = [k for k, _ in EMOTIONS]
ZH = dict(EMOTIONS)


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class QuietHandler(SimpleHTTPRequestHandler):
    """只读静态文件 + CORS + HTTP Range（<video> 拖动时间轴必须 206 分段响应）。"""

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        rng = (self.headers.get("Range") or "").strip()
        path = self.translate_path(self.path)
        if not rng or not os.path.isfile(path):
            return super().do_GET()
        m = re.match(r"bytes=(\d*)-(\d*)$", rng)
        if not m or (not m.group(1) and not m.group(2)):
            return super().do_GET()
        size = os.path.getsize(path)
        start = int(m.group(1)) if m.group(1) else 0
        end = int(m.group(2)) if m.group(2) else size - 1
        end = min(end, size - 1)
        if start > end or start >= size:
            self.send_response(416)
            self.send_header("Content-Range", f"bytes */{size}")
            self.end_headers()
            return
        self.send_response(206)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(65536, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def log_message(self, *args):
        pass


class CDP:
    def __init__(self, ws):
        self.ws = ws
        self.id = 0
        self.pending = {}

    async def reader(self):
        try:
            async for raw in self.ws:
                msg = json.loads(raw)
                if "id" in msg and msg["id"] in self.pending:
                    self.pending.pop(msg["id"]).set_result(msg)
        except Exception:
            pass

    async def send(self, method, params=None, timeout=60):
        self.id += 1
        fut = asyncio.get_running_loop().create_future()
        self.pending[self.id] = fut
        await self.ws.send(json.dumps({"id": self.id, "method": method, "params": params or {}}))
        return await asyncio.wait_for(fut, timeout)

    async def ev(self, expr, timeout=60):
        r = await self.send("Runtime.evaluate", {
            "expression": expr, "returnByValue": True, "awaitPromise": True,
        }, timeout=timeout)
        res = r.get("result", {})
        if "exceptionDetails" in res:
            d = res["exceptionDetails"]
            msg = (d.get("exception") or {}).get("description") or d.get("text") or "js error"
            raise RuntimeError(msg[:1200])
        return res.get("result", {}).get("value")


DRIVER = r"""
async (manifest, videoUrl, opts) => {
  const stateKey = videoUrl + '|' + JSON.stringify((opts && opts.crop) || null);
  if (window.__evalState && window.__evalState.key !== stateKey) {
    try { window.__evalState.v.remove(); } catch (e) {}
    try { window.__evalState.canvas.remove(); } catch (e) {}
    try { window.__evalState.fullCanvas.remove(); } catch (e) {}
    window.__evalState = null;
  }
  if (!window.__evalState) {
    const emo = await import('/static/js/emotion.js');
    const sc = await import('/static/js/scoring.js');
    const eng = new emo.FaceEngine();
    await eng.init('auto', opts.maxFaces || 2);
    const v = document.createElement('video');
    v.muted = true; v.playsInline = true; v.preload = 'auto'; v.crossOrigin = 'anonymous';
    v.style.cssText = 'position:fixed;left:-9999px;top:0;width:360px;';
    document.body.appendChild(v);
    await new Promise((res, rej) => {
      const ok = () => res();
      const bad = () => rej(new Error('video load failed code=' + (v.error && v.error.code)));
      v.addEventListener('loadeddata', ok, { once: true });
      v.addEventListener('error', bad, { once: true });
      setTimeout(() => rej(new Error('video load timeout')), 20000);
      v.src = videoUrl;
      v.load();
    });
    const crop = (opts && opts.crop) || null;
    const canvas = document.createElement('canvas');
    canvas.width = crop ? Math.round(crop.w * (crop.scale || 1.5)) : v.videoWidth;
    canvas.height = crop ? Math.round(crop.h * (crop.scale || 1.5)) : v.videoHeight;
    canvas.style.cssText = 'position:fixed;left:-9999px;top:0;';
    document.body.appendChild(canvas);
    const ctx = canvas.getContext('2d', { willReadFrequently: false });
    let probeEng = null, fullCanvas = null, fullCtx = null;
    if (opts && opts.probeFull) {
      probeEng = new emo.FaceEngine();
      await probeEng.init('auto', opts.maxFaces || 2);
      fullCanvas = document.createElement('canvas');
      fullCanvas.width = v.videoWidth; fullCanvas.height = v.videoHeight;
      fullCanvas.style.cssText = 'position:fixed;left:-9999px;top:0;';
      document.body.appendChild(fullCanvas);
      fullCtx = fullCanvas.getContext('2d');
    }
    window.__evalState = { key: stateKey, emo, sc, eng, v, canvas, ctx, crop, probeEng, fullCanvas, fullCtx, fullProbe: [] };
  }
  const st = window.__evalState;
  const { eng, sc, v, canvas, ctx, crop } = st;
  const seek = (t) => new Promise((res, rej) => {
    const target = Math.max(0, Math.min((v.duration || 0) - 0.02, t));
    if (v.readyState >= 2 && Math.abs(v.currentTime - target) < 1e-3) return res();
    let done = false;
    const finish = (err) => {
      if (done) return; done = true;
      clearTimeout(to);
      v.removeEventListener('seeked', onSeek);
      v.removeEventListener('error', onErr);
      err ? rej(err) : res();
    };
    const onSeek = () => finish(null);
    const onErr = () => finish(new Error('video error during seek'));
    const to = setTimeout(() => finish(new Error('seek timeout at ' + target)), 3000);
    v.addEventListener('seeked', onSeek, { once: true });
    v.addEventListener('error', onErr, { once: true });
    v.currentTime = target;
  });
  const step = manifest.sampling.stepSec;
  const out = [];
  for (const clip of manifest.clips) {
    eng.resetSubject();
    const smoother = sc.createSmoother();
    const samples = [];
    const n = Math.floor((clip.end - clip.start) / step + 1e-6);
    for (let i = 0; i <= n; i++) {
      const t = +(clip.start + i * step).toFixed(3);
      await seek(t);
      if (crop) ctx.drawImage(v, crop.x, crop.y, crop.w, crop.h, 0, 0, canvas.width, canvas.height);
      else ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
      if (st.probeEng && i === Math.floor(n / 2)) {
        st.fullCtx.drawImage(v, 0, 0, st.fullCanvas.width, st.fullCanvas.height);
        st.probeEng.resetSubject();
        let pr = null;
        try { pr = st.probeEng.detect(st.fullCanvas, Math.round(t * 1000) + 500000); } catch (e) { pr = null; }
        st.fullProbe.push({ id: clip.id, t, face: !!(pr && pr.face), faceCount: pr ? (pr.faceCount || 0) : 0 });
      }
      let res = null;
      try {
        res = eng.detect(canvas, Math.round(t * 1000) + 1);
      } catch (e) {
        samples.push({ t, face: 0, error: String(e && e.message || e).slice(0, 120) });
        continue;
      }
      if (res && res.face) {
        const score = sc.scoreBlendshapes(res.cats, smoother, step, {});
        const probs = {};
        for (const k of Object.keys(score.probs)) probs[k] = +Number(score.probs[k]).toFixed(4);
        samples.push({
          t, face: 1, label: score.label, intensity: Math.round(score.intensity),
          probs, faceCount: res.faceCount || 1, targetIndex: res.targetIndex,
          subjectChanged: !!res.subjectChanged,
        });
      } else {
        samples.push({ t, face: 0, waiting: !!(res && res.waiting), faceCount: (res && res.faceCount) || 0 });
      }
    }
    out.push({ id: clip.id, start: clip.start, end: clip.end, samples });
  }
  return {
    delegate: eng.delegate,
    maxFaces: eng.maxFaces,
    video: { width: v.videoWidth, height: v.videoHeight, duration: v.duration },
    fullProbe: st.fullProbe || [],
    clips: out,
  };
}
"""


def normalize_sources(manifest: dict) -> list:
    """统一成多素材列表：新格式用 sources[]；旧格式（source + clips）自动包装成一段。"""
    if manifest.get("sources"):
        out = []
        for i, s in enumerate(manifest["sources"]):
            s = dict(s)
            s.setdefault("id", chr(ord("A") + i))
            s["clips"] = list(s.get("clips", []))
            out.append(s)
        return out
    src = dict(manifest.get("source", {}))
    src.setdefault("id", "A")
    src["clips"] = list(manifest.get("clips", []))
    return [src]


def summarize(sources: list, runs: list, sampling: dict) -> dict:
    min_face = int(sampling.get("minFaceSamples", 5))
    rows, valid, skipped = [], 0, 0
    total_frames = total_face = 0
    conf = {t: {p: 0 for p in KEYS} for t in KEYS}
    for run in runs:
        s = run["source"]
        sid = s["id"]
        meta_by_id = {f"{sid}-{c['id']}": c for c in s["clips"]}
        for r in run["raw"]["clips"]:
            gid = f"{sid}-{r['id']}"
            meta = meta_by_id[gid]
            true = meta["label"]
            samples = r["samples"]
            face_samples = [smp for smp in samples if smp.get("face")]
            total_frames += len(samples)
            total_face += len(face_samples)
            rec = {
                "id": gid, "sourceId": sid, "clipId": r["id"],
                "start": r["start"], "end": r["end"],
                "trueLabel": true, "note": meta.get("note", ""),
                "frames": len(samples), "faceFrames": len(face_samples),
                "faceCoverage": round(len(face_samples) / max(1, len(samples)), 3),
            }
            if len(face_samples) < min_face or true not in KEYS:
                rec.update({"valid": False, "predLabel": None, "reason": "有效帧不足" if true in KEYS else "标签不合法"})
                skipped += 1
                rows.append(rec)
                continue
            mean = {k: sum(smp["probs"].get(k, 0) for smp in face_samples) / len(face_samples) for k in KEYS}
            pred = max(KEYS, key=lambda k: mean[k])
            hist = {k: 0 for k in KEYS}
            for smp in face_samples:
                hist[smp["label"]] = hist.get(smp["label"], 0) + 1
            conf[true][pred] += 1
            valid += 1
            rec.update({
                "valid": True, "predLabel": pred,
                "meanProbs": {k: round(mean[k], 4) for k in KEYS},
                "topShare": round(mean[pred], 4),
                "frameLabels": {k: v for k, v in hist.items() if v},
                "meanIntensity": round(sum(smp["intensity"] for smp in face_samples) / len(face_samples), 1),
            })
            rows.append(rec)

    metrics = {}
    for k in KEYS:
        tp = conf[k][k]
        support = sum(conf[k].values())
        pred_n = sum(conf[t][k] for t in KEYS)
        prec = tp / pred_n if pred_n else 0.0
        rec_ = tp / support if support else 0.0
        f1 = 2 * prec * rec_ / (prec + rec_) if (prec + rec_) else 0.0
        metrics[k] = {
            "zh": ZH[k], "support": support, "predicted": pred_n,
            "recall": round(rec_, 3), "precision": round(prec, 3), "f1": round(f1, 3),
        }
    present = [k for k in KEYS if metrics[k]["support"] > 0]
    macro_f1 = sum(metrics[k]["f1"] for k in present) / len(present) if present else 0.0
    accuracy = sum(conf[k][k] for k in KEYS) / valid if valid else 0.0
    return {
        "validClips": valid, "skippedClips": skipped,
        "totalClips": len(rows),
        "frameFaceCoverage": round(total_face / max(1, total_frames), 3),
        "accuracy": round(accuracy, 3),
        "macroF1Present": round(macro_f1, 3),
        "presentClasses": present,
        "confusion": conf,
        "metrics": metrics,
        "clips": rows,
    }


def write_report_md(path: str, manifest: dict, runs: list, summary: dict, health: dict, args) -> None:
    smp = manifest["sampling"]
    L = []
    L.append("# EmoPulse 情绪规则评测报告（P0 基线）")
    L.append("")
    L.append(f"- 生成时间：{time.strftime('%Y-%m-%d %H:%M:%S')}")
    L.append(f"- 服务版本：v{health.get('version', '?')}（{args.base}）｜推理委托：{runs[0]['raw'].get('delegate')}｜同帧最多人脸：{runs[0]['raw'].get('maxFaces')}")
    L.append(f"- 采样：每 {smp['stepSec']} 秒 1 帧；窗口 {smp.get('windowSec')} 秒、步进 {smp.get('hopSec')} 秒；最少有效人脸帧 {smp.get('minFaceSamples')}")
    L.append("- 模式：与产品默认一致（标准模式、不开启戴眼镜优化、不传入基线）；每窗口开始重置主体锁定与平滑器")
    L.append("")
    L.append("## 素材")
    L.append("")
    L.append("| 编号 | 素材 | 分辨率 | 时长 | 输入 | 戴眼镜 | 窗口数 | 整帧诊断（检出/检查，多人脸） |")
    L.append("|---|---|---:|---:|---|---|---:|---|")
    for run in runs:
        s, raw = run["source"], run["raw"]
        fs = run["fullProbeSummary"]
        crop = s.get("crop")
        v = raw["video"]
        inp = (f"裁剪 {crop.get('w')}×{crop.get('h')} @({crop.get('x')},{crop.get('y')}) ×{crop.get('scale', 1.5)}" if crop else "整帧直通")
        L.append(f"| {s['id']} | {s.get('title', '')} | {v['width']}×{v['height']} | {v['duration']:.2f}s | {inp} | {'是' if s.get('glasses') else '否'} | {len(raw['clips'])} | {fs['detected']}/{fs['checked']}，{fs['multiFace']} |")
    L.append("")
    for run in runs:
        s = run["source"]
        if s.get("note"):
            L.append(f"- **素材 {s['id']}**：{s['note']}")
    L.append("")
    L.append("## 1. 总体结果")
    L.append("")
    L.append(f"- 有效窗口：{summary['validClips']} / {summary['totalClips']}（跳过 {summary['skippedClips']}）")
    L.append(f"- 整体准确率（窗口级，均值概率取最大类）：**{summary['accuracy'] * 100:.1f}%**")
    L.append(f"- 宏平均 F1（仅统计有样本的 {len(summary['presentClasses'])} 类）：**{summary['macroF1Present']:.3f}**")
    L.append(f"- 人脸帧覆盖率：{summary['frameFaceCoverage'] * 100:.1f}%")
    if summary["presentClasses"]:
        L.append("- 本次出现过的标签：" + "、".join(f"{ZH[k]}（{summary['metrics'][k]['support']}）" for k in summary["presentClasses"]))
        missing = [ZH[k] for k in KEYS if summary["metrics"][k]["support"] == 0]
        if missing:
            L.append("- 本次未出现的标签：" + "、".join(missing) + "（这些行没有样本，不能据此判断类别表现）")
    L.append("")
    L.append("## 2. 混淆矩阵（行 = 人工标签，列 = 模型预测）")
    L.append("")
    L.append("| 真实 \\ 预测 | " + " | ".join(ZH[k] for k in KEYS) + " | 合计 |")
    L.append("|---|" + "---|" * (len(KEYS) + 1))
    for t in KEYS:
        cells = " | ".join(str(summary["confusion"][t][p]) for p in KEYS)
        L.append(f"| {ZH[t]} | {cells} | {summary['metrics'][t]['support']} |")
    L.append("")
    L.append("## 3. 每类指标")
    L.append("")
    L.append("| 类别 | 支持数 | 预测数 | 召回率 | 精确率 | F1 |")
    L.append("|---|---:|---:|---:|---:|---:|")
    for k in KEYS:
        m = summary["metrics"][k]
        L.append(f"| {ZH[k]} | {m['support']} | {m['predicted']} | {m['recall']:.2f} | {m['precision']:.2f} | {m['f1']:.2f} |")
    L.append("")
    L.append("## 4. 逐窗口明细")
    for run in runs:
        s = run["source"]
        sid = s["id"]
        L.append("")
        L.append(f"### 素材 {sid} · {s.get('title', '')}")
        L.append("")
        rows = [c for c in summary["clips"] if c.get("sourceId") == sid and c.get("valid")]
        if rows:
            hit = sum(1 for c in rows if c["trueLabel"] == c["predLabel"])
            mix = {}
            for c in rows:
                if c["trueLabel"] != c["predLabel"]:
                    k = f"{ZH[c['trueLabel']]}→{ZH[c['predLabel']]}"
                    mix[k] = mix.get(k, 0) + 1
            top_mix = "、".join(f"{k}（{v}）" for k, v in sorted(mix.items(), key=lambda kv: -kv[1])[:4])
            L.append(f"- 该素材命中 {hit}/{len(rows)}（{hit / len(rows) * 100:.0f}%）" + (f"；主要误判：{top_mix}" if top_mix else "；无逐窗口误判"))
            L.append("")
        L.append("| 窗口 | 时间（秒） | 人工标签 | 预测 | 平均概率 | 有效帧/总帧 | 强度 | 画面说明 |")
        L.append("|---|---|---|---|---:|---:|---:|---|")
        for c in summary["clips"]:
            if c.get("sourceId") != sid:
                continue
            if c.get("valid"):
                L.append(f"| {c['id']} | {c['start']:.1f}–{c['end']:.1f} | {ZH[c['trueLabel']]} | {ZH[c['predLabel']]} | {c['topShare']:.2f} | {c['faceFrames']}/{c['frames']} | {c['meanIntensity']:.0f} | {c['note']} |")
            else:
                L.append(f"| {c['id']} | {c['start']:.1f}–{c['end']:.1f} | {c.get('trueLabel', '')} | — | — | {c['faceFrames']}/{c['frames']} | — | {c.get('note', '')}（{c.get('reason', '无效')}） |")
    L.append("")
    L.append("## 5. 口径与局限")
    L.append("")
    L.append("- 人工标签是**肉眼对目标主体在该时间窗内主导表情**的分类，不是出镜者自报的内心状态；窗口有重叠（60%），样本不独立。标签可能带标注者偏差，欢迎出镜者/作者复核后改 manifest 重跑。")
    L.append("- 评测调用的是与产品相同的 WASM 推理与打分函数，但采样固定为 0.2 秒一步、平滑时间常数用视频时间步长（0.2s），与产品实时页的墙钟计时可能有细小差异；视频页/实时页行为以应用自身为准。")
    L.append("- 本工具未开启戴眼镜优化（需要连续 2.5 秒中性基线，不适合 2 秒窗口）；若主体戴眼镜，本结果反映的是标准模式在眼镜下的表现。")
    for run in runs:
        s = run["source"]
        for line in (s.get("caveats") or []):
            L.append(f"- {line}")
    L.append("- 素材类别不均衡、总量仅数段且多为同一出镜者，**这不是代表性基准**；它只用于验证评测管线、暴露失效模式，并作为换模型/改规则前后的对照起点。")
    L.append("- 增加样本：把视频转成 H.264 后在 manifest 的 `sources` 里追加一段（含 `clips` 与可选的 `crop`），重跑本脚本即可自动汇总。")
    L.append("")
    L.append("## 6. 复现")
    L.append("")
    L.append("```bash")
    L.append(".venv/Scripts/python.exe tools/eval/emotion_eval.py --manifest data/eval/manifest.json --out data/eval/report")
    L.append("```")
    L.append("")
    open(path, "w", encoding="utf-8", newline="\n").write("\n".join(L))


async def run(args) -> int:
    import websockets

    manifest_path = os.path.abspath(args.manifest)
    manifest = json.load(open(manifest_path, encoding="utf-8"))
    sources = normalize_sources(manifest)
    manifest["sources"] = sources
    for s in sources:
        p = s["path"]
        if not os.path.isabs(p):
            p = os.path.abspath(os.path.join(ROOT, p))
        s["_abs"] = p
        if not os.path.isfile(p):
            print(json.dumps({"ok": False, "error": f"视频不存在：{p}"}, ensure_ascii=False))
            return 1

    # 服务健康检查
    try:
        op = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with op.open(args.base.rstrip("/") + "/api/health", timeout=5) as r:
            health = json.load(r)
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"本地服务不可用（{args.base}）：{e}；请先启动 run.py"}, ensure_ascii=False))
        return 2

    edge = args.edge if os.path.isfile(args.edge) else EDGE_DEFAULT
    if not os.path.isfile(edge):
        print(json.dumps({"ok": False, "error": f"找不到 Edge：{edge}；可用 --edge 指定浏览器路径"}, ensure_ascii=False))
        return 2

    dbg_port = free_port()
    profile = tempfile.mkdtemp(prefix="emopulse-eval-")
    proc = subprocess.Popen([
        edge, "--headless=new", f"--remote-debugging-port={dbg_port}", "--remote-allow-origins=*",
        f"--user-data-dir={profile}", "--window-size=1280,960", "--autoplay-policy=no-user-gesture-required",
        "--no-first-run", "--no-default-browser-check", "--mute-audio", "--hide-scrollbars",
        "--disable-features=Translate,msEdgeSidebarV2", args.base.rstrip("/") + "/",
    ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws_url = None
    try:
        deadline = time.time() + 30
        while time.time() < deadline:
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{dbg_port}/json/list", timeout=2) as r:
                    targets = json.load(r)
                for t in targets:
                    if t.get("type") == "page" and t.get("url", "").startswith(args.base.rstrip("/")):
                        ws_url = t["webSocketDebuggerUrl"]
                        break
                if ws_url:
                    break
            except Exception:
                time.sleep(0.4)
        if not ws_url:
            print(json.dumps({"ok": False, "error": "Edge DevTools 未就绪"}, ensure_ascii=False))
            return 3

        runs = []
        async with websockets.connect(ws_url, max_size=64 * 1024 * 1024) as ws:
            cdp = CDP(ws)
            reader = asyncio.create_task(cdp.reader())
            await cdp.send("Runtime.enable")
            await cdp.send("Page.enable")
            await asyncio.sleep(1.2)
            for s in sources:
                video_path = s["_abs"]
                video_dir = os.path.dirname(video_path)
                server = ThreadingHTTPServer(("127.0.0.1", 0), lambda *a, **kw: QuietHandler(*a, directory=video_dir, **kw))
                http_port = server.server_address[1]
                threading.Thread(target=server.serve_forever, daemon=True).start()
                try:
                    video_url = f"http://127.0.0.1:{http_port}/{os.path.basename(video_path)}"
                    opts_j = {
                        "maxFaces": args.max_faces,
                        "crop": s.get("crop"),
                        "probeFull": not args.no_probe_full,
                    }
                    src_manifest = {"sampling": manifest["sampling"], "clips": s["clips"]}
                    expr = f"({DRIVER})({json.dumps(src_manifest, ensure_ascii=False)}, {json.dumps(video_url)}, {json.dumps(opts_j)})"
                    raw = await cdp.ev(expr, timeout=args.timeout)
                finally:
                    server.shutdown()
                    server.server_close()
                fp = raw.get("fullProbe") or []
                fps = {
                    "checked": len(fp),
                    "detected": sum(1 for x in fp if x.get("face")),
                    "multiFace": sum(1 for x in fp if (x.get("faceCount") or 0) > 1),
                }
                runs.append({"source": s, "raw": raw, "fullProbeSummary": fps})
            reader.cancel()
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=5)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass
        shutil.rmtree(profile, ignore_errors=True)

    summary = summarize(sources, runs, manifest["sampling"])
    out_base = args.out
    os.makedirs(os.path.dirname(os.path.abspath(out_base)), exist_ok=True)
    report_sources = []
    for run in runs:
        s, raw = run["source"], run["raw"]
        src_public = {k: v for k, v in s.items() if not k.startswith("_")}
        report_sources.append({
            "id": s["id"], "source": src_public, "video": raw.get("video"),
            "clips": len(raw.get("clips") or []),
            "fullFrameProbe": run["fullProbeSummary"],
            "fullProbe": raw.get("fullProbe") or [],
        })
    report = {
        "generatedAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "base": args.base, "health": health,
        "delegate": runs[0]["raw"].get("delegate") if runs else None,
        "maxFaces": runs[0]["raw"].get("maxFaces") if runs else None,
        "sampling": manifest.get("sampling"),
        "sources": report_sources,
        "summary": {k: summary[k] for k in ("validClips", "skippedClips", "totalClips", "frameFaceCoverage", "accuracy", "macroF1Present", "presentClasses")},
        "confusion": summary["confusion"], "metrics": summary["metrics"], "clips": summary["clips"],
    }
    with open(out_base + ".json", "w", encoding="utf-8", newline="\n") as f:
        json.dump(report, f, ensure_ascii=False, indent=2)
    write_report_md(out_base + ".md", manifest, runs, summary, health, args)
    print(json.dumps({
        "ok": True, "out": out_base + ".md", "json": out_base + ".json",
        "delegate": runs[0]["raw"].get("delegate") if runs else None,
        "valid": summary["validClips"], "total": summary["totalClips"],
        "accuracy": summary["accuracy"], "macroF1Present": summary["macroF1Present"],
        "confusion": summary["confusion"],
        "sources": [{"id": r["id"], "fullFrameProbe": r["fullFrameProbe"]} for r in report_sources],
    }, ensure_ascii=False))
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="EmoPulse 情绪规则离线评测")
    ap.add_argument("--manifest", default=os.path.join(ROOT, "data", "eval", "manifest.json"))
    ap.add_argument("--out", default=os.path.join(ROOT, "data", "eval", "report"))
    ap.add_argument("--base", default="http://127.0.0.1:8765")
    ap.add_argument("--edge", default=EDGE_DEFAULT)
    ap.add_argument("--max-faces", type=int, default=2)
    ap.add_argument("--timeout", type=int, default=900, help="整个 JS 评测超时（秒）")
    ap.add_argument("--no-probe-full", action="store_true", help="跳过整帧直通诊断（每窗口中点帧测一次整帧检出情况）")
    args = ap.parse_args()
    try:
        return asyncio.run(run(args))
    except Exception as e:
        print(json.dumps({"ok": False, "error": f"{type(e).__name__}: {e}"[:800]}, ensure_ascii=False))
        return 1


if __name__ == "__main__":
    sys.exit(main())
