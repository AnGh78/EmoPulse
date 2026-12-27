// 本地分析：server/analysis.py 的纯 JS 版，供安卓独立安装包离线使用。
// 网页版仍走 Python 后端；这里的输出结构与 analysis.py 保持一致（含生活化 / 详细两种总结）。
// 纯函数、不依赖 DOM，可在 Node 中做对照测试。

export const EMOTIONS = [
  ['focus', '专注'],
  ['calm', '平静'],
  ['curious', '好奇'],
  ['confused', '疑惑'],
  ['surprised', '惊讶'],
  ['amused', '笑意'],
  ['relaxed', '放松'],
  ['tired', '疲惫'],
];
export const KEYS = EMOTIONS.map((x) => x[0]);
export const ZH = Object.fromEntries(EMOTIONS);

export const DISCLAIMER = '以上结果由面部表情与心率信号估算得出，仅用于自我观察与娱乐，不构成心理或医学诊断，也不能用于判断他人真实想法。';
export const SUMMARY_STYLES = ['detailed', 'simple'];

function round(v, n = 0) {
  if (v == null || !Number.isFinite(v)) return v;
  const p = 10 ** n;
  return Math.round((v + Number.EPSILON) * p) / p;
}
function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

export function fmtT(sec) {
  if (sec == null || !Number.isFinite(Number(sec))) return '--:--';
  const s = Math.max(0, Math.round(Number(sec)));
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

function fmtG(n) {
  if (Number.isInteger(n)) return String(n);
  return String(n);
}

export function fmtWindow(sec) {
  const s = Number(sec);
  if (s >= 60 && Math.abs(s % 60) < 1e-6) return `${Math.floor(s / 60)} 分钟`;
  return `${fmtG(s)} 秒`;
}

function approxShare(v) {
  const p = clamp(Number(v) || 0, 0, 100);
  if (p >= 85) return '几乎全程';
  if (p >= 60) return '大部分时间';
  if (p >= 40) return '约一半时间';
  if (p >= 25) return '约三成时间';
  if (p >= 12) return '有时';
  return '偶尔';
}

function buildSimpleSummary({
  duration, faceSamples, distribution, dominant, intMean, intMax, peakT, hrStats, coupling, focus,
}) {
  const parts = [];
  const focusKeys = (focus || []).filter((k) => k in ZH);
  if (faceSamples.length) {
    const distItems = Object.entries(distribution).sort((a, b) => b[1] - a[1]);
    const named = distItems.filter(([, v]) => v >= 8).slice(0, 3);
    if (focusKeys.length) {
      const focusTxt = focusKeys.slice(0, 3)
        .map((k) => `「${ZH[k]}」${approxShare(distribution[k] || 0)}`).join('、');
      parts.push(`这 ${fmtT(duration)} 里，你关注的 ${focusTxt}。`);
    }
    if (named.length) {
      const desc = named.map(([k, v]) => `${approxShare(v)}是${ZH[k]}`).join('、');
      parts.push(focusKeys.length ? `整体看下来，${desc}。` : `这 ${fmtT(duration)} 里，${desc}。`);
    } else if (dominant) {
      parts.push(`这 ${fmtT(duration)} 里，大多数时候看起来是${ZH[dominant] || dominant}。`);
    }
    if (intMean != null && intMax != null) {
      if (intMax - intMean >= 15) {
        const when = peakT != null ? `，最明显的一次大约在 ${fmtT(peakT)}` : '';
        parts.push(`表情起伏比较明显${when}。`);
      } else {
        parts.push('整体表情比较平稳。');
      }
    }
  } else if (hrStats) {
    parts.push(`这次没采到面部表情，只记到了心率，大约在 ${round(hrStats.min, 0)} 到 ${round(hrStats.max, 0)} 次/分之间。`);
  }

  if (hrStats) {
    const corr = (coupling || {}).corr;
    if (faceSamples.length && corr != null && Math.abs(corr) >= 0.35) {
      if (corr > 0) parts.push('表情起伏大的时候，心跳也跟着快了一些。');
      else parts.push('这次表情起伏与心跳变化方向不太一致，可能只是各自波动。');
    } else if (faceSamples.length) {
      parts.push(`心率大约 ${round(hrStats.mean, 0)} 次/分，和表情变化看不出明显联动。`);
    }
  } else if (faceSamples.length) {
    parts.push('这次没连心率设备，所以只看了表情变化。');
  }

  if (!parts.length) parts.push('这次没有采到有效的表情或心率数据，可以重新来一次。');
  return parts.join('');
}

function pearson(xs, ys) {
  const n = xs.length;
  if (n < 3) return null;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let sxx = 0, syy = 0, sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my;
    sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
  }
  if (sxx <= 1e-9 || syy <= 1e-9) return null;
  return sxy / Math.sqrt(sxx * syy);
}

function normProbs(probs, label) {
  if (probs && typeof probs === 'object' && !Array.isArray(probs) && Object.keys(probs).length) {
    const vals = {};
    let s = 0;
    for (const k of KEYS) {
      const v = Math.max(0, Number(probs[k] || 0));
      vals[k] = v; s += v;
    }
    if (s > 1e-9) {
      for (const k of KEYS) vals[k] /= s;
      return vals;
    }
  }
  if (label && label in ZH) {
    const out = {};
    for (const k of KEYS) out[k] = k === label ? 1 : 0;
    return out;
  }
  const out = {};
  for (const k of KEYS) out[k] = 1 / KEYS.length;
  return out;
}

function mergeShortRuns(runs, minLen = 2) {
  if (runs.length <= 1) return runs;
  let out = [];
  for (const run of runs) {
    if (out.length && run.label === out[out.length - 1].label) out[out.length - 1].t1 = run.t1;
    else out.push({ ...run });
  }
  let changed = true;
  while (changed && out.length > 1) {
    changed = false;
    for (let i = 0; i < out.length; i++) {
      const run = out[i];
      if (run.t1 - run.t0 < minLen) {
        if (i > 0 && (i === out.length - 1 ||
          (out[i - 1].t1 - out[i - 1].t0) >= (out[i + 1].t1 - out[i + 1].t0))) {
          out[i - 1].t1 = run.t1;
        } else if (i < out.length - 1) {
          out[i + 1].t0 = run.t0;
        } else {
          break;
        }
        out.splice(i, 1);
        changed = true;
        break;
      }
    }
    const merged = [];
    for (const run of out) {
      if (merged.length && merged[merged.length - 1].label === run.label) merged[merged.length - 1].t1 = run.t1;
      else merged.push({ ...run });
    }
    out = merged;
  }
  for (const run of out) {
    run.t0 = round(run.t0, 2);
    run.t1 = round(run.t1, 2);
    run.p = round(run.p || 0, 3);
  }
  return out;
}

function pickPeaks(ts, vals, minGap, minValue, maxN) {
  const valid = [];
  vals.forEach((v, i) => { if (v != null) valid.push([i, v]); });
  if (!valid.length) return [];
  const arr = new Map(valid);
  const meanV = valid.reduce((a, [, v]) => a + v, 0) / valid.length;
  const variance = valid.reduce((a, [, v]) => a + (v - meanV) ** 2, 0) / valid.length;
  const stdV = Math.sqrt(variance);
  const threshold = Math.max(minValue, meanV + 0.8 * stdV);
  const cands = [];
  for (const [i, v] of valid) {
    if (v < threshold) continue;
    const win = [];
    for (let j = i - 2; j <= i + 2; j++) if (arr.has(j)) win.push(arr.get(j));
    if (v >= Math.max(...win) - 1e-9) cands.push([v, ts[i], i]);
  }
  cands.sort((a, b) => b[0] - a[0]);
  const picked = [];
  for (const [, t, i] of cands) {
    if (picked.every(([pt]) => Math.abs(t - pt) >= minGap)) picked.push([t, i]);
    if (picked.length >= maxN) break;
  }
  return picked.sort((a, b) => a[0] - b[0]).map(([, i]) => i);
}

export function analyze(emotionSamples, hrSamples, notes = [], opts = {}) {
  const binSec = opts.bin_sec ?? opts.binSec ?? 1.0;
  const segOpt = opts.segment_sec ?? opts.segmentSec ?? null;
  const summaryStyle = SUMMARY_STYLES.includes(opts.summary_style ?? opts.summaryStyle) ? (opts.summary_style ?? opts.summaryStyle) : 'detailed';
  const focusInput = opts.focus || null;
  const fixed = !!(segOpt && Number(segOpt) > 0);
  const winSec = fixed ? Number(segOpt) : 0;
  const winAcc = new Map();

  const face = emotionSamples.filter((s) => (s.face ?? 1) && s.probs && (typeof s.probs !== 'object' || Object.keys(s.probs).length || Array.isArray(s.probs)));
  const allT = [...emotionSamples.map((s) => Number(s.t)), ...hrSamples.map((h) => Number(h.t))].filter(Number.isFinite);
  const maxT = allT.length ? Math.max(...allT) + binSec * 0.5 : 0;
  const duration = Math.max(Number(opts.duration || 0), maxT, 0);
  const nBins = duration > 0 ? Math.max(1, Math.ceil(duration / binSec)) : 0;

  const probAcc = Array.from({ length: nBins }, () => Object.fromEntries(KEYS.map((k) => [k, 0])));
  const probCnt = Array(nBins).fill(0);
  const intAcc = Array(nBins).fill(0);
  const intCnt = Array(nBins).fill(0);
  const hrAcc = Array(nBins).fill(0);
  const hrCnt = Array(nBins).fill(0);

  for (const s of face) {
    if (!nBins) break;
    const b = clamp(Math.trunc(Number(s.t) / binSec), 0, nBins - 1);
    const p = normProbs(s.probs, s.label);
    for (const k of KEYS) probAcc[b][k] += p[k];
    probCnt[b] += 1;
    intAcc[b] += Number(s.intensity || 0);
    intCnt[b] += 1;
    if (fixed) {
      const w = Math.max(0, Math.trunc(Number(s.t) / winSec));
      let slot = winAcc.get(w);
      if (!slot) { slot = { probs: Object.fromEntries(KEYS.map((k) => [k, 0])), n: 0, int: 0 }; winAcc.set(w, slot); }
      for (const k of KEYS) slot.probs[k] += p[k];
      slot.n += 1;
      slot.int += Number(s.intensity || 0);
    }
  }

  const hrValues = [];
  const rrAll = [];
  for (const h of hrSamples) {
    const bpm = Number(h.bpm || 0);
    if (bpm <= 0) continue;
    hrValues.push(bpm);
    if (nBins) {
      const b = clamp(Math.trunc(Number(h.t) / binSec), 0, nBins - 1);
      hrAcc[b] += bpm; hrCnt[b] += 1;
    }
    for (const rr of (h.rr || [])) {
      const v = Number(rr);
      if (Number.isFinite(v) && v > 0) rrAll.push(v);
    }
  }

  const binProbs = [];
  const binInt = [];
  const binHr = [];
  for (let b = 0; b < nBins; b++) {
    if (probCnt[b]) {
      const raw = {};
      for (const k of KEYS) raw[k] = probAcc[b][k] / probCnt[b];
      const tot = KEYS.reduce((a, k) => a + raw[k], 0) || 1;
      binProbs.push(Object.fromEntries(KEYS.map((k) => [k, raw[k] / tot])));
      binInt.push(intAcc[b] / intCnt[b]);
    } else {
      binProbs.push(null);
      binInt.push(null);
    }
    binHr.push(hrCnt[b] ? hrAcc[b] / hrCnt[b] : null);
  }

  // 情绪分布
  let distribution = Object.fromEntries(KEYS.map((k) => [k, 0]));
  let dominant = null;
  if (face.length) {
    for (const s of face) {
      const p = normProbs(s.probs, s.label);
      for (const k of KEYS) distribution[k] += p[k];
    }
    const tot = KEYS.reduce((a, k) => a + distribution[k], 0) || 1;
    distribution = Object.fromEntries(KEYS.map((k) => [k, round(100 * distribution[k] / tot, 1)]));
    dominant = KEYS.reduce((a, k) => (distribution[k] > distribution[a] ? k : a), KEYS[0]);
  }

  const intSeries = face.map((s) => Number(s.intensity || 0));
  const intMean = intSeries.length ? intSeries.reduce((a, b) => a + b, 0) / intSeries.length : null;
  const intMax = intSeries.length ? Math.max(...intSeries) : null;
  const intMin = intSeries.length ? Math.min(...intSeries) : null;
  let peakT = null;
  if (intSeries.length) {
    let pi = 0;
    for (let i = 1; i < intSeries.length; i++) if (intSeries[i] > intSeries[pi]) pi = i;
    peakT = round(Number(face[pi].t), 2);
  }

  // 情绪分段
  let segments = [];
  let switches = 0;
  if (fixed) {
    const ws = [...winAcc.keys()].sort((a, b) => a - b);
    for (const w of ws) {
      const slot = winAcc.get(w);
      let avg = {};
      for (const k of KEYS) avg[k] = slot.probs[k] / slot.n;
      const tot = KEYS.reduce((a, k) => a + avg[k], 0) || 1;
      for (const k of KEYS) avg[k] /= tot;
      const lab = KEYS.reduce((a, k) => (avg[k] > avg[a] ? k : a), KEYS[0]);
      const t0 = w * winSec;
      let t1 = (w + 1) * winSec;
      if (duration > 0) t1 = Math.min(t1, duration);
      segments.push({ t0: round(t0, 2), t1: round(t1, 2), label: lab, p: round(avg[lab], 3), intensity: round(slot.int / slot.n, 1), samples: slot.n });
    }
    for (let i = 1; i < segments.length; i++) if (segments[i].label !== segments[i - 1].label) switches++;
  } else {
    const runs = [];
    for (let b = 0; b < nBins; b++) {
      if (!binProbs[b]) continue;
      const lab = KEYS.reduce((a, k) => (binProbs[b][k] > binProbs[b][a] ? k : a), KEYS[0]);
      const p = binProbs[b][lab];
      const t0 = b * binSec, t1 = (b + 1) * binSec;
      const last = runs[runs.length - 1];
      if (last && last.label === lab && Math.abs(last.t1 - t0) < 1e-6) { last.t1 = t1; last.p = p; }
      else runs.push({ t0, t1, label: lab, p });
    }
    segments = runs.length ? mergeShortRuns(runs, Math.max(2.0, 2 * binSec)) : [];
    for (const seg of segments) seg.p = round(Number(seg.p || 0), 2);
    switches = Math.max(0, segments.length - 1);
  }

  // 峰值
  const binTs = Array.from({ length: nBins }, (_, b) => b * binSec + binSec / 2);
  const peakIdx = nBins ? pickPeaks(binTs, binInt, 6.0, 42.0, 8) : [];
  const peaks = peakIdx.map((i) => {
    const bp = binProbs[i];
    const lab = bp ? KEYS.reduce((a, k) => (bp[k] > bp[a] ? k : a), KEYS[0]) : null;
    return {
      t: round(binTs[i], 1), label: lab, label_zh: lab ? ZH[lab] || '未知' : '未知',
      p: round(bp && lab ? bp[lab] : 0, 2), intensity: round(binInt[i] || 0, 1),
    };
  });

  // 心率统计
  let hrStats = null;
  if (hrValues.length) {
    let rmssd = null;
    if (rrAll.length >= 4) {
      let sum = 0;
      for (let i = 0; i < rrAll.length - 1; i++) { const d = rrAll[i + 1] - rrAll[i]; sum += d * d; }
      rmssd = round(Math.sqrt(sum / (rrAll.length - 1)), 1);
    }
    hrStats = {
      samples: hrValues.length,
      mean: round(hrValues.reduce((a, b) => a + b, 0) / hrValues.length, 1),
      min: round(Math.min(...hrValues), 1),
      max: round(Math.max(...hrValues), 1),
      rmssd,
    };
  }

  // 耦合
  let coupling = null;
  const intBins = [];
  for (let i = 0; i < nBins; i++) if (binInt[i] != null && binHr[i] != null) intBins.push([i, binInt[i], binProbs[i]]);
  if (intBins.length >= 8) {
    const xs = intBins.map(([, v]) => v);
    const ys = intBins.map(([i]) => binHr[i]);
    let best = null;
    for (let lag = 0; lag < 6; lag++) {
      if (xs.length - lag < 8) break;
      const r = pearson(xs.slice(0, xs.length - lag), ys.slice(lag));
      if (r == null) continue;
      if (best == null || Math.abs(r) > Math.abs(best.r) + 1e-9) best = { r: round(r, 3), lag_sec: lag, n: xs.length - lag };
    }
    const hi = [...intBins].sort((a, b) => b[1] - a[1]);
    const k = Math.max(1, Math.floor(intBins.length / 4));
    const avg = (rows) => rows.reduce((a, [i]) => a + binHr[i], 0) / rows.length;
    const hrHigh = avg(hi.slice(0, k));
    const hrLow = avg(hi.slice(-k));
    coupling = {
      corr: best ? best.r : null,
      lag_sec: best ? best.lag_sec : null,
      n: best ? best.n : 0,
      hr_high_intensity: round(hrHigh, 1),
      hr_low_intensity: round(hrLow, 1),
      delta: round(hrHigh - hrLow, 1),
    };
  }

  // 事件
  const events = [];
  for (const p of peaks) events.push({ t: p.t, kind: 'peak', label: p.label, text: `情绪峰值：${p.label_zh} ${Math.trunc(p.p * 100)}%（强度 ${round(p.intensity, 0)}）` });
  const hrBins = [];
  for (let i = 0; i < nBins; i++) if (binHr[i] != null) hrBins.push([i, binHr[i]]);
  if (hrBins.length >= 3) {
    const rises = [];
    for (const [i, bpm] of hrBins) {
      const prev = [];
      for (let j = Math.max(0, i - 8); j < i; j++) if (binHr[j] != null) prev.push(binHr[j]);
      if (!prev.length) continue;
      const delta = bpm - Math.min(...prev);
      if (delta < 12) continue;
      const neigh = [];
      for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < nBins && binHr[j] != null) neigh.push(binHr[j]);
      if (bpm < Math.max(...neigh) - 1e-9) continue;
      rises.push([delta, i, bpm]);
    }
    rises.sort((a, b) => b[0] - a[0]);
    const picked = [];
    for (const r of rises) {
      if (picked.every((p) => Math.abs(r[1] - p[1]) >= 15)) picked.push(r);
      if (picked.length >= 4) break;
    }
    picked.sort((a, b) => a[1] - b[1]);
    for (const [delta, i, bpm] of picked) events.push({ t: round(binTs[i], 1), kind: 'hr_rise', text: `心率骤升：${round(bpm, 0)} bpm（较前 8 秒最低 +${round(delta, 0)}）` });
  }
  if (coupling && coupling.corr != null && intBins.length >= 8) {
    const xs = intBins.map(([, v]) => v);
    const ys = intBins.map(([i]) => binHr[i]);
    const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
    const my = ys.reduce((a, b) => a + b, 0) / ys.length;
    const sx = Math.sqrt(xs.reduce((a, v) => a + (v - mx) ** 2, 0) / xs.length) || 1.0;
    const sy = Math.sqrt(ys.reduce((a, v) => a + (v - my) ** 2, 0) / ys.length) || 1.0;
    const syncC = [];
    intBins.forEach(([i, v, bp], k) => {
      const zi = (v - mx) / sx;
      const zy = (ys[k] - my) / sy;
      if (zi > 0.8 && zy > 0.8) syncC.push([zi + zy, i]);
    });
    syncC.sort((a, b) => b[0] - a[0]);
    const pickedSync = [];
    for (const [, i] of syncC) {
      if (pickedSync.every((j) => Math.abs(i - j) >= 8)) pickedSync.push(i);
      if (pickedSync.length >= 4) break;
    }
    pickedSync.sort((a, b) => a - b);
    for (const i of pickedSync) {
      const bp = binProbs[i];
      const lab = bp ? KEYS.reduce((a, k) => (bp[k] > bp[a] ? k : a), KEYS[0]) : null;
      events.push({ t: round(binTs[i], 1), kind: 'sync', text: `情绪与心率同步上升：${ZH[lab] || '情绪波动'}，心率 ${round(binHr[i], 0)} bpm` });
    }
  }
  for (const n of notes) events.push({ t: round(Number(n.t ?? 0), 1), kind: 'note', id: n.id, text: `备注：${n.text || ''}` });
  events.sort((a, b) => a.t - b.t);

  // 时间轴
  const timeline = [];
  if (nBins) {
    const step = Math.max(1, Math.ceil(nBins / 480));
    for (let start = 0; start < nBins; start += step) {
      const end = Math.min(nBins, start + step);
      const pVals = [], iVals = [], hVals = [];
      for (let i = start; i < end; i++) {
        if (binProbs[i]) pVals.push(binProbs[i]);
        if (binInt[i] != null) iVals.push(binInt[i]);
        if (binHr[i] != null) hVals.push(binHr[i]);
      }
      const point = { t: round(start * binSec + step * binSec / 2, 2) };
      if (pVals.length) {
        const avg = {};
        for (const k of KEYS) avg[k] = pVals.reduce((a, p) => a + p[k], 0) / pVals.length;
        const tot = KEYS.reduce((a, k) => a + avg[k], 0) || 1;
        point.probs = Object.fromEntries(KEYS.map((k) => [k, round(avg[k] / tot, 4)]));
        point.intensity = round(iVals.reduce((a, b) => a + b, 0) / iVals.length, 1);
      } else {
        point.probs = null; point.intensity = null;
      }
      point.bpm = hVals.length ? round(hVals.reduce((a, b) => a + b, 0) / hVals.length, 1) : null;
      timeline.push(point);
    }
  }

  // 中文总结
  const parts = [];
  if (face.length) {
    const distItems = Object.entries(distribution).sort((a, b) => b[1] - a[1]);
    const topTxt = distItems.slice(0, 3).filter(([, v]) => v > 0).map(([k, v]) => `${ZH[k]} ${round(v, 0)}%`).join('、');
    if (intMean != null) {
      parts.push(`本次共记录 ${fmtT(duration)}、${face.length} 个面部采样点，主导情绪为“${ZH[dominant]}”，分布为 ${topTxt}；情绪强度均值 ${round(intMean, 0)}%、峰值 ${round(intMax, 0)}%（出现在 ${fmtT(peakT)}）。`);
    } else {
      parts.push(`本次共记录 ${fmtT(duration)}，主导情绪为“${ZH[dominant]}”。`);
    }
    if (fixed && segments.length) {
      const best = segments.reduce((a, sg) => (sg.p > a.p ? sg : a), segments[0]);
      let extra;
      if (segments.length > 1) extra = `，相邻窗口主导情绪变化 ${switches} 次；占比最高的一段为 ${fmtT(best.t0)}–${fmtT(best.t1)}（${ZH[best.label]}，均值 ${round(best.p * 100, 0)}%）`;
      else extra = `，该时段主导情绪为 ${ZH[best.label]}（均值 ${round(best.p * 100, 0)}%）`;
      parts.push(`按每 ${fmtWindow(winSec)}固定窗口分段，共 ${segments.length} 段${extra}。`);
    } else if (switches && segments.length) {
      const longest = segments.reduce((a, sg) => ((sg.t1 - sg.t0) > (a.t1 - a.t0) ? sg : a), segments[0]);
      parts.push(`全程主导情绪切换 ${switches} 次，最长一段为“${ZH[longest.label]}”（${fmtT(longest.t1 - longest.t0)}）。`);
    } else if (segments.length) {
      parts.push(`全程主导情绪为“${ZH[segments[0].label]}”，没有发生切换。`);
    }
    if (peaks.length) {
      const strongest = peaks.reduce((a, p) => (p.intensity > a.intensity ? p : a), peaks[0]);
      const peakWhen = peaks.length === 1 ? peaks[0].t : strongest.t;
      parts.push(`共检测到 ${peaks.length} 次显著情绪峰值，最强一次出现在 ${fmtT(peakWhen)}（${strongest.label_zh}，强度 ${round(strongest.intensity, 0)}）。`);
    }
  } else if (hrValues.length) {
    parts.push(`本次未采集到面部情绪数据，仅记录心率 ${hrValues.length} 个点。`);
  }
  if (hrStats) {
    const rm = hrStats.rmssd ? `，RMSSD≈${round(hrStats.rmssd, 0)} ms` : '';
    parts.push(`心率均值 ${round(hrStats.mean, 0)} bpm（${round(hrStats.min, 0)}–${round(hrStats.max, 0)} bpm${rm}）。`);
  } else if (face.length) {
    parts.push('本次未连接心率设备，未做心率联动分析。');
  }
  if (coupling && coupling.corr != null) {
    const r = coupling.corr;
    const strength = Math.abs(r) < 0.2 ? '几乎无关' : Math.abs(r) < 0.4 ? '弱相关' : Math.abs(r) < 0.6 ? '中等相关' : '强相关';
    const direction = r > 0 ? '同向' : '反向';
    const lag = coupling.lag_sec || 0;
    const lagTxt = lag === 0 ? '同期' : `滞后 ${lag} 秒`;
    parts.push(`情绪强度与心率最佳相关出现在${lagTxt}（r = ${r.toFixed(2)}，${strength}，${direction}）；高情绪强度时段平均心率 ${round(coupling.hr_high_intensity, 0)} bpm，低强度时段 ${round(coupling.hr_low_intensity, 0)} bpm（${coupling.delta >= 0 ? '+' : ''}${round(coupling.delta, 0)}）。`);
  }
  if (!parts.length && notes.length) parts.push(`本次共记录 ${fmtT(duration)}，没有采集到面部表情或心率数据，仅保留了 ${notes.length} 条备注。`);
  if (!parts.length) parts.push('本次没有采集到有效的面部表情或心率数据，无法生成统计结论。');

  let summaryText = parts.join('');
  const focusKeys = (focusInput || []).filter((k) => k in ZH);
  if (summaryStyle === 'simple') {
    summaryText = buildSimpleSummary({
      duration, faceSamples: face, distribution, dominant,
      intMean, intMax, peakT, hrStats, coupling, focus: focusKeys,
    });
  }

  return {
    summary_style: summaryStyle,
    focus: focusKeys,
    duration: round(duration, 2),
    segmentation: { mode: fixed ? 'fixed' : 'auto', window_sec: fixed ? winSec : null, window_label: fixed ? fmtWindow(winSec) : null },
    emotion: {
      samples: face.length,
      distribution,
      dominant,
      dominant_label: dominant ? ZH[dominant] || null : null,
      intensity: {
        mean: intMean != null ? round(intMean, 1) : null,
        max: intMax != null ? round(intMax, 1) : null,
        min: intMin != null ? round(intMin, 1) : null,
        peak_t: peakT,
      },
      switches,
      segments,
      peaks,
    },
    hr: hrStats,
    coupling,
    events,
    timeline,
    summary: summaryText,
    disclaimer: DISCLAIMER,
  };
}

/** 与后端一致的分段参数解析：null / '' / 'auto' → null；5–86400 秒为有效固定窗口，否则抛错。 */
export function parseSegment(value) {
  if (value == null || value === '' || value === 'auto') return null;
  const sec = Number(value);
  if (!Number.isFinite(sec)) throw new Error('segment_sec 需为数字（秒）或 null');
  if (sec < 5 || sec > 86400) throw new Error('分段窗口需在 5–86400 秒之间');
  return sec;
}

export function parseFocus(raw, validKeys = KEYS) {
  if (raw == null) return null;
  const set = new Set(validKeys);
  const arr = String(raw).split(',').map((s) => s.trim()).filter((k) => set.has(k));
  return arr.length ? arr : null;
}
