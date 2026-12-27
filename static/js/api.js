// REST 与 WebSocket 客户端。
// 网页版走 fetch + WebSocket；安卓独立安装包通过 local-backend.js 在设备本地完成同样的调用与实时推送。
import { isNativePlatform, nativeRequest, createNativeSocket } from './local-backend.js';

export async function api(path, { method = 'GET', body } = {}) {
  if (isNativePlatform()) return nativeRequest(path, { method, body });
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  const text = await res.text();
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const detail = (data && data.detail) || `请求失败 (${res.status})`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return data;
}

/** 导出会话：网页版新开下载链接；安卓版写入设备本地并把内容分享 / 保存。 */
export async function exportSession(path) {
  if (!isNativePlatform()) {
    window.open(path, '_blank');
    return null;
  }
  const file = await nativeRequest(path, { method: 'GET' });
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.EmoPulseNative;
  if (plugin && plugin.saveTextFile) {
    return plugin.saveTextFile({ filename: file.filename, content: file.content, mime: file.mime });
  }
  // 退路：浏览器 Blob 下载
  const blob = new Blob([file.content], { type: `${file.mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = file.filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return { filename: file.filename };
}

export class Socket {
  constructor(onMessage, onStatus) {
    this.onMessage = onMessage;
    this.onStatus = onStatus || (() => {});
    this.ws = null;
    this.native = null;
    this.connected = false;
    this.queue = [];
    this.retry = 0;
    this.closedByUser = false;
    if (isNativePlatform()) {
      this.native = createNativeSocket(onMessage, onStatus);
      this.connected = true;
    }
  }

  connect() {
    this.closedByUser = false;
    if (this.native) { this.native.connect(); return; }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.retry = 0;
      this.onStatus(true);
      const pending = this.queue.splice(0);
      for (const msg of pending) this._raw(msg);
    };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === 'pong') return;
      this.onMessage(msg);
    };
    ws.onclose = () => {
      this.connected = false;
      this.onStatus(false);
      if (!this.closedByUser) {
        const delay = Math.min(8000, 600 * 2 ** this.retry++);
        setTimeout(() => this.connect(), delay);
      }
    };
    ws.onerror = () => {};
  }

  _raw(obj) {
    if (this.native) { this.native.send(obj); return; }
    if (this.ws && this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
    else this.queue.push(obj);
  }

  send(obj) {
    this._raw(obj);
  }
}
