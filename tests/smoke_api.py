"""端到端冒烟测试：需要先启动服务（python run.py --no-browser）。
在 emopulse 目录下运行：.venv/Scripts/python.exe tests/smoke_api.py
"""
from __future__ import annotations

import asyncio
import json
import math
import sys

import httpx
import websockets

BASE = "http://127.0.0.1:8765"
WS = "ws://127.0.0.1:8765/ws"


def synth_samples(seconds: int = 24, fps: float = 5.0):
    out = []
    for i in range(int(seconds * fps)):
        t = round(i / fps, 2)
        if 12 <= t < 17:
            probs = {"focus": 0.1, "calm": 0.05, "curious": 0.05, "confused": 0.05,
                     "surprised": 0.6, "amused": 0.05, "relaxed": 0.05, "tired": 0.05}
            inten = 78.0
        else:
            probs = {"focus": 0.62, "calm": 0.1, "curious": 0.08, "confused": 0.05,
                     "surprised": 0.03, "amused": 0.04, "relaxed": 0.05, "tired": 0.03}
            inten = 34.0
        lab = max(probs, key=probs.get)
        out.append({"t": t, "probs": probs, "label": lab, "intensity": inten, "face": 1})
    return out


async def main() -> int:
    c = httpx.Client(base_url=BASE, timeout=10)
    ok = True

    def check(name: str, cond: bool, extra: str = ""):
        nonlocal ok
        print(("PASS " if cond else "FAIL ") + name + (f"  {extra}" if extra else ""))
        ok = ok and cond

    r = c.get("/api/health")
    check("health", r.status_code == 200 and r.json().get("ok"), str(r.json()))
    r = c.get("/")
    check("index.html", r.status_code == 200 and "情绪脉搏" in r.text, f"{len(r.text)} bytes")
    for path in ["/static/css/app.css", "/static/js/app.js", "/static/js/scoring.js",
                 "/static/js/charts.js", "/static/js/emotion.js", "/static/js/api.js",
                 "/static/vendor/mediapipe/vision_bundle.mjs", "/static/models/face_landmarker.task"]:
        rr = c.get(path)
        check(f"static {path}", rr.status_code == 200 and len(rr.content) > 100, f"{len(rr.content)} bytes")
    r = c.get("/api/meta")
    check("meta", r.status_code == 200 and len(r.json()["emotions"]) == 8)

    async with websockets.connect(WS, max_size=4 * 1024 * 1024) as ws:
        first = json.loads(await asyncio.wait_for(ws.recv(), 5))
        check("ws welcome", first["type"] == "session")

        sess = c.post("/api/sessions", json={"mode": "live", "name": "冒烟测试"}).json()
        sid = sess["id"]
        ack = json.loads(await asyncio.wait_for(ws.recv(), 5))
        check("ws session broadcast", ack["type"] == "session" and ack["active"]["id"] == sid)

        # 先写入情绪采样与备注（覆盖 0–24s），心率按 1Hz 实时推送以模拟真实手环
        samples = synth_samples(24)
        await ws.send(json.dumps({"type": "emotion_batch", "session_id": sid, "samples": samples[:60]}))
        await ws.send(json.dumps({"type": "emotion_batch", "session_id": sid, "samples": samples[60:]}))
        await ws.send(json.dumps({"type": "note", "text": "开始提问"}))
        for sec in range(24):
            bpm = 70 + (22 if 12 <= sec < 17 else 0) + math.sin(sec) * 1.5
            await ws.send(json.dumps({"type": "hr", "bpm": round(bpm, 1),
                                      "rr": [round(60000 / bpm, 1)], "source": "模拟"}))
            await asyncio.sleep(1.0)
        hr_msgs = got_batch = got_note = 0
        while True:
            try:
                m = json.loads(await asyncio.wait_for(ws.recv(), 0.3))
            except asyncio.TimeoutError:
                break
            if m["type"] == "hr":
                hr_msgs += 1
            if m["type"] == "emotion_batch":
                got_batch += 1
            if m["type"] == "event":
                got_note += 1
        check("ws hr stored+broadcast", hr_msgs == 24, f"{hr_msgs} msgs")
        check("ws emotion batches", got_batch == 2, f"{got_batch}")
        check("ws note broadcast", got_note == 1, f"{got_note}")

        fin = c.post(f"/api/sessions/{sid}/finish").json()
        check("finish session", fin["ended_at"] is not None)

        await asyncio.sleep(0.2)
        a = c.get(f"/api/sessions/{sid}/analysis").json()
        check("analysis dominant=focus", a["emotion"]["dominant"] == "focus",
              f"dist={a['emotion']['distribution']}")
        check("analysis hr", a["hr"] and a["hr"]["samples"] == 24, str(a["hr"]))
        check("analysis coupling positive", a["coupling"] and a["coupling"]["corr"] > 0.5, str(a["coupling"]))
        kinds = {e["kind"] for e in a["events"]}
        check("analysis events", {"peak", "hr_rise", "note"} <= kinds, str(kinds))
        check("analysis timeline", len(a["timeline"]) >= 20 and a["timeline"][0]["probs"] is not None)
        print("  summary:", a["summary"][:160], "...")

        csv_r = c.get(f"/api/sessions/{sid}/export?format=csv")
        check("export csv", csv_r.status_code == 200 and "t_sec,time,label" in csv_r.text and "\ufeff" in csv_r.text)
        json_r = c.get(f"/api/sessions/{sid}/export?format=json")
        check("export json", json_r.status_code == 200 and json_r.json()["session"]["id"] == sid)

        # 自定义分段窗口：每 10 秒固定窗口
        seg_r = c.patch(f"/api/sessions/{sid}", json={"segment_sec": 10})
        check("patch segment_sec=10", seg_r.status_code == 200 and seg_r.json()["segment_sec"] == 10.0)
        af = c.get(f"/api/sessions/{sid}/analysis").json()
        check("fixed window segmentation", af["segmentation"]["mode"] == "fixed"
              and len(af["emotion"]["segments"]) >= 2
              and {"t0", "t1", "label", "p", "intensity"} <= set(af["emotion"]["segments"][0].keys())
              and "固定窗口分段" in af["summary"],
              f"segs={len(af['emotion']['segments'])}")
        ov = c.get(f"/api/sessions/{sid}/analysis?segment_sec=5").json()
        check("analysis override segment_sec=5", ov["segmentation"]["window_sec"] == 5.0
              and c.get(f"/api/sessions/{sid}").json()["session"]["segment_sec"] == 10.0)
        check("segment_sec invalid rejected", c.patch(f"/api/sessions/{sid}", json={"segment_sec": 2}).status_code == 400)
        check("segment_sec inspect session", c.get(f"/api/sessions/{sid}").json()["session"]["segment_sec"] == 10.0)
        c.patch(f"/api/sessions/{sid}", json={"segment_sec": None})
        auto_r = c.get(f"/api/sessions/{sid}/analysis").json()
        check("segment reset to auto", auto_r["segmentation"]["mode"] == "auto"
              and c.get(f"/api/sessions/{sid}").json()["session"]["segment_sec"] is None)

        # 视频模式会话（无心率，且创建时即指定每 1 分钟分段）
        vs = c.post("/api/sessions", json={"mode": "video", "name": "视频样例", "segment_sec": 60}).json()
        vid = vs["id"]
        vsamples = synth_samples(12)
        rr = c.post(f"/api/sessions/{vid}/emotion", json={"samples": vsamples})
        check("video emotion upload", rr.status_code == 200 and rr.json()["stored"] == len(vsamples))
        c.post(f"/api/sessions/{vid}/finish")
        va = c.get(f"/api/sessions/{vid}/analysis").json()
        check("video analysis (no hr, fixed 1min window)", va["hr"] is None and va["emotion"]["samples"] == len(vsamples)
              and "未连接心率设备" in va["summary"]
              and va["segmentation"]["mode"] == "fixed" and len(va["emotion"]["segments"]) == 1
              and "每 1 分钟固定窗口" in va["summary"], va["summary"][-60:])

        notes_r = c.patch(f"/api/sessions/{sid}", json={"notes": "复盘：峰值时心跳明显加快"})
        check("patch notes", notes_r.json()["notes"].startswith("复盘"))

        lst = c.get("/api/sessions").json()["sessions"]
        check("list sessions", any(s["id"] == sid for s in lst) and any(s["id"] == vid for s in lst))
        check("delete live", c.delete(f"/api/sessions/{sid}").json()["deleted"])
        check("delete video", c.delete(f"/api/sessions/{vid}").json()["deleted"])

        # 心率 HTTP 入口（手机中转）
        hr_r = c.post("/api/hr", json={"bpm": 76, "rr": [789.0], "source": "http"})
        check("http hr ingest (no active session)", hr_r.status_code == 200 and hr_r.json()["stored"] is False)

    c.close()
    print("\nRESULT:", "ALL PASS" if ok else "HAS FAILURES")
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
