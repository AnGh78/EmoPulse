"""SQLite 存储层：会话、情绪采样、心率采样、事件/备注。"""
from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from typing import Any, Iterable, Iterator

_DB_PATH = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "data", "emopulse.db"
)
_lock = threading.RLock()

SCHEMA = """
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'live',
    source TEXT NOT NULL DEFAULT 'webcam',
    started_at REAL NOT NULL,
    ended_at REAL,
    notes TEXT NOT NULL DEFAULT '',
    segment_sec REAL
);
CREATE TABLE IF NOT EXISTS emotion_samples (
    session_id TEXT NOT NULL,
    t REAL NOT NULL,
    ts REAL,
    label TEXT,
    intensity REAL,
    probs TEXT,
    face INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_emo_session_t ON emotion_samples(session_id, t);
CREATE TABLE IF NOT EXISTS hr_samples (
    session_id TEXT NOT NULL,
    t REAL NOT NULL,
    ts REAL,
    bpm REAL NOT NULL,
    rr TEXT,
    source TEXT
);
CREATE INDEX IF NOT EXISTS idx_hr_session_t ON hr_samples(session_id, t);
CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    t REAL NOT NULL,
    kind TEXT NOT NULL DEFAULT 'note',
    text TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_session_t ON events(session_id, t);
"""


def init_db(path: str | None = None) -> None:
    global _DB_PATH
    if path:
        _DB_PATH = path
    os.makedirs(os.path.dirname(_DB_PATH), exist_ok=True)
    with _lock, _conn() as conn:
        conn.executescript(SCHEMA)
        # 旧数据库迁移：补充 segment_sec 列（情绪分段窗口，空=自动按情绪变化）
        cols = [r[1] for r in conn.execute("PRAGMA table_info(sessions)").fetchall()]
        if "segment_sec" not in cols:
            conn.execute("ALTER TABLE sessions ADD COLUMN segment_sec REAL")


@contextmanager
def _conn() -> Iterator[sqlite3.Connection]:
    """每次操作独立连接，结束即提交并关闭，避免 Windows 下文件句柄残留。"""
    conn = sqlite3.connect(_DB_PATH, timeout=15)
    conn.row_factory = sqlite3.Row
    try:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("PRAGMA synchronous=NORMAL")
        yield conn
        conn.commit()
    finally:
        conn.close()


def _row(r: sqlite3.Row | None) -> dict[str, Any] | None:
    return dict(r) if r is not None else None


# ---------------------------------------------------------------- sessions
def create_session(name: str, mode: str = "live", source: str = "webcam",
                   started_at: float | None = None, segment_sec: float | None = None) -> dict[str, Any]:
    sid = uuid.uuid4().hex[:12]
    now = time.time()
    with _lock, _conn() as conn:
        conn.execute(
            "INSERT INTO sessions(id, name, mode, source, started_at, segment_sec) VALUES (?,?,?,?,?,?)",
            (sid, name or "未命名会话", mode, source, started_at or now, segment_sec),
        )
    return get_session(sid)  # type: ignore[return-value]


def finish_session(session_id: str, ended_at: float | None = None) -> dict[str, Any] | None:
    with _lock, _conn() as conn:
        cur = conn.execute(
            "UPDATE sessions SET ended_at=? WHERE id=? AND ended_at IS NULL",
            (ended_at or time.time(), session_id),
        )
        if cur.rowcount == 0:
            row = conn.execute("SELECT * FROM sessions WHERE id=?", (session_id,)).fetchone()
            if row is None:
                return None
    return get_session(session_id)


def finish_active_sessions(except_id: str | None = None) -> None:
    """结束所有仍在进行的“实时监测”会话（视频离线会话不在此列，它们由自己的 id 管理）。"""
    now = time.time()
    with _lock, _conn() as conn:
        if except_id:
            conn.execute("UPDATE sessions SET ended_at=? WHERE ended_at IS NULL AND mode='live' AND id<>?", (now, except_id))
        else:
            conn.execute("UPDATE sessions SET ended_at=? WHERE ended_at IS NULL AND mode='live'", (now,))


def get_active_session() -> dict[str, Any] | None:
    """当前正在进行中的实时监测会话（心率只会写入它，不会误写入视频会话）。"""
    with _lock, _conn() as conn:
        row = conn.execute(
            "SELECT * FROM sessions WHERE ended_at IS NULL AND mode='live' ORDER BY started_at DESC LIMIT 1"
        ).fetchone()
    return _row(row)


def get_session(session_id: str) -> dict[str, Any] | None:
    with _lock, _conn() as conn:
        row = conn.execute("SELECT * FROM sessions WHERE id=?", (session_id,)).fetchone()
    return _row(row)


def list_sessions(limit: int = 100) -> list[dict[str, Any]]:
    with _lock, _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM sessions ORDER BY started_at DESC LIMIT ?", (limit,)
        ).fetchall()
        out = []
        for r in rows:
            d = dict(r)
            agg = conn.execute(
                "SELECT COUNT(*) AS n, AVG(intensity) AS avg_int, MAX(intensity) AS max_int "
                "FROM emotion_samples WHERE session_id=? AND face=1",
                (d["id"],),
            ).fetchone()
            hr = conn.execute(
                "SELECT COUNT(*) AS n, AVG(bpm) AS avg_bpm, MIN(bpm) AS min_bpm, MAX(bpm) AS max_bpm "
                "FROM hr_samples WHERE session_id=?",
                (d["id"],),
            ).fetchone()
            top = conn.execute(
                "SELECT label, COUNT(*) AS c FROM emotion_samples WHERE session_id=? AND face=1 "
                "GROUP BY label ORDER BY c DESC LIMIT 1",
                (d["id"],),
            ).fetchone()
            d["emotion_count"] = agg["n"] or 0
            d["avg_intensity"] = agg["avg_int"]
            d["max_intensity"] = agg["max_int"]
            d["hr_count"] = hr["n"] or 0
            d["avg_bpm"] = hr["avg_bpm"]
            d["min_bpm"] = hr["min_bpm"]
            d["max_bpm"] = hr["max_bpm"]
            d["top_label"] = top["label"] if top else None
            out.append(d)
    return out


_UNSET: Any = object()


def update_session(session_id: str, name: str | None = None, notes: str | None = None,
                   segment_sec: Any = _UNSET) -> dict[str, Any] | None:
    """segment_sec 传入 None 表示恢复“自动分段”，传入数字表示固定窗口秒数，不传则不改。"""
    with _lock, _conn() as conn:
        if name is not None:
            conn.execute("UPDATE sessions SET name=? WHERE id=?", (name, session_id))
        if notes is not None:
            conn.execute("UPDATE sessions SET notes=? WHERE id=?", (notes, session_id))
        if segment_sec is not _UNSET:
            conn.execute("UPDATE sessions SET segment_sec=? WHERE id=?", (segment_sec, session_id))
    return get_session(session_id)


def delete_session(session_id: str) -> bool:
    with _lock, _conn() as conn:
        for table in ("emotion_samples", "hr_samples", "events"):
            conn.execute(f"DELETE FROM {table} WHERE session_id=?", (session_id,))
        cur = conn.execute("DELETE FROM sessions WHERE id=?", (session_id,))
    return cur.rowcount > 0


# ---------------------------------------------------------------- samples
def add_emotion_samples(session_id: str, samples: Iterable[dict[str, Any]]) -> int:
    rows = []
    now = time.time()
    for s in samples:
        probs = s.get("probs")
        if isinstance(probs, (dict, list)):
            probs = json.dumps(probs, ensure_ascii=False, separators=(",", ":"))
        rows.append((
            session_id,
            float(s.get("t", 0.0)),
            float(s.get("ts") or now),
            s.get("label"),
            float(s.get("intensity") or 0.0),
            probs,
            1 if s.get("face", 1) else 0,
        ))
    if not rows:
        return 0
    with _lock, _conn() as conn:
        conn.executemany(
            "INSERT INTO emotion_samples(session_id, t, ts, label, intensity, probs, face) "
            "VALUES (?,?,?,?,?,?,?)",
            rows,
        )
    return len(rows)


def get_emotion_samples(session_id: str) -> list[dict[str, Any]]:
    with _lock, _conn() as conn:
        rows = conn.execute(
            "SELECT t, ts, label, intensity, probs, face FROM emotion_samples "
            "WHERE session_id=? ORDER BY t", (session_id,)
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["probs"] = json.loads(d["probs"]) if d["probs"] else {}
        except json.JSONDecodeError:
            d["probs"] = {}
        out.append(d)
    return out


def add_hr_sample(session_id: str | None, t: float | None, bpm: float,
                  rr: list[float] | None = None, source: str = "manual",
                  ts: float | None = None) -> None:
    if not session_id:
        return
    with _lock, _conn() as conn:
        conn.execute(
            "INSERT INTO hr_samples(session_id, t, ts, bpm, rr, source) VALUES (?,?,?,?,?,?)",
            (session_id, float(t or 0.0), ts or time.time(), float(bpm),
             json.dumps(rr) if rr else None, source),
        )


def get_hr_samples(session_id: str) -> list[dict[str, Any]]:
    with _lock, _conn() as conn:
        rows = conn.execute(
            "SELECT t, ts, bpm, rr, source FROM hr_samples WHERE session_id=? ORDER BY t",
            (session_id,),
        ).fetchall()
    out = []
    for r in rows:
        d = dict(r)
        try:
            d["rr"] = json.loads(d["rr"]) if d["rr"] else None
        except json.JSONDecodeError:
            d["rr"] = None
        out.append(d)
    return out


# ---------------------------------------------------------------- events
def add_event(session_id: str, t: float, kind: str, text: str) -> dict[str, Any]:
    with _lock, _conn() as conn:
        cur = conn.execute(
            "INSERT INTO events(session_id, t, kind, text) VALUES (?,?,?,?)",
            (session_id, float(t), kind, text),
        )
        eid = cur.lastrowid
    return {"id": eid, "session_id": session_id, "t": float(t), "kind": kind, "text": text}


def get_events(session_id: str) -> list[dict[str, Any]]:
    with _lock, _conn() as conn:
        rows = conn.execute(
            "SELECT id, session_id, t, kind, text FROM events WHERE session_id=? ORDER BY t",
            (session_id,),
        ).fetchall()
    return [dict(r) for r in rows]


def delete_event(session_id: str, event_id: int) -> bool:
    with _lock, _conn() as conn:
        cur = conn.execute("DELETE FROM events WHERE session_id=? AND id=?", (session_id, event_id))
    return cur.rowcount > 0
