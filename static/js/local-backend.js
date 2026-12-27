// 安卓独立安装包的本地后端：不依赖 Python / 网络，数据存设备 WebView 的 IndexedDB。
// 网页版不走这里（只有构建 APK 时才注入 window.__EMOPULSE_NATIVE__=true）；
// 接口路径与行为对齐 server/app.py，分析逻辑在 local-analysis.js。
import { analyze, parseSegment, parseFocus, KEYS, EMOTIONS } from './local-analysis.js';

export const NATIVE_FLAG = '__EMOPULSE_NATIVE__';

export function isNativePlatform() {
  try { return !!(typeof window !== 'undefined' && window[NATIVE_FLAG]); } catch { return false; }
}

const DB_NAME = 'emopulse-native';
const DB_VERSION = 1;
const STORES = ['sessions', 'emotions', 'hr', 'events'];

const EMOTION_META = [
  { key: 'focus', zh: '专注', color: '#2fd6c8', desc: '眉头轻压、目光集中，面部动作幅度小' },
  { key: 'calm', zh: '平静', color: '#5b9dff', desc: '面部肌肉放松，没有明显动作' },
  { key: 'curious', zh: '好奇', color: '#f7c948', desc: '眉毛上扬、眼睛睁大，注意力被吸引' },
  { key: 'confused', zh: '疑惑', color: '#9b8cff', desc: '眉头收紧、嘴角紧绷，出现迟疑' },
  { key: 'surprised', zh: '惊讶', color: '#ff7a59', desc: '眉高挑、下颌张开，瞬时反应明显' },
  { key: 'amused', zh: '笑意', color: '#ff5fa2', desc: '嘴角上扬、脸颊上提，露出笑意' },
  { key: 'relaxed', zh: '放松', color: '#58d68d', desc: '眉眼舒展，嘴角微微上扬' },
  { key: 'tired', zh: '疲惫', color: '#93a1b5', desc: '眼睑低垂、眨眼变长，略显倦意' },
];

function reqP(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 操作失败'));
  });
}
function txDone(tx) {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB 事务失败'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB 事务中止'));
  });
}

function openIDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') { reject(new Error('当前环境不支持 IndexedDB')); return; }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('sessions')) db.createObjectStore('sessions', { keyPath: 'id' });
      for (const s of ['emotions', 'hr', 'events']) {
        if (!db.objectStoreNames.contains(s)) {
          const st = db.createObjectStore(s, { keyPath: 'id', autoIncrement: true });
          st.createIndex('session_id', 'session_id', { unique: false });
        }
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('无法打开本地数据库'));
  });
}

class IDBStore {
  constructor() { this.dbp = null; }
  db() { if (!this.dbp) this.dbp = openIDB(); return this.dbp; }

  async getSession(id) {
    const db = await this.db();
    const tx = db.transaction('sessions', 'readonly');
    const v = await reqP(tx.objectStore('sessions').get(id));
    return v || null;
  }
  async putSession(obj) {
    const db = await this.db();
    const tx = db.transaction('sessions', 'readwrite');
    tx.objectStore('sessions').put(obj);
    await txDone(tx);
    return obj;
  }
  async deleteSession(id) {
    const db = await this.db();
    const tx = db.transaction(STORES, 'readwrite');
    const existed = await reqP(tx.objectStore('sessions').get(id));
    if (!existed) return false;
    tx.objectStore('sessions').delete(id);
    for (const name of ['emotions', 'hr', 'events']) {
      const store = tx.objectStore(name);
      const idx = store.index('session_id');
      await new Promise((resolve, reject) => {
        const cur = idx.openCursor(IDBKeyRange.only(id));
        cur.onsuccess = () => {
          const c = cur.result;
          if (c) { c.delete(); c.continue(); } else resolve();
        };
        cur.onerror = () => reject(cur.error);
      });
    }
    await txDone(tx);
    return true;
  }
  async allSessions() {
    const db = await this.db();
    const tx = db.transaction('sessions', 'readonly');
    return (await reqP(tx.objectStore('sessions').getAll())) || [];
  }
  async _allBySession(name, sid) {
    const db = await this.db();
    const tx = db.transaction(name, 'readonly');
    const rows = (await reqP(tx.objectStore(name).index('session_id').getAll(sid))) || [];
    return rows;
  }
  async getEmotions(sid) {
    const rows = await this._allBySession('emotions', sid);
    rows.sort((a, b) => a.t - b.t || (a.id || 0) - (b.id || 0));
    return rows;
  }
  async getHr(sid) {
    const rows = await this._allBySession('hr', sid);
    rows.sort((a, b) => a.t - b.t || (a.id || 0) - (b.id || 0));
    return rows;
  }
  async getEvents(sid) {
    const rows = await this._allBySession('events', sid);
    rows.sort((a, b) => a.t - b.t || (a.id || 0) - (b.id || 0));
    return rows;
  }
  async _add(name, row) {
    const db = await this.db();
    const tx = db.transaction(name, 'readwrite');
    const r = tx.objectStore(name).add(row);
    await txDone(tx);
    return r.result;
  }
  addEmotion(row) { return this._add('emotions', row); }
  addHr(row) { return this._add('hr', row); }
  addEvent(row) { return this._add('events', row); }
  async deleteEvent(sid, eid) {
    const db = await this.db();
    const tx = db.transaction('events', 'readwrite');
    const store = tx.objectStore('events');
    const row = await reqP(store.get(Number(eid)));
    if (!row || row.session_id !== sid) return false;
    store.delete(Number(eid));
    await txDone(tx);
    return true;
  }
}

/** 测试 / 非浏览器环境使用的内存存储（接口与 IDBStore 一致）。 */
export class MemoryStore {
  constructor() {
    this.sessions = new Map();
    this.rows = { emotions: [], hr: [], events: [] };
    this.seq = 1;
  }
  async getSession(id) { const s = this.sessions.get(id); return s ? { ...s } : null; }
  async putSession(obj) { this.sessions.set(obj.id, { ...obj }); return { ...obj }; }
  async deleteSession(id) {
    if (!this.sessions.has(id)) return false;
    this.sessions.delete(id);
    for (const k of Object.keys(this.rows)) this.rows[k] = this.rows[k].filter((r) => r.session_id !== id);
    return true;
  }
  async allSessions() { return [...this.sessions.values()].map((s) => ({ ...s })); }
  async getEmotions(sid) { return this.rows.emotions.filter((r) => r.session_id === sid).map((r) => ({ ...r })).sort((a, b) => a.t - b.t || a.id - b.id); }
  async getHr(sid) { return this.rows.hr.filter((r) => r.session_id === sid).map((r) => ({ ...r })).sort((a, b) => a.t - b.t || a.id - b.id); }
  async getEvents(sid) { return this.rows.events.filter((r) => r.session_id === sid).map((r) => ({ ...r })).sort((a, b) => a.t - b.t || a.id - b.id); }
  async addEmotion(row) { const id = this.seq++; this.rows.emotions.push({ ...row, id }); return id; }
  async addHr(row) { const id = this.seq++; this.rows.hr.push({ ...row, id }); return id; }
  async addEvent(row) { const id = this.seq++; this.rows.events.push({ ...row, id }); return id; }
  async deleteEvent(sid, eid) {
    const i = this.rows.events.findIndex((r) => r.session_id === sid && r.id === Number(eid));
    if (i < 0) return false;
    this.rows.events.splice(i, 1);
    return true;
  }
}

function pad2(n) { return String(n).padStart(2, '0'); }
function defaultName(mode, nowMs = Date.now()) {
  const d = new Date(nowMs);
  const ts = `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return mode === 'live' ? `实时监测 ${ts}` : `视频分析 ${ts}`;
}
function genId() {
  const b = new Uint8Array(6);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < b.length; i++) b[i] = Math.floor(Math.random() * 256);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}
function round1(v) { return Math.round(v * 10) / 10; }

export class LocalBackend {
  constructor({ store, now = () => Date.now() / 1000, version = '' } = {}) {
    this.store = store || new IDBStore();
    this.now = now;
    this.version = version;
    this.sock = null;
  }

  async _active() {
    const rows = (await this.store.allSessions()).filter((s) => s.ended_at == null && s.mode === 'live');
    rows.sort((a, b) => b.started_at - a.started_at);
    return rows[0] || null;
  }
  async _finishActive(exceptId = null) {
    const rows = (await this.store.allSessions()).filter((s) => s.ended_at == null && s.mode === 'live' && s.id !== exceptId);
    const now = this.now();
    for (const s of rows) { s.ended_at = now; await this.store.putSession(s); }
  }

  async _summary(session) {
    const emos = await this.store.getEmotions(session.id);
    const hrs = await this.store.getHr(session.id);
    const faceRows = emos.filter((e) => e.face === 1 || e.face === true);
    let avgInt = null, maxInt = null;
    if (faceRows.length) {
      avgInt = faceRows.reduce((a, e) => a + Number(e.intensity || 0), 0) / faceRows.length;
      maxInt = Math.max(...faceRows.map((e) => Number(e.intensity || 0)));
    }
    let avgBpm = null, minBpm = null, maxBpm = null;
    if (hrs.length) {
      avgBpm = hrs.reduce((a, h) => a + Number(h.bpm || 0), 0) / hrs.length;
      minBpm = Math.min(...hrs.map((h) => Number(h.bpm || 0)));
      maxBpm = Math.max(...hrs.map((h) => Number(h.bpm || 0)));
    }
    let topLabel = null;
    if (faceRows.length) {
      const cnt = new Map();
      for (const e of faceRows) if (e.label) cnt.set(e.label, (cnt.get(e.label) || 0) + 1);
      let best = 0;
      for (const [k, v] of cnt) if (v > best) { best = v; topLabel = k; }
    }
    return {
      ...session,
      emotion_count: faceRows.length,
      avg_intensity: avgInt,
      max_intensity: maxInt,
      hr_count: hrs.length,
      avg_bpm: avgBpm,
      min_bpm: minBpm,
      max_bpm: maxBpm,
      top_label: topLabel,
    };
  }

  async _getSession(sid) {
    const s = await this.store.getSession(sid);
    if (!s) throw httpError(404, '会话不存在');
    return s;
  }

  async _analysis(session, { segmentOverride = undefined, summaryStyle = 'detailed', focus = null } = {}) {
    const [emos, hrs, events] = await Promise.all([
      this.store.getEmotions(session.id),
      this.store.getHr(session.id),
      this.store.getEvents(session.id),
    ]);
    const notes = events.filter((e) => e.kind === 'note').map((e) => ({ id: e.id, t: e.t, text: e.text }));
    let hint = null;
    if (session.mode === 'live') {
      const end = session.ended_at || this.now();
      hint = Math.max(0, end - session.started_at);
    }
    const seg = segmentOverride === undefined ? (session.segment_sec ?? null) : segmentOverride;
    const style = ['detailed', 'simple'].includes(summaryStyle) ? summaryStyle : 'detailed';
    return analyze(emos, hrs, notes, {
      duration: hint, segment_sec: seg, summary_style: style, focus,
    });
  }

  async _export(session, format, { segmentOverride = undefined, summaryStyle = 'detailed', focus = null } = {}) {
    const res = await this._analysis(session, { segmentOverride, summaryStyle, focus });
    res.session = session;
    res.notes = await this.store.getEvents(session.id);
    const safeName = (String(session.name || '').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 40).replace(/^_+|_+$/g, '')) || session.id;
    if (format === 'json') {
      return { content: JSON.stringify(res, null, 2), mime: 'application/json', filename: `emopulse_${safeName}.json` };
    }
    const esc = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [];
    lines.push(['t_sec', 'time', 'label', ...KEYS.map((k) => `p_${k}`), 'intensity', 'bpm'].map(esc).join(','));
    for (const pt of res.timeline) {
      const probs = pt.probs || {};
      const label = pt.probs ? KEYS.reduce((a, k) => (probs[k] > (probs[a] || 0) ? k : a), KEYS[0]) : '';
      const row = [pt.t, fmtTime(pt.t), label, ...KEYS.map((k) => (pt.probs ? Number((probs[k] || 0).toFixed(4)) : '')), pt.intensity ?? '', pt.bpm ?? ''];
      lines.push(row.map(esc).join(','));
    }
    return { content: `\ufeff${lines.join('\r\n')}\r\n`, mime: 'text/csv', filename: `emopulse_${safeName}.csv` };
  }

  async request(method, rawPath, body) {
    const u = new URL(rawPath, 'https://local.invalid');
    const path = u.pathname.replace(/\/+$/, '') || '/';
    const q = u.searchParams;
    const m = method.toUpperCase();

    if (path === '/api/health') return { ok: true, time: this.now(), version: this.version };
    if (path === '/api/meta') return { emotions: EMOTION_META, disclaimer: (await import('./local-analysis.js')).DISCLAIMER };
    if (path === '/api/changelog') {
      let markdown = '';
      try {
        const r = await fetch('/CHANGELOG.md', { cache: 'no-store' });
        if (r.ok) markdown = await r.text();
      } catch { /* ignore */ }
      return { version: this.version, markdown };
    }

    if (path === '/api/sessions' && m === 'GET') {
      const rows = await this.store.allSessions();
      rows.sort((a, b) => b.started_at - a.started_at);
      const sessions = [];
      for (const s of rows.slice(0, 100)) sessions.push(await this._summary(s));
      return { sessions, active: await this._active() };
    }
    if (path === '/api/sessions' && m === 'POST') {
      const b = body || {};
      const mode = b.mode === 'video' ? 'video' : 'live';
      const name = String(b.name || '').trim() || defaultName(mode, this.now() * 1000);
      let seg = null;
      try { seg = parseSegment(b.segment_sec); } catch (e) { throw httpError(400, e.message); }
      if (mode === 'live') await this._finishActive();
      const sess = {
        id: genId(), name, mode, source: b.source || 'webcam',
        started_at: this.now(), ended_at: null, notes: '', segment_sec: seg,
      };
      await this.store.putSession(sess);
      return { ...sess };
    }

    const sm = /^\/api\/sessions\/([^/]+)$/.exec(path);
    if (sm) {
      const sid = decodeURIComponent(sm[1]);
      if (m === 'GET') {
        const session = await this._getSession(sid);
        return { session, active: await this._active() };
      }
      if (m === 'PATCH') {
        const s = await this._getSession(sid);
        const b = body || {};
        if (typeof b.name === 'string' && b.name.trim()) s.name = b.name.trim();
        if (typeof b.notes === 'string') s.notes = b.notes;
        if ('segment_sec' in b) { try { s.segment_sec = parseSegment(b.segment_sec); } catch (e) { throw httpError(400, e.message); } }
        await this.store.putSession(s);
        return s;
      }
      if (m === 'DELETE') {
        const ok = await this.store.deleteSession(sid);
        if (!ok) throw httpError(404, '会话不存在');
        return { deleted: true };
      }
    }

    const fin = /^\/api\/sessions\/([^/]+)\/finish$/.exec(path);
    if (fin && m === 'POST') {
      const s = await this._getSession(decodeURIComponent(fin[1]));
      if (s.ended_at == null) { s.ended_at = this.now(); await this.store.putSession(s); }
      return s;
    }

    const emoR = /^\/api\/sessions\/([^/]+)\/emotion$/.exec(path);
    if (emoR && m === 'POST') {
      const sid = decodeURIComponent(emoR[1]);
      await this._getSession(sid);
      const samples = body && body.samples;
      if (!Array.isArray(samples)) throw httpError(400, 'samples 需为数组');
      const now = this.now();
      let n = 0;
      for (const s of samples) {
        await this.store.addEmotion({
          session_id: sid, t: Number(s.t ?? 0), ts: Number(s.ts || now),
          label: s.label ?? null, intensity: Number(s.intensity || 0),
          probs: s.probs ?? null, face: (s.face ?? 1) ? 1 : 0,
        });
        n++;
      }
      return { stored: n };
    }

    const anR = /^\/api\/sessions\/([^/]+)\/analysis$/.exec(path);
    if (anR && m === 'GET') {
      const sid = decodeURIComponent(anR[1]);
      const session = await this._getSession(sid);
      let override;
      if (q.has('segment_sec')) {
        try { override = parseSegment(q.get('segment_sec')); } catch (e) { throw httpError(400, e.message); }
      }
      const res = await this._analysis(session, {
        segmentOverride: override, summaryStyle: q.get('summary_style') || 'detailed', focus: parseFocus(q.get('focus')),
      });
      res.session = session;
      res.events_saved = await this.store.getEvents(sid);
      return res;
    }

    const noteR = /^\/api\/sessions\/([^/]+)\/notes$/.exec(path);
    if (noteR && m === 'POST') {
      const sid = decodeURIComponent(noteR[1]);
      const s = await this._getSession(sid);
      const text = String((body && body.text) || '').trim();
      if (!text) throw httpError(400, '备注内容不能为空');
      const t = body && body.t != null ? Number(body.t) : Math.max(0, this.now() - s.started_at);
      const id = await this.store.addEvent({ session_id: sid, t, kind: 'note', text });
      return { id, session_id: sid, t, kind: 'note', text };
    }

    const evR = /^\/api\/sessions\/([^/]+)\/events\/(\d+)$/.exec(path);
    if (evR && m === 'DELETE') {
      const ok = await this.store.deleteEvent(decodeURIComponent(evR[1]), Number(evR[2]));
      if (!ok) throw httpError(404, '事件不存在');
      return { deleted: true };
    }

    const exR = /^\/api\/sessions\/([^/]+)\/export$/.exec(path);
    if (exR && m === 'GET') {
      const sid = decodeURIComponent(exR[1]);
      const session = await this._getSession(sid);
      let override;
      if (q.has('segment_sec')) { try { override = parseSegment(q.get('segment_sec')); } catch (e) { throw httpError(400, e.message); } }
      return this._export(session, q.get('format') === 'json' ? 'json' : 'csv', {
        segmentOverride: override, summaryStyle: q.get('summary_style') || 'detailed', focus: parseFocus(q.get('focus')),
      });
    }

    if (path === '/api/hr' && m === 'POST') {
      const b = body || {};
      const bpm = Number(b.bpm);
      if (!Number.isFinite(bpm)) throw httpError(400, '缺少有效的 bpm');
      if (bpm < 20 || bpm > 260) throw httpError(400, 'bpm 超出合理范围');
      const sid = b.session_id ? String(b.session_id) : null;
      const sess = sid ? await this.store.getSession(sid) : await this._active();
      const now = this.now();
      let t = null;
      if (sess) {
        if (sess.ended_at == null) {
          t = now - sess.started_at;
          await this.store.addHr({ session_id: sess.id, t, ts: now, bpm, rr: Array.isArray(b.rr) ? b.rr : null, source: String(b.source || 'http') });
        }
      }
      return { stored: !!(sess && t != null), t: t != null ? Math.round(t * 100) / 100 : null, session_id: sess ? sess.id : null };
    }
    throw httpError(404, `接口不存在：${m} ${path}`);
  }

  // ---------------- 实时通道（替代 WebSocket）
  setSocket(fn) { this.sock = fn; }
  _emit(msg) { if (this.sock) { try { this.sock(msg); } catch { /* ignore */ } } }

  async socketSend(msg) {
    if (!msg || !msg.type) return;
    if (msg.type === 'ping') { this._emit({ type: 'pong', ts: this.now() }); return; }
    if (msg.type === 'emotion_batch') {
      const sid = msg.session_id;
      const samples = msg.samples;
      if (!sid || !Array.isArray(samples) || !(await this.store.getSession(sid))) return;
      const now = this.now();
      for (const s of samples) {
        await this.store.addEmotion({
          session_id: sid, t: Number(s.t ?? 0), ts: Number(s.ts || now),
          label: s.label ?? null, intensity: Number(s.intensity || 0),
          probs: s.probs ?? null, face: (s.face ?? 1) ? 1 : 0,
        });
      }
      return;
    }
    if (msg.type === 'hr') {
      const bpm = Number(msg.bpm);
      if (!Number.isFinite(bpm) || bpm < 20 || bpm > 260) return;
      const rr = Array.isArray(msg.rr) ? msg.rr : null;
      const source = String(msg.source || 'webbt');
      const sess = await this._active();
      const now = this.now();
      let t = null;
      if (sess) {
        t = now - sess.started_at;
        await this.store.addHr({ session_id: sess.id, t, ts: now, bpm, rr, source });
      }
      this._emit({
        type: 'hr', bpm: round1(bpm), rr,
        t: t != null ? Math.round(t * 100) / 100 : null,
        session_id: sess ? sess.id : null, source, ts: now,
      });
      return;
    }
    if (msg.type === 'note') {
      const text = String(msg.text || '').trim();
      const sess = await this._active();
      if (text && sess) {
        const t = this.now() - sess.started_at;
        const id = await this.store.addEvent({ session_id: sess.id, t, kind: 'note', text });
        this._emit({ type: 'event', session_id: sess.id, event: { id, session_id: sess.id, t, kind: 'note', text } });
      }
    }
  }
}

function fmtTime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  return `${pad2(Math.floor(s / 60))}:${pad2(s % 60)}`;
}

let backendP = null;
export function getNativeBackend() {
  if (!backendP) {
    const version = (typeof window !== 'undefined' && window.__EMOPULSE_VERSION__) || '0.0.0';
    backendP = Promise.resolve(new LocalBackend({ version }));
  }
  return backendP;
}

export async function nativeRequest(path, { method = 'GET', body } = {}) {
  const b = await getNativeBackend();
  return b.request(method, path, body);
}

export async function nativeExport(path) {
  const b = await getNativeBackend();
  return b.request('GET', path);
}

export function createNativeSocket(onMessage, onStatus) {
  getNativeBackend().then((be) => {
    be.setSocket(onMessage);
    if (onStatus) onStatus(true);
  }).catch(() => { if (onStatus) onStatus(false); });
  return {
    connect() { /* 本地通道无需连接 */ },
    send(msg) { getNativeBackend().then((be) => be.socketSend(msg)).catch(() => {}); },
    close() { /* no-op */ },
  };
}

export { KEYS, EMOTIONS };
