// 自绘 Canvas 图表：情绪堆叠面积图 + 心率折线 / 心率迷你曲线。无第三方依赖。
import { EMO_KEYS, EMO_COLOR } from './scoring.js';

export const PAD = { l: 40, r: 44, t: 14, b: 22 };

export function fmtTime(sec) {
  if (sec == null || Number.isNaN(sec)) return '--:--';
  const s = Math.max(0, Math.round(sec));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function setup(canvas) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 640;
  const h = canvas.clientHeight || 180;
  const bw = Math.round(w * dpr);
  const bh = Math.round(h * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  return { ctx, w, h };
}

function cssVar(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/**
 * points: [{t, probs:{k:0..1}|null, bpm:number|null}]
 */
export function drawTimeline(canvas, opts) {
  const { ctx, w, h } = setup(canvas);
  const { points = [], t0 = 0, t1 = 1, emptyText = '暂无数据', keys = EMO_KEYS } = opts;
  const shown = (Array.isArray(keys) && keys.length ? keys : EMO_KEYS).filter(k => EMO_KEYS.includes(k));
  const span = Math.max(1e-6, t1 - t0);
  const x0 = PAD.l, y0 = PAD.t;
  const pw = Math.max(10, w - PAD.l - PAD.r);
  const ph = Math.max(10, h - PAD.t - PAD.b);
  const X = (t) => x0 + Math.min(1, Math.max(0, (t - t0) / span)) * pw;
  const gridColor = cssVar('--grid', 'rgba(130,170,180,0.14)');
  const textColor = cssVar('--muted', '#7d9aa3');
  const fg = cssVar('--text', '#e8f4f5');

  const visible = points.filter(p => p.t >= t0 - 2 && p.t <= t1 + 2);
  // 左轴按所选情绪累计占比的峰值自适应（仍表示相对全部 8 类的真实占比，不是重新归一化）
  let peakSum = 0;
  for (const p of visible) {
    if (!p.probs) continue;
    let s = 0;
    for (const k of shown) s += Math.max(0, p.probs[k] || 0);
    if (s > peakSum) peakSum = s;
  }
  const yMax = Math.max(0.25, Math.min(1, Math.ceil(peakSum * 4) / 4));
  const Y = (frac) => y0 + ph * (1 - Math.min(yMax, Math.max(0, frac)) / yMax);

  // 网格与左轴百分比
  ctx.font = '11px system-ui, sans-serif';
  ctx.textBaseline = 'middle';
  for (const r of [0, 0.25, 0.5, 0.75, 1]) {
    const pct = Math.round(r * yMax * 100);
    const y = Math.round(Y(r * yMax)) + 0.5;
    ctx.strokeStyle = gridColor;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(x0 + pw, y);
    ctx.stroke();
    ctx.fillStyle = textColor;
    ctx.textAlign = 'right';
    ctx.fillText(`${pct}%`, x0 - 6, y);
  }

  // 堆叠面积（按情绪顺序）
  const segs = [];
  let cur = [];
  for (const p of visible) {
    if (p.probs) cur.push(p);
    else if (cur.length) { segs.push(cur); cur = []; }
  }
  if (cur.length) segs.push(cur);

  let drew = false;
  for (const seg of segs) {
    if (seg.length < 2) continue;
    drew = true;
    const n = seg.length;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0 - 1, pw, ph + 2);
    ctx.clip();
    const cum = new Array(n).fill(0);
    for (const k of shown) {
      const top = new Array(n);
      for (let i = 0; i < n; i++) top[i] = cum[i] + Math.max(0, seg[i].probs[k] || 0);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const x = X(seg[i].t);
        const y = Y(top[i]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      for (let i = n - 1; i >= 0; i--) {
        ctx.lineTo(X(seg[i].t), Y(cum[i]));
      }
      ctx.closePath();
      ctx.fillStyle = EMO_COLOR[k];
      ctx.globalAlpha = 0.82;
      ctx.fill();
      ctx.globalAlpha = 1;
      for (let i = 0; i < n; i++) cum[i] = top[i];
    }
    ctx.restore();
  }

  // 心率折线（右轴）
  const hrPts = visible.filter(p => p.bpm != null);
  if (hrPts.length >= 2) {
    let lo = Math.min(...hrPts.map(p => p.bpm));
    let hi = Math.max(...hrPts.map(p => p.bpm));
    if (hi - lo < 16) { const mid = (hi + lo) / 2; lo = mid - 8; hi = mid + 8; }
    lo = Math.max(35, Math.floor((lo - 4) / 5) * 5);
    hi = Math.ceil((hi + 4) / 5) * 5;
    const Y = (bpm) => y0 + ph * (1 - (bpm - lo) / (hi - lo));
    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, pw, ph);
    ctx.clip();
    ctx.beginPath();
    let started = false;
    let prevT = null;
    for (const p of hrPts) {
      if (prevT != null && p.t - prevT > span * 0.08) started = false;
      const x = X(p.t), y = Y(p.bpm);
      if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
      prevT = p.t;
    }
    ctx.strokeStyle = cssVar('--chart-halo', 'rgba(255,255,255,0.12)');
    ctx.lineWidth = 4;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.strokeStyle = fg;
    ctx.lineWidth = 1.6;
    ctx.stroke();
    ctx.restore();

    // 右轴刻度
    ctx.fillStyle = textColor;
    ctx.textAlign = 'left';
    ctx.font = '11px system-ui, sans-serif';
    ctx.fillText(`${hi}`, x0 + pw + 6, y0 + 4);
    ctx.fillText(`${Math.round((hi + lo) / 2)}`, x0 + pw + 6, y0 + ph / 2);
    ctx.fillText(`${lo}`, x0 + pw + 6, y0 + ph - 4);
    ctx.fillStyle = cssVar('--accent', '#2fd6c8');
    ctx.fillText('bpm', x0 + pw + 6, y0 - 4);
  }

  // 事件标记
  for (const m of (opts.markers || [])) {
    if (m.t < t0 || m.t > t1) continue;
    const x = Math.round(X(m.t)) + 0.5;
    ctx.strokeStyle = m.color || cssVar('--line-2', 'rgba(255,255,255,0.35)');
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 3]);
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y0 + ph);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = m.color || fg;
    ctx.beginPath();
    ctx.arc(x, y0 + 3, 2.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // X 轴时间刻度
  ctx.fillStyle = textColor;
  ctx.font = '11px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  for (let i = 0; i <= 4; i++) {
    const t = t0 + span * (i / 4);
    const x = X(t);
    ctx.fillText(fmtTime(t), x, h - 6);
  }

  if (!drew) {
    ctx.fillStyle = textColor;
    ctx.font = '13px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(emptyText, x0 + pw / 2, y0 + ph / 2);
  }
}

/** 把鼠标的 clientX 换算成图表时间 */
export function xToTime(canvas, clientX, t0, t1) {
  const rect = canvas.getBoundingClientRect();
  const pw = Math.max(10, rect.width - PAD.l - PAD.r);
  const f = Math.min(1, Math.max(0, (clientX - rect.left - PAD.l) / pw));
  return t0 + (t1 - t0) * f;
}

export function nearestPoint(points, t) {
  if (!points || !points.length) return null;
  let lo = 0, hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid; else hi = mid;
  }
  return Math.abs(points[lo].t - t) <= Math.abs(points[hi].t - t) ? points[lo] : points[hi];
}

export function drawSparkline(canvas, values, color = '#ff7a8a') {
  const { ctx, w, h } = setup(canvas);
  if (!values || values.length < 2) {
    ctx.strokeStyle = cssVar('--track', 'rgba(255,255,255,0.12)');
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    return;
  }
  const vmin = Math.min(...values), vmax = Math.max(...values);
  const span = Math.max(8, vmax - vmin);
  const pad = 3;
  ctx.beginPath();
  values.forEach((v, i) => {
    const x = pad + (i / (values.length - 1)) * (w - pad * 2);
    const y = h - pad - ((v - vmin + (span - (vmax - vmin)) / 2) / span) * (h - pad * 2);
    if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.6;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineTo(w - pad, h - 1);
  ctx.lineTo(pad, h - 1);
  ctx.closePath();
  ctx.globalAlpha = 0.12;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 1;
}
