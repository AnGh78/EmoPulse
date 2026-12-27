// EmoPulse 外观系统：系统主题（浅色 / 深色 / 跟随系统）、主题色（自动跟随背景 / 自定义）、
// 背景图（预设 / 上传）、毛玻璃参数。
// 设置写入 localStorage；上传的背景图压缩后存进 IndexedDB，全部只留在本机浏览器里。

const STORE_KEY = 'emopulse.appearance.v1';
const IDB_NAME = 'emopulse-appearance';
const IDB_STORE = 'kv';
const BG_IMAGE_KEY = 'bgImage';          // 旧版单图存储键（读取时迁移到图库）
const BG_GALLERY_KEY = 'bgGallery';      // 图库：最多 5 张背景图
const MAX_BG_IMAGES = 5;
const MAX_CUSTOM_ACCENTS = 5;   // 可保存的自定义主题色数量上限

export const DEFAULT_SETTINGS = {
  theme: 'system',   // 'light' | 'dark' | 'system'
  accent: 'auto',    // 'auto'（自动跟随背景）| '#rrggbb'（自定义）
  customAccents: [], // 已保存的自定义主题色卡片（最多 5 个，小写 #rrggbb）
  glass: false,      // 毛玻璃开关（默认关闭）
  glassStyle: 'liquid', // 'liquid'（iOS 26 液态玻璃：折射 + 镜面高光）| 'frost'（经典磨砂毛玻璃）
  lights: true,      // 白色灯光开关：液态玻璃的镜面高光 / 反光带 / 渐变光边 / 内高光，及毛玻璃白雾
  blur: 22,          // 模糊强度 px (0–40)
  alphaDark: 60,     // 深色主题面板不透明度 % (0–100)
  alphaLight: 60,    // 浅色主题面板不透明度 % (0–100)
  guard: false,      // 自动对比度保护：默认关闭，完全按设定的透明度显示
  bg: 'none',        // 'none' | 预设 id | 'image' | 'solid'（纯色）| 'duo'（双色渐变）
  bgSolid: '#3f7fe6',// 自定义纯色背景
  bgDuoA: '#4da3ff', // 双色渐变起始色
  bgDuoB: '#8b7cff', // 双色渐变结束色
  bgImageId: '',     // 背景图库里当前选中的图片 id
  bgBlur: 0,         // 背景图虚化 px (0–24)
  veilDark: 15,      // 深色主题背景遮罩 % (0–80)
  veilLight: 15,     // 浅色主题背景遮罩 % (0–80)
  adapt: true,       // 背景自动柔化：按主题与背景亮度自动叠加柔化遮罩（不改用户透明度）
  autoInk: true,     // 自动切换文字明暗：按面板合成亮度选用深色 / 浅色文字
  deckMode: 'pull',  // 钱包卡堆展开方式：'pull' 竖向拉出 | 'grid' 完整列表
};

// 预设壁纸（纯 CSS 渐变，不依赖网络）；accent 为该壁纸对应的“自动主题色”，lum 为画面平均亮度（0–1，供对比度保护用）
export const PRESETS = [
  { id: 'none', name: '默认渐变', css: '', accent: null, lum: null },
  {
    id: 'aurora', name: '极光', accent: '#6f8bff', lum: 0.07,
    css: 'radial-gradient(1100px 680px at 10% -12%, #1fd1c0 0%, transparent 56%), radial-gradient(900px 620px at 90% 4%, #6a5cff 0%, transparent 58%), radial-gradient(1000px 720px at 60% 112%, #0f8fff 0%, transparent 62%), linear-gradient(160deg, #06131f 0%, #0a1b2d 55%, #071420 100%)',
  },
  {
    id: 'dusk', name: '暮色', accent: '#ff8a66', lum: 0.10,
    css: 'radial-gradient(1100px 680px at 84% -8%, #ff8f6b 0%, transparent 56%), radial-gradient(900px 620px at 4% 14%, #ff5fa2 0%, transparent 55%), radial-gradient(1000px 700px at 56% 112%, #6a5cff 0%, transparent 60%), linear-gradient(160deg, #1a1230 0%, #2a1636 55%, #151026 100%)',
  },
  {
    id: 'ocean', name: '海盐', accent: '#2f9be6', lum: 0.86,
    css: 'radial-gradient(1000px 640px at 86% -8%, #9fe6e0 0%, transparent 60%), radial-gradient(900px 600px at 4% 12%, #a9d4ff 0%, transparent 60%), radial-gradient(900px 640px at 55% 112%, #d9c9ff 0%, transparent 62%), linear-gradient(160deg, #eef6f8 0%, #e3eef7 55%, #eef1fb 100%)',
  },
  {
    id: 'dawn', name: '晨雾', accent: '#ef8a6a', lum: 0.90,
    css: 'radial-gradient(1000px 640px at 84% -6%, #ffd2b8 0%, transparent 60%), radial-gradient(860px 580px at 6% 14%, #ffc9d8 0%, transparent 58%), radial-gradient(900px 640px at 50% 112%, #c9d8ff 0%, transparent 62%), linear-gradient(160deg, #fbf3ec 0%, #f6ebf0 55%, #eef1fb 100%)',
  },
  {
    id: 'forest', name: '森野', accent: '#3fcf8e', lum: 0.05,
    css: 'radial-gradient(1000px 640px at 12% -8%, #1f9e78 0%, transparent 58%), radial-gradient(900px 620px at 90% 10%, #3f7d5a 0%, transparent 58%), radial-gradient(1000px 700px at 55% 112%, #0d3b3a 0%, transparent 62%), linear-gradient(160deg, #081713 0%, #0d2420 55%, #071310 100%)',
  },
];

// 自定义主题色预设
export const ACCENT_PRESETS = [
  { name: '海蓝', hex: '#4da3ff' },
  { name: '青绿', hex: '#2fd6c8' },
  { name: '靛紫', hex: '#8b7cff' },
  { name: '玫红', hex: '#ff5f9e' },
  { name: '珊瑚', hex: '#ff8a5c' },
  { name: '琥珀', hex: '#f5b23f' },
  { name: '翠绿', hex: '#3ecf8e' },
  { name: '天青', hex: '#38c7d8' },
];

const PRESET_IDS = PRESETS.map((p) => p.id);
const BG_MODES = [...PRESET_IDS, 'image', 'solid', 'duo'];
const mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const FALLBACK_ACCENT_DARK = '#4da3ff';
const FALLBACK_ACCENT_LIGHT = '#2f7fe0';

let settings = { ...DEFAULT_SETTINGS };
let bgUrl = null;             // 当前背景图的 object URL（指向图库里的某张图）
let gallery = [];             // 背景图库：[{ id, blob, url, name, accent, lum, analyzed }]
let imageAccent = null;       // 从背景图提取出的主题色
let imageLum = null;          // 背景图平均亮度（0–1），用于自动对比度保护
let imageNavLum = null;       // 背景图底部区域亮度（导航栏所在区域），用于导航文字自动明暗
let lastGlass = { a: 0.6, boosted: false };
let onChangeCb = null;
let notify = (text, isErr) => { if (isErr) console.warn(text); };
let els = {};
let lastGridSig = '';
let initialized = false;
let lastAccent = null;
let lastAdapt = { a: 0, gray: 0 };
let adjusting = null;       // 正在调整位置/缩放的背景图条目
let adjustRatio = 'wide';   // 调整弹窗预览比例：'wide' 16:9 | 'phone' 9:16
let adjustDrag = null;      // 预览图拖动状态

/* ------------------------------------------------------------------ 颜色工具 */
const clampNum = (v, lo, hi, def) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, Math.round(n)));
};

function hexToRgb(hex) {
  const s = String(hex || '').replace('#', '');
  const n = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-f]{6}$/i.test(n)) return [0, 0, 0];
  const v = parseInt(n, 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}
const isHex = (s) => /^#[0-9a-fA-F]{6}$/.test(String(s || ''));
const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const rgbStr = (r, g, b) => `${Math.round(r)}, ${Math.round(g)}, ${Math.round(b)}`;

/** 两色线性混合：t=0 取 a，t=1 取 b */
function mixHex(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return toHex(A[0] + (B[0] - A[0]) * t, A[1] + (B[1] - A[1]) * t, A[2] + (B[2] - A[2]) * t);
}

/** 自定义纯色背景：主色 + 左上提亮、右下压暗的大色斑，保证玻璃面板有可模糊的层次 */
function solidSceneCss(c) {
  const hi = mixHex(c, '#ffffff', 0.30);
  const lo = mixHex(c, '#000000', 0.26);
  const top = mixHex(c, '#ffffff', 0.10);
  const bot = mixHex(c, '#000000', 0.14);
  return `radial-gradient(1000px 640px at 82% -10%, ${hi} 0%, transparent 60%), radial-gradient(880px 600px at 4% 104%, ${lo} 0%, transparent 62%), linear-gradient(158deg, ${top} 0%, ${c} 48%, ${bot} 100%)`;
}

/** 自定义双色背景：两色 + 自动混合的中间色，多层叠加成自然柔和的过渡 */
function duoSceneCss(a, b) {
  const mid = mixHex(a, b, 0.5);
  const soft = mixHex(a, b, 0.35);
  const soft2 = mixHex(a, b, 0.7);
  return `radial-gradient(1000px 680px at 84% -10%, ${a} 0%, transparent 58%), radial-gradient(920px 640px at 4% 104%, ${b} 0%, transparent 60%), radial-gradient(760px 560px at 50% 46%, ${mid} 0%, transparent 68%), linear-gradient(152deg, ${a} 0%, ${soft} 30%, ${mid} 52%, ${soft2} 74%, ${b} 100%)`;
}

function rgbToHsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  let h = 0, s = 0;
  const l = (mx + mn) / 2;
  if (mx !== mn) {
    const d = mx - mn;
    s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
    if (mx === r) h = (g - b) / d + (g < b ? 6 : 0);
    else if (mx === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
  }
  return [h, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  s = Math.min(1, Math.max(0, s));
  l = Math.min(1, Math.max(0, l));
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  let r = 0, g = 0, b = 0;
  if (h < 60) { r = c; g = x; }
  else if (h < 120) { r = x; g = c; }
  else if (h < 180) { g = c; b = x; }
  else if (h < 240) { g = x; b = c; }
  else if (h < 300) { r = x; b = c; }
  else { r = c; b = x; }
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}

function relLum(r, g, b) {
  const f = (v) => {
    v /= 255;
    return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/* ---- OKLCH：按人眼感知调整明度，保留色相 ----
   旧做法在 HSL 里把浅色主题的明度压到 0.33–0.46、饱和度托底到 0.5+，
   紫色（如 #8b7cff）在低明度+高饱和下会变成深蓝（#1f06e5）。OKLCH 的亮度与色相更接近感知，
   降亮度时不会把紫偏成蓝。 */
function srgbToLin(v) {
  v /= 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
function linToSrgb(v) {
  v = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(v * 255)));
}
function rgbToOklch(r, g, b) {
  const R = srgbToLin(r), G = srgbToLin(g), B = srgbToLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  const L = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const Bb = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const C = Math.sqrt(A * A + Bb * Bb);
  let H = Math.atan2(Bb, A) * 180 / Math.PI;
  if (H < 0) H += 360;
  return [L, C, H];
}
function oklchToLin(L, C, H) {
  const rad = H * Math.PI / 180;
  const A = C * Math.cos(rad), Bb = C * Math.sin(rad);
  const l_ = L + 0.3963377774 * A + 0.2158037573 * Bb;
  const m_ = L - 0.1055613458 * A - 0.0638541728 * Bb;
  const s_ = L - 0.0894841775 * A - 1.2914855480 * Bb;
  const l = l_ * l_ * l_, m = m_ * m_ * m_, s = s_ * s_ * s_;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}
const oklchInGamut = (L, C, H) => oklchToLin(L, C, H).every((v) => v >= -0.0005 && v <= 1.0005);
function oklchGamutC(L, C, H) {
  if (oklchInGamut(L, C, H)) return C;
  let lo = 0, hi = C;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) / 2;
    if (oklchInGamut(L, mid, H)) lo = mid; else hi = mid;
  }
  return lo;
}
function oklchToHex(L, C, H) {
  const lin = oklchToLin(L, C, H);
  return toHex(linToSrgb(lin[0]), linToSrgb(lin[1]), linToSrgb(lin[2]));
}

/**
 * 把任意主题色整理成适配当前文字/面板明暗的一组颜色：
 *  - OKLCH 只调亮度、保留色相与感知彩度：深色表面 L 0.68–0.80，浅色表面 L 0.46–0.58；
 *  - 彩度超出 sRGB 色域时按比例收回到边界，避免偏色；
 *  - 派生按钮渐变、悬停渐变、次级强调色与按钮文字色。
 */
function normalizeAccent(hex, mode) {
  const fallback = mode === 'dark' ? FALLBACK_ACCENT_DARK : FALLBACK_ACCENT_LIGHT;
  const [r, g, b] = hexToRgb(isHex(hex) ? hex : fallback);
  const [L0, C0, H] = rgbToOklch(r, g, b);
  const L = mode === 'dark'
    ? Math.min(0.80, Math.max(0.68, L0))
    : Math.min(0.58, Math.max(0.46, L0));
  const Cbase = Math.max(C0, 0.05);
  const C = oklchGamutC(L, Cbase, H);
  const mainHex = oklchToHex(L, C, H);
  const main = hexToRgb(mainHex);
  const step = mode === 'dark' ? 0.055 : 0.05;
  const gradA = oklchToHex(Math.min(0.90, L + step), Math.min(C, 0.2), H);
  const gradB = oklchToHex(Math.max(0.20, L - step * 1.3), Math.min(C, 0.2), H);
  const hovA = oklchToHex(Math.min(0.92, L + step * 1.8), C, H);
  const hovB = oklchToHex(Math.max(0.20, L - step * 0.4), C, H);
  const secH = (H + 42) % 360;
  const secL = mode === 'dark' ? 0.72 : 0.50;
  const secC = oklchGamutC(secL, Math.min(C * 0.9, 0.15), secH);
  const secHex = oklchToHex(secL, secC, secH);
  const sec = hexToRgb(secHex);
  const lum = relLum(main[0], main[1], main[2]);
  return {
    hex: mainHex,
    rgb: rgbStr(main[0], main[1], main[2]),
    ink: lum > 0.40 ? '#05201d' : '#ffffff',
    gradA, gradB, hovA, hovB,
    accent2: secHex,
    accent2Rgb: rgbStr(sec[0], sec[1], sec[2]),
  };
}

/* ------------------------------------------------------------------ 设置读写 */
function sanitize(raw) {
  const s = { ...DEFAULT_SETTINGS };
  s.customAccents = [];
  if (!raw || typeof raw !== 'object') return s;
  if (['light', 'dark', 'system'].includes(raw.theme)) s.theme = raw.theme;
  if (raw.accent === 'auto' || isHex(raw.accent)) s.accent = raw.accent === 'auto' ? 'auto' : String(raw.accent).toLowerCase();
  if (typeof raw.glass === 'boolean') s.glass = raw.glass;
  if (raw.glassStyle === 'frost' || raw.glassStyle === 'liquid') s.glassStyle = raw.glassStyle;
  if (typeof raw.lights === 'boolean') s.lights = raw.lights;
  s.blur = clampNum(raw.blur, 0, 40, DEFAULT_SETTINGS.blur);
  // 兼容旧版单一 alpha：迁移到深色 / 浅色两个记忆值
  const legacyAlpha = clampNum(raw.alpha, 0, 100, DEFAULT_SETTINGS.alphaDark);
  s.alphaDark = clampNum(raw.alphaDark, 0, 100, legacyAlpha);
  s.alphaLight = clampNum(raw.alphaLight, 0, 100, legacyAlpha);
  if (typeof raw.guard === 'boolean') s.guard = raw.guard;
  s.bgBlur = clampNum(raw.bgBlur, 0, 24, DEFAULT_SETTINGS.bgBlur);
  // 兼容旧版单一 veil：迁移到深色 / 浅色两个记忆值
  const legacyVeil = clampNum(raw.veil, 0, 80, DEFAULT_SETTINGS.veilDark);
  s.veilDark = clampNum(raw.veilDark, 0, 80, legacyVeil);
  s.veilLight = clampNum(raw.veilLight, 0, 80, legacyVeil);
  if (typeof raw.adapt === 'boolean') s.adapt = raw.adapt;
  if (typeof raw.autoInk === 'boolean') s.autoInk = raw.autoInk;
  // 旧的横向发牌已移除：历史设置自动回落到竖向拉出
  if (raw.deckMode === 'grid') s.deckMode = 'grid';
  s.bg = BG_MODES.includes(raw.bg) ? raw.bg : 'none';
  if (typeof raw.bgImageId === 'string') s.bgImageId = raw.bgImageId;
  if (isHex(raw.bgSolid)) s.bgSolid = String(raw.bgSolid).toLowerCase();
  if (isHex(raw.bgDuoA)) s.bgDuoA = String(raw.bgDuoA).toLowerCase();
  if (isHex(raw.bgDuoB)) s.bgDuoB = String(raw.bgDuoB).toLowerCase();
  // 已保存的自定义主题色：只保留合法 hex、去重、最多 MAX_CUSTOM_ACCENTS 个
  if (Array.isArray(raw.customAccents)) {
    const seen = new Set();
    for (const h of raw.customAccents) {
      if (!isHex(h)) continue;
      const v = String(h).toLowerCase();
      if (seen.has(v)) continue;
      seen.add(v);
      s.customAccents.push(v);
      if (s.customAccents.length >= MAX_CUSTOM_ACCENTS) break;
    }
  }
  return s;
}

function loadSettings() {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return sanitize(raw ? JSON.parse(raw) : null);
  } catch { return { ...DEFAULT_SETTINGS }; }
}

function saveSettings() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* 隐私模式等忽略 */ }
}

export function resolveTheme(pref = settings.theme) {
  if (pref === 'light' || pref === 'dark') return pref;
  return mq && mq.matches ? 'dark' : 'light';
}

function glassSupported() {
  try {
    return !!(window.CSS && CSS.supports && (CSS.supports('backdrop-filter', 'blur(2px)') || CSS.supports('-webkit-backdrop-filter', 'blur(2px)')));
  } catch { return false; }
}

/* ------------------------------------------------------------------ IndexedDB（存背景图 Blob） */
function idbOpen() {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('当前浏览器不支持 IndexedDB'));
    const rq = indexedDB.open(IDB_NAME, 1);
    rq.onupgradeneeded = () => {
      if (!rq.result.objectStoreNames.contains(IDB_STORE)) rq.result.createObjectStore(IDB_STORE);
    };
    rq.onsuccess = () => resolve(rq.result);
    rq.onerror = () => reject(rq.error || new Error('IndexedDB 打开失败'));
  });
}
async function idbGet(key) {
  const db = await idbOpen();
  try {
    return await new Promise((resolve, reject) => {
      const rq = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).get(key);
      rq.onsuccess = () => resolve(rq.result || null);
      rq.onerror = () => reject(rq.error);
    });
  } finally { db.close(); }
}
async function idbSet(key, val) {
  const db = await idbOpen();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(val, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('写入被中止'));
    });
  } finally { db.close(); }
}
async function idbDel(key) {
  const db = await idbOpen();
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function prepareImage(file) {
  if (!file.type.startsWith('image/')) throw new Error('请选择图片文件（JPG / PNG / WebP）');
  if (file.size > 30 * 1024 * 1024) throw new Error('图片超过 30MB，请先压缩后再上传');
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { return file; }
  const maxSide = 2560;
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  cv.getContext('2d').drawImage(bmp, 0, 0, w, h);
  if (bmp.close) bmp.close();
  const blob = await new Promise((res) => cv.toBlob(res, 'image/jpeg', 0.88));
  if (!blob) return file;
  // 原图本身不大且没超分辨率就保留原图（无损）
  if (scale === 1 && file.size <= blob.size * 1.15) return file;
  return blob;
}

/* ------------------------------------------------------------------ 背景图分析：主色 + 平均亮度 */
function analyzeImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const size = 48;
        const cv = document.createElement('canvas');
        cv.width = size; cv.height = size;
        const ctx = cv.getContext('2d');
        const s = Math.min(img.width, img.height) || 1;
        ctx.drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, size, size);
        const data = ctx.getImageData(0, 0, size, size).data;
        const buckets = [];
        for (let i = 0; i < 18; i++) buckets.push({ w: 0, r: 0, g: 0, b: 0 });
        let lumSum = 0, count = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          lumSum += relLum(r, g, b);
          count++;
          const hsl = rgbToHsl(r, g, b);
          const sat = hsl[1], li = hsl[2];
          if (sat < 0.22 || li < 0.12 || li > 0.9) continue;
          const weight = sat * (1 - Math.abs(li - 0.5) * 0.9) + 0.05;
          const bk = buckets[Math.floor(hsl[0] / 20) % 18];
          bk.w += weight; bk.r += r * weight; bk.g += g * weight; bk.b += b * weight;
        }
        const lum = count ? lumSum / count : null;
        let best = null;
        for (const bk of buckets) if (bk.w > 0 && (!best || bk.w > best.w)) best = bk;
        const accent = best ? toHex(best.r / best.w, best.g / best.w, best.b / best.w) : null;
        // 底部区域亮度（导航栏大致覆盖位置），用于导航未选中文字自动选深色 / 浅色
        let navLum = lum;
        try {
          const bw = 32, bh = 8;
          const bc = document.createElement('canvas');
          bc.width = bw; bc.height = bh;
          const bx = bc.getContext('2d');
          const y0 = Math.max(0, Math.floor(img.height * 0.78));
          const hh = Math.max(1, img.height - y0);
          bx.drawImage(img, 0, y0, img.width, hh, 0, 0, bw, bh);
          const bd = bx.getImageData(0, 0, bw, bh).data;
          let bl = 0, bn = 0;
          for (let i = 0; i < bd.length; i += 4) { bl += relLum(bd[i], bd[i + 1], bd[i + 2]); bn++; }
          if (bn) navLum = bl / bn;
        } catch { navLum = lum; }
        resolve({ accent, lum, navLum });
      } catch { resolve({ accent: null, lum: null, navLum: null }); }
    };
    img.onerror = () => resolve({ accent: null, lum: null, navLum: null });
    img.src = url;
  });
}

/* ------------------------------------------------------------------ 背景图库（最多 5 张，存 IndexedDB） */
function activeImage() {
  return gallery.find((g) => g.id === settings.bgImageId) || null;
}

/** 背景图显示方式与位置参数的清洗（每张图独立保存） */
const normBgFit = (v) => (v === 'contain' ? 'contain' : 'cover');
function normBgPct(v, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(100, Math.max(0, Math.round(n)));
}
function normBgZoom(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 100;
  return Math.min(250, Math.max(100, Math.round(n / 5) * 5));
}

/** 把图库写回 IndexedDB（只存 Blob 与元信息，不存 object URL） */
async function persistGallery() {
  try {
    const data = gallery.map((g) => ({
      id: g.id, blob: g.blob, name: g.name,
      accent: g.accent ?? null, lum: typeof g.lum === 'number' ? g.lum : null,
      navLum: typeof g.navLum === 'number' ? g.navLum : null, analyzed: !!g.analyzed,
      fit: normBgFit(g.fit), posX: normBgPct(g.posX, 50), posY: normBgPct(g.posY, 50), zoom: normBgZoom(g.zoom),
    }));
    await idbSet(BG_GALLERY_KEY, data);
    // 旧版单图键已迁移，顺手清掉
    try { await idbDel(BG_IMAGE_KEY); } catch { /* ignore */ }
    return true;
  } catch { return false; }
}

function makeGalleryItem(id, blob, name, accent, lum, navLum, analyzed, fit, posX, posY, zoom) {
  return {
    id, blob, name: name || '我的图片',
    url: URL.createObjectURL(blob),
    accent: accent ?? null, lum: typeof lum === 'number' ? lum : null,
    navLum: typeof navLum === 'number' ? navLum : null, analyzed: !!analyzed,
    fit: normBgFit(fit), posX: normBgPct(posX, 50), posY: normBgPct(posY, 50), zoom: normBgZoom(zoom),
  };
}

/** 启动时取回图库；没有图库时把旧版单张背景图迁移过来 */
async function loadGallery() {
  let raw = null;
  try { raw = await idbGet(BG_GALLERY_KEY); } catch { /* ignore */ }
  const items = [];
  if (Array.isArray(raw)) {
    raw.filter((x) => x && x.blob).slice(0, MAX_BG_IMAGES).forEach((x, i) => {
      items.push(makeGalleryItem(String(x.id || `img-${Date.now().toString(36)}-${i}`), x.blob, x.name, x.accent, x.lum, x.navLum, x.analyzed, x.fit, x.posX, x.posY, x.zoom));
    });
    return items;
  }
  let legacy = null;
  try { legacy = await idbGet(BG_IMAGE_KEY); } catch { /* ignore */ }
  if (legacy && legacy.size) {
    items.push(makeGalleryItem('img-legacy', legacy, '我的图片', null, null, null, false));
    gallery = items;
    persistGallery().catch(() => {});
  }
  return items;
}

/** 按当前设置同步激活图片：bgUrl / 主色 / 亮度；新图异步分析主色与亮度 */
function syncActiveImage() {
  const item = activeImage();
  bgUrl = item ? item.url : null;
  imageAccent = item ? item.accent : null;
  imageLum = item ? item.lum : null;
  imageNavLum = item && typeof item.navLum === 'number' ? item.navLum : null;
  if (item && !item.analyzed) {
    item.analyzed = true;
    const target = item;
    analyzeImage(target.url).then(({ accent, lum, navLum }) => {
      target.accent = accent;
      target.lum = lum;
      target.navLum = typeof navLum === 'number' ? navLum : null;
      const cur = activeImage();
      if (cur && cur.id === target.id) {
        imageAccent = accent;
        imageLum = lum;
        imageNavLum = target.navLum;
        apply();   // 主色 / 亮度可能变，重新应用主题色与对比度
      }
      persistGallery();
    }).catch(() => {});
  }
}

/* ------------------------------------------------------------------ 应用外观 */

function autoAccentHex(mode) {
  if (settings.bg === 'solid') return settings.bgSolid;
  if (settings.bg === 'duo') return mixHex(settings.bgDuoA, settings.bgDuoB, 0.5);
  if (settings.bg === 'image' && bgUrl) {
    if (imageAccent) return imageAccent;
    return mode === 'dark' ? FALLBACK_ACCENT_DARK : FALLBACK_ACCENT_LIGHT;
  }
  const p = PRESETS.find((x) => x.id === settings.bg);
  if (p && p.accent) return p.accent;
  return mode === 'dark' ? FALLBACK_ACCENT_DARK : FALLBACK_ACCENT_LIGHT;
}

/** mode 是主题色要适配的表面明暗：'dark'（深色表面／浅色文字）或 'light'（浅色表面／深色文字） */
function applyAccent(mode) {
  const auto = settings.accent === 'auto';
  const raw = auto ? autoAccentHex(mode) : settings.accent;
  const n = normalizeAccent(raw, mode);
  let grad = `linear-gradient(135deg, ${n.gradA}, ${n.gradB})`;
  let gradHover = `linear-gradient(135deg, ${n.hovA}, ${n.hovB})`;
  let accent2 = n.accent2;
  let accent2Rgb = n.accent2Rgb;
  // 自动主题色 + 双色渐变背景：主色取两色自然混合，按钮渐变直接从第一色过渡到第二色
  if (auto && settings.bg === 'duo') {
    const nA = normalizeAccent(settings.bgDuoA, mode);
    const nB = normalizeAccent(settings.bgDuoB, mode);
    grad = `linear-gradient(135deg, ${nA.gradA}, ${nB.gradB})`;
    gradHover = `linear-gradient(135deg, ${nA.hovA}, ${nB.hovB})`;
    accent2 = nB.hex;
    accent2Rgb = nB.rgb;
  }
  const root = document.documentElement;
  root.style.setProperty('--accent', n.hex);
  root.style.setProperty('--accent-rgb', n.rgb);
  root.style.setProperty('--accent-ink', n.ink);
  root.style.setProperty('--accent-grad', grad);
  root.style.setProperty('--accent-grad-hover', gradHover);
  root.style.setProperty('--accent-2', accent2);
  root.style.setProperty('--accent-2-rgb', accent2Rgb);
  lastAccent = { raw, n, mode };
  return lastAccent;
}

/**
 * 对比度保护：深色主题遇到高亮背景、或浅色主题遇到很暗的背景时，
 * 半透明玻璃面板会被背景“提亮 / 压暗”成中灰，说明文字就会看不清。
 * 这里按背景亮度把面板实际不透明度往上托底（只加不减，用户设置的不透明度仍是下限），
 * 面板依旧透明、依旧做毛玻璃模糊，只是底色更扎实，文字保持清晰。
 */
function protectGlassAlpha(baseA, resolved, hasImage, preset) {
  let lum = null;
  if (hasImage) lum = imageLum;                                  // 图片背景：用分析出的平均亮度
  else if (settings.bg === 'solid') {
    const [r, g, b] = hexToRgb(settings.bgSolid);
    lum = relLum(r, g, b);
  } else if (settings.bg === 'duo') {
    const [r, g, b] = hexToRgb(mixHex(settings.bgDuoA, settings.bgDuoB, 0.5));
    lum = relLum(r, g, b);
  } else if (preset && preset.id !== 'none' && typeof preset.lum === 'number') lum = preset.lum;
  if (lum == null) return { a: baseA, boosted: false };          // 默认渐变与主题匹配，无需托底
  const veilPct = resolved === 'dark' ? settings.veilDark : settings.veilLight;
  const v = Math.min(1, Math.max(0, veilPct / 100));
  const sRaw = 255 * Math.pow(Math.max(0, Math.min(1, lum)), 1 / 2.2);   // 亮度 → sRGB 灰度近似
  const s = sRaw * (1 - v) + (resolved === 'dark' ? 8 : 248) * v;        // 叠加背景遮罩后的灰度
  let need;
  if (resolved === 'dark') {
    const target = 66;          // 深色面板：合成后灰度压到 ≤66，浅色文字才够清楚
    if (s <= target) return { a: baseA, boosted: false };
    need = (s - target) / Math.max(1, s - 29);
  } else {
    const target = 232;         // 浅色面板：合成后灰度提到 ≥232，深色文字才够清楚
    if (s >= target) return { a: baseA, boosted: false };
    need = (target - s) / Math.max(1, 255 - s);
  }
  const a = Math.min(0.94, Math.max(baseA, need));
  return { a, boosted: a > baseA + 0.005 };
}

/** 当前背景的感知亮度（0–1）：预设用标注值，图片用平均亮度，纯色 / 双色用相对亮度，默认渐变跟随主题 */
function bgLuminance(resolved, hasImage, preset) {
  if (hasImage) return typeof imageLum === 'number' ? imageLum : null;
  if (settings.bg === 'solid') {
    const [r, g, b] = hexToRgb(settings.bgSolid);
    return relLum(r, g, b);
  }
  if (settings.bg === 'duo') {
    const [r, g, b] = hexToRgb(mixHex(settings.bgDuoA, settings.bgDuoB, 0.5));
    return relLum(r, g, b);
  }
  if (preset && preset.id !== 'none' && typeof preset.lum === 'number') return preset.lum;
  return null;   // 默认渐变本身跟随主题，不做自动柔化（墨色仍按主题默认计算）
}

/**
 * 背景自动柔化：只动背景层，不改用户设定的面板透明度。
 *  - 深色主题 + 过亮背景：叠一层冷色暗雾，把背景压到舒适的暗灰（白字清晰、不再整片发白）；
 *  - 浅色主题 + 过亮背景：轻压一层冷调灰蓝，让白玻璃卡片和深色文字从亮背景里分离出来；
 *  - 浅色主题 + 过暗背景：叠一层柔白雾，把背景提亮，深色文字可读。
 * 返回 { rgb, gray, a }；s1 是叠加手动背景遮罩后的等效灰度（0–255）。
 */
function computeAdaptScrim(resolved, s1) {
  const none = { rgb: '0, 0, 0', gray: 0, a: 0 };
  if (resolved === 'dark') {
    if (s1 <= 86) return none;
    const a = Math.min(0.78, (s1 - 86) / Math.max(1, s1 - 19));
    return { rgb: '8, 18, 28', gray: 19, a };
  }
  if (s1 > 204) {
    const a = Math.min(0.5, (s1 - 204) / Math.max(1, s1 - 62));
    return { rgb: '44, 66, 92', gray: 62, a };
  }
  if (s1 < 150) {
    const a = Math.min(0.72, (150 - s1) / Math.max(1, 236 - s1));
    return { rgb: '228, 237, 246', gray: 236, a };
  }
  return none;
}

/** 卡堆封面与叠层的表面颜色：取当前背景的主色（图片 / 纯色 / 双色 / 预设），按文字明暗决定深浅，避免固定黑 / 固定白 */
function deckSurfaceColors(ink, resolved, lightsOn) {
  const mode = resolved === 'dark' ? 'dark' : 'light';
  const raw = autoAccentHex(mode);
  const base = isHex(raw) ? raw : (mode === 'dark' ? FALLBACK_ACCENT_DARK : FALLBACK_ACCENT_LIGHT);
  const [r, g, b] = hexToRgb(base);
  const [, C0, H] = rgbToOklch(r, g, b);
  const mk = (L, cap) => {
    const C = Math.min(C0, cap);
    return oklchToHex(L, oklchGamutC(L, C, H), H);
  };
  const dark = ink === 'light';
  if (dark) {
    return {
      cover: mk(0.285, 0.050), layer1: mk(0.232, 0.046), layer2: mk(0.180, 0.040),
      edge: 'rgba(255, 255, 255, 0.15)',
      gloss: lightsOn ? 'rgba(255, 255, 255, 0.09)' : 'rgba(255, 255, 255, 0.02)',
      shadow: lightsOn
        ? '0 8px 22px rgba(0, 0, 0, 0.32), inset 0 1px 0 rgba(255, 255, 255, 0.14)'
        : '0 8px 20px rgba(0, 0, 0, 0.30)',
      layerShadow: '0 2px 6px rgba(0, 0, 0, 0.26)',
    };
  }
  return {
    cover: mk(0.945, 0.030), layer1: mk(0.893, 0.032), layer2: mk(0.838, 0.030),
    edge: 'rgba(16, 60, 75, 0.14)',
    gloss: lightsOn ? 'rgba(255, 255, 255, 0.55)' : 'rgba(255, 255, 255, 0.18)',
    shadow: lightsOn
      ? '0 8px 20px rgba(12, 46, 82, 0.14), inset 0 1px 0 rgba(255, 255, 255, 0.65)'
      : '0 8px 18px rgba(12, 46, 82, 0.12)',
    layerShadow: '0 2px 5px rgba(12, 46, 82, 0.11)',
  };
}

/** 把当前背景图的「显示方式 / 焦点 / 缩放」应用到背景层（cover 用 transform 以焦点为中心放大） */
function applyBgTransform() {
  const imgLayer = document.getElementById('bgImage');
  const item = activeImage();
  const fit = item ? normBgFit(item.fit) : 'cover';
  const px = item ? normBgPct(item.posX, 50) : 50;
  const py = item ? normBgPct(item.posY, 50) : 50;
  const zoom = item ? normBgZoom(item.zoom) : 100;
  if (imgLayer) {
    imgLayer.style.backgroundSize = fit === 'contain' ? 'contain' : 'cover';
    imgLayer.style.backgroundPosition = `${px}% ${py}%`;
    imgLayer.style.backgroundRepeat = 'no-repeat';
    imgLayer.style.transformOrigin = `${px}% ${py}%`;
    imgLayer.style.transform = zoom !== 100 ? `scale(${zoom / 100})` : '';
  }
  if (adjusting) syncAdjustPreview();
}

function apply() {
  const root = document.documentElement;
  const resolved = resolveTheme();
  const canBlur = glassSupported();
  const glassOn = !!settings.glass && canBlur;
  syncActiveImage();
  const preset = PRESETS.find((p) => p.id === settings.bg);
  const hasImage = settings.bg === 'image' && !!bgUrl;
  const veilPct = resolved === 'dark' ? settings.veilDark : settings.veilLight;

  root.dataset.theme = resolved;
  root.dataset.themePref = settings.theme;
  root.dataset.glass = glassOn ? 'on' : 'off';
  root.dataset.glassStyle = settings.glassStyle;
  root.dataset.lights = settings.lights ? 'on' : 'off';
  root.style.colorScheme = resolved;

  // 毛玻璃参数：黑色 / 浅色各自记住自己的不透明度；关闭或不支持时托底到 90% 不透明
  const alphaPct = resolved === 'dark' ? settings.alphaDark : settings.alphaLight;
  const alpha = alphaPct / 100;
  const baseA = glassOn ? alpha : Math.max(alpha, 0.9);
  const guard = (glassOn && settings.guard) ? protectGlassAlpha(baseA, resolved, hasImage, preset) : { a: baseA, boosted: false };
  const ae = guard.a;
  lastGlass = { a: ae, boosted: guard.boosted };
  root.dataset.contrast = guard.boosted ? 'boost' : 'normal';
  root.style.setProperty('--glass-blur', `${settings.blur}px`);
  root.style.setProperty('--glass-alpha', String(alpha));
  root.style.setProperty('--glass-a', ae.toFixed(3));
  root.style.setProperty('--glass-a2', Math.min(1, ae + 0.08).toFixed(3));
  root.style.setProperty('--bar-a', Math.min(1, ae + 0.24).toFixed(3));
  root.style.setProperty('--bar-a2', Math.min(1, ae + 0.30).toFixed(3));
  root.style.setProperty('--bg-image-blur', `${settings.bgBlur}px`);
  root.style.setProperty('--bg-veil', String(veilPct / 100));

  // ---- 背景自动柔化 + 自动文字明暗 ----
  const bgLum = bgLuminance(resolved, hasImage, preset);
  const s0 = bgLum == null ? (resolved === 'dark' ? 28 : 232) : 255 * Math.pow(Math.min(1, Math.max(0, bgLum)), 1 / 2.2);
  const v = Math.min(1, Math.max(0, veilPct / 100));
  const veilGray = resolved === 'dark' ? 8 : 248;
  const s1 = s0 * (1 - v) + veilGray * v;
  const adapt = (settings.adapt && bgLum != null) ? computeAdaptScrim(resolved, s1) : { rgb: '0, 0, 0', gray: 0, a: 0 };
  root.style.setProperty('--adapt-rgb', adapt.rgb);
  root.style.setProperty('--adapt-a', adapt.a.toFixed(3));
  lastAdapt = { a: adapt.a, gray: adapt.gray };
  const sEff = s1 * (1 - adapt.a) + adapt.gray * adapt.a;
  const tintGray = resolved === 'dark' ? 28 : 243;           // 玻璃面板自身底色的大致灰度
  const compGray = sEff * (1 - ae) + tintGray * ae;          // 面板合成后的实际灰度
  const ink = settings.autoInk ? (compGray >= 132 ? 'dark' : 'light') : (resolved === 'dark' ? 'light' : 'dark');
  root.dataset.ink = ink;
  lastGlass.ink = ink;
  lastGlass.compGray = Math.round(compGray);
  // ---- 卡堆封面与叠层：按当前背景主色 + 文字明暗生成表面颜色（不再固定黑 / 固定白） ----
  const ds = deckSurfaceColors(ink, resolved, !!settings.lights);
  root.style.setProperty('--deck-cover-bg', ds.cover);
  root.style.setProperty('--deck-layer-1', ds.layer1);
  root.style.setProperty('--deck-layer-2', ds.layer2);
  root.style.setProperty('--deck-edge', ds.edge);
  root.style.setProperty('--deck-gloss', ds.gloss);
  root.style.setProperty('--deck-shadow', ds.shadow);
  root.style.setProperty('--deck-layer-shadow', ds.layerShadow);
  // 主题色跟着实际文字明暗走：深色文字用浅色表面色板，浅色文字用深色表面色板
  const acc = applyAccent(ink === 'light' ? 'dark' : 'light');

  // ---- 底部导航文字自动明暗：按导航所在区域（图片底部 22% / 否则整体）与导航自身玻璃合成后的亮度决定 ----
  const navLum = hasImage
    ? (typeof imageNavLum === 'number' ? imageNavLum : bgLum)
    : bgLum;
  let navInk = ink;
  if (navLum != null) {
    const ns0 = 255 * Math.pow(Math.min(1, Math.max(0, navLum)), 1 / 2.2);
    const ns1 = ns0 * (1 - v) + veilGray * v;
    const nsEff = ns1 * (1 - adapt.a) + adapt.gray * adapt.a;
    const barA = Math.min(1, ae + 0.24);
    const tintN = resolved === 'dark' ? 28 : 243;
    const navComp = nsEff * (1 - barA) + tintN * barA;
    navInk = navComp >= 148 ? 'dark' : 'light';
  }
  root.dataset.navInk = navInk;
  lastGlass.navInk = navInk;
  {
    const navMode = navInk === 'light' ? 'dark' : 'light';
    const navRaw = settings.accent === 'auto' ? autoAccentHex(navMode) : settings.accent;
    let navAcc = normalizeAccent(navRaw, navMode);
    if (navInk === 'light') {
      // 深色 / 半透明导航上，选中项用更亮的同色系强调色，避免比未选中文字还暗
      const [nr, ng, nb] = hexToRgb(isHex(navRaw) ? navRaw : FALLBACK_ACCENT_DARK);
      const [nL, nC, nH] = rgbToOklch(nr, ng, nb);
      const Lnice = Math.min(0.88, Math.max(0.82, nL));
      const Cnice = oklchGamutC(Lnice, Math.max(nC, 0.14), nH);
      const brightHex = oklchToHex(Lnice, Cnice, nH);
      const [br, bg2, bb] = hexToRgb(brightHex);
      navAcc = { ...navAcc, hex: brightHex, rgb: rgbStr(br, bg2, bb) };
    }
    const nav = els.nav || document.getElementById('bottomNav');
    if (nav) {
      nav.style.setProperty('--accent', navAcc.hex);
      nav.style.setProperty('--accent-rgb', navAcc.rgb);
      nav.style.setProperty('--accent-ink', navAcc.ink);
      nav.style.setProperty('--muted', navInk === 'light' ? 'rgba(228, 242, 247, 0.88)' : 'rgba(20, 52, 64, 0.84)');
      nav.style.setProperty('--text', navInk === 'light' ? '#ffffff' : '#0c1e26');
    }
  }

  const scene = document.getElementById('bgScene');
  const imgLayer = document.getElementById('bgImage');
  if (scene) {
    let sceneBg = '';
    if (!hasImage) {
      if (settings.bg === 'solid') sceneBg = solidSceneCss(settings.bgSolid);
      else if (settings.bg === 'duo') sceneBg = duoSceneCss(settings.bgDuoA, settings.bgDuoB);
      else if (preset && preset.css) sceneBg = preset.css;
    }
    scene.style.background = sceneBg;
    scene.classList.toggle('has-image', hasImage);
    scene.dataset.bg = hasImage ? 'image' : (settings.bg || 'none');
  }
  if (imgLayer) imgLayer.style.backgroundImage = hasImage ? `url("${bgUrl}")` : 'none';
  applyBgTransform();

  const meta = document.getElementById('metaThemeColor');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#06131a' : '#e9f0f4');

  syncUi(resolved, acc, canBlur);
  saveSettings();
  renderBgGrid();
  syncDecks(resolved, acc);
  if (onChangeCb) {
    try { onChangeCb(resolved, { ...settings }); } catch (err) { console.warn('外观变更回调失败', err); }
  }
}

function syncRange(input, output, value, fmt) {
  if (!input) return;
  if (input.value !== String(value)) input.value = String(value);
  const min = Number(input.min) || 0, max = Number(input.max) || 100;
  const pct = max > min ? ((Number(value) - min) / (max - min)) * 100 : 0;
  input.style.setProperty('--fill', `${Math.max(0, Math.min(100, pct))}%`);
  if (output) output.textContent = fmt(value);
}

function syncUi(resolved, acc, canBlur) {
  if (els.themePicker) {
    els.themePicker.querySelectorAll('.theme-opt').forEach((btn) => {
      const on = btn.dataset.themePref === settings.theme;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  if (els.themeNote) {
    const now = resolved === 'dark' ? '深色' : '浅色';
    els.themeNote.textContent = settings.theme === 'system' ? `跟随系统 · 当前为${now}` : `当前生效：${now}`;
  }
  if (els.tgGlass) {
    const on = !!settings.glass && canBlur;
    els.tgGlass.setAttribute('aria-checked', on ? 'true' : 'false');
    els.tgGlass.disabled = !canBlur;
    els.tgGlass.title = canBlur ? '' : '当前浏览器不支持 backdrop-filter，已自动使用不透明面板';
  }
  if (els.tgLights) {
    els.tgLights.setAttribute('aria-checked', settings.lights ? 'true' : 'false');
    els.tgLights.disabled = !settings.glass || !canBlur;
    els.tgLights.title = (!settings.glass || !canBlur) ? '开启毛玻璃后可调整' : '';
  }
  syncRange(els.rngBlur, els.outBlur, settings.blur, (v) => `${v} px`);
  const alphaNow = resolved === 'dark' ? settings.alphaDark : settings.alphaLight;
  syncRange(els.rngAlpha, els.outAlpha, alphaNow, (v) => `${v}%`);
  if (els.alphaMemory) {
    els.alphaMemory.textContent = `深色记忆 ${settings.alphaDark}% · 浅色记忆 ${settings.alphaLight}%（切换主题时各自记住自己的数值）`;
  }
  if (els.tgGuard) {
    els.tgGuard.setAttribute('aria-checked', settings.guard ? 'true' : 'false');
    const gOff = !settings.glass || !canBlur;
    els.tgGuard.disabled = gOff;
    els.tgGuard.title = gOff ? '开启毛玻璃后可调整' : '';
  }
  if (els.tgAdapt) els.tgAdapt.setAttribute('aria-checked', settings.adapt ? 'true' : 'false');
  if (els.tgAutoInk) els.tgAutoInk.setAttribute('aria-checked', settings.autoInk ? 'true' : 'false');
  if (els.glassStyleSeg) {
    els.glassStyleSeg.querySelectorAll('.glass-style-opt').forEach((btn) => {
      const on = btn.dataset.glassStyle === settings.glassStyle;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
    els.glassStyleSeg.classList.toggle('is-off', !settings.glass || !canBlur);
  }
  syncRange(els.rngBgBlur, els.outBgBlur, settings.bgBlur, (v) => `${v} px`);
  const veilNow = resolved === 'dark' ? settings.veilDark : settings.veilLight;
  syncRange(els.rngVeil, els.outVeil, veilNow, (v) => `${v}%`);
  if (els.veilMemory) {
    els.veilMemory.textContent = `深色记忆 ${settings.veilDark}% · 浅色记忆 ${settings.veilLight}%（切换主题时各自记住自己的数值）`;
  }
  if (els.alphaGuard) {
    const showGuard = settings.guard && lastGlass.boosted;
    els.alphaGuard.hidden = !showGuard;
    if (showGuard) {
      els.alphaGuard.textContent = `当前背景与${resolved === 'dark' ? '深色' : '浅色'}主题反差较大，自动对比度保护把面板实际不透明度加深到约 ${Math.round(lastGlass.a * 100)}%（模糊效果保留；关闭上方保护开关即完全按你设定的 ${alphaNow}% 显示）。`;
    }
  }
  if (els.btnQuick) {
    const label = resolved === 'dark' ? '切换到浅色主题' : '切换到深色主题';
    els.btnQuick.title = label;
    els.btnQuick.setAttribute('aria-label', label);
  }

  // 主题色控件：界面里展示的是“你选的颜色 / 自动取到的颜色”，实际渲染时会按当前主题微调明度
  const isAuto = settings.accent === 'auto';
  const rawHex = (acc && acc.raw ? String(acc.raw) : FALLBACK_ACCENT_DARK).toUpperCase();
  const pickHex = isAuto ? rawHex : String(settings.accent).toUpperCase();
  if (els.btnAccentAuto) {
    els.btnAccentAuto.classList.toggle('active', isAuto);
    els.btnAccentAuto.setAttribute('aria-pressed', isAuto ? 'true' : 'false');
  }
  if (els.accentAutoHex) els.accentAutoHex.textContent = rawHex;
  if (els.accentNote) {
    els.accentNote.textContent = isAuto ? `自动跟随背景 · ${rawHex}` : `自定义 · ${pickHex}`;
  }
  if (els.swatches) {
    els.swatches.querySelectorAll('.swatch').forEach((b) => {
      const on = !isAuto && b.dataset.hex === settings.accent;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  const isCustom = !isAuto && !ACCENT_PRESETS.some((p) => p.hex === settings.accent);
  if (els.accentCustomRow) els.accentCustomRow.classList.toggle('active', isCustom);
  if (els.accentColor) {
    const v = isAuto ? (isHex(rawHex) ? rawHex : FALLBACK_ACCENT_DARK) : settings.accent;
    if (isHex(v) && els.accentColor.value.toLowerCase() !== v.toLowerCase()) els.accentColor.value = v;
  }
  if (els.accentHex) els.accentHex.textContent = pickHex;

  // 背景自定义颜色：取色器、十六进制文本与对应区块的选中态
  const syncColor = (input, code, hex) => {
    if (input && input.value.toLowerCase() !== String(hex).toLowerCase()) input.value = hex;
    if (code) code.textContent = String(hex).toUpperCase();
  };
  syncColor(els.bgSolidPick, els.bgSolidHex, settings.bgSolid);
  syncColor(els.bgDuoA, els.bgDuoAHex, settings.bgDuoA);
  syncColor(els.bgDuoB, els.bgDuoBHex, settings.bgDuoB);
  if (els.bgSolidBlock) els.bgSolidBlock.classList.toggle('active', settings.bg === 'solid');
  if (els.bgDuoBlock) els.bgDuoBlock.classList.toggle('active', settings.bg === 'duo');
}

/* ------------------------------------------------------------------ 背景选择（钱包式卡堆） */
function renderBgGrid() {
  const grid = els.grid;
  if (!grid) return;
  const hasImage = gallery.length > 0;
  let activeId = settings.bg;
  if (activeId === 'image' && !hasImage) activeId = 'none';
  if (!PRESET_IDS.includes(activeId) && activeId !== 'image' && activeId !== 'solid' && activeId !== 'duo') activeId = 'none';
  // 结构签名不含选中项：只换选中态时不重建 DOM，卡堆开合 / 收回过渡才不会被重置；图库变动时才重建
  const gSig = gallery.map((g) => `${g.id}:${g.name}`).join(',');
  const sig = `${gSig}|${settings.bgSolid}|${settings.bgDuoA}|${settings.bgDuoB}`;
  if (sig !== lastGridSig) {
    lastGridSig = sig;
    grid.innerHTML = '';

    const addTile = (id, name, bgCss, isImage, item) => {
      const wrap = document.createElement('div');
      wrap.className = 'bg-tile-wrap';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bg-tile';
      btn.dataset.bg = id;
      if (isImage && item) {
        btn.dataset.imageId = item.id;
        btn.style.backgroundImage = `url("${item.url}")`;
        btn.style.backgroundSize = 'cover';
        btn.style.backgroundPosition = 'center';
      } else if (bgCss) {
        btn.style.background = bgCss;
      }
      const label = document.createElement('span');
      label.className = 'bg-tile-name';
      label.textContent = name;
      btn.appendChild(label);
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        selectBg(id, isImage && item ? item.id : undefined);
        closeDeck('bg');
      });
      wrap.appendChild(btn);
      if (isImage && item) {
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'bg-del';
        del.title = '移除这张图片';
        del.setAttribute('aria-label', `移除${name}`);
        del.textContent = '×';
        del.addEventListener('click', (ev) => { ev.stopPropagation(); removeImage(item.id); });
        wrap.appendChild(del);
        const tune = document.createElement('button');
        tune.type = 'button';
        tune.className = 'bg-tune';
        tune.title = '调整这张背景图的位置与缩放';
        tune.setAttribute('aria-label', `调整${name}的位置与缩放`);
        tune.textContent = '调整';
        tune.addEventListener('click', (ev) => { ev.stopPropagation(); openBgAdjust(item); });
        wrap.appendChild(tune);
      }
      grid.appendChild(wrap);
    };

    for (const p of PRESETS) addTile(p.id, p.name, p.css, false);
    // 自定义颜色背景：纯色 / 双色自动过渡
    addTile('solid', '自定义纯色', solidSceneCss(settings.bgSolid), false);
    addTile('duo', '双色渐变', duoSceneCss(settings.bgDuoA, settings.bgDuoB), false);
    // 已保存的背景图（最多 5 张）
    gallery.forEach((g, idx) => addTile('image', g.name || `图片 ${idx + 1}`, '', true, g));

    // 上传入口（同样包一层卡片容器，卡堆模式下和别的卡片一起排布）
    const upWrap = document.createElement('div');
    upWrap.className = 'bg-tile-wrap';
    const up = document.createElement('button');
    up.type = 'button';
    up.className = 'bg-tile upload';
    up.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V5"/><path d="M7 10l5-5 5 5"/><path d="M4 19h16"/></svg><b>上传图片</b><small>已存 ${gallery.length}/${MAX_BG_IMAGES} 张</small>`;
    up.addEventListener('click', (ev) => { ev.stopPropagation(); pickImageFile(); });
    upWrap.appendChild(up);
    grid.appendChild(upWrap);
  }
  // 同步选中态与序号（不重建 DOM）
  let i = 0;
  grid.querySelectorAll('.bg-tile-wrap').forEach((wrap) => {
    const btn = wrap.querySelector('.bg-tile');
    if (!btn) return;
    const id = btn.dataset.bg || '';
    const on = id === 'image'
      ? (settings.bg === 'image' && btn.dataset.imageId === settings.bgImageId)
      : (!!id && id === settings.bg);
    btn.classList.toggle('selected', on);
    wrap.classList.toggle('selected', on);
    wrap.style.setProperty('--i', String(i++));
  });
  // 纯色 / 双色磁贴跟随取色器实时更新
  const solidBtn = grid.querySelector('.bg-tile[data-bg="solid"]');
  if (solidBtn) solidBtn.style.background = solidSceneCss(settings.bgSolid);
  const duoBtn = grid.querySelector('.bg-tile[data-bg="duo"]');
  if (duoBtn) duoBtn.style.background = duoSceneCss(settings.bgDuoA, settings.bgDuoB);
}

function selectBg(id, imageId) {
  if (id === 'image') {
    const item = gallery.find((g) => g.id === (imageId || settings.bgImageId)) || gallery[0];
    if (!item) return;
    settings.bgImageId = item.id;
  }
  settings.bg = id;
  apply();
}

function pickImageFile() {
  if (gallery.length >= MAX_BG_IMAGES) {
    notify(`最多保存 ${MAX_BG_IMAGES} 张背景图，请先点图片卡右上角 × 删除一张`, true);
    return;
  }
  if (els.file) els.file.click();
}

/* ------------------------------------------------------------------ 钱包式卡片堆叠：展开 / 收起 / 封面 */
const DECK_CFG = {
  // h: 卡片高度；peek: 展开时每张露出的标题条高度；cover: 封面高度
  // step: 叠层每层左右内缩；dealDur / dealGap: 拉出与倒放共用的单卡时长与逐张错峰
  bg: { h: 86, peek: 30, cover: 64, step: 10, dealDur: 480, dealGap: 34 },
  accent: { h: 52, peek: 34, cover: 60, step: 8, dealDur: 440, dealGap: 30 },
};
const DECK_STAGE_MS = 520;   // 与 CSS .deck-stage 的展开 / 收拢时长一致
const DECK_COVER_MS = 440;   // 与 CSS .deck-cover 的收起 / 放回时长一致
const DECK_PEEK_EDGE = 6;    // 折叠时每层露出的高度（层间距）
const deckTimers = { bg: 0, accent: 0 };

function deckEl(name) {
  return name === 'accent' ? els.accentDeck : els.bgDeck;
}

function deckCount(name) {
  const box = name === 'accent' ? els.swatches : els.grid;
  if (!box) return 0;
  return box.querySelectorAll(name === 'accent' ? '.swatch' : '.bg-tile').length;
}

/** 写入卡堆序号（--i）：决定竖向拉出时的错位距离与拉开 / 收回的动画延迟 */
function setDeckIndex(container) {
  if (!container) return;
  const items = Array.prototype.slice.call(container.children).filter((el) => el.matches && el.matches('.bg-tile-wrap, .swatch'));
  items.forEach((el, i) => el.style.setProperty('--i', String(i)));
}

function updateStageHeight(name) {
  const deck = deckEl(name);
  if (!deck) return;
  deck.dataset.mode = settings.deckMode;
  if (settings.deckMode === 'grid') {
    deck.style.removeProperty('--stage-h');
    return;
  }
  const cfg = DECK_CFG[name] || DECK_CFG.bg;
  const n = Math.max(1, deckCount(name));
  deck.style.setProperty('--deck-h', `${cfg.h}px`);
  deck.style.setProperty('--peek', `${cfg.peek}px`);
  deck.style.setProperty('--cover-h', `${cfg.cover}px`);
  deck.style.setProperty('--deck-n', String(n));
  deck.style.setProperty('--stack-step', `${cfg.step}px`);
  deck.style.setProperty('--stack-peek', `${DECK_PEEK_EDGE}px`);
  deck.style.setProperty('--deal-dur', `${cfg.dealDur}ms`);
  deck.style.setProperty('--deal-gap', `${cfg.dealGap}ms`);
  // 竖向拉出：每张露出 peek 的标题条，末尾留出「收起」按钮的位置
  const h = (n - 1) * cfg.peek + cfg.h + 52;
  deck.style.setProperty('--stage-h', `${Math.round(h)}px`);
}

function openDeck(name) {
  if (settings.deckMode === 'grid') return;
  const deck = deckEl(name);
  if (!deck) return;
  const otherName = name === 'accent' ? 'bg' : 'accent';
  const other = deckEl(otherName);
  if (other && other.dataset.open === '1') closeDeck(otherName);
  clearTimeout(deckTimers[name]);
  deckTimers[name] = 0;
  updateStageHeight(name);
  if (name === 'accent') setDeckIndex(els.swatches); else setDeckIndex(els.grid);
  deck.dataset.closing = '0';
  deck.dataset.open = '1';
  const cover = deck.querySelector('.deck-cover');
  if (cover) cover.setAttribute('aria-expanded', 'true');
}

/** 收起：完全倒放拉出动画——卡片按倒序缩回封面，随后舞台收拢、封面放回（各段延迟与拉出镜像） */
function closeDeck(name) {
  const deck = deckEl(name);
  if (!deck || deck.dataset.open !== '1') return;
  const cover = deck.querySelector('.deck-cover');
  if (cover) cover.setAttribute('aria-expanded', 'false');
  if (settings.deckMode === 'grid' || deck.dataset.mode === 'grid') {
    clearTimeout(deckTimers[name]);
    deckTimers[name] = 0;
    deck.dataset.open = '0';
    deck.dataset.closing = '0';
    return;
  }
  if (deck.dataset.closing === '1') return;
  const cfg = DECK_CFG[name] || DECK_CFG.bg;
  const n = Math.max(1, deckCount(name));
  const cardsTotal = (n - 1) * cfg.dealGap + cfg.dealDur;
  const stageDelay = Math.max(0, cardsTotal - DECK_STAGE_MS);
  const coverDelay = Math.max(0, cardsTotal - DECK_COVER_MS);
  const total = Math.max(cardsTotal, DECK_STAGE_MS);
  deck.style.setProperty('--stow-stage-delay', `${stageDelay}ms`);
  deck.style.setProperty('--stow-cover-delay', `${coverDelay}ms`);
  deck.dataset.closing = '1';
  clearTimeout(deckTimers[name]);
  deckTimers[name] = setTimeout(() => {
    if (deck.dataset.closing === '1') {
      deck.dataset.open = '0';
      deck.dataset.closing = '0';
    }
    deckTimers[name] = 0;
  }, total + 30);
}

function closeAllDecks() { closeDeck('bg'); closeDeck('accent'); }

function makeDeckCover(deck) {
  const cover = deck.querySelector('.deck-cover');
  if (!cover) return;
  const inner = document.createElement('span');
  inner.className = 'deck-cover-inner';
  const thumb = document.createElement('span');
  thumb.className = 'deck-thumb';
  const meta = document.createElement('span');
  meta.className = 'deck-meta';
  const b = document.createElement('b');
  const small = document.createElement('small');
  const chev = document.createElement('span');
  chev.className = 'deck-chev';
  chev.setAttribute('aria-hidden', 'true');
  chev.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>';
  meta.appendChild(b);
  meta.appendChild(small);
  inner.appendChild(thumb);
  inner.appendChild(meta);
  inner.appendChild(chev);
  cover.innerHTML = '';
  cover.appendChild(inner);
  return { thumb, b, small };
}

function renderDeckCovers(resolved, acc) {
  // 背景卡堆封面：当前背景缩略图 + 名称 + 卡片数量
  const bgCover = els.bgCover;
  if (bgCover) {
    if (!bgCover.firstChild || !bgCover.querySelector('.deck-cover-inner')) makeDeckCover(els.bgDeck);
    const parts = {
      thumb: bgCover.querySelector('.deck-thumb'),
      b: bgCover.querySelector('.deck-meta b'),
      small: bgCover.querySelector('.deck-meta small'),
    };
    const img = activeImage();
    const hasImage = !!img;
    let activeId = settings.bg;
    if (activeId === 'image' && !hasImage) activeId = 'none';
    if (!PRESET_IDS.includes(activeId) && activeId !== 'image' && activeId !== 'solid' && activeId !== 'duo') activeId = 'none';
    const preset = PRESETS.find((p) => p.id === activeId);
    let name = '默认渐变', css = 'var(--scene-default)';
    if (activeId === 'image' && img) { name = img.name || '我的图片'; css = `url("${img.url}") center / cover no-repeat`; }
    else if (activeId === 'solid') { name = '自定义纯色'; css = solidSceneCss(settings.bgSolid); }
    else if (activeId === 'duo') { name = '双色渐变'; css = duoSceneCss(settings.bgDuoA, settings.bgDuoB); }
    else if (preset && preset.css) { name = preset.name; css = preset.css; }
    parts.thumb.style.background = css;
    parts.b.textContent = `背景 · ${name}`;
    parts.small.textContent = `${deckCount('bg')} 张卡片 · 点按拉出全部背景`;
  }
  // 主题色卡堆封面：当前主题色（自动 / 预设 / 自定义）色球 + 名称 + HEX
  const accentCover = els.accentCover;
  if (accentCover) {
    if (!accentCover.querySelector('.deck-cover-inner')) makeDeckCover(els.accentDeck);
    const parts = {
      thumb: accentCover.querySelector('.deck-thumb'),
      b: accentCover.querySelector('.deck-meta b'),
      small: accentCover.querySelector('.deck-meta small'),
    };
    const isAuto = settings.accent === 'auto';
    const rawHex = (acc && acc.raw ? String(acc.raw) : FALLBACK_ACCENT_DARK).toUpperCase();
    const pickHex = isAuto ? rawHex : String(settings.accent).toUpperCase();
    const preset = !isAuto ? ACCENT_PRESETS.find((p) => p.hex === settings.accent) : null;
    const label = isAuto ? '自动跟随背景' : (preset ? `主题色 · ${preset.name}` : '自定义颜色');
    parts.thumb.className = 'deck-thumb dot';
    parts.thumb.style.background = pickHex;
    parts.b.textContent = label;
    parts.small.textContent = `当前 ${pickHex} · ${deckCount('accent')} 张卡片`;
  }
}

function syncDecks(resolved, acc) {
  for (const name of ['bg', 'accent']) {
    const deck = deckEl(name);
    if (!deck) continue;
    deck.dataset.mode = settings.deckMode;
    if (settings.deckMode === 'grid') {
      clearTimeout(deckTimers[name]);
      deckTimers[name] = 0;
      deck.dataset.open = '0';
      deck.dataset.closing = '0';
      const cover = deck.querySelector('.deck-cover');
      if (cover) cover.setAttribute('aria-expanded', 'false');
    }
    updateStageHeight(name);
  }
  if (els.deckModeSeg) {
    els.deckModeSeg.querySelectorAll('.deck-mode-opt').forEach((btn) => {
      const on = btn.dataset.deckMode === settings.deckMode;
      btn.classList.toggle('active', on);
      btn.setAttribute('aria-checked', on ? 'true' : 'false');
    });
  }
  renderDeckCovers(resolved, acc);
}

async function handleFile(file) {
  if (!file) return;
  if (gallery.length >= MAX_BG_IMAGES) {
    notify(`最多保存 ${MAX_BG_IMAGES} 张背景图，请先删除一张再上传`, true);
    return;
  }
  let blob;
  try {
    blob = await prepareImage(file);
  } catch (err) {
    notify(err.message || String(err), true);
    return;
  }
  const id = 'img-' + Date.now().toString(36) + '-' + Math.floor(Math.random() * 1e4).toString(36);
  const baseName = String(file.name || '我的图片').replace(/\.[^.]+$/, '').trim().slice(0, 14) || `图片 ${gallery.length + 1}`;
  const item = makeGalleryItem(id, blob, baseName, null, null, null, false);
  gallery.push(item);
  settings.bg = 'image';
  settings.bgImageId = id;
  const persisted = await persistGallery();
  lastGridSig = '';
  closeDeck('bg');
  apply();
  if (persisted) notify(`已保存背景图（${gallery.length}/${MAX_BG_IMAGES}）`);
  else notify('背景图已应用，但没能保存到本地（刷新后会恢复原背景）', true);
}

async function removeImage(id) {
  const target = id || settings.bgImageId || (gallery[0] && gallery[0].id);
  const idx = gallery.findIndex((g) => g.id === target);
  if (idx < 0) return;
  const [removed] = gallery.splice(idx, 1);
  try { URL.revokeObjectURL(removed.url); } catch { /* ignore */ }
  if (settings.bg === 'image' && settings.bgImageId === removed.id) {
    settings.bg = 'none';
    settings.bgImageId = '';
  }
  await persistGallery();
  lastGridSig = '';
  apply();
  notify('已移除背景图');
}

/* ------------------------------------------------------------------ 背景图位置 / 缩放调整弹窗 */
function openBgAdjust(item) {
  if (!item) return;
  if (!els.bgAdjustMask) return;
  adjusting = item;
  adjustRatio = (window.innerWidth < 700 && window.innerHeight > window.innerWidth) ? 'phone' : 'wide';
  adjustDrag = null;
  closeDeck('bg');
  if (settings.bg !== 'image' || settings.bgImageId !== item.id) {
    settings.bg = 'image';
    settings.bgImageId = item.id;
    apply();
  } else {
    applyBgTransform();
  }
  els.bgAdjustMask.hidden = false;
  syncAdjustUi();
}

function closeBgAdjust() {
  if (!adjusting) return;
  persistGallery();
  adjusting = null;
  adjustDrag = null;
  if (els.bgAdjustMask) els.bgAdjustMask.hidden = true;
  applyBgTransform();
}

function syncAdjustPreview() {
  const pv = els.bgAdjustPreview;
  const frame = els.bgAdjustFrame;
  if (!pv || !frame || !adjusting) return;
  const fit = normBgFit(adjusting.fit);
  const ratio = adjustRatio === 'phone' ? 9 / 16 : 16 / 9;
  frame.style.aspectRatio = adjustRatio === 'phone' ? '9 / 16' : '16 / 9';
  const availW = Math.min(514, Math.max(200, window.innerWidth - 72));
  const availH = Math.max(130, Math.min(245, window.innerHeight * 0.30));
  const fw = Math.max(110, Math.min(availW, Math.round(availH * ratio)));
  frame.style.width = `${fw}px`;
  frame.style.height = 'auto';
  const px = normBgPct(adjusting.posX, 50);
  const py = normBgPct(adjusting.posY, 50);
  const zoom = normBgZoom(adjusting.zoom);
  pv.style.backgroundImage = `url("${adjusting.url}")`;
  pv.style.backgroundSize = fit === 'contain' ? 'contain' : 'cover';
  pv.style.backgroundPosition = `${px}% ${py}%`;
  pv.style.transformOrigin = `${px}% ${py}%`;
  pv.style.transform = zoom !== 100 ? `scale(${zoom / 100})` : '';
}

function syncAdjustUi() {
  if (!adjusting) return;
  if (els.bgAdjustTitle) els.bgAdjustTitle.textContent = `调整背景图 · ${adjusting.name || '我的图片'}`;
  if (els.bgAdjustRatio) {
    els.bgAdjustRatio.querySelectorAll('[data-ratio]').forEach((b) => {
      const on = b.dataset.ratio === adjustRatio;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  if (els.bgAdjustFit) {
    els.bgAdjustFit.querySelectorAll('[data-fit]').forEach((b) => {
      const on = b.dataset.fit === normBgFit(adjusting.fit);
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  syncRange(els.rngBgPosX, els.outBgPosX, normBgPct(adjusting.posX, 50), (v) => `${v}%`);
  syncRange(els.rngBgPosY, els.outBgPosY, normBgPct(adjusting.posY, 50), (v) => `${v}%`);
  syncRange(els.rngBgZoom, els.outBgZoom, normBgZoom(adjusting.zoom), (v) => `${v}%`);
  syncAdjustPreview();
}

function persistAdjustSoon() {
  if (!adjusting) return;
  clearTimeout(persistAdjustSoon._t);
  persistAdjustSoon._t = setTimeout(() => { persistGallery(); }, 120);
}

function resetBgAdjust() {
  if (!adjusting) return;
  adjusting.fit = 'cover';
  adjusting.posX = 50;
  adjusting.posY = 50;
  adjusting.zoom = 100;
  syncAdjustUi();
  applyBgTransform();
  persistGallery();
}

function bindBgAdjust() {
  const mask = els.bgAdjustMask;
  if (!mask) return;
  if (els.btnBgAdjustClose) els.btnBgAdjustClose.addEventListener('click', closeBgAdjust);
  if (els.btnBgAdjustDone) els.btnBgAdjustDone.addEventListener('click', closeBgAdjust);
  if (els.btnBgAdjustReset) els.btnBgAdjustReset.addEventListener('click', resetBgAdjust);
  mask.addEventListener('click', (ev) => { if (ev.target === mask) closeBgAdjust(); });
  window.addEventListener('resize', () => { if (adjusting) syncAdjustPreview(); });
  if (els.bgAdjustRatio) {
    els.bgAdjustRatio.querySelectorAll('[data-ratio]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adjusting) return;
        adjustRatio = btn.dataset.ratio === 'phone' ? 'phone' : 'wide';
        syncAdjustUi();
      });
    });
  }
  if (els.bgAdjustFit) {
    els.bgAdjustFit.querySelectorAll('[data-fit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!adjusting) return;
        adjusting.fit = normBgFit(btn.dataset.fit);
        syncAdjustUi();
        applyBgTransform();
        persistAdjustSoon();
      });
    });
  }
  const bindSlider = (input, output, key, fmt, norm) => {
    if (!input) return;
    input.addEventListener('input', () => {
      if (!adjusting) return;
      adjusting[key] = norm(input.value);
      syncRange(input, output, adjusting[key], fmt);
      applyBgTransform();
      persistAdjustSoon();
    });
    input.addEventListener('change', () => { if (adjusting) persistGallery(); });
  };
  bindSlider(els.rngBgPosX, els.outBgPosX, 'posX', (v) => `${v}%`, (v) => normBgPct(v, 50));
  bindSlider(els.rngBgPosY, els.outBgPosY, 'posY', (v) => `${v}%`, (v) => normBgPct(v, 50));
  bindSlider(els.rngBgZoom, els.outBgZoom, 'zoom', (v) => `${v}%`, (v) => normBgZoom(v));
  const frame = els.bgAdjustFrame;
  if (frame) {
    frame.addEventListener('pointerdown', (ev) => {
      if (!adjusting || (ev.button && ev.button !== 0)) return;
      adjustDrag = { x: ev.clientX, y: ev.clientY, px: normBgPct(adjusting.posX, 50), py: normBgPct(adjusting.posY, 50) };
      try { frame.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
      ev.preventDefault();
    });
    frame.addEventListener('pointermove', (ev) => {
      if (!adjustDrag || !adjusting) return;
      const r = frame.getBoundingClientRect();
      const z = Math.max(1, normBgZoom(adjusting.zoom) / 100);
      const dx = (ev.clientX - adjustDrag.x) / Math.max(1, r.width) * 100 / z;
      const dy = (ev.clientY - adjustDrag.y) / Math.max(1, r.height) * 100 / z;
      adjusting.posX = normBgPct(adjustDrag.px - dx, 50);
      adjusting.posY = normBgPct(adjustDrag.py - dy, 50);
      syncRange(els.rngBgPosX, els.outBgPosX, adjusting.posX, (v) => `${v}%`);
      syncRange(els.rngBgPosY, els.outBgPosY, adjusting.posY, (v) => `${v}%`);
      applyBgTransform();
    });
    const endDrag = () => {
      if (!adjustDrag) return;
      adjustDrag = null;
      persistGallery();
    };
    frame.addEventListener('pointerup', endDrag);
    frame.addEventListener('pointercancel', endDrag);
    frame.addEventListener('lostpointercapture', endDrag);
  }
}

function resetAll() {
  settings = sanitize(null);
  gallery.forEach((g) => { try { URL.revokeObjectURL(g.url); } catch { /* ignore */ } });
  gallery = [];
  bgUrl = null;
  imageAccent = null;
  imageLum = null;
  idbDel(BG_GALLERY_KEY).catch(() => {});
  idbDel(BG_IMAGE_KEY).catch(() => {});
  lastGridSig = '';
  buildSwatches();
  closeAllDecks();
  apply();
  notify('已恢复默认外观');
}

function toggleTheme() {
  const resolved = resolveTheme();
  settings.theme = resolved === 'dark' ? 'light' : 'dark';
  apply();
}

function set(partial) {
  settings = sanitize({ ...settings, ...partial });
  apply();
}

/* ------------------------------------------------------------------ 设置说明小字收纳：收进“?”气泡，预览提示保持可见 */
let infoPopEl = null;
let infoCloseCb = null;

function getInfoPop() {
  if (infoPopEl && infoPopEl.isConnected) return infoPopEl;
  infoPopEl = document.getElementById('infoPop');
  if (!infoPopEl) {
    infoPopEl = document.createElement('div');
    infoPopEl.id = 'infoPop';
    infoPopEl.className = 'info-pop';
    infoPopEl.setAttribute('role', 'tooltip');
    infoPopEl.hidden = true;
    document.body.appendChild(infoPopEl);
  }
  return infoPopEl;
}

function enhanceHelpTips() {
  const root = document.getElementById('view-settings');
  if (!root || root.dataset.helpReady === '1') return;
  root.dataset.helpReady = '1';
  const groups = new Map();   // 目标标题元素 → 说明文本数组
  const dynGroups = new Map(); // 目标标题元素 → 动态状态元素数组（分别保留元素，气泡打开时读取最新文本）

  const addHelp = (target, src) => {
    if (!target || !src) return;
    const text = (src.textContent || '').replace(/\s+/g, ' ').trim();
    if (!text) return;
    if (!groups.has(target)) groups.set(target, []);
    groups.get(target).push(text);
    src.hidden = true;
    src.classList.add('help-src');
  };
  const addDynHelp = (target, src) => {
    if (!target || !src) return;
    if (!dynGroups.has(target)) dynGroups.set(target, []);
    dynGroups.get(target).push(src);
    src.hidden = true;
    src.classList.add('help-src');
  };

  // 1) 每个设置项 / 自定义颜色块 / 卡堆模式标题下的说明小字
  root.querySelectorAll('.set-label > small, .bg-custom-info > small, .deck-mode-info > small').forEach((small) => {
    const holder = small.parentElement;
    const title = holder ? holder.querySelector('b') : null;
    addHelp(title, small);
  });

  // 2) 卡片标题右侧的静态副注（#themeNote / #accentNote 是动态状态，保留）
  root.querySelectorAll('.card-title > .card-note:not([id])').forEach((note) => {
    const holder = note.parentElement;
    const title = holder ? holder.querySelector('span') : null;
    addHelp(title, note);
  });

  // 3) 卡片里的静态说明段落（仅保留带 id 的动态状态 / 记忆提示；主题色预览说明也一并收进“?”）
  root.querySelectorAll('p.hint, p.preview-hint').forEach((hint) => {
    if (hint.id && hint.id !== 'accentPreviewHint') return;
    const card = hint.closest('.card');
    if (!card) { hint.hidden = true; hint.classList.add('help-src'); return; }
    const title = card.querySelector('.card-title > span');
    addHelp(title, hint);
  });

  // 4) 页面顶部通用说明 → 收进标题旁的“?”
  const headHint = root.querySelector('.settings-head .hint');
  const headTitle = root.querySelector('.settings-head h2');
  if (headHint && headTitle) {
    const text = (headHint.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) {
      if (!groups.has(headTitle)) groups.set(headTitle, []);
      groups.get(headTitle).push(text);
    }
    headHint.hidden = true;
    headHint.classList.add('help-src');
  }

  // 5) 动态状态小字也收进对应“?”：识别引擎运行状态 / 省电模式说明 / 用户账户密码与头像说明
  addDynHelp(root.querySelector('#engineCard .card-title > span'), document.getElementById('engineCurrent'));
  addDynHelp(document.getElementById('tgPowerSave')?.closest('.set-row')?.querySelector('.set-label > b'), document.getElementById('powerSaveStatus'));
  const gateTitle = root.querySelector('#gateCard .card-title > span');
  addDynHelp(gateTitle, document.getElementById('gateCardStatus'));
  addDynHelp(gateTitle, document.getElementById('avatarHint'));

  const pop = getInfoPop();
  const closePop = () => {
    pop.hidden = true;
    pop.textContent = '';
    root.querySelectorAll('.info-dot.active').forEach((d) => {
      d.classList.remove('active');
      d.setAttribute('aria-expanded', 'false');
    });
  };
  infoCloseCb = closePop;

  const openPop = (dot, text) => {
    pop.textContent = text;
    pop.hidden = false;
    const r = dot.getBoundingClientRect();
    const pr = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = r.left + r.width / 2 - pr.width / 2;
    left = Math.max(10, Math.min(vw - pr.width - 10, left));
    let top = r.bottom + 8;
    if (top + pr.height > vh - 12) top = r.top - pr.height - 8;
    top = Math.max(10, Math.min(vh - pr.height - 12, top));
    pop.style.left = Math.round(left) + 'px';
    pop.style.top = Math.round(top) + 'px';
  };

  let n = 0;
  const helpTargets = [...groups.keys()];
  for (const t of dynGroups.keys()) if (t && !helpTargets.includes(t)) helpTargets.push(t);
  helpTargets.forEach((target) => {
    if (!target) return;
    const statics = groups.get(target) || [];
    const dyns = dynGroups.get(target) || [];
    const buildText = () => {
      const staticText = statics.join('\n\n');
      const dynText = dyns.map((el) => (el.textContent || '').replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n\n');
      return [staticText, dynText].filter(Boolean).join('\n\n');
    };
    const dot = document.createElement('button');
    dot.type = 'button';
    dot.className = 'info-dot';
    dot.dataset.tipKey = 'tip-' + (++n);
    dot.setAttribute('aria-label', '查看这项设置的说明');
    dot.setAttribute('aria-expanded', 'false');
    dot.textContent = '?';
    dot.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const wasOpen = dot.classList.contains('active');
      closePop();
      if (!wasOpen) {
        dot.classList.add('active');
        dot.setAttribute('aria-expanded', 'true');
        openPop(dot, buildText());
      }
    });
    target.appendChild(dot);
  });

  document.addEventListener('click', (ev) => {
    const t = ev.target;
    if (t && t.closest && (t.closest('.info-dot') || t.closest('.info-pop'))) return;
    if (infoCloseCb) infoCloseCb();
  });
  window.addEventListener('scroll', () => { if (infoCloseCb) infoCloseCb(); }, true);
  window.addEventListener('resize', () => { if (infoCloseCb) infoCloseCb(); });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' || ev.key === 'Esc') { if (infoCloseCb) infoCloseCb(); }
  });
}

/* ------------------------------------------------------------------ 初始化 */
export function initAppearance(options = {}) {
  onChangeCb = typeof options.onChange === 'function' ? options.onChange : null;
  if (typeof options.notify === 'function') notify = options.notify;

  els = {
    themePicker: document.getElementById('themePicker'),
    themeNote: document.getElementById('themeNote'),
    tgGlass: document.getElementById('tgGlass'),
    tgLights: document.getElementById('tgLights'),
    glassStyleSeg: document.getElementById('glassStyleSeg'),
    rngBlur: document.getElementById('rngBlur'),
    outBlur: document.getElementById('outBlur'),
    rngAlpha: document.getElementById('rngAlpha'),
    outAlpha: document.getElementById('outAlpha'),
    alphaGuard: document.getElementById('alphaGuard'),
    alphaMemory: document.getElementById('alphaMemory'),
    tgGuard: document.getElementById('tgGuard'),
    rngBgBlur: document.getElementById('rngBgBlur'),
    outBgBlur: document.getElementById('outBgBlur'),
    rngVeil: document.getElementById('rngVeil'),
    outVeil: document.getElementById('outVeil'),
    veilMemory: document.getElementById('veilMemory'),
    tgAdapt: document.getElementById('tgAdapt'),
    tgAutoInk: document.getElementById('tgAutoInk'),
    nav: document.getElementById('bottomNav'),
    deckModeSeg: document.getElementById('deckModeSeg'),
    bgDeck: document.getElementById('bgDeck'),
    bgCover: document.getElementById('bgCover'),
    accentDeck: document.getElementById('accentDeck'),
    accentCover: document.getElementById('accentCover'),
    grid: document.getElementById('bgGrid'),
    file: document.getElementById('bgFile'),
    bgSolidBlock: document.getElementById('bgSolidBlock'),
    bgDuoBlock: document.getElementById('bgDuoBlock'),
    bgSolidPick: document.getElementById('bgSolidPick'),
    bgSolidHex: document.getElementById('bgSolidHex'),
    bgDuoA: document.getElementById('bgDuoA'),
    bgDuoAHex: document.getElementById('bgDuoAHex'),
    bgDuoB: document.getElementById('bgDuoB'),
    bgDuoBHex: document.getElementById('bgDuoBHex'),
    reset: document.getElementById('btnAppearanceReset'),
    btnQuick: document.getElementById('btnQuickTheme'),
    btnAccentAuto: document.getElementById('btnAccentAuto'),
    accentAutoHex: document.getElementById('accentAutoHex'),
    accentNote: document.getElementById('accentNote'),
    swatches: document.getElementById('accentSwatches'),
    accentCustomRow: document.getElementById('accentCustomRow'),
    accentColor: document.getElementById('accentColor'),
    accentHex: document.getElementById('accentHex'),
    btnAccentSave: document.getElementById('btnAccentSave'),
    bgAdjustMask: document.getElementById('bgAdjustMask'),
    bgAdjustTitle: document.getElementById('bgAdjustTitle'),
    bgAdjustFrame: document.getElementById('bgAdjustFrame'),
    bgAdjustPreview: document.getElementById('bgAdjustPreview'),
    bgAdjustRatio: document.getElementById('bgAdjustRatio'),
    bgAdjustFit: document.getElementById('bgAdjustFit'),
    rngBgPosX: document.getElementById('rngBgPosX'),
    outBgPosX: document.getElementById('outBgPosX'),
    rngBgPosY: document.getElementById('rngBgPosY'),
    outBgPosY: document.getElementById('outBgPosY'),
    rngBgZoom: document.getElementById('rngBgZoom'),
    outBgZoom: document.getElementById('outBgZoom'),
    btnBgAdjustReset: document.getElementById('btnBgAdjustReset'),
    btnBgAdjustDone: document.getElementById('btnBgAdjustDone'),
    btnBgAdjustClose: document.getElementById('btnBgAdjustClose'),
  };

  settings = loadSettings();
  buildSwatches();
  bindUi();
  enhanceHelpTips();
  apply();

  // 异步取回背景图库（旧版单张背景图会自动迁移进来）
  (async () => {
    gallery = await loadGallery();
    if (settings.bg === 'image') {
      if (!gallery.length) {
        settings.bg = 'none';
        settings.bgImageId = '';
      } else if (!gallery.some((g) => g.id === settings.bgImageId)) {
        settings.bgImageId = gallery[0].id;
      }
    }
    lastGridSig = '';
    apply();
  })();

  if (mq) {
    const onScheme = () => { if (settings.theme === 'system') apply(); };
    if (mq.addEventListener) mq.addEventListener('change', onScheme);
    else if (mq.addListener) mq.addListener(onScheme);
  }
  initialized = true;

  return {
    get settings() { return { ...settings }; },
    resolvedTheme: () => resolveTheme(),
    hasImage: () => !!bgUrl,
    effectiveAccent: () => (lastAccent ? { ...lastAccent.n, source: lastAccent.raw } : null),
    set,
    reset: resetAll,
    toggleTheme,
    selectBg,
    removeImage,
    ready: () => initialized,
  };
}

function swatchInk(hex) {
  // 实心满颜色填充（和背景预设卡片一致）：比较白色与同色系深墨的对比度，选更清晰的一种
  const [r, g, b] = hexToRgb(hex);
  const l = relLum(r, g, b);
  const darkInk = mixHex(hex, '#04121a', 0.86);
  const [dr, dg, db] = hexToRgb(darkInk);
  const cWhite = 1.05 / (l + 0.05);
  const cDark = (l + 0.05) / (relLum(dr, dg, db) + 0.05);
  return cWhite >= cDark ? '#ffffff' : darkInk;
}

function selectAccent(hex) {
  settings.accent = hex;
  apply();
  closeDeck('accent');
}

function removeCustomAccent(hex) {
  const idx = settings.customAccents.indexOf(hex);
  if (idx < 0) return;
  settings.customAccents.splice(idx, 1);
  buildSwatches();
  apply();
  notify(`已删除保存的颜色 ${hex.toUpperCase()}`);
}

function saveCustomAccent() {
  const hex = els.accentColor && isHex(els.accentColor.value) ? els.accentColor.value.toLowerCase() : '';
  if (!hex) return;
  const pull = settings.deckMode !== 'grid' && els.accentDeck;
  if (settings.customAccents.includes(hex)) {
    notify('这个颜色已经保存在卡堆里了');
  } else if (settings.customAccents.length >= MAX_CUSTOM_ACCENTS) {
    notify(`最多保存 ${MAX_CUSTOM_ACCENTS} 个自定义颜色，请先点卡片右上角 × 删除一个`, true);
    if (pull && els.accentDeck.dataset.open !== '1') openDeck('accent');
    return;
  } else {
    settings.customAccents.push(hex);
    buildSwatches();
    apply();
    notify(`已保存自定义颜色 ${hex.toUpperCase()}（${settings.customAccents.length}/${MAX_CUSTOM_ACCENTS}）`);
  }
  if (pull && els.accentDeck.dataset.open !== '1') openDeck('accent');
}

function buildSwatches() {
  if (!els.swatches) return;
  els.swatches.innerHTML = '';
  const addSwatch = (hex, label, saved) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = saved ? 'swatch custom' : 'swatch';
    btn.dataset.hex = hex;
    if (saved) btn.dataset.saved = '1';
    btn.title = saved ? `${label} ${hex.toUpperCase()}（点右侧 × 删除）` : `${label} ${hex.toUpperCase()}`;
    btn.setAttribute('aria-pressed', 'false');
    btn.style.background = hex;
    const ink = swatchInk(hex);
    btn.style.color = ink;
    btn.style.setProperty('--sw-ink', ink);
    const dot = document.createElement('i');
    dot.style.background = hex;
    btn.appendChild(dot);
    const nameEl = document.createElement('span');
    nameEl.className = 'swatch-name';
    nameEl.textContent = label;
    btn.appendChild(nameEl);
    const hexEl = document.createElement('small');
    hexEl.className = 'swatch-hex';
    hexEl.textContent = hex.toUpperCase();
    btn.appendChild(hexEl);
    if (saved) {
      const del = document.createElement('button');
      del.type = 'button';
      del.className = 'swatch-del';
      del.title = '删除这个保存的颜色';
      del.setAttribute('aria-label', `删除${label} ${hex.toUpperCase()}`);
      del.textContent = '×';
      del.addEventListener('click', (ev) => { ev.stopPropagation(); removeCustomAccent(hex); });
      btn.appendChild(del);
    }
    btn.addEventListener('click', () => selectAccent(hex));
    els.swatches.appendChild(btn);
  };
  for (const p of ACCENT_PRESETS) addSwatch(p.hex, p.name, false);
  for (const hex of settings.customAccents) addSwatch(hex, '自定义', true);
  setDeckIndex(els.swatches);
}
function bindRange(input, output, key, fmt) {
  if (!input) return;
  input.addEventListener('input', () => {
    settings[key] = clampNum(input.value, Number(input.min) || 0, Number(input.max) || 100, DEFAULT_SETTINGS[key]);
    apply();
  });
}

function bindUi() {
  if (els.themePicker) {
    els.themePicker.querySelectorAll('.theme-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        settings.theme = btn.dataset.themePref;
        apply();
      });
    });
  }
  if (els.tgGlass) {
    els.tgGlass.addEventListener('click', () => {
      settings.glass = !settings.glass;
      apply();
    });
  }
  if (els.tgLights) {
    els.tgLights.addEventListener('click', () => {
      settings.lights = !settings.lights;
      apply();
    });
  }
  if (els.glassStyleSeg) {
    els.glassStyleSeg.querySelectorAll('.glass-style-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.glassStyle;
        if (v !== 'liquid' && v !== 'frost') return;
        settings.glassStyle = v;
        apply();
      });
    });
  }
  if (els.btnAccentAuto) {
    els.btnAccentAuto.addEventListener('click', () => {
      settings.accent = 'auto';
      apply();
    });
  }
  if (els.accentColor) {
    els.accentColor.addEventListener('input', () => {
      if (isHex(els.accentColor.value)) {
        settings.accent = els.accentColor.value.toLowerCase();
        apply();
      }
    });
  }
  if (els.btnAccentSave) els.btnAccentSave.addEventListener('click', saveCustomAccent);
  bindRange(els.rngBlur, els.outBlur, 'blur', (v) => `${v} px`);
  if (els.rngAlpha) {
    els.rngAlpha.addEventListener('input', () => {
      const v = clampNum(els.rngAlpha.value, 0, 100, 60);
      if (resolveTheme() === 'dark') settings.alphaDark = v;
      else settings.alphaLight = v;
      apply();
    });
  }
  if (els.tgGuard) {
    els.tgGuard.addEventListener('click', () => {
      settings.guard = !settings.guard;
      apply();
    });
  }
  if (els.tgAdapt) {
    els.tgAdapt.addEventListener('click', () => {
      settings.adapt = !settings.adapt;
      apply();
    });
  }
  if (els.tgAutoInk) {
    els.tgAutoInk.addEventListener('click', () => {
      settings.autoInk = !settings.autoInk;
      apply();
    });
  }
  // 钱包式卡堆：点封面拉出，点「收起」或按 Esc 收回
  for (const name of ['bg', 'accent']) {
    const deck = deckEl(name);
    if (!deck) continue;
    const cover = deck.querySelector('.deck-cover');
    const close = deck.querySelector('.deck-close');
    if (cover) cover.addEventListener('click', () => {
      if (deck.dataset.mode === 'grid') return;
      if (deck.dataset.open === '1' && deck.dataset.closing !== '1') closeDeck(name); else openDeck(name);
    });
    if (close) close.addEventListener('click', (ev) => { ev.stopPropagation(); closeDeck(name); });
  }
  if (els.deckModeSeg) {
    els.deckModeSeg.querySelectorAll('.deck-mode-opt').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.deckMode;
        if (v !== 'pull' && v !== 'grid') return;
        closeAllDecks();
        settings.deckMode = v;
        apply();
      });
    });
  }
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' || ev.key === 'Esc') {
      if (els.bgAdjustMask && !els.bgAdjustMask.hidden) { closeBgAdjust(); return; }
      closeAllDecks();
    }
  }, false);
  bindRange(els.rngBgBlur, els.outBgBlur, 'bgBlur', (v) => `${v} px`);
  if (els.rngVeil) {
    els.rngVeil.addEventListener('input', () => {
      const v = clampNum(els.rngVeil.value, 0, 80, 15);
      if (resolveTheme() === 'dark') settings.veilDark = v;
      else settings.veilLight = v;
      apply();
    });
  }
  if (els.file) {
    els.file.addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      e.target.value = '';
      if (f) handleFile(f);
    });
  }
  // 自定义背景颜色：改动任一取色器即切到对应的自定义背景模式
  if (els.bgSolidPick) {
    els.bgSolidPick.addEventListener('input', () => {
      if (!isHex(els.bgSolidPick.value)) return;
      settings.bgSolid = els.bgSolidPick.value.toLowerCase();
      settings.bg = 'solid';
      apply();
    });
  }
  const onDuoPick = () => {
    if (!isHex(els.bgDuoA.value) || !isHex(els.bgDuoB.value)) return;
    settings.bgDuoA = els.bgDuoA.value.toLowerCase();
    settings.bgDuoB = els.bgDuoB.value.toLowerCase();
    settings.bg = 'duo';
    apply();
  };
  if (els.bgDuoA) els.bgDuoA.addEventListener('input', onDuoPick);
  if (els.bgDuoB) els.bgDuoB.addEventListener('input', onDuoPick);
  if (els.reset) els.reset.addEventListener('click', resetAll);
  bindBgAdjust();
}
