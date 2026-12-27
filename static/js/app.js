// EmoPulse 前端主控：实时监测 / 视频分析 / 历史报告 / 心率接入。
import { api, Socket, exportSession } from './api.js';
import { FaceEngine } from './emotion.js';
import { EMOTIONS, EMO_KEYS, EMO_ZH, EMO_COLOR, createSmoother, scoreBlendshapes, featuresFromBlendshapes, baselineFromFeatures } from './scoring.js';
import { drawTimeline, drawSparkline, xToTime, nearestPoint, fmtTime, PAD } from './charts.js';
import { initAppearance } from './appearance.js';
import { initVersion } from './version.js';
import { initAbout } from './about.js';
import { initLiquid } from './liquid.js';
import { initGate } from './gate.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KIND_ZH = { peak: '情绪峰值', hr_rise: '心率骤升', sync: '同步上升', note: '备注' };
const SRC_ZH = { webbt: '蓝牙手环', http: '手机中转', ble: 'BLE 桥接', 模拟: '模拟心率', sim: '模拟心率', manual: '手动' };
const SEG_PRESETS = [30, 60, 120, 300, 600];
const SEG_PREF_KEY = 'emopulse.segmentSec';
const segLabel = (v) => (Number(v) >= 60 && Number(v) % 60 === 0 ? `${Number(v) / 60} 分钟` : `${Number(v)} 秒`);

function loadSegPref() {
  try {
    const raw = localStorage.getItem(SEG_PREF_KEY);
    if (!raw || raw === 'auto') return null;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 5 ? n : null;
  } catch { return null; }
}
function saveSegPref(v) {
  try { localStorage.setItem(SEG_PREF_KEY, v == null ? 'auto' : String(v)); } catch { /* ignore */ }
}

/* 视频分析方式：fast（快速识别：每 0.5 秒抽一帧）/ slow（慢速分析：原速播放 + 面部捕捉 + 实时看板） */
const VID_MODE_KEY = 'emopulse.videoMode.v1';
function loadVidMode() {
  try { return localStorage.getItem(VID_MODE_KEY) === 'slow' ? 'slow' : 'fast'; } catch { return 'fast'; }
}
function saveVidMode(v) {
  try { localStorage.setItem(VID_MODE_KEY, v === 'slow' ? 'slow' : 'fast'); } catch { /* ignore */ }
}

/* 识别引擎偏好：auto（GPU 优先，失败回退 CPU）/ gpu / cpu，独立保存在本机浏览器 */
const ENGINE_PREF_KEY = 'emopulse.engine.v1';
const ENGINE_LABELS = {
  auto: '自动（GPU 优先，失败回退 CPU）',
  gpu: 'GPU（优先用显卡加速）',
  cpu: 'CPU（兼容性最好，较慢也较省电）',
};
function loadEnginePref() {
  try {
    const raw = JSON.parse(localStorage.getItem(ENGINE_PREF_KEY) || '{}');
    return ['auto', 'gpu', 'cpu'].includes(raw.delegate) ? raw.delegate : 'auto';
  } catch { return 'auto'; }
}
function saveEnginePref(v) {
  try { localStorage.setItem(ENGINE_PREF_KEY, JSON.stringify({ delegate: v })); } catch { /* ignore */ }
}
function enginePrefLabel(v) {
  return v === 'auto' ? '自动' : String(v).toUpperCase();
}
/** 同步设置页「识别引擎」三段开关与当前运行状态 */
function updateEngineUi() {
  const pref = loadEnginePref();
  const seg = $('engineSeg');
  if (seg) {
    seg.querySelectorAll('[data-engine]').forEach((b) => {
      const on = b.dataset.engine === pref;
      b.classList.toggle('active', on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  const running = S.engine && S.engine.delegate ? `模型就绪 · ${S.engine.delegate}` : '模型加载中…';
  const pending = S.engineReady && S.enginePrefUsed && S.enginePrefUsed !== pref;
  const cur = $('engineCurrent');
  if (cur) {
    const faceInfo = S.maxFaces ? `；同帧最多跟踪 ${S.maxFaces} 张脸（${S.maxFaces > 1 ? '桌面' : '手机'}）` : '';
    cur.textContent = pending
      ? `当前运行：${running}；已选择「${enginePrefLabel(pref)}」，刷新页面后生效`
      : `当前运行：${running}；初始化策略：${ENGINE_LABELS[pref] || pref}${faceInfo}`;
  }
  const note = $('engineNote');
  if (note) note.textContent = pending ? `待刷新切换为 ${enginePrefLabel(pref)}` : ENGINE_LABELS[pref] || pref;
}

/* 戴眼镜优化：中性基线校准 + 眼周降权 / 连续帧确认，开关保存到本机浏览器 */
const GLASSES_KEY = 'emopulse.glasses.v1';
const GLASSES_CAL_MS = 2500;            // 实时 / 慢速：采样前 2.5 秒中性表情作为基线
const GLASSES_CAL_MIN_FRAMES = 3;       // 少于 3 帧有效人脸则不采用基线
const GLASSES_VIDEO_MIN_SEC = 3;        // 过短的视频跳过基线校准，只用降权与平滑
function loadGlassesPref() {
  try { return localStorage.getItem(GLASSES_KEY) === '1'; } catch { return false; }
}
function saveGlassesPref(on) {
  try { localStorage.setItem(GLASSES_KEY, on ? '1' : '0'); } catch { /* ignore */ }
}
/** 手机 / 平板（主指针为触摸）只跟踪 1 张脸，桌面最多 2 张 */
function handheldDevice() {
  try {
    return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches && (navigator.maxTouchPoints || 0) > 0);
  } catch { return false; }
}
function maxFacesForDevice() { return handheldDevice() ? 1 : 2; }
/** 同步设置页「戴眼镜识别」开关、状态与拍摄建议 */
function updateGlassesUi() {
  const on = loadGlassesPref();
  const tg = $('tgGlasses');
  if (tg) {
    tg.setAttribute('aria-checked', on ? 'true' : 'false');
    tg.setAttribute('aria-label', on ? '戴眼镜优化模式已开启' : '戴眼镜优化模式已关闭');
  }
  const note = $('glassesNote');
  if (note) note.textContent = on ? '已开启 · 开始先校准 2.5 秒' : '未开启';
  const status = $('glassesStatus');
  if (status) {
    status.textContent = on
      ? '已开启：每次开始监测或开始视频分析，先用 2.5 秒采集中性表情基线；之后眼周动作降权并抬高判定阈值，平滑加强、线索连续 3 帧一致才显示。视频短于 3 秒时跳过校准，只做降权与平滑。'
      : '未开启：按标准模型识别。戴眼镜时镜框和镜片反光容易让眼部动作偏移，建议开启。';
  }
  const tips = $('glassesTips');
  if (tips) tips.hidden = !on;
}

/* 关注情绪 / 图表筛选、总结风格、省电模式：全部保存在本机浏览器 */
const FOCUS_KEY = 'emopulse.focusEmotions.v1';
const SUMMARY_STYLE_KEY = 'emopulse.summaryStyle.v1';
const POWER_SAVE_KEY = 'emopulse.powerSave.v1';

function loadFocusKeys() {
  try {
    const raw = JSON.parse(localStorage.getItem(FOCUS_KEY) || 'null');
    if (!Array.isArray(raw)) return EMO_KEYS.slice();
    const uniq = [...new Set(raw.filter((k) => EMO_KEYS.includes(k)))];
    return uniq.length ? uniq : EMO_KEYS.slice();
  } catch { return EMO_KEYS.slice(); }
}
function saveFocusKeys(keys) {
  try { localStorage.setItem(FOCUS_KEY, JSON.stringify(keys)); } catch { /* ignore */ }
}
function loadSummaryStyle() {
  try { return localStorage.getItem(SUMMARY_STYLE_KEY) === 'detailed' ? 'detailed' : 'simple'; } catch { return 'simple'; }
}
function saveSummaryStyle(v) {
  try { localStorage.setItem(SUMMARY_STYLE_KEY, v === 'detailed' ? 'detailed' : 'simple'); } catch { /* ignore */ }
}
function loadPowerSave() {
  try { return localStorage.getItem(POWER_SAVE_KEY) === '1'; } catch { return false; }
}
function savePowerSave(on) {
  try { localStorage.setItem(POWER_SAVE_KEY, on ? '1' : '0'); } catch { /* ignore */ }
}
/** 统一的情绪勾选控件：支持单选 / 多选，至少保留 1 种；识别前关注与各图表共用同一 preference */
function mountEmoFilter(container, { onChange } = {}) {
  if (!container) return () => {};
  const render = () => {
    const keys = loadFocusKeys();
    container.innerHTML = `<div class="emo-filter" role="group" aria-label="选择查看的情绪">
      ${EMOTIONS.map((e) => `<button type="button" class="emo-filter-btn${keys.includes(e.key) ? ' on' : ''}" data-key="${e.key}" style="--c:${e.color}" aria-pressed="${keys.includes(e.key) ? 'true' : 'false'}"><i></i>${e.zh}</button>`).join('')}
    </div>`;
  };
  render();
  container.__renderEmoFilter = render;
  container.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    let keys = loadFocusKeys();
    const k = b.dataset.key;
    if (!EMO_KEYS.includes(k)) return;
    if (keys.includes(k)) {
      if (keys.length <= 1) { toast('至少保留一种情绪'); return; }
      keys = keys.filter((x) => x !== k);
    } else keys = EMO_KEYS.filter((x) => keys.includes(x) || x === k);
    saveFocusKeys(keys);
    refreshEmoFilters();
    if (onChange) onChange(keys);
  };
  return render;
}
function legendHtml(withHr = false) {
  const keys = loadFocusKeys();
  return EMOTIONS.filter((e) => keys.includes(e.key))
    .map((e) => `<span><i style="background:${e.color}"></i>${e.zh}</span>`).join('')
    + (withHr ? '<span><i class="hr-line"></i>心率（右轴）</span>' : '');
}
function updateLegends() {
  const ll = $('liveLegend'); if (ll) ll.innerHTML = legendHtml(true);
  const vl = $('vidLegend'); if (vl) vl.innerHTML = legendHtml(false);
  const rl = $('reportLegend'); if (rl) rl.innerHTML = legendHtml(rl.dataset.hr === '1');
}
function refreshEmoFilters() {
  document.querySelectorAll('[data-emo-filter]').forEach((el) => el.__renderEmoFilter?.());
  updateLegends();
  if (S.view === 'live') requestAnimationFrame(drawLiveChart);
  if (S.view === 'video' && S.vid.mode === 'slow') requestAnimationFrame(() => drawVidChart(S.vid.slow, S.vid.duration));
  if (S.view === 'report') requestAnimationFrame(drawReportChart);
}
/** 同步设置页「省电模式」开关与说明 */
function updatePowerSaveUi() {
  const on = loadPowerSave();
  const tg = $('tgPowerSave');
  if (tg) {
    tg.setAttribute('aria-checked', on ? 'true' : 'false');
    tg.setAttribute('aria-label', on ? '省电模式已开启' : '省电模式已关闭');
  }
  const status = $('powerSaveStatus');
  if (status) {
    status.textContent = on
      ? '已开启：实时监测约每 0.2 秒推理一次（原 0.066 秒），视频快速识别每 1 秒抽一帧、慢速分析每 0.4 秒采样一次；仍会完整运行人脸模型，只是减少每帧推理次数，适合笔记本电池或低端设备。'
      : '未开启：实时监测每 0.066 秒推理一次、采样 5 次/秒；视频快速每 0.5 秒抽帧、慢速 5 次/秒。情绪筛选只影响查看与总结，不会减少模型推理开销。';
  }
}
/** 分析接口查询串：总结风格 + 关注情绪（仅影响总结叙述，不改变统计口径） */
function analysisQuery(extra = {}) {
  const p = new URLSearchParams();
  p.set('summary_style', loadSummaryStyle());
  const focus = loadFocusKeys();
  if (focus.length < EMO_KEYS.length) p.set('focus', focus.join(','));
  for (const [k, v] of Object.entries(extra)) {
    if (v != null) p.set(k, String(v));
  }
  return `?${p.toString()}`;
}

const S = {
  engine: new FaceEngine(),
  engineReady: false,
  enginePrefUsed: null,
  maxFaces: 1,
  glasses: false,
  glassesBaseline: null,
  calibrating: false,
  calib: { startTs: 0, lastTs: 0, feats: [], frames: 0 },
  faceBoxes: [],
  faceCount: 0,
  subjectWaiting: false,
  sock: null,
  metaDesc: {},
  view: 'live',
  prevView: 'live',
  running: false,
  active: null,
  sessionStart: 0,
  smoother: null,
  samples: [],
  pending: [],
  hrSamples: [],
  events: [],
  current: null,
  lastKnown: null,
  faceBox: null,
  landmarks: null,
  faceLost: false,
  lastFaceMs: 0,
  lastDetectMs: 0,
  lastVideoTime: -1,
  lastScoreTs: 0,
  lastSampleT: -1,
  camStream: null,
  loop: null,
  heartbeat: null,
  winSec: 60,
  liveCtx: null,
  hr: { bpm: null, source: null, connected: false, timer: null, device: null, sim: null, lastTs: 0 },
  stats: { sumInt: 0, nInt: 0, hrSum: 0, hrN: 0, counts: {} },
  report: null,
  vid: { file: null, url: null, duration: 0, busy: false, mode: 'fast', slow: null, lastRun: null },
  segCtlIdle: null,
  segCtlVideo: null,
  appearance: null,
};

/** 读取当前主题的强调色（主题切换后 canvas 重绘用） */
function themeColor(name, fallback) {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** #rrggbb → rgba(r, g, b, a)；解析不了返回 transparent */
function hexToRgba(hex, a) {
  const s = String(hex || '').replace('#', '');
  const n = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-f]{6}$/i.test(n)) return 'transparent';
  const v = parseInt(n, 16);
  return `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`;
}

// 浅色主题下压暗后的情绪文字色（原始 8 色在浅色玻璃上对比度不够）
const EMO_INK_LIGHT = {
  '#2fd6c8': '#0d8b84', '#5b9dff': '#2d6fd6', '#f7c948': '#946d08', '#9b8cff': '#574ac7',
  '#ff7a59': '#cc4f2d', '#ff5fa2': '#bf3975', '#58d68d': '#1d884e', '#93a1b5': '#586675',
};

/** 设置情绪卡的高亮色：color 为空表示用当前主题色 */
function setEmoAccent(card, color) {
  if (!card) return;
  if (!color) {
    const acc = themeColor('--accent', '#4da3ff');
    card.style.setProperty('--emo-color', acc);
    card.style.setProperty('--emo-ink', acc);
    card.style.setProperty('--emo-glow', 'rgba(var(--accent-rgb), 0.16)');
    card.style.setProperty('--emo-border', 'rgba(var(--accent-rgb), 0.42)');
    return;
  }
  const light = document.documentElement.dataset.theme === 'light';
  card.style.setProperty('--emo-color', color);
  card.style.setProperty('--emo-ink', light ? (EMO_INK_LIGHT[color] || color) : color);
  card.style.setProperty('--emo-glow', hexToRgba(color, light ? 0.16 : 0.20));
  card.style.setProperty('--emo-border', hexToRgba(color, 0.46));
}

window.__EMOPULSE__ = S; // 调试/自动化测试句柄

/* ------------------------------------------------------------------ 通用 UI */
let toastTimer = null;
function toast(text, isErr = false) {
  const el = $('toast');
  el.textContent = text;
  el.className = `toast${isErr ? ' err' : ''}`;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isErr ? 4200 : 2600);
}

/** 多人脸状态条：有 2 张以上脸或原主体等待恢复时显示；单脸时清空 */
function syncMultiBadge(el, faceCount = 0, waiting = false) {
  if (!el) return;
  const n = Number(faceCount) || 0;
  let txt = '';
  if (waiting) txt = n > 1 ? `主体暂时离开 · 等待恢复（画面中 ${n} 人）` : '主体暂时离开画面 · 等待恢复';
  else if (n > 1) txt = `检测到 ${n} 人 · 正在分析主体`;
  if (!txt) {
    if (!el.hidden) { el.hidden = true; el.textContent = ''; }
    return;
  }
  if (el.textContent !== txt) el.textContent = txt;
  el.hidden = false;
}

/** 实时画面上的戴眼镜校准浮层（倒计时进度） */
function updateLiveCalibUi(elapsedMs, hasFace) {
  const box = $('liveCalib');
  if (!box || box.hidden) return;
  const pct = Math.max(0, Math.min(100, Math.round((elapsedMs / GLASSES_CAL_MS) * 100)));
  const fill = $('liveCalibFill');
  if (fill) fill.style.width = `${pct}%`;
  const pctEl = $('liveCalibPct');
  if (pctEl) pctEl.textContent = `${pct}%`;
  const txt = $('liveCalibText');
  if (txt) {
    txt.textContent = hasFace
      ? `请保持表情放松、正视镜头 · 还剩 ${Math.max(0, (GLASSES_CAL_MS - elapsedMs) / 1000).toFixed(1)} 秒`
      : '未检测到人脸，请把脸放进取景框';
  }
}

function finalizeLiveCalibration() {
  const c = S.calib;
  S.glassesBaseline = c.frames >= GLASSES_CAL_MIN_FRAMES ? baselineFromFeatures(c.feats) : null;
  S.calibrating = false;
  S.calib = { startTs: 0, lastTs: 0, feats: [], frames: 0 };
  const box = $('liveCalib');
  if (box) box.hidden = true;
  S.smoother = createSmoother();
  S.lastScoreTs = 0;
  S.lastSampleT = -1;
  S.faceBox = null;
  S.landmarks = null;
  S.faceBoxes = [];
  S.faceCount = 0;
  S.subjectWaiting = false;
  S.faceLost = false;
  S.engine.resetSubject();
  toast(S.glassesBaseline ? '戴眼镜基线校准完成' : '眼镜校准样本不足，已使用默认基线');
  updateLiveUi();
}

/** 视频画面上的戴眼镜校准浮层 */
function updateVidCalibUi(pct, text) {
  const box = $('vidCalib');
  if (!box || box.hidden) return;
  const fill = $('vidCalibFill');
  if (fill) fill.style.width = `${Math.max(0, Math.min(100, Math.round(pct)))}%`;
  const pctEl = $('vidCalibPct');
  if (pctEl) pctEl.textContent = `${Math.round(pct)}%`;
  const txt = $('vidCalibText');
  if (txt && text) txt.textContent = text;
}


function setChip(id, text, state) {
  const el = $(id);
  el.className = `chip${state ? ` ${state}` : ''}`;
  el.querySelector('span').textContent = text;
}

/**
 * 渲染“情绪分段窗口”控件：自动（默认，按情绪变化分段）/ 30 秒 / 1 分钟 / 2 分钟 / 5 分钟 / 10 分钟 / 自定义秒数。
 * 返回 { get() }，get() 读出 { value: null | 秒数, error?: string }。
 */
function mountSegControl(container, { value = null, onChange = null, compact = false } = {}) {
  if (!container) return null;
  const num = value != null ? Number(value) : null;
  const preset = num == null ? 'auto' : (SEG_PRESETS.includes(num) ? String(num) : 'custom');
  container.innerHTML = `
    <div class="seg-ctl">
      <select class="select${compact ? ' sm' : ''}" data-role="sel" aria-label="情绪分段窗口">
        <option value="auto">自动（按情绪变化）</option>
        ${SEG_PRESETS.map((v) => `<option value="${v}">每 ${segLabel(v)}</option>`).join('')}
        <option value="custom">自定义…</option>
      </select>
      <span class="seg-custom" data-role="custom" hidden>
        <input class="input sm" type="number" min="5" max="3600" step="5" value="${num != null && !SEG_PRESETS.includes(num) ? num : 90}" data-role="num" aria-label="自定义分段秒数" /> 秒
        ${onChange ? '<button class="btn sm" type="button" data-role="apply">应用</button>' : ''}
      </span>
    </div>`;
  const sel = container.querySelector('[data-role="sel"]');
  const wrap = container.querySelector('[data-role="custom"]');
  const input = container.querySelector('[data-role="num"]');
  const apply = container.querySelector('[data-role="apply"]');
  sel.value = preset;
  wrap.hidden = preset !== 'custom';
  const read = () => {
    if (sel.value === 'auto') return { value: null };
    if (sel.value === 'custom') {
      const v = Math.round(Number(input.value));
      if (!Number.isFinite(v) || v < 5 || v > 3600) return { error: '自定义分段需在 5–3600 秒之间' };
      return { value: v };
    }
    const v = Number(sel.value);
    if (!sel.value || !Number.isFinite(v)) return { error: '请选择分段窗口' };
    return { value: v };
  };
  const emit = () => {
    const r = read();
    if (r.error) { toast(r.error, true); return; }
    onChange?.(r.value);
  };
  sel.addEventListener('change', () => {
    wrap.hidden = sel.value !== 'custom';
    if (sel.value === 'custom') { input.focus(); input.select?.(); } else if (onChange) emit();
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && onChange) { e.preventDefault(); emit(); } });
  if (apply) apply.addEventListener('click', emit);
  return { get: read };
}

function buildStaticUi() {
  const chips = $('chips');
  chips.innerHTML = EMOTIONS.map((e) => `
    <div class="emo-chip" data-key="${e.key}" style="--c:${e.color};--c-soft:${hexToRgba(e.color, 0.16)};--c-line:${hexToRgba(e.color, 0.55)}">
      <i class="d" style="background:${e.color}"></i><span class="n">${e.zh}</span><b class="v">0%</b>
    </div>`).join('');
  const vidChips = $('vidChips');
  if (vidChips) {
    vidChips.innerHTML = EMOTIONS.map((e) => `
      <div class="emo-chip" data-key="${e.key}" style="--c:${e.color};--c-soft:${hexToRgba(e.color, 0.16)};--c-line:${hexToRgba(e.color, 0.55)}">
        <i class="d" style="background:${e.color}"></i><span class="n">${e.zh}</span><b class="v">0%</b>
      </div>`).join('');
  }
  updateLegends();
}

/* ------------------------------------------------------------------ 视图切换 */
function showView(name) {
  const changed = S.view !== name;
  if (changed) S.prevView = S.view;
  S.view = name;
  document.querySelectorAll('.view').forEach((v) => { v.hidden = v.id !== `view-${name}`; });
  document.querySelectorAll('.tab').forEach((t) => {
    const on = t.dataset.view === name;
    t.classList.toggle('active', on);
    if (on) t.setAttribute('aria-current', 'page'); else t.removeAttribute('aria-current');
  });
  if (name === 'live') requestAnimationFrame(() => { drawLiveChart(); drawOverlay(); });
  if (name === 'video') requestAnimationFrame(() => {
    drawVidOverlay();
    if (S.vid.mode === 'slow') drawVidChart(S.vid.slow, S.vid.duration);
  });
  if (name === 'history') loadHistory();
  if (name === 'report') requestAnimationFrame(drawReportChart);
  // 底部导航切换页面时回到顶部（从历史列表点开报告也适用）
  if (changed) { try { window.scrollTo(0, 0); } catch { /* ignore */ } }
  try { window.dispatchEvent(new CustomEvent('emopulse:view', { detail: { view: name } })); } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ 心率 */
function hrSetBadge(text, cls) {
  const el = $('hrSourceBadge');
  el.textContent = text;
  el.className = `badge${cls ? ` ${cls}` : ''}`;
}
function hrSetStatus(text) { $('hrStatus').textContent = text; }

function updateHrCard() {
  $('hrBpm').textContent = S.hr.bpm != null ? Math.round(S.hr.bpm) : '--';
  const vals = S.hrSamples.slice(-40).map((p) => p.bpm);
  drawSparkline($('hrSpark'), vals, themeColor('--hr', '#ff7a8a'));
  const beat = $('hrBpm');
  beat.classList.remove('beat');
  void beat.offsetWidth;
  if (S.hr.bpm != null) beat.classList.add('beat');
}

function handleHrMessage(msg) {
  S.hr.bpm = msg.bpm;
  if (S.running && msg.t != null && msg.session_id === S.active?.id) {
    S.hrSamples.push({ t: msg.t, bpm: msg.bpm });
    S.stats.hrSum += msg.bpm;
    S.stats.hrN += 1;
  }
  updateHrCard();
}

function stopHrSource(clearUi = true) {
  if (S.hr.timer) { clearInterval(S.hr.timer); S.hr.timer = null; }
  if (S.hr.device) {
    try { S.hr.device.gatt?.disconnect(); } catch { /* ignore */ }
    S.hr.device = null;
  }
  S.hr.connected = false;
  S.hr.sim = null;
  if (clearUi) {
    S.hr.source = null;
    S.hr.bpm = null;
    hrSetBadge('未连接', '');
    hrSetStatus('连接手环，或在下方选择心率来源');
    updateHrCard();
    $('btnHrStop').hidden = true;
  }
}

async function connectBtHr() {
  if (!navigator.bluetooth) {
    toast('当前浏览器不支持 Web Bluetooth，请用 Chrome / Edge，或改用 tools/ble_hr_bridge.py', true);
    return;
  }
  try {
    hrSetStatus('请在弹窗里选择你的手环 / 心率设备…');
    const device = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
    stopHrSource(false);
    S.hr.device = device;
    device.addEventListener('gattserverdisconnected', () => {
      if (S.hr.device === device) {
        S.hr.connected = false;
        hrSetBadge('已断开', '');
        hrSetStatus('手环连接已断开，可重新点击“连接手环”');
        $('btnHrStop').hidden = false;
      }
    });
    const server = await device.gatt.connect();
    const service = await server.getPrimaryService('heart_rate');
    const ch = await service.getCharacteristic('heart_rate_measurement');
    await ch.startNotifications();
    ch.addEventListener('characteristicvaluechanged', (ev) => {
      try {
        const dv = ev.target.value;
        const flags = dv.getUint8(0);
        const bpm = (flags & 0x01) ? dv.getUint16(1, true) : dv.getUint8(1);
        let off = 1 + ((flags & 0x01) ? 2 : 1);
        if (flags & 0x08) off += 2;
        const rr = [];
        if (flags & 0x10) {
          while (off + 1 < dv.byteLength) {
            rr.push(Number(((dv.getUint16(off, true) * 1000) / 1024).toFixed(1)));
            off += 2;
          }
        }
        S.hr.source = 'webbt';
        S.hr.connected = true;
        S.sock.send({ type: 'hr', bpm, rr, source: 'webbt' });
      } catch (err) {
        console.warn('心率数据解析失败', err);
      }
    });
    S.hr.source = 'webbt';
    S.hr.connected = true;
    hrSetBadge('蓝牙手环', 'on');
    hrSetStatus(`已连接 ${device.name || '心率设备'}，等待手环推送实时心率…`);
    $('btnHrStop').hidden = false;
    toast('心率设备已连接');
  } catch (err) {
    if (err && err.name === 'NotFoundError') {
      hrSetStatus('没有选择设备。若列表为空，请确认手环已开启“心率广播”');
    } else {
      hrSetStatus(`连接失败：${err.message || err}`);
      toast(`蓝牙连接失败：${err.message || err}`, true);
    }
  }
}

function startSimHr() {
  stopHrSource(false);
  S.hr.source = '模拟';
  S.hr.connected = true;
  S.hr.sim = { bpm: 72 };
  hrSetBadge('模拟心率', 'sim');
  hrSetStatus('模拟心率：约 70 bpm 上下缓慢波动，用于验证记录与联动分析');
  $('btnHrStop').hidden = false;
  S.hr.timer = setInterval(() => {
    const st = S.hr.sim;
    const target = 72 + Math.sin(Date.now() / 9000) * 6 + (Math.random() < 0.03 ? 9 : 0);
    st.bpm += (target - st.bpm) * 0.22 + (Math.random() - 0.5) * 1.6;
    const bpm = Math.round(st.bpm);
    const rr = [Math.round(60000 / bpm + (Math.random() - 0.5) * 36)];
    S.sock.send({ type: 'hr', bpm, rr, source: '模拟' });
  }, 1000);
}

/* ------------------------------------------------------------------ 摄像头实时 */
function elapsed() {
  return S.running ? (Date.now() - S.sessionStart) / 1000 : 0;
}

async function ensureCamera() {
  if (S.camStream) return;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    throw new Error('当前页面无法访问摄像头（请通过 http://127.0.0.1 或 https 打开）');
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' }, audio: false,
    });
  } catch (err) {
    const map = {
      NotAllowedError: '摄像头权限被拒绝，请在浏览器地址栏允许摄像头后重试',
      NotFoundError: '没有找到可用的摄像头设备',
      NotReadableError: '摄像头被其他程序占用，请关闭占用摄像头的应用后重试',
    };
    throw new Error(map[err.name] || `打开摄像头失败：${err.message || err}`);
  }
  S.camStream = stream;
  const cam = $('cam');
  cam.srcObject = stream;
  try { await cam.play(); } catch { /* 等用户手势后自动恢复 */ }
  await new Promise((resolve) => {
    if (cam.readyState >= 2 && cam.videoWidth) return resolve();
    const done = () => resolve();
    cam.addEventListener('loadeddata', done, { once: true });
    setTimeout(done, 1800);
  });
}

function stopCamera() {
  if (S.camStream) {
    S.camStream.getTracks().forEach((t) => t.stop());
    S.camStream = null;
  }
  const cam = $('cam');
  cam.srcObject = null;
  S.faceBox = null;
  S.landmarks = null;
  S.faceBoxes = [];
  S.faceCount = 0;
  S.subjectWaiting = false;
  syncMultiBadge($('multiFaceBadge'), 0, false);
  drawOverlay(true);
}

function resetLiveUi() {
  $('btnStopTop').hidden = true;
  const mfb = $('multiFaceBadge');
  if (mfb) { mfb.hidden = true; mfb.textContent = ''; }
  const cal = $('liveCalib');
  if (cal) cal.hidden = true;
  setEmoAccent($('emotionCard'), null);
  $('emoLabel').textContent = '—';
  $('emoPct').innerHTML = '—';
  $('emoSub').textContent = '等待开始';
  $('emoCues').textContent = '还没有数据，点击左侧“开始监测”';
  $('intensityBar').style.width = '0%';
  $('intensityVal').textContent = '0%';
  $('chips').querySelectorAll('.emo-chip').forEach((c) => {
    c.classList.remove('active');
    c.querySelector('.v').textContent = '0%';
  });
  $('liveEvents').innerHTML = '<li class="ev-empty">还没有事件。峰值与心率骤升会在结束后统一计算，过程中的想法可以随时记备注。</li>';
  $('statTime').textContent = '00:00';
  $('statTop').textContent = '—';
  $('statInt').textContent = '—';
  $('statHr').textContent = '—';
  $('hudTime').textContent = '00:00';
  $('camBadge').textContent = '识别中…';
}

async function startLive() {
  if (S.running || !S.engineReady) return;
  const seg = S.segCtlIdle ? S.segCtlIdle.get() : { value: null };
  if (seg.error) { toast(seg.error, true); return; }
  $('btnStart').disabled = true;
  try {
    await ensureCamera();
  } catch (err) {
    $('btnStart').disabled = false;
    toast(err.message || String(err), true);
    $('camHint').textContent = err.message || String(err);
    return;
  }
  try {
    const name = $('sessionName').value.trim();
    const sess = await api('/api/sessions', { method: 'POST', body: { mode: 'live', name, segment_sec: seg.value } });
    S.active = sess;
    S.running = true;
    S.sessionStart = Date.now();
    S.smoother = createSmoother();
    S.samples = [];
    S.pending = [];
    S.hrSamples = [];
    S.events = [];
    S.current = null;
    S.lastKnown = null;
    S.faceBox = null;
    S.landmarks = null;
    S.faceLost = false;
    S.lastFaceMs = 0;
    S.lastDetectMs = 0;
    S.lastVideoTime = -1;
    S.lastScoreTs = 0;
    S.lastSampleT = -1;
    S.stats = { sumInt: 0, nInt: 0, hrSum: 0, hrN: 0, counts: {} };
    S.faceBoxes = [];
    S.faceCount = 0;
    S.subjectWaiting = false;
    S.engine.resetSubject();
    S.glasses = loadGlassesPref();
    S.glassesBaseline = null;
    S.calibrating = S.glasses;
    S.calib = { startTs: 0, lastTs: 0, feats: [], frames: 0 };
    resetLiveUi();
    if (S.calibrating) {
      const cal = $('liveCalib');
      if (cal) cal.hidden = false;
      updateLiveCalibUi(0, true);
    }
    $('camIdle').hidden = true;
    $('hud').hidden = false;
    $('camBadge').hidden = false;
    $('btnStopTop').hidden = false;
    $('btnStop').disabled = false;
    $('btnStart').textContent = '监测中…';
    S.loop = setInterval(liveTick, loadPowerSave() ? 200 : 66);
    S.heartbeat = setInterval(liveHeartbeat, 200);
    if (S.calibrating) {
      updateLiveUi();
      toast('已开始监测 · 先用 2.5 秒校准戴眼镜基线');
    } else {
      toast('已开始监测');
    }
  } catch (err) {
    stopCamera();
    $('btnStart').disabled = false;
    toast(`创建会话失败：${err.message}`, true);
  }
}

function liveTick() {
  if (!S.running) return;
  const cam = $('cam');
  const now = performance.now();
  const detectGap = loadPowerSave() ? 195 : 66;
  if (S.engineReady && cam.readyState >= 2 && cam.videoWidth && now - S.lastDetectMs >= detectGap && cam.currentTime !== S.lastVideoTime) {
    S.lastDetectMs = now;
    S.lastVideoTime = cam.currentTime;
    const res = S.engine.detect(cam, now);
    handleLiveDetection(res, now);
  }
  drawOverlay();
}

function handleLiveDetection(res, tsMs) {
  const t = elapsed();
  const wall = Date.now();
  if (res) {
    S.faceBoxes = res.boxes || [];
    S.faceCount = res.faceCount || 0;
    S.subjectWaiting = !!res.waiting;
  }

  // 戴眼镜模式：开始时先采集 2.5 秒中性表情作为基线，期间不写样本、不显示情绪
  if (S.calibrating) {
    const hasFace = !!(res && res.face);
    if (hasFace) {
      S.lastFaceMs = wall;
      S.faceLost = false;
      if (!S.calib.startTs) S.calib.startTs = tsMs;
      S.calib.lastTs = tsMs;
      S.calib.feats.push(featuresFromBlendshapes(res.cats));
      S.calib.frames += 1;
    }
    const elapsedMs = S.calib.startTs ? Math.max(0, tsMs - S.calib.startTs) : 0;
    updateLiveCalibUi(elapsedMs, hasFace);
    if (S.calib.startTs && elapsedMs >= GLASSES_CAL_MS) finalizeLiveCalibration();
    return;
  }

  if (res && res.face) {
    S.lastFaceMs = wall;
    S.faceLost = false;
    if (res.subjectChanged) {
      // 多人画面里锁定主体发生变化：重置平滑与线索确认，避免把上一个人的情绪混进来
      S.smoother = createSmoother();
      S.lastScoreTs = 0;
    }
    const dt = Math.min(1, Math.max(0.016, S.lastScoreTs ? (tsMs - S.lastScoreTs) / 1000 : 0.07));
    S.lastScoreTs = tsMs;
    const score = scoreBlendshapes(res.cats, S.smoother, dt, { glasses: S.glasses, baseline: S.glassesBaseline });
    S.current = score;
    S.lastKnown = score;
    S.faceBox = res.box;
    S.landmarks = res.landmarks;
    if (t - S.lastSampleT >= 0.2) {
      S.lastSampleT = t;
      pushSample({ t: Number(t.toFixed(2)), probs: score.probs, label: score.label, intensity: score.intensity, face: 1 });
      S.stats.sumInt += score.intensity;
      S.stats.nInt += 1;
      S.stats.counts[score.label] = (S.stats.counts[score.label] || 0) + 1;
    }
  } else if (wall - S.lastFaceMs > 700) {
    if (!S.faceLost) {
      S.faceLost = true;
      S.faceBox = null;
      S.landmarks = null;
    }
    if (t - S.lastSampleT >= 0.2) {
      S.lastSampleT = t;
      pushSample({ t: Number(t.toFixed(2)), probs: null, label: null, intensity: 0, face: 0 });
    }
  }
}

function pushSample(sample) {
  S.samples.push(sample);
  S.pending.push(sample);
  if (S.samples.length > 40000) S.samples.splice(0, 5000);
}

function liveHeartbeat() {
  if (!S.running) return;
  if (S.pending.length) {
    S.sock.send({ type: 'emotion_batch', session_id: S.active.id, samples: S.pending.splice(0) });
  }
  const t = elapsed();
  $('hudTime').textContent = fmtTime(t);
  updateLiveUi();
  updateLiveStats();
  drawLiveChart();
}

function updateLiveUi() {
  if (S.calibrating) {
    setEmoAccent($('emotionCard'), null);
    $('emoLabel').textContent = '—';
    $('emoPct').textContent = '—';
    $('emoSub').textContent = '戴眼镜校准中…';
    $('emoCues').textContent = '请保持表情放松、正视镜头；完成校准后开始记录';
    $('intensityBar').style.width = '0%';
    $('intensityVal').textContent = '0%';
    $('chips').querySelectorAll('.emo-chip').forEach((chip) => {
      chip.classList.remove('active');
      chip.querySelector('.v').textContent = '0%';
    });
    $('camBadge').textContent = '戴眼镜校准中…';
    syncMultiBadge($('multiFaceBadge'), S.faceCount, S.subjectWaiting);
    return;
  }
  const c = S.current || (S.faceLost ? S.lastKnown : null);
  const live = !!S.current && !S.faceLost;
  const card = $('emotionCard');
  if (!c) {
    setEmoAccent(card, null);
    $('emoLabel').textContent = '—';
    $('emoPct').textContent = '—';
    $('emoSub').textContent = S.faceLost ? '未检测到人脸' : '识别中…';
    $('emoCues').textContent = S.faceLost ? '把脸放进取景框里，保持光线充足' : '正在读取面部特征…';
    $('intensityBar').style.width = '0%';
    $('intensityVal').textContent = '0%';
    $('chips').querySelectorAll('.emo-chip').forEach((chip) => {
      chip.classList.remove('active');
      chip.querySelector('.v').textContent = '0%';
    });
    $('camBadge').textContent = '未检测到人脸';
    syncMultiBadge($('multiFaceBadge'), S.faceCount, S.subjectWaiting);
    return;
  }
  const label = c.label;
  setEmoAccent(card, EMO_COLOR[label] || null);
  $('emoLabel').textContent = EMO_ZH[label] || label;
  $('emoPct').innerHTML = `${Math.round(c.probs[label] * 100)}<small>%</small>`;
  $('emoSub').textContent = live ? (S.metaDesc[label] || '') : '未检测到人脸 · 保持上一次结果';
  $('emoCues').textContent = c.cues;
  $('intensityBar').style.width = `${Math.min(100, c.intensity)}%`;
  $('intensityVal').textContent = `${Math.round(c.intensity)}%`;
  for (const k of EMO_KEYS) {
    const chip = $('chips').querySelector(`.emo-chip[data-key="${k}"]`);
    chip.classList.toggle('active', live && k === label);
    chip.querySelector('.v').textContent = `${Math.round((c.probs[k] || 0) * 100)}%`;
  }
  $('camBadge').textContent = live ? '已锁定人脸 · 实时识别' : '未检测到人脸';
  syncMultiBadge($('multiFaceBadge'), S.faceCount, S.subjectWaiting);
}

function updateLiveStats() {
  $('statTime').textContent = fmtTime(elapsed());
  const counts = S.stats.counts;
  const top = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0];
  $('statTop').textContent = top ? EMO_ZH[top] : '—';
  $('statInt').textContent = S.stats.nInt ? `${Math.round(S.stats.sumInt / S.stats.nInt)}%` : '—';
  $('statHr').textContent = S.stats.hrN ? `${Math.round(S.stats.hrSum / S.stats.hrN)} bpm` : '—';
}

/**
 * 在画布上绘制人脸捕捉：稀疏关键点阵 + 椭圆光环 + 情绪标签气泡。
 * opts.mirror 摄像头画面镜像；opts.contain 视频以 contain 方式完整显示（其余区域留黑）；opts.clearOnly 只清空。
 */
function paintFaceOverlay(cv, video, st, opts = {}) {
  if (!cv) return;
  const w = cv.clientWidth, h = cv.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
    cv.width = Math.round(w * dpr);
    cv.height = Math.round(h * dpr);
  }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  if (opts.clearOnly || !st) return;
  if (!video || !video.videoWidth) return;

  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = opts.contain ? Math.min(w / vw, h / vh) : Math.max(w / vw, h / vh);
  const dw = vw * scale, dh = vh * scale;
  const ox = (w - dw) / 2, oy = (h - dh) / 2;
  const px = opts.mirror ? (nx) => w - (ox + nx * dw) : (nx) => ox + nx * dw;
  const py = (ny) => oy + ny * dh;

  // 多人画面：给非主体的人脸画淡色虚线框，标出“其他”
  const others = Array.isArray(st.faceBoxes) ? st.faceBoxes.filter((f) => f && f.box && !f.target) : [];
  if (others.length) {
    ctx.save();
    ctx.font = '600 11px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.setLineDash([6, 4]);
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
    for (const f of others) {
      const b = f.box;
      const bx1 = Math.min(px(b.minX), px(b.maxX));
      const bx2 = Math.max(px(b.minX), px(b.maxX));
      const by1 = py(b.minY);
      const by2 = py(b.maxY);
      const bw = Math.max(10, bx2 - bx1);
      const bh = Math.max(10, by2 - by1);
      ctx.beginPath();
      roundRect(ctx, bx1, by1, bw, bh, 10);
      ctx.stroke();
      const label = '其他';
      const lw = Math.min(bw, ctx.measureText(label).width + 12);
      const ly = Math.max(2, by1 - 19);
      ctx.setLineDash([]);
      ctx.beginPath();
      roundRect(ctx, bx1, ly, lw, 17, 6);
      ctx.fillStyle = 'rgba(6, 20, 26, 0.76)';
      ctx.fill();
      ctx.fillStyle = 'rgba(255, 255, 255, 0.88)';
      ctx.fillText(label, bx1 + 6, ly + 9);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.72)';
      ctx.setLineDash([6, 4]);
    }
    ctx.restore();
  }

  const box = st.faceBox, lms = st.landmarks;
  if (!box || !lms) return;

  const c = st.current || st.lastKnown;
  const color = c ? EMO_COLOR[c.label] : '#2fd6c8';

  // 面部关键点（稀疏点阵）
  ctx.fillStyle = color;
  ctx.globalAlpha = 0.42;
  for (let i = 0; i < lms.length; i += 4) {
    ctx.beginPath();
    ctx.arc(px(lms[i].x), py(lms[i].y), 1.15, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // 椭圆光环
  const x1 = px(box.maxX), x2 = px(box.minX);
  const y1 = py(box.minY), y2 = py(box.maxY);
  const cx = (x1 + x2) / 2, cy = (y1 + y2) / 2;
  const rx = Math.max(24, (x2 - x1) / 2 * 1.08 + 6);
  const ry = Math.max(28, (y2 - y1) / 2 * 1.10 + 8);
  ctx.save();
  ctx.lineWidth = 6;
  ctx.strokeStyle = color;
  ctx.globalAlpha = 0.16;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx + 4, ry + 4, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.globalAlpha = 0.95;
  ctx.lineWidth = 2.4;
  ctx.shadowColor = color;
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  ctx.stroke();
  ctx.restore();

  // 标签气泡
  if (c && !st.faceLost) {
    const txt = `${EMO_ZH[c.label]} ${Math.round(c.probs[c.label] * 100)}%`;
    ctx.font = '600 14px "Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
    const tw = ctx.measureText(txt).width;
    const bw = tw + 24, bh = 30;
    const anchorX = cx + rx * 0.72, anchorY = cy - ry * 0.86;
    const bx = Math.min(w - bw - 8, Math.max(8, anchorX - bw * 0.25));
    let by = Math.max(8, anchorY - bh - 6);
    if (by < 44) by = 46;
    // 连接线
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(anchorX, anchorY);
    ctx.lineTo(bx + bw * 0.25, by + bh);
    ctx.stroke();
    // 气泡
    ctx.save();
    ctx.beginPath();
    roundRect(ctx, bx, by, bw, bh, 9);
    ctx.fillStyle = 'rgba(6, 20, 26, 0.86)';
    ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.2;
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textBaseline = 'middle';
    ctx.fillText(txt, bx + 12, by + bh / 2 + 0.5);
    ctx.restore();
  }
}

function drawOverlay(clearOnly = false) {
  paintFaceOverlay($('overlay'), $('cam'), {
    faceBox: S.faceBox, landmarks: S.landmarks, current: S.current, lastKnown: S.lastKnown, faceLost: S.faceLost,
    faceBoxes: S.faceBoxes,
  }, { mirror: true, contain: false, clearOnly: clearOnly || !S.running });
}

function drawVidOverlay() {
  const cv = $('vidOverlay');
  if (!cv || cv.hidden) return;
  const st = S.vid.slow;
  paintFaceOverlay(cv, $('vidPreview'), st ? {
    faceBox: st.faceBox, landmarks: st.landmarks, current: st.current, lastKnown: st.lastKnown, faceLost: st.faceLost,
    faceBoxes: st.faceBoxes || [],
  } : null, { mirror: false, contain: true, clearOnly: !st || !st.running });
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

async function stopLive() {
  if (!S.running) return;
  const sid = S.active.id;
  S.running = false;
  clearInterval(S.loop);
  clearInterval(S.heartbeat);
  $('btnStop').disabled = true;
  $('btnStopTop').hidden = true;
  $('btnStopTop').disabled = true;
  $('btnStart').textContent = '开始监测';
  $('btnStart').disabled = true;
  // 收尾：先把剩余采样用 REST 落盘，再结束会话，避免竞态丢失
  if (S.pending.length) {
    const rest = S.pending.splice(0);
    try { await api(`/api/sessions/${sid}/emotion`, { method: 'POST', body: { samples: rest } }); } catch { /* ignore */ }
  }
  try { await api(`/api/sessions/${sid}/finish`, { method: 'POST' }); } catch (err) { toast(`结束会话失败：${err.message}`, true); }
  stopCamera();
  $('camIdle').hidden = false;
  $('hud').hidden = true;
  $('camBadge').hidden = true;
  S.active = null;
  S.current = null;
  S.lastKnown = null;
  S.faceBox = null;
  S.landmarks = null;
  S.faceBoxes = [];
  S.faceCount = 0;
  S.subjectWaiting = false;
  S.calibrating = false;
  S.glassesBaseline = null;
  S.glasses = false;
  if (S.engine && S.engine.resetSubject) S.engine.resetSubject();
  $('btnStart').disabled = false;
  $('btnStopTop').disabled = false;
  resetLiveUi();
  await showReport(sid, 'live');
}

/* ------------------------------------------------------------------ 实时图表 */
function buildLivePoints(t1) {
  const win = S.winSec === 'all';
  const t0 = win ? 0 : Math.max(0, t1 - 60);
  const span = Math.max(1, t1 - t0);
  // 分箱宽度取 0.5 秒的整数倍，保证 5Hz 采样下不会出现空箱断点
  const bin = Math.max(0.5, Math.ceil((span / 160) * 2) / 2);
  const n = Math.max(1, Math.ceil(span / bin));
  const eb = Array.from({ length: n }, () => ({ probs: null, cnt: 0, int: 0, intCnt: 0 }));
  const hb = Array.from({ length: n }, () => ({ sum: 0, cnt: 0 }));
  for (const s of S.samples) {
    if (s.t < t0 || s.t > t1 + bin) continue;
    const b = Math.min(n - 1, Math.floor((s.t - t0) / bin));
    if (s.probs) {
      const slot = eb[b];
      if (!slot.probs) slot.probs = {};
      for (const k of EMO_KEYS) slot.probs[k] = (slot.probs[k] || 0) + (s.probs[k] || 0);
      slot.cnt += 1;
      slot.int += s.intensity || 0;
      slot.intCnt += 1;
    }
  }
  for (const h of S.hrSamples) {
    if (h.t < t0 || h.t > t1 + bin) continue;
    const b = Math.min(n - 1, Math.floor((h.t - t0) / bin));
    hb[b].sum += h.bpm;
    hb[b].cnt += 1;
  }
  const points = [];
  for (let b = 0; b < n; b++) {
    const t = t0 + b * bin + bin / 2;
    if (t > t1 + bin * 0.5) break;
    let probs = null;
    let intensity = null;
    if (eb[b].cnt) {
      const raw = {}; let s = 0;
      for (const k of EMO_KEYS) { raw[k] = eb[b].probs[k] / eb[b].cnt; s += raw[k]; }
      probs = {};
      for (const k of EMO_KEYS) probs[k] = s ? raw[k] / s : 0;
      intensity = eb[b].intCnt ? eb[b].int / eb[b].intCnt : 0;
    }
    points.push({ t, probs, intensity, bpm: hb[b].cnt ? hb[b].sum / hb[b].cnt : null });
  }
  return { t0, t1, points };
}

function drawLiveChart() {
  const cv = $('liveChart');
  if (S.view !== 'live' || cv.offsetParent === null) return;
  const t1 = S.running ? elapsed() : 0;
  const t0 = S.winSec === 'all' ? 0 : Math.max(0, t1 - 60);
  const { points } = S.running ? buildLivePoints(t1) : { points: [] };
  S.liveCtx = { t0, t1: Math.max(t1, t0 + 1), points };
  drawTimeline(cv, {
    points,
    t0: S.liveCtx.t0,
    t1: S.liveCtx.t1,
    keys: loadFocusKeys(),
    emptyText: S.running ? '正在积累情绪数据…' : '点击“开始监测”后，这里会实时绘制情绪波形',
  });
}

function bindChartHover() {
  const cv = $('liveChart');
  const tip = $('liveTip');
  cv.addEventListener('mousemove', (ev) => {
    if (!S.liveCtx || !S.liveCtx.points.length) { tip.hidden = true; return; }
    const { t0, t1, points } = S.liveCtx;
    const t = xToTime(cv, ev.clientX, t0, t1);
    const pt = nearestPoint(points, t);
    if (!pt) { tip.hidden = true; return; }
    const rows = [];
    if (pt.probs) {
      const sorted = EMO_KEYS.slice().sort((a, b) => pt.probs[b] - pt.probs[a]).slice(0, 3);
      for (const k of sorted) {
        rows.push(`<div class="tt-row"><i style="background:${EMO_COLOR[k]}"></i>${EMO_ZH[k]} ${Math.round(pt.probs[k] * 100)}%</div>`);
      }
      if (pt.intensity != null) rows.push(`<div class="tt-row">强度 ${Math.round(pt.intensity)}%</div>`);
    } else {
      rows.push('<div class="tt-row">无面部数据</div>');
    }
    if (pt.bpm != null) rows.push(`<div class="tt-row"><i style="background:#ff7a8a"></i>心率 ${Math.round(pt.bpm)} bpm</div>`);
    tip.innerHTML = `<div class="tt-t">${fmtTime(pt.t)}</div>${rows.join('')}`;
    const wrap = cv.parentElement.getBoundingClientRect();
    const rect = cv.getBoundingClientRect();
    const pw = rect.width - PAD.l - PAD.r;
    const frac = (pt.t - t0) / Math.max(1e-6, t1 - t0);
    const x = PAD.l + Math.min(1, Math.max(0, frac)) * pw;
    tip.style.left = `${Math.min(rect.width - 70, Math.max(70, x))}px`;
    tip.style.top = `${Math.max(40, ev.clientY - wrap.top - 10)}px`;
    tip.hidden = false;
  });
  cv.addEventListener('mouseleave', () => { $('liveTip').hidden = true; });
}

/* ------------------------------------------------------------------ 备注与事件 */
function addLiveEvent(ev) {
  if (!ev) return;
  if (S.events.some((e) => e.id != null && e.id === ev.id)) return;
  S.events.push(ev);
  S.events.sort((a, b) => a.t - b.t);
  renderLiveEvents();
}

function renderLiveEvents() {
  const ul = $('liveEvents');
  if (!S.events.length) {
    ul.innerHTML = '<li class="ev-empty">还没有事件。峰值与心率骤升会在结束后统一计算，过程中的想法可以随时记备注。</li>';
    return;
  }
  ul.innerHTML = S.events.map((e) => `
    <li><span class="ev-t">${fmtTime(e.t)}</span><i class="ev-d" data-kind="${esc(e.kind)}"></i><span>${esc(e.text)}</span></li>`).join('');
}

async function addNote() {
  const input = $('noteInput');
  const text = input.value.trim();
  if (!text) return;
  if (!S.running || !S.active) { toast('请先开始监测，再添加备注', true); return; }
  try {
    const ev = await api(`/api/sessions/${S.active.id}/notes`, { method: 'POST', body: { text } });
    addLiveEvent(ev);
    input.value = '';
  } catch (err) { toast(`添加备注失败：${err.message}`, true); }
}

/* ------------------------------------------------------------------ 视频分析 */
const VID_SLOW_STEP = 0.2;   // 慢速分析采样间隔（秒），与实时监测的 5 Hz 一致

function applyVidModeUi() {
  const slow = S.vid.mode === 'slow';
  const layout = $('videoLayout');
  if (layout) layout.classList.toggle('slow', slow);
  const seg = $('vidModeSeg');
  if (seg) seg.querySelectorAll('[data-vid-mode]').forEach((b) => {
    const on = b.dataset.vidMode === S.vid.mode;
    b.classList.toggle('active', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const side = $('vidSide');
  if (side) side.hidden = !slow;
  const note = $('vidModeNote');
  if (note) note.textContent = slow
    ? '按原速播放视频，画面里同步显示人脸捕捉、当前情绪与分析曲线，适合仔细看过程'
    : '每 0.5 秒抽一帧，几秒内出结果，适合快速看结论';
  const btn = $('btnAnalyzeVideo');
  if (btn && !S.vid.busy) btn.textContent = slow ? '开始慢速分析' : '开始分析';
  const hasPreview = !$('vidPreviewWrap').hidden;
  const ov = $('vidOverlay');
  if (ov) ov.hidden = !slow || !hasPreview;
  if (!slow || !S.vid.busy) {
    $('vidHud').hidden = true;
    $('vidBadge').hidden = true;
    const mfb = $('vidMultiBadge');
    if (mfb) { mfb.hidden = true; mfb.textContent = ''; }
    const vc = $('vidCalib');
    if (vc) vc.hidden = true;
  }
  if (slow && !S.vid.busy) resetVidSlowUi();
}

function setVidMode(mode) {
  if (S.vid.busy) return;
  S.vid.mode = mode === 'slow' ? 'slow' : 'fast';
  saveVidMode(S.vid.mode);
  applyVidModeUi();
  if (S.vid.mode === 'slow') {
    requestAnimationFrame(() => {
      drawVidOverlay();
      if (S.vid.slow) drawVidChart(S.vid.slow, S.vid.duration);
    });
  }
}

function drawVidChart(st, dur) {
  const cv = $('vidChart');
  if (!cv || cv.offsetParent === null) return;
  drawTimeline(cv, {
    points: st && st.chartPoints ? st.chartPoints : [],
    t0: 0,
    t1: Math.max(0.5, dur || 1),
    keys: loadFocusKeys(),
    emptyText: st && st.running ? '正在积累情绪数据…' : '开始慢速分析后，这里会边播放边绘制情绪曲线',
  });
}

function resetVidSlowUi() {
  $('vidEmoLabel').textContent = '—';
  $('vidEmoPct').innerHTML = '—';
  $('vidEmoSub').textContent = '等待开始';
  $('vidEmoCues').textContent = '点「开始慢速分析」，这里会跟着画面实时显示面部捕捉、当前情绪与面部线索';
  $('vidIntensityBar').style.width = '0%';
  $('vidIntensityVal').textContent = '0%';
  setEmoAccent($('vidEmoCard'), null);
  $('vidChips').querySelectorAll('.emo-chip').forEach((chip) => {
    chip.classList.remove('active');
    chip.querySelector('.v').textContent = '0%';
  });
  $('vidStatTime').textContent = '00:00';
  $('vidStatFrames').textContent = '0';
  $('vidStatFace').textContent = '—';
  $('vidStatTop').textContent = '—';
  $('vidProcNote').textContent = '未开始';
  $('vidHudTime').textContent = '00:00';
  $('vidBadge').textContent = '';
  const mfb = $('vidMultiBadge');
  if (mfb) { mfb.hidden = true; mfb.textContent = ''; }
  const vc = $('vidCalib');
  if (vc) vc.hidden = true;
  drawVidChart(null, 0);
}

/** 慢速分析校准阶段的界面：校准浮层 + 进度 + 多人脸提示 */
function updateVidCalibState(st, sampleCt, dur, pct, msg) {
  const vc = $('vidCalib');
  if (vc) vc.hidden = false;
  updateVidCalibUi(pct, msg);
  $('vidBadge').textContent = '戴眼镜校准中…';
  $('vidEmoSub').textContent = '戴眼镜校准中…';
  $('vidEmoCues').textContent = '请保持表情放松、正视镜头；完成校准后开始记录';
  $('vidHudTime').textContent = fmtTime(sampleCt);
  $('vidProgressFill').style.width = `${Math.min(100, Math.round(pct))}%`;
  $('vidStatus').textContent = `戴眼镜校准中 ${Math.round(pct)}% · ${fmtTime(sampleCt)} / ${fmtTime(dur)}`;
  syncMultiBadge($('vidMultiBadge'), st.faceCount || 0, !!st.subjectWaiting);
  drawVidChart(st, dur);
  drawVidOverlay();
}

function resetVideoSelection(clearFile = true) {
  if (clearFile) {
    if (S.vid.url) URL.revokeObjectURL(S.vid.url);
    S.vid.file = null;
    S.vid.url = null;
    S.vid.duration = 0;
    const oldSlow = S.vid.slow;
    if (oldSlow && oldSlow.raf) cancelAnimationFrame(oldSlow.raf);
    S.vid.slow = null;
    $('videoFile').value = '';
    $('dzTitle').textContent = '把视频拖进来，或点击选择文件';
    $('vidPreviewWrap').hidden = true;
    $('vidActions').hidden = true;
    $('vidProgress').hidden = true;
    $('vidStatus').textContent = '';
    $('vidHud').hidden = true;
    $('vidBadge').hidden = true;
    $('vidOverlay').hidden = true;
    const mfb = $('vidMultiBadge');
    if (mfb) { mfb.hidden = true; mfb.textContent = ''; }
    const vc = $('vidCalib');
    if (vc) vc.hidden = true;
    const stage = $('vidStage');
    if (stage) stage.style.removeProperty('aspect-ratio');
    const v = $('vidPreview');
    try { v.pause(); } catch { /* ignore */ }
    if (v.getAttribute('src')) { v.removeAttribute('src'); try { v.load(); } catch { /* ignore */ } }
    $('btnAnalyzeVideo').disabled = true;
    resetVidSlowUi();
    applyVidModeUi();
  }
}

function onVideoPicked(file) {
  if (!file || S.vid.busy) return;
  if (S.engine && S.engine.resetSubject) S.engine.resetSubject();
  S.vid.lastRun = null;
  const okType = file.type.startsWith('video/') || /\.(mp4|webm|mov|mkv|m4v)$/i.test(file.name);
  if (!okType) { toast('请选择视频文件（mp4 / webm / mov）', true); return; }
  if (S.vid.url) URL.revokeObjectURL(S.vid.url);
  const oldSlow = S.vid.slow;
  if (oldSlow && oldSlow.raf) cancelAnimationFrame(oldSlow.raf);
  S.vid.slow = null;
  S.vid.file = file;
  S.vid.url = URL.createObjectURL(file);
  S.vid.duration = 0;
  const v = $('vidPreview');
  v.src = S.vid.url;
  v.load();
  $('dzTitle').textContent = `已选择：${file.name}`;
  $('vidPreviewWrap').hidden = true;
  $('vidActions').hidden = false;
  $('vidProgress').hidden = true;
  $('vidStatus').textContent = '';
  $('vidHud').hidden = true;
  $('vidBadge').hidden = true;
  $('vidOverlay').hidden = true;
  const mfbPick = $('vidMultiBadge');
  if (mfbPick) { mfbPick.hidden = true; mfbPick.textContent = ''; }
  const vcPick = $('vidCalib');
  if (vcPick) vcPick.hidden = true;
  $('btnAnalyzeVideo').disabled = true;
  resetVidSlowUi();
  v.onloadedmetadata = () => {
    S.vid.duration = v.duration || 0;
    const stage = $('vidStage');
    if (stage) {
      if (v.videoWidth && v.videoHeight) stage.style.aspectRatio = `${v.videoWidth} / ${v.videoHeight}`;
      else stage.style.aspectRatio = '16 / 9';
    }
    $('vidPreviewWrap').hidden = false;
    $('vidInfo').textContent = `${file.name} · ${fmtTime(S.vid.duration)} · ${(file.size / 1048576).toFixed(1)} MB`;
    $('btnAnalyzeVideo').disabled = !S.vid.duration;
    applyVidModeUi();
    requestAnimationFrame(() => drawVidOverlay());
  };
  v.onerror = () => {
    toast('浏览器无法解码这个视频，建议先转成 H.264 编码的 mp4', true);
  };
}

function seekTo(video, t) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; video.removeEventListener('seeked', finish); resolve(); };
    video.addEventListener('seeked', finish);
    try { video.currentTime = t; } catch { finish(); }
    setTimeout(finish, 1600);
  });
}
const nextFrame = () => new Promise((r) => requestAnimationFrame(() => r()));

function analyzeVideo() {
  if (S.vid.mode === 'slow') return analyzeVideoSlow();
  return analyzeVideoFast();
}

/* ---------- 快速识别：每 0.5 秒抽一帧，尽快出结论 ---------- */
async function analyzeVideoFast() {
  if (S.vid.busy || !S.vid.file || !S.vid.duration) return;
  if (!S.engineReady) { toast('模型还在加载，请稍等几秒', true); return; }
  const seg = S.segCtlVideo ? S.segCtlVideo.get() : { value: null };
  if (seg.error) { toast(seg.error, true); return; }
  const v = $('vidPreview');
  const oldSlow = S.vid.slow;
  if (oldSlow && oldSlow.raf) cancelAnimationFrame(oldSlow.raf);
  S.vid.slow = null;
  S.vid.busy = true;
  $('btnAnalyzeVideo').disabled = true;
  $('btnClearVideo').disabled = true;
  $('vidOverlay').hidden = true;
  $('vidHud').hidden = true;
  $('vidBadge').hidden = true;
  const mfb = $('vidMultiBadge');
  if (mfb) { mfb.hidden = true; mfb.textContent = ''; }
  const vc = $('vidCalib');
  if (vc) vc.hidden = true;
  v.pause();
  S.engine.resetSubject();

  const glassesOn = loadGlassesPref();
  let calibrating = glassesOn && S.vid.duration >= GLASSES_VIDEO_MIN_SEC;
  let baseline = null;
  let calFeats = [];
  let calBuf = [];
  let maxFaceCount = 0;
  let scoredFrames = 0;
  let sid = null;
  try {
    const sess = await api('/api/sessions', { method: 'POST', body: { mode: 'video', name: S.vid.file.name.replace(/\.[^.]+$/, ''), segment_sec: seg.value } });
    sid = sess.id;
    const step = loadPowerSave() ? 1.0 : 0.5;
    const duration = S.vid.duration;
    const n = Math.max(1, Math.ceil(duration / step));
    let smoother = createSmoother();
    const buf = [];
    let lastFaceT = -99;
    // 用离屏画布抓帧，保证 seeked 后的画面稳定可读
    const grab = document.createElement('canvas');
    const gw = Math.min(960, v.videoWidth || 640);
    const gh = Math.max(1, Math.round(gw * (v.videoHeight || 360) / (v.videoWidth || 640)));
    grab.width = gw; grab.height = gh;
    const gctx = grab.getContext('2d', { willReadFrequently: true });
    $('vidProgress').hidden = false;
    let lastUi = 0;

    const resetSmoother = () => { smoother = createSmoother(); };
    const sampleFrom = (tRaw, res) => {
      if (res && res.face) {
        if (res.subjectChanged) resetSmoother();
        scoredFrames += 1;
        lastFaceT = tRaw;
        const score = scoreBlendshapes(res.cats, smoother, step, { glasses: glassesOn, baseline });
        return { t: Number(tRaw.toFixed(2)), probs: score.probs, label: score.label, intensity: score.intensity, face: 1 };
      }
      if (tRaw - lastFaceT > 1.0) {
        smoother.probs = null;
        smoother.intensity = null;
        smoother.feat = null;
        smoother.cueCount = null;
      }
      return { t: Number(tRaw.toFixed(2)), probs: null, label: null, intensity: 0, face: 0 };
    };
    // 用前 2.5 秒内抓到的人脸特征求平均作为中性基线，再按时间顺序回放这段时间的采样
    const flushCalibration = () => {
      baseline = calFeats.length >= GLASSES_CAL_MIN_FRAMES ? baselineFromFeatures(calFeats) : null;
      calibrating = false;
      const items = calBuf.splice(0);
      calFeats = [];
      if (items.length) {
        resetSmoother();
        lastFaceT = -99;
        for (const item of items) buf.push(sampleFrom(item.tRaw, item.res));
      }
    };

    for (let i = 0; i < n; i++) {
      const tRaw = i * step;
      const t = Math.min(tRaw, Math.max(0, duration - 0.05));
      await seekTo(v, t);
      await nextFrame();
      await nextFrame();
      gctx.drawImage(v, 0, 0, gw, gh);
      const res = S.engine.detect(grab, Math.round(tRaw * 1000) + 16);
      if (res && res.faceCount) maxFaceCount = Math.max(maxFaceCount, res.faceCount);

      if (calibrating) {
        if (tRaw < GLASSES_CAL_MS / 1000 - 1e-6) {
          calBuf.push({ tRaw, res });
          if (res && res.face) calFeats.push(featuresFromBlendshapes(res.cats));
          const now = performance.now();
          if (now - lastUi > 120 || i === n - 1) {
            lastUi = now;
            const pct = ((i + 1) / n) * 100;
            $('vidProgressFill').style.width = `${pct}%`;
            $('vidStatus').textContent = `戴眼镜校准中：正在采集前 ${GLASSES_CAL_MS / 1000} 秒中性表情基线…（${Math.round(pct)}%）`;
            await sleep(0);
          }
          continue;
        }
        flushCalibration();
      }

      buf.push(sampleFrom(tRaw, res));
      if (buf.length >= 120) {
        await api(`/api/sessions/${sid}/emotion`, { method: 'POST', body: { samples: buf.splice(0) } });
      }
      const now = performance.now();
      if (now - lastUi > 120 || i === n - 1) {
        lastUi = now;
        const pct = ((i + 1) / n) * 100;
        $('vidProgressFill').style.width = `${pct}%`;
        $('vidStatus').textContent = `分析中 ${Math.round(pct)}% · ${fmtTime(t)} / ${fmtTime(duration)}`
          + (glassesOn ? (baseline ? ' · 已应用眼镜基线' : ' · 眼镜降权') : '');
        await sleep(0);
      }
    }
    if (calibrating) flushCalibration();
    if (buf.length) await api(`/api/sessions/${sid}/emotion`, { method: 'POST', body: { samples: buf.splice(0) } });
    await api(`/api/sessions/${sid}/finish`, { method: 'POST' });
    S.vid.lastRun = { mode: 'fast', glasses: glassesOn, baseline: !!baseline, multiMax: maxFaceCount, frames: n, samples: scoredFrames };
    $('vidProgressFill').style.width = '100%';
    $('vidStatus').textContent = '分析完成，正在生成报告…';
    S.vid.busy = false;
    resetVideoSelection(true);
    await showReport(sid, 'video');
    toast(maxFaceCount > 1 ? '视频分析完成（多人画面已锁定主体）' : '视频分析完成');
  } catch (err) {
    toast(`视频分析失败：${err.message || err}`, true);
    $('vidStatus').textContent = `分析失败：${err.message || err}`;
    if (sid) { try { await api(`/api/sessions/${sid}/finish`, { method: 'POST' }); } catch { /* ignore */ } }
  } finally {
    S.vid.busy = false;
    $('btnAnalyzeVideo').disabled = false;
    $('btnClearVideo').disabled = false;
  }
}

/* ---------- 慢速分析：原速播放视频，边播边显示面部捕捉与实时看板 ---------- */
function updateVidSlowUi(st, ct, dur) {
  const c = st.current || (st.faceLost ? st.lastKnown : null);
  const live = !!st.current && !st.faceLost;
  const card = $('vidEmoCard');
  if (!c) {
    setEmoAccent(card, null);
    $('vidEmoLabel').textContent = '—';
    $('vidEmoPct').textContent = '—';
    $('vidEmoSub').textContent = st.faceLost ? '未检测到人脸' : '识别中…';
    $('vidEmoCues').textContent = st.faceLost ? '画面里暂时没有找到人脸' : '正在读取面部特征…';
    $('vidIntensityBar').style.width = '0%';
    $('vidIntensityVal').textContent = '0%';
    $('vidChips').querySelectorAll('.emo-chip').forEach((chip) => {
      chip.classList.remove('active');
      chip.querySelector('.v').textContent = '0%';
    });
    $('vidBadge').textContent = st.faceLost ? '未检测到人脸' : '识别中…';
  } else {
    const label = c.label;
    setEmoAccent(card, EMO_COLOR[label] || null);
    $('vidEmoLabel').textContent = EMO_ZH[label] || label;
    $('vidEmoPct').innerHTML = `${Math.round(c.probs[label] * 100)}<small>%</small>`;
    $('vidEmoSub').textContent = live ? (S.metaDesc[label] || '') : '未检测到人脸 · 保持上一次结果';
    $('vidEmoCues').textContent = c.cues;
    $('vidIntensityBar').style.width = `${Math.min(100, c.intensity)}%`;
    $('vidIntensityVal').textContent = `${Math.round(c.intensity)}%`;
    for (const k of EMO_KEYS) {
      const chip = $('vidChips').querySelector(`.emo-chip[data-key="${k}"]`);
      chip.classList.toggle('active', live && k === label);
      chip.querySelector('.v').textContent = `${Math.round((c.probs[k] || 0) * 100)}%`;
    }
    $('vidBadge').textContent = live ? '已锁定人脸 · 慢速分析' : '未检测到人脸 · 保持上一次结果';
  }
  $('vidHudTime').textContent = fmtTime(ct);
  $('vidStatTime').textContent = fmtTime(ct);
  $('vidStatFrames').textContent = String(st.frames);
  $('vidStatFace').textContent = st.frames ? `${Math.round((st.faceFrames / st.frames) * 100)}%` : '—';
  const top = Object.keys(st.counts).sort((a, b) => st.counts[b] - st.counts[a])[0];
  $('vidStatTop').textContent = top ? EMO_ZH[top] : '—';
  $('vidProcNote').textContent = `${st.samples.length} 帧采样`;
  syncMultiBadge($('vidMultiBadge'), st.faceCount || 0, !!st.subjectWaiting);
  drawVidChart(st, dur);
}

async function analyzeVideoSlow() {
  if (S.vid.busy || !S.vid.file || !S.vid.duration) return;
  if (!S.engineReady) { toast('模型还在加载，请稍等几秒', true); return; }
  const seg = S.segCtlVideo ? S.segCtlVideo.get() : { value: null };
  if (seg.error) { toast(seg.error, true); return; }
  const v = $('vidPreview');
  const oldSlow = S.vid.slow;
  if (oldSlow && oldSlow.raf) cancelAnimationFrame(oldSlow.raf);
  S.vid.busy = true;
  $('btnAnalyzeVideo').disabled = true;
  $('btnClearVideo').disabled = true;
  $('btnAnalyzeVideo').textContent = '慢速分析中…';
  S.engine.resetSubject();
  const glassesOn = loadGlassesPref();
  const skipCal = !glassesOn || S.vid.duration < GLASSES_VIDEO_MIN_SEC;
  let sid = null;
  const st = {
    sid: null, running: false, raf: 0, finishing: false,
    smoother: createSmoother(), samples: [], chartPoints: [], buf: [], flushChain: Promise.resolve(),
    frames: 0, faceFrames: 0, counts: {}, lastSampleT: -1, lastScoreT: 0,
    lastFaceWall: 0, faceLost: false, faceBox: null, landmarks: null,
    faceBoxes: [], faceCount: 0, subjectWaiting: false, multiMax: 0,
    current: null, lastKnown: null, lastUi: 0, lastProgUi: 0,
    glasses: glassesOn, baseline: null,
    calibrating: glassesOn && !skipCal, calFeats: [],
  };
  try {
    const sess = await api('/api/sessions', { method: 'POST', body: { mode: 'video', name: S.vid.file.name.replace(/\.[^.]+$/, ''), segment_sec: seg.value } });
    sid = sess.id;
    st.sid = sid;
    S.vid.slow = st;
      resetVidSlowUi();
    $('vidEmoSub').textContent = '分析中…';
    $('vidEmoCues').textContent = '正在读取面部特征…';
    $('vidBadge').textContent = '识别中…';
    $('vidBadge').hidden = false;
    $('vidHud').hidden = false;
    $('vidOverlay').hidden = false;
    $('vidProgress').hidden = false;
    $('vidProgressFill').style.width = '0%';
    const vcSlow = $('vidCalib');
    if (vcSlow) vcSlow.hidden = !st.calibrating;
    const mfbSlow = $('vidMultiBadge');
    if (mfbSlow) { mfbSlow.hidden = true; mfbSlow.textContent = ''; }
    v.pause();
    v.muted = true;
    await seekTo(v, 0);
    await nextFrame();
    st.running = true;
    await v.play();
    st.raf = requestAnimationFrame(slowVideoTick);
  } catch (err) {
    if (st.raf) cancelAnimationFrame(st.raf);
    st.running = false;
    if (S.vid.slow === st) S.vid.slow = null;
    toast(`视频分析失败：${err.message || err}`, true);
    $('vidStatus').textContent = `分析失败：${err.message || err}`;
    if (sid) { try { await api(`/api/sessions/${sid}/finish`, { method: 'POST' }); } catch { /* ignore */ } }
    S.vid.busy = false;
    $('btnAnalyzeVideo').disabled = false;
    $('btnClearVideo').disabled = false;
    applyVidModeUi();
  }
}

function slowVideoTick() {
  const st = S.vid.slow;
  if (!st || !st.running) return;
  const v = $('vidPreview');
  const dur = S.vid.duration || v.duration || 0;
  const now = performance.now();
  let ct = v.currentTime || 0;

  // 每 0.2 秒（5 Hz）对当前播放画面做一次人脸检测与打分；检测期间先把视频停住，
  // 避免 GPU / CPU 较慢时画面在推理期间继续跑远而漏掉采样（GPU 下暂停只有十几毫秒）。
  const slowStep = loadPowerSave() ? 0.4 : VID_SLOW_STEP;
  const due = ct - st.lastSampleT >= slowStep - 0.005 || (v.ended && ct >= st.lastSampleT);
  if (due) {
    const reachedEnd = v.ended || (dur > 0 && ct >= dur - 0.03);
    const wasPlaying = !v.paused;
    if (wasPlaying) { try { v.pause(); } catch { /* ignore */ } }
    const sampleCt = v.currentTime || ct;
    st.lastSampleT = sampleCt;
    let res = null;
    try { res = S.engine.detect(v, Math.round(sampleCt * 1000) + 16); } catch { res = null; }
    if (res) {
      st.faceBoxes = res.boxes || [];
      st.faceCount = res.faceCount || 0;
      st.subjectWaiting = !!res.waiting;
      st.multiMax = Math.max(st.multiMax, st.faceCount);
    }

    // 戴眼镜模式：先用视频前 2.5 秒采集基线，这段时间不写入样本
    if (st.calibrating) {
      if (sampleCt < GLASSES_CAL_MS / 1000 - 0.05) {
        if (res && res.face) {
          st.lastFaceWall = now;
          st.faceLost = false;
          st.faceBox = res.box;
          st.landmarks = res.landmarks;
          st.calFeats.push(featuresFromBlendshapes(res.cats));
        } else if (now - st.lastFaceWall > 700) {
          st.faceLost = true;
          st.faceBox = null;
          st.landmarks = null;
        }
        const pct = Math.min(100, (sampleCt / (GLASSES_CAL_MS / 1000)) * 100);
        const msg = (res && res.face)
          ? '请保持表情放松、正视镜头'
          : '未检测到人脸，请确认画面里有清晰人脸';
        updateVidCalibState(st, sampleCt, dur, pct, msg);
        if (reachedEnd || v.ended || (dur > 0 && sampleCt >= dur - 0.03)) { finishSlowAnalysis(st); return; }
        if (wasPlaying) {
          const pr = v.play();
          if (pr && typeof pr.catch === 'function') pr.catch(() => {});
        }
        st.raf = requestAnimationFrame(slowVideoTick);
        return;
      }
      st.baseline = st.calFeats.length >= GLASSES_CAL_MIN_FRAMES ? baselineFromFeatures(st.calFeats) : null;
      st.calibrating = false;
      st.calFeats = [];
      st.smoother = createSmoother();
      st.lastScoreT = 0;
      st.lastFaceWall = 0;
      const vc = $('vidCalib');
      if (vc) vc.hidden = true;
      toast(st.baseline ? '戴眼镜基线校准完成' : '眼镜校准样本不足，已使用默认基线');
    }

    st.frames += 1;
    if (res && res.face) {
      if (res.subjectChanged) { st.smoother = createSmoother(); st.lastScoreT = 0; }
      st.lastFaceWall = now;
      st.faceLost = false;
      const dt = Math.min(1, Math.max(0.05, st.lastScoreT ? (now - st.lastScoreT) / 1000 : slowStep));
      st.lastScoreT = now;
      const score = scoreBlendshapes(res.cats, st.smoother, dt, { glasses: st.glasses, baseline: st.baseline });
      st.current = score;
      st.lastKnown = score;
      st.faceBox = res.box;
      st.landmarks = res.landmarks;
      st.faceFrames += 1;
      st.counts[score.label] = (st.counts[score.label] || 0) + 1;
      const sample = { t: Number(sampleCt.toFixed(2)), probs: score.probs, label: score.label, intensity: score.intensity, face: 1 };
      st.samples.push(sample);
      st.chartPoints.push({ t: sample.t, probs: sample.probs, bpm: null });
      st.buf.push(sample);
    } else {
      if (now - st.lastFaceWall > 700) {
        st.faceLost = true;
        st.faceBox = null;
        st.landmarks = null;
      }
      const sample = { t: Number(sampleCt.toFixed(2)), probs: null, label: null, intensity: 0, face: 0 };
      st.samples.push(sample);
      st.chartPoints.push({ t: sample.t, probs: null, bpm: null });
      st.buf.push(sample);
    }
    if (st.buf.length >= 120) {
      const batch = st.buf.splice(0);
      const target = st.sid;
      st.flushChain = st.flushChain
        .then(() => api(`/api/sessions/${target}/emotion`, { method: 'POST', body: { samples: batch } }))
        .catch(() => {});
    }
    st.lastUi = now;
    updateVidSlowUi(st, sampleCt, dur);
    if (reachedEnd || v.ended || (dur > 0 && sampleCt >= dur - 0.03)) {
      finishSlowAnalysis(st);
      return;
    }
    if (wasPlaying) {
      const pr = v.play();
      if (pr && typeof pr.catch === 'function') pr.catch(() => {});
    }
  }

  // 每一帧都刷新画面叠加（关键点 / 光环 / 情绪气泡）与进度
  drawVidOverlay();
  ct = v.currentTime || 0;
  if (now - st.lastProgUi > 100) {
    st.lastProgUi = now;
    const pct = dur > 0 ? Math.min(100, (ct / dur) * 100) : 0;
    $('vidProgressFill').style.width = `${pct}%`;
    $('vidHudTime').textContent = fmtTime(ct);
    if (!st.calibrating) $('vidStatus').textContent = `慢速分析中 ${Math.round(pct)}% · ${fmtTime(ct)} / ${fmtTime(dur)}`;
  }

  if (v.ended || (dur > 0 && ct >= dur - 0.03)) {
    finishSlowAnalysis(st);
    return;
  }
  st.raf = requestAnimationFrame(slowVideoTick);
}

async function finishSlowAnalysis(st) {
  if (st.finishing) return;
  st.finishing = true;
  st.running = false;
  if (st.raf) cancelAnimationFrame(st.raf);
  st.raf = 0;
  const v = $('vidPreview');
  try { v.pause(); } catch { /* ignore */ }
  $('vidProgressFill').style.width = '100%';
  $('vidStatus').textContent = '分析完成，正在生成报告…';
  updateVidSlowUi(st, S.vid.duration, S.vid.duration);
  try {
    if (st.buf.length) {
      const batch = st.buf.splice(0);
      const target = st.sid;
      st.flushChain = st.flushChain.then(() => api(`/api/sessions/${target}/emotion`, { method: 'POST', body: { samples: batch } }));
    }
    await st.flushChain;
    await api(`/api/sessions/${st.sid}/finish`, { method: 'POST' });
  } catch (err) {
    toast(`视频分析失败：${err.message || err}`, true);
    $('vidStatus').textContent = `分析失败：${err.message || err}`;
    S.vid.busy = false;
    $('btnAnalyzeVideo').disabled = false;
    $('btnClearVideo').disabled = false;
    applyVidModeUi();
    return;
  }
  S.vid.lastRun = { mode: 'slow', glasses: st.glasses, baseline: !!st.baseline, multiMax: st.multiMax, frames: st.frames, samples: st.samples.length };
  S.vid.busy = false;
  resetVideoSelection(true);
  await showReport(st.sid, 'video');
  toast(st.multiMax > 1 ? '慢速分析完成（多人画面已锁定主体）' : '慢速分析完成');
}

/* ------------------------------------------------------------------ 历史记录 */
async function loadHistory() {
  const list = $('historyList');
  try {
    const { sessions } = await api('/api/sessions');
    if (!sessions.length) {
      list.innerHTML = '';
      $('historyEmpty').hidden = false;
      return;
    }
    $('historyEmpty').hidden = true;
    list.innerHTML = sessions.map((s) => {
      const open = !s.ended_at;
      const dur = open ? '进行中' : fmtTime(Math.max(0, s.ended_at - s.started_at));
      const date = new Date(s.started_at * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
      const top = s.top_label ? EMO_ZH[s.top_label] || s.top_label : '—';
      const segTxt = s.segment_sec ? ` · 分段每 ${segLabel(s.segment_sec)}` : ' · 分段自动';
      return `
      <div class="h-item">
        <div>
          <div class="h-name">${esc(s.name)}
            <span class="tag ${s.mode === 'video' ? 'video' : 'live'}">${s.mode === 'video' ? '视频分析' : '实时监测'}</span>
            ${open ? '<span class="tag open">进行中</span>' : ''}
          </div>
          <div class="h-sub">${date} · 时长 ${dur}${segTxt}</div>
        </div>
        <div class="h-stats">
          <span>主导 <b>${esc(top)}</b></span>
          <span>强度 <b>${s.avg_intensity != null ? Math.round(s.avg_intensity) + '%' : '—'}</b></span>
          <span>心率 <b>${s.avg_bpm != null ? Math.round(s.avg_bpm) + ' bpm' : '—'}</b></span>
        </div>
        <div class="h-actions">
          <button class="btn sm" data-action="open" data-id="${s.id}">查看报告</button>
          <button class="btn sm ghost" data-action="del" data-id="${s.id}">删除</button>
        </div>
      </div>`;
    }).join('');
  } catch (err) {
    toast(`加载历史失败：${err.message}`, true);
  }
}

async function deleteSession(sid) {
  if (!window.confirm('确定删除这条会话记录？删除后无法恢复。')) return;
  try {
    await api(`/api/sessions/${sid}`, { method: 'DELETE' });
    toast('已删除');
    if (S.view === 'report') showView('history');
    else loadHistory();
  } catch (err) { toast(`删除失败：${err.message}`, true); }
}

/* ------------------------------------------------------------------ 报告 */
async function showReport(sid, from) {
  try {
    const data = await api(`/api/sessions/${sid}/analysis${analysisQuery()}`);
    S.report = { id: sid, data, from: from || (S.view === 'report' ? S.report?.from : S.view) || 'history' };
    renderReport(data);
    showView('report');
  } catch (err) {
    toast(`加载报告失败：${err.message}`, true);
  }
}

function renderReport(data) {
  const s = data.session;
  const a = data.emotion;
  const hr = data.hr;
  const cp = data.coupling;
  const date = new Date(s.started_at * 1000).toLocaleString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
  const top = a.dominant ? (EMO_ZH[a.dominant] || a.dominant) : '—';
  const topShare = a.dominant ? Math.round((a.distribution[a.dominant] || 0)) : 0;
  const intMean = a.intensity.mean != null ? Math.round(a.intensity.mean) : null;
  const intMax = a.intensity.max != null ? Math.round(a.intensity.max) : null;

  const distSorted = EMO_KEYS.slice().sort((x, y) => (a.distribution[y] || 0) - (a.distribution[x] || 0));
  const distHtml = distSorted.map((k) => {
    const v = a.distribution[k] || 0;
    return `<div class="dist-row" style="--c:${EMO_COLOR[k]}">
      <span>${EMO_ZH[k]}</span>
      <div class="bar"><i style="width:${Math.min(100, v)}%"></i></div>
      <span class="dv">${v.toFixed(1)}%</span>
    </div>`;
  }).join('');

  // 情绪分段：固定窗口（每 N 秒/分钟一段）或自动（按主导情绪变化 + 短段合并）
  const segMeta = data.segmentation || { mode: s.segment_sec ? 'fixed' : 'auto', window_sec: s.segment_sec };
  const isFixed = segMeta.mode === 'fixed';
  const segs = a.segments || [];
  const segColor = (lab) => EMO_COLOR[lab] || '#8a98a6';
  let segBody;
  if (isFixed) {
    segBody = segs.length ? `<div class="win-list">${segs.map((seg) => `
      <div class="win-row">
        <span class="win-t">${fmtTime(seg.t0)}–${fmtTime(seg.t1)}</span>
        <span class="win-l"><i style="background:${segColor(seg.label)}"></i>${EMO_ZH[seg.label] || seg.label}</span>
        <div class="bar"><i style="width:${Math.min(100, (seg.p || 0) * 100)}%;background:${segColor(seg.label)}"></i></div>
        <span class="win-v">${Math.round((seg.p || 0) * 100)}%</span>
        <span class="win-i">${seg.intensity != null ? `强度 ${Math.round(seg.intensity)}` : ''}</span>
      </div>`).join('')}</div>` : '<div class="empty" style="padding:18px">这段时间没有采集到面部数据，无法分段。</div>';
  } else {
    segBody = segs.length ? `<div class="seg-strip">${segs.slice(0, 30).map((seg) => `
      <span class="seg-pill"><i style="background:${segColor(seg.label)}"></i>${fmtTime(seg.t0)}–${fmtTime(seg.t1)} ${EMO_ZH[seg.label] || seg.label} ${Math.round((seg.p || 0) * 100)}%</span>`).join('')}${segs.length > 30 ? `<span class="seg-pill">… 其余 ${segs.length - 30} 段</span>` : ''}</div>` : '<div class="empty" style="padding:18px">这段会话没有可用的情绪分段。</div>';
  }
  const segNote = isFixed
    ? `固定窗口：每 ${segMeta.window_label || segLabel(segMeta.window_sec)}统计一次，共 ${segs.length} 段`
    : '自动模式：按主导情绪变化连续分段（短段合并）';

  const events = (data.events || []);
  const evHtml = events.length ? events.map((e) => `
    <div class="ev-item" data-kind="${esc(e.kind)}">
      <span class="ev-t">${fmtTime(e.t)}</span>
      <span class="ev-type">${KIND_ZH[e.kind] || esc(e.kind)}</span>
      <span class="ev-text">${esc(e.text)}</span>
    </div>`).join('') : '<div class="empty" style="padding:18px">没有检测到显著事件。</div>';

  const summary = data.summary || '本次没有采集到有效样本。';
  const summaryStyle = data.summary_style || loadSummaryStyle();

  $('reportRoot').innerHTML = `
  <div class="report">
    <div class="report-head">
      <div>
        <div class="report-title">${esc(s.name)}</div>
        <div class="report-sub">${s.mode === 'video' ? '视频离线分析' : '实时监测'} · ${date} · 时长 ${fmtTime(data.duration)}</div>
      </div>
      <div class="report-btns">
        <button class="btn sm ghost" data-action="back">← 返回</button>
        <button class="btn sm" data-action="csv">导出 CSV</button>
        <button class="btn sm" data-action="json">导出 JSON</button>
        <button class="btn sm danger" data-action="del">删除</button>
      </div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>总结 <span class="card-note">仅供娱乐与自我观察，自动生成</span></span>
        <div class="summary-style-seg" role="group" aria-label="总结风格">
          <button type="button" data-style="simple" class="${summaryStyle === 'simple' ? 'active' : ''}">生活化</button>
          <button type="button" data-style="detailed" class="${summaryStyle === 'detailed' ? 'active' : ''}">详细统计</button>
        </div>
      </div>
      <div class="summary-box">${esc(summary)}</div>
      <p class="disclaimer" style="margin:10px 2px 0">${esc(data.disclaimer || '')}</p>
    </div>

    <div class="r-grid">
      <div class="stat"><span>监测时长</span><b>${fmtTime(data.duration)}</b></div>
      <div class="stat"><span>主导情绪</span><b>${esc(top)}</b>${a.dominant ? `<small>${topShare}%</small>` : ''}</div>
      <div class="stat"><span>情绪强度</span><b>${intMean != null ? intMean + '%' : '—'}</b>${intMax != null ? `<small>峰值 ${intMax}%</small>` : ''}</div>
      <div class="stat"><span>情绪切换</span><b>${a.switches}</b><small>次</small></div>
      <div class="stat"><span>平均心率</span><b>${hr ? Math.round(hr.mean) : '—'}</b>${hr ? '<small>bpm</small>' : ''}</div>
      <div class="stat"><span>心率区间</span><b>${hr ? `${Math.round(hr.min)}–${Math.round(hr.max)}` : '—'}</b>${hr ? '<small>bpm</small>' : ''}</div>
      <div class="stat"><span>强度 × 心率相关</span><b>${cp && cp.corr != null ? cp.corr.toFixed(2) : '—'}</b>${cp && cp.lag_sec != null ? `<small>滞后 ${cp.lag_sec}s</small>` : ''}</div>
      <div class="stat"><span>情绪采样点</span><b>${a.samples}</b><small>个</small></div>
    </div>

    <div class="card">
      <div class="card-title">
        <span>情绪时间轴 <span class="card-note">堆叠面积为所选情绪占比（相对全部 8 类）${hr ? '，折线为心率' : ''}，虚线为情绪峰值</span></span>
      </div>
      <div id="reportEmoFilter" data-emo-filter></div>
      <canvas id="reportChart" class="report-canvas"></canvas>
      <div class="legend" id="reportLegend" data-hr="${hr ? '1' : '0'}">${legendHtml(!!hr)}</div>
    </div>

    <div class="card">
      <div class="card-title"><span>情绪分布</span><span class="card-note">按采样点平均占比</span></div>
      <div class="dist-list">${distHtml}</div>
    </div>

    <div class="card" id="segCard">
      <div class="card-title">
        <span>情绪分段 <span class="card-note">${segNote}</span></span>
        <div id="segCtlReport"></div>
      </div>
      ${segBody}
    </div>

    <div class="card">
      <div class="card-title"><span>事件与备注</span><span class="card-note">情绪峰值、心率骤升、情绪−心率同步上升与手动备注</span></div>
      <div class="ev-table">${evHtml}</div>
    </div>

    <div class="card">
      <div class="card-title"><span>会话笔记</span><span class="card-note">给自己的复盘备注，会自动保存</span></div>
      <div class="note-edit">
        <textarea id="reportNotes" placeholder="记录当时的场景、想法或复盘：例如“问到项目难点时明显紧张”">${esc(s.notes || '')}</textarea>
        <button class="btn sm" id="btnSaveNotes">保存笔记</button>
      </div>
    </div>
  </div>`;

  $('btnSaveNotes').addEventListener('click', async () => {
    const notes = $('reportNotes').value;
    try {
      await api(`/api/sessions/${s.id}`, { method: 'PATCH', body: { notes } });
      if (S.report) S.report.data.session.notes = notes;
      toast('笔记已保存');
    } catch (err) { toast(`保存失败：${err.message}`, true); }
  });

  mountSegControl($('segCtlReport'), {
    value: s.segment_sec != null ? Number(s.segment_sec) : null,
    compact: true,
    onChange: changeReportSegment,
  });
  mountEmoFilter($('reportEmoFilter'));

  // 统一用 onclick 赋值，避免重复渲染时叠加监听器
  $('reportRoot').onclick = onReportClick;
  requestAnimationFrame(drawReportChart);
}

/** 报告页里切换分段窗口：写回会话后重新取分析并原地重绘（保持滚动位置）。 */
async function changeReportSegment(v) {
  if (!S.report) return;
  const sid = S.report.id;
  try {
    await api(`/api/sessions/${sid}`, { method: 'PATCH', body: { segment_sec: v } });
    const y = window.scrollY;
    const data = await api(`/api/sessions/${sid}/analysis${analysisQuery()}`);
    S.report.data = data;
    renderReport(data);
    window.scrollTo(0, y);
    toast(v ? `情绪分段已改为每 ${segLabel(v)} 一段` : '情绪分段已恢复为自动（按情绪变化）');
  } catch (err) {
    toast(`更新分段失败：${err.message}`, true);
  }
}

async function onReportClick(ev) {
  if (!S.report) return;
  const styleBtn = ev.target.closest('[data-style]');
  if (styleBtn) {
    const style = styleBtn.dataset.style === 'detailed' ? 'detailed' : 'simple';
    saveSummaryStyle(style);
    try {
      const y = window.scrollY;
      const data = await api(`/api/sessions/${S.report.id}/analysis${analysisQuery()}`);
      S.report.data = data;
      renderReport(data);
      window.scrollTo(0, y);
      toast(style === 'simple' ? '总结已切换为生活化口吻' : '总结已切换为详细统计口径');
    } catch (err) { toast(`切换总结失败：${err.message}`, true); }
    return;
  }
  const btn = ev.target.closest('[data-action]');
  if (!btn) return;
  const action = btn.dataset.action;
  const id = S.report.id;
  if (action === 'back') {
    const back = S.report.from === 'live' ? 'live' : S.report.from === 'video' ? 'video' : 'history';
    S.report = null;
    showView(back);
    if (back === 'video') resetVideoSelection(false);
  } else if (action === 'csv' || action === 'json') {
    const fmt = action;
    exportSession(`/api/sessions/${id}/export?format=${fmt}${analysisQuery() ? '&' + analysisQuery().slice(1) : ''}`)
      .then((res) => { if (res && res.filename) toast(res.location ? `已导出到 ${res.location}` : `已导出 ${res.filename}`); })
      .catch((err) => toast(`导出失败：${err.message || err}`, true));
  } else if (action === 'del') {
    deleteSession(id);
  }
}

function drawReportChart() {
  if (!S.report || S.view !== 'report') return;
  const cv = $('reportChart');
  if (!cv) return;
  const data = S.report.data;
  const peaks = (data.emotion.peaks || []).map((p) => ({ t: p.t, color: themeColor('--warn', 'rgba(255,180,84,0.85)') }));
  drawTimeline(cv, {
    points: data.timeline || [],
    t0: 0,
    t1: Math.max(1, data.duration || 1),
    keys: loadFocusKeys(),
    markers: peaks,
    emptyText: '这段会话没有采集到面部数据',
  });
}

/* ------------------------------------------------------------------ WebSocket 消息 */
function onSocketMessage(msg) {
  if (!msg || !msg.type) return;
  if (msg.type === 'hr') {
    handleHrMessage(msg);
  } else if (msg.type === 'event') {
    if (S.running && S.active && msg.session_id === S.active.id) addLiveEvent(msg.event);
  } else if (msg.type === 'session') {
    // 别的标签页开始/结束了会话：若我们没在运行，仅同步状态
  }
}

/* ------------------------------------------------------------------ 初始化 */
/** 主题 / 背景 / 毛玻璃变化后：canvas 图表用的是 CSS 变量里的颜色，需要重画一遍 */
function onAppearanceChange() {
  requestAnimationFrame(() => {
    if (S.view === 'live') { drawLiveChart(); drawOverlay(); }
    if (S.view === 'video') {
      drawVidOverlay();
      if (S.vid.mode === 'slow') drawVidChart(S.vid.slow, S.vid.duration);
    }
    if (S.view === 'report') drawReportChart();
    updateHrCard();
    if (S.running || S.current) updateLiveUi();
    else setEmoAccent($('emotionCard'), null);
  });
}

async function init() {
  initVersion();
  initAbout();
  // 外观（主题 / 背景图 / 毛玻璃）：尽量早应用，开屏也按用户上次的设置渲染
  S.appearance = initAppearance({ notify: toast, onChange: onAppearanceChange });
  // 门禁通过后才初始化模型、WebSocket 与业务界面，避免未确认声明前启动采集链路；
  // 退出登录再登录后不重复初始化
  let booted = false;
  await initGate({ onUnlock: () => { if (booted) return; booted = true; bootApp(); }, notify: toast });
}

async function bootApp() {
  buildStaticUi();
  bindEvents();
  bindChartHover();
  initLiquid();
  resetLiveUi();
  // 分段窗口控件（记住上次选择；默认“自动（按情绪变化）”）
  const savedSeg = loadSegPref();
  S.segCtlIdle = mountSegControl($('segCtlIdle'), { value: savedSeg, onChange: saveSegPref });
  S.segCtlVideo = mountSegControl($('segCtlVideo'), { value: savedSeg, onChange: saveSegPref });
  // 视频分析方式（默认快速识别，记住上次选择）
  S.vid.mode = loadVidMode();
  resetVidSlowUi();
  applyVidModeUi();

  // 1) 元数据
  try {
    const meta = await api('/api/meta');
    for (const m of meta.emotions || []) S.metaDesc[m.key] = m.desc;
  } catch { /* 使用内置文案 */ }

  // 2) WebSocket
  S.sock = new Socket(onSocketMessage, (ok) => {
    setChip('chipWs', ok ? '实时通道已连接' : '正在重连…', ok ? 'ok' : 'bad');
  });
  S.sock.connect();

  // 3) 清理上次异常退出遗留的活跃会话
  try {
    const { active } = await api('/api/sessions');
    if (active && active.mode === 'live') await api(`/api/sessions/${active.id}/finish`, { method: 'POST' });
  } catch { /* ignore */ }

  // 4) 加载本地人脸模型（按「识别引擎」偏好：自动 / GPU / CPU；桌面最多 2 张脸，手机 1 张）
  const enginePref = loadEnginePref();
  S.enginePrefUsed = enginePref;
  S.maxFaces = maxFacesForDevice();
  updateEngineUi();
  updateGlassesUi();
  updatePowerSaveUi();
  mountEmoFilter($('liveEmoFilter'));
  mountEmoFilter($('vidEmoFilter'));
  try {
    setChip('chipModel', '模型加载中…', '');
    await S.engine.init(enginePref, S.maxFaces);
    S.engineReady = true;
    setChip('chipModel', `模型就绪 · ${S.engine.delegate}`, 'ok');
    updateEngineUi();
    $('btnStart').disabled = false;
    $('camHint').textContent = '';
  } catch (err) {
    console.error(err);
    setChip('chipModel', '模型加载失败', 'bad');
    $('camHint').textContent = `人脸模型加载失败：${err.message || err}。请确认 static/models/face_landmarker.task 存在后刷新。`;
    toast('人脸模型加载失败，请查看页面提示', true);
  }
}

function bindEvents() {
  document.querySelectorAll('.tab').forEach((tab) => tab.addEventListener('click', () => showView(tab.dataset.view)));
  $('btnQuickTheme')?.addEventListener('click', () => S.appearance?.toggleTheme());
  const engineSeg = $('engineSeg');
  if (engineSeg) {
    engineSeg.querySelectorAll('[data-engine]').forEach((b) => {
      b.addEventListener('click', () => {
        const v = b.dataset.engine;
        if (!['auto', 'gpu', 'cpu'].includes(v)) return;
        saveEnginePref(v);
        updateEngineUi();
        const changed = !S.engineReady || S.enginePrefUsed !== v;
        toast(changed ? `识别引擎已设为「${enginePrefLabel(v)}」，刷新页面后生效` : `识别引擎已设为「${enginePrefLabel(v)}」`);
      });
    });
  }
  const tgGlasses = $('tgGlasses');
  if (tgGlasses) {
    tgGlasses.addEventListener('click', () => {
      const on = !loadGlassesPref();
      saveGlassesPref(on);
      updateGlassesUi();
      const activeWork = S.running || S.vid.busy;
      toast(on
        ? (activeWork ? '戴眼镜优化已开启，下次开始监测 / 分析视频时生效' : '戴眼镜优化已开启：开始时先校准 2.5 秒')
        : (activeWork ? '戴眼镜优化已关闭，下次开始监测 / 分析视频时生效' : '戴眼镜优化已关闭'));
    });
  }
  const tgPowerSave = $('tgPowerSave');
  if (tgPowerSave) {
    tgPowerSave.addEventListener('click', () => {
      const on = !loadPowerSave();
      savePowerSave(on);
      updatePowerSaveUi();
      toast(on ? '省电模式已开启：实时约 5 次/秒推理（下次开始监测生效）' : '省电模式已关闭');
    });
  }
  $('btnStart').addEventListener('click', startLive);
  $('btnStop').addEventListener('click', stopLive);
  $('btnStopTop').addEventListener('click', stopLive);
  $('btnNote').addEventListener('click', addNote);
  $('noteInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') addNote(); });
  $('sessionName').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('btnStart').disabled) startLive(); });
  $('btnHrBt').addEventListener('click', connectBtHr);
  $('btnHrSim').addEventListener('click', startSimHr);
  $('btnHrStop').addEventListener('click', () => { stopHrSource(true); toast('已断开心率来源'); });

  document.querySelectorAll('.seg-btn').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === b));
    S.winSec = b.dataset.win === 'all' ? 'all' : 60;
    drawLiveChart();
  }));

  // 视频
  $('dropZone').addEventListener('click', () => $('videoFile').click());
  $('videoFile').addEventListener('change', (e) => onVideoPicked(e.target.files && e.target.files[0]));
  $('dropZone').addEventListener('dragover', (e) => { e.preventDefault(); $('dropZone').classList.add('drag'); });
  $('dropZone').addEventListener('dragleave', () => $('dropZone').classList.remove('drag'));
  $('dropZone').addEventListener('drop', (e) => {
    e.preventDefault();
    $('dropZone').classList.remove('drag');
    const f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) onVideoPicked(f);
  });
  $('btnAnalyzeVideo').addEventListener('click', analyzeVideo);
  $('btnClearVideo').addEventListener('click', () => { if (!S.vid.busy) resetVideoSelection(true); });
  const vidModeSeg = $('vidModeSeg');
  if (vidModeSeg) {
    vidModeSeg.querySelectorAll('[data-vid-mode]').forEach((b) => {
      b.addEventListener('click', () => setVidMode(b.dataset.vidMode));
    });
  }

  // 历史
  $('btnRefreshHistory').addEventListener('click', loadHistory);
  $('historyList').addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    if (btn.dataset.action === 'open') showReport(btn.dataset.id, 'history');
    if (btn.dataset.action === 'del') deleteSession(btn.dataset.id);
  });

  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (S.view === 'live') { drawLiveChart(); drawOverlay(); }
      if (S.view === 'video') {
        drawVidOverlay();
        if (S.vid.mode === 'slow') drawVidChart(S.vid.slow, S.vid.duration);
      }
      if (S.view === 'report') drawReportChart();
    }, 140);
  });

  window.addEventListener('beforeunload', () => {
    if (S.camStream) S.camStream.getTracks().forEach((t) => t.stop());
  });
}

init();
