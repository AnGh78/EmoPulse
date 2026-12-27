"""EmoPulse FastAPI 服务：静态前端 + REST + WebSocket 实时通道。"""
from __future__ import annotations

import asyncio
import csv
import io
import json
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles

from . import analysis, db

BASE_DIR = Path(__file__).resolve().parent.parent
STATIC_DIR = BASE_DIR / "static"

EMOTION_META = [
    {"key": "focus", "zh": "专注", "color": "#2fd6c8", "desc": "眉头轻压、目光集中，面部动作幅度小"},
    {"key": "calm", "zh": "平静", "color": "#5b9dff", "desc": "面部肌肉放松，没有明显动作"},
    {"key": "curious", "zh": "好奇", "color": "#f7c948", "desc": "眉毛上扬、眼睛睁大，注意力被吸引"},
    {"key": "confused", "zh": "疑惑", "color": "#9b8cff", "desc": "眉头收紧、嘴角紧绷，出现迟疑"},
    {"key": "surprised", "zh": "惊讶", "color": "#ff7a59", "desc": "眉高挑、下颌张开，瞬时反应明显"},
    {"key": "amused", "zh": "笑意", "color": "#ff5fa2", "desc": "嘴角上扬、脸颊上提，露出笑意"},
    {"key": "relaxed", "zh": "放松", "color": "#58d68d", "desc": "眉眼舒展，嘴角微微上扬"},
    {"key": "tired", "zh": "疲惫", "color": "#93a1b5", "desc": "眼睑低垂、眨眼变长，略显倦意"},
]

app = FastAPI(title="EmoPulse", version="0.10.15")
db.init_db()


class Hub:
    def __init__(self) -> None:
        self.clients: set[WebSocket] = set()
        self._lock = asyncio.Lock()

    async def connect(self, ws: WebSocket) -> None:
        async with self._lock:
            self.clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self.clients.discard(ws)

    async def broadcast(self, payload: dict[str, Any]) -> None:
        dead: list[WebSocket] = []
        for ws in list(self.clients):
            try:
                await ws.send_json(payload)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self.clients.discard(ws)


hub = Hub()


def _json_or_empty(raw: bytes) -> dict[str, Any]:
    if not raw:
        return {}
    try:
        data = json.loads(raw)
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        return {}


async def _body(request: Request) -> dict[str, Any]:
    return _json_or_empty(await request.body())


def _default_name(mode: str) -> str:
    ts = time.strftime("%m-%d %H:%M")
    return f"实时监测 {ts}" if mode == "live" else f"视频分析 {ts}"


_UNSET: Any = object()


def _parse_segment(value: Any) -> float | None:
    """把请求里的 segment_sec 规范化：None / '' / 'auto' → None（自动按情绪变化分段）；数字 → 固定窗口秒数。"""
    if value is None or value == "" or value == "auto":
        return None
    try:
        sec = float(value)
    except (TypeError, ValueError):
        raise HTTPException(400, "segment_sec 需为数字（秒）或 null")
    if not (5 <= sec <= 86400):
        raise HTTPException(400, "分段窗口需在 5–86400 秒之间")
    return sec


def _parse_focus(raw: str | None) -> list[str] | None:
    if raw is None:
        return None
    keys = {e["key"] for e in EMOTION_META}
    return [k.strip() for k in raw.split(",") if k.strip() in keys] or None


def _analysis_for(
    session: dict[str, Any],
    segment_override: Any = _UNSET,
    summary_style: str | None = None,
    focus: list[str] | None = None,
) -> dict[str, Any]:
    sid = session["id"]
    emo = db.get_emotion_samples(sid)
    hr = db.get_hr_samples(sid)
    events = db.get_events(sid)
    notes = [{"id": e["id"], "t": e["t"], "text": e["text"]} for e in events if e["kind"] == "note"]
    hint = None
    if session["mode"] == "live":
        end = session["ended_at"] or time.time()
        hint = max(0.0, end - session["started_at"])
    seg = session.get("segment_sec") if segment_override is _UNSET else segment_override
    style = summary_style if summary_style in analysis.SUMMARY_STYLES else "detailed"
    return analysis.analyze(emo, hr, notes, duration=hint, segment_sec=seg, summary_style=style, focus=focus)


# ------------------------------------------------------------------ 页面与静态
@app.get("/")
async def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html", headers={"Cache-Control": "no-cache"})


app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.middleware("http")
async def no_stale_frontend(request: Request, call_next):
    """页面脚本与样式每次都向服务器确认，避免浏览器沿用旧版 JS / CSS（模型与 wasm 仍可长缓存）。"""
    resp = await call_next(request)
    path = request.url.path
    if path.startswith("/static/js/") or path.startswith("/static/css/"):
        resp.headers["Cache-Control"] = "no-store, max-age=0"
    return resp


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "time": time.time(), "version": app.version}


@app.get("/api/changelog")
async def changelog() -> dict[str, Any]:
    """版本说明：读取项目根目录 CHANGELOG.md，供设置页的「版本说明」弹窗展示。"""
    path = BASE_DIR / "CHANGELOG.md"
    try:
        markdown = path.read_text(encoding="utf-8")
    except OSError:
        markdown = ""
    return {"version": app.version, "markdown": markdown}


@app.get("/api/meta")
async def meta() -> dict[str, Any]:
    return {"emotions": EMOTION_META, "disclaimer": analysis.DISCLAIMER}


# ------------------------------------------------------------------ 会话
@app.post("/api/sessions")
async def create_session(request: Request) -> dict[str, Any]:
    body = await _body(request)
    mode = body.get("mode") if body.get("mode") in ("live", "video") else "live"
    name = (body.get("name") or "").strip() or _default_name(mode)
    if mode == "live":
        db.finish_active_sessions()
    seg = _parse_segment(body.get("segment_sec"))
    sess = db.create_session(name=name, mode=mode, source=body.get("source") or "webcam", segment_sec=seg)
    if mode == "live":
        await hub.broadcast({"type": "session", "active": sess})
    return sess


@app.get("/api/sessions")
async def list_sessions() -> dict[str, Any]:
    return {"sessions": db.list_sessions(), "active": db.get_active_session()}


@app.get("/api/sessions/{sid}")
async def get_session(sid: str) -> dict[str, Any]:
    sess = db.get_session(sid)
    if not sess:
        raise HTTPException(404, "会话不存在")
    return {"session": sess, "active": db.get_active_session()}


@app.patch("/api/sessions/{sid}")
async def patch_session(sid: str, request: Request) -> dict[str, Any]:
    if not db.get_session(sid):
        raise HTTPException(404, "会话不存在")
    body = await _body(request)
    name = body.get("name")
    notes = body.get("notes")
    seg_kw: dict[str, Any] = {}
    if "segment_sec" in body:
        seg_kw["segment_sec"] = _parse_segment(body.get("segment_sec"))
    sess = db.update_session(
        sid,
        name=name.strip() if isinstance(name, str) and name.strip() else None,
        notes=notes if isinstance(notes, str) else None,
        **seg_kw,
    )
    return sess  # type: ignore[return-value]


@app.post("/api/sessions/{sid}/finish")
async def finish_session(sid: str) -> dict[str, Any]:
    sess = db.finish_session(sid)
    if not sess:
        raise HTTPException(404, "会话不存在")
    await hub.broadcast({"type": "session", "active": db.get_active_session()})
    return sess


@app.delete("/api/sessions/{sid}")
async def delete_session(sid: str) -> dict[str, Any]:
    ok = db.delete_session(sid)
    if not ok:
        raise HTTPException(404, "会话不存在")
    await hub.broadcast({"type": "session", "active": db.get_active_session()})
    return {"deleted": True}


@app.post("/api/sessions/{sid}/emotion")
async def post_emotion(sid: str, request: Request) -> dict[str, Any]:
    if not db.get_session(sid):
        raise HTTPException(404, "会话不存在")
    body = await _body(request)
    samples = body.get("samples") or []
    if not isinstance(samples, list):
        raise HTTPException(400, "samples 需为数组")
    n = db.add_emotion_samples(sid, samples)
    return {"stored": n}


@app.get("/api/sessions/{sid}/analysis")
async def session_analysis(
    sid: str,
    segment_sec: str | None = None,
    summary_style: str | None = None,
    focus: str | None = None,
) -> dict[str, Any]:
    sess = db.get_session(sid)
    if not sess:
        raise HTTPException(404, "会话不存在")
    override = _UNSET if segment_sec is None else _parse_segment(segment_sec)
    res = _analysis_for(sess, override, summary_style, _parse_focus(focus))
    res["session"] = sess
    res["events_saved"] = db.get_events(sid)
    return res


@app.post("/api/sessions/{sid}/notes")
async def add_note(sid: str, request: Request) -> dict[str, Any]:
    sess = db.get_session(sid)
    if not sess:
        raise HTTPException(404, "会话不存在")
    body = await _body(request)
    text = (body.get("text") or "").strip()
    if not text:
        raise HTTPException(400, "备注内容不能为空")
    t = body.get("t")
    if t is None:
        t = max(0.0, time.time() - sess["started_at"])
    ev = db.add_event(sid, float(t), "note", text)
    await hub.broadcast({"type": "event", "session_id": sid, "event": ev})
    return ev


@app.delete("/api/sessions/{sid}/events/{eid}")
async def delete_event(sid: str, eid: int) -> dict[str, Any]:
    if not db.delete_event(sid, eid):
        raise HTTPException(404, "事件不存在")
    return {"deleted": True}


# ------------------------------------------------------------------ 心率接入
@app.post("/api/hr")
async def ingest_hr(request: Request) -> dict[str, Any]:
    body = await _body(request)
    try:
        bpm = float(body.get("bpm"))
    except (TypeError, ValueError):
        raise HTTPException(400, "缺少有效的 bpm")
    if not (20 <= bpm <= 260):
        raise HTTPException(400, "bpm 超出合理范围")
    rr = body.get("rr") if isinstance(body.get("rr"), list) else None
    source = str(body.get("source") or "http")
    sid = body.get("session_id")
    sess = db.get_session(sid) if sid else db.get_active_session()
    now = time.time()
    if sess:
        if sess["ended_at"] is None:
            t = now - sess["started_at"]
            db.add_hr_sample(sess["id"], t, bpm, rr, source, ts=now)
        else:
            t = None
    else:
        sid, t = None, None
    payload = {"type": "hr", "bpm": round(bpm, 1), "rr": rr, "t": round(t, 2) if t is not None else None,
               "session_id": sid, "source": source, "ts": now}
    await hub.broadcast(payload)
    return {"stored": bool(sess and t is not None), "t": payload["t"], "session_id": sid}


# ------------------------------------------------------------------ 导出
@app.get("/api/sessions/{sid}/export")
async def export_session(
    sid: str,
    format: str = "csv",
    segment_sec: str | None = None,
    summary_style: str | None = None,
    focus: str | None = None,
) -> Response:
    sess = db.get_session(sid)
    if not sess:
        raise HTTPException(404, "会话不存在")
    override = _UNSET if segment_sec is None else _parse_segment(segment_sec)
    res = _analysis_for(sess, override, summary_style, _parse_focus(focus))
    res["session"] = sess
    res["notes"] = db.get_events(sid)
    # HTTP 响应头只允许 latin-1，文件名保留 ASCII 字符
    safe_name = "".join(ch if (ch.isascii() and (ch.isalnum() or ch in "-_")) else "_" for ch in sess["name"])[:40].strip("_") or sid
    if format == "json":
        data = json.dumps(res, ensure_ascii=False, indent=2)
        return Response(
            content=data,
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="emopulse_{safe_name}.json"'},
        )
    buf = io.StringIO()
    writer = csv.writer(buf)
    header = ["t_sec", "time", "label"] + [f"p_{k}" for k in analysis.KEYS] + ["intensity", "bpm"]
    writer.writerow(header)
    for pt in res["timeline"]:
        probs = pt.get("probs") or {}
        label = max(analysis.KEYS, key=lambda k: probs.get(k, 0.0)) if probs else ""
        writer.writerow([
            pt["t"], analysis.fmt_t(pt["t"]), label,
            *[round(probs.get(k, 0.0), 4) if probs else "" for k in analysis.KEYS],
            pt.get("intensity") if pt.get("intensity") is not None else "",
            pt.get("bpm") if pt.get("bpm") is not None else "",
        ])
    # BOM 让 Excel 正确识别中文
    content = "\ufeff" + buf.getvalue()
    return Response(
        content=content,
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="emopulse_{safe_name}.csv"'},
    )


# ------------------------------------------------------------------ WebSocket
@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket) -> None:
    await ws.accept()
    await hub.connect(ws)
    try:
        sess = db.get_active_session()
        await ws.send_json({"type": "session", "active": sess})
        while True:
            raw = await ws.receive_text()
            msg = _json_or_empty(raw.encode("utf-8"))
            mtype = msg.get("type")
            if mtype == "ping":
                await ws.send_json({"type": "pong", "ts": time.time()})
            elif mtype == "emotion_batch":
                sid = msg.get("session_id")
                samples = msg.get("samples")
                if not sid or not isinstance(samples, list) or not db.get_session(sid):
                    continue
                db.add_emotion_samples(sid, samples)
                await hub.broadcast({"type": "emotion_batch", "session_id": sid, "samples": samples})
            elif mtype == "hr":
                try:
                    bpm = float(msg.get("bpm"))
                except (TypeError, ValueError):
                    continue
                if not (20 <= bpm <= 260):
                    continue
                rr = msg.get("rr") if isinstance(msg.get("rr"), list) else None
                source = str(msg.get("source") or "webbt")
                sess_now = db.get_active_session()
                now = time.time()
                t = None
                if sess_now:
                    t = now - sess_now["started_at"]
                    db.add_hr_sample(sess_now["id"], t, bpm, rr, source, ts=now)
                await hub.broadcast({
                    "type": "hr", "bpm": round(bpm, 1), "rr": rr,
                    "t": round(t, 2) if t is not None else None,
                    "session_id": sess_now["id"] if sess_now else None,
                    "source": source, "ts": now,
                })
            elif mtype == "note":
                text = (msg.get("text") or "").strip()
                sess_now = db.get_active_session()
                if text and sess_now:
                    t = time.time() - sess_now["started_at"]
                    ev = db.add_event(sess_now["id"], t, "note", text)
                    await hub.broadcast({"type": "event", "session_id": sess_now["id"], "event": ev})
    except WebSocketDisconnect:
        hub.disconnect(ws)
    except Exception:
        hub.disconnect(ws)
