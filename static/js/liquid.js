// 液态玻璃（iOS 26）交互层：
// 1) 在较新的 Chromium 上启用 SVG 折射滤镜（覆盖 CSS 里的 backdrop-filter: url(#lg-refract)）
// 2) 指针移动时更新 --lgx / --lgy，让镜面高光跟着指针流动
// 3) 底部导航选中胶囊的「液态」滑动指示器（切页时带一点回弹）

const REFRACT_MIN_CHROME = 120;

/** 是否能用 backdrop-filter: url(#filter) 做真正折射：目前只有较新的 Chromium 内核支持，
 *  而且不支持的浏览器遇到 url() 会连模糊一起丢掉，所以这里用 UA + 版本做保守判断。 */
function canRefract() {
  try {
    const ua = navigator.userAgent || '';
    if (/Firefox\//.test(ua)) return false;
    const m = ua.match(/Chrome\/(\d+)/);
    if (!m) return false;
    return Number(m[1]) >= REFRACT_MIN_CHROME;
  } catch { return false; }
}

const GLINT_SELECTOR = '.card, .glass-sample-card, .bottom-nav, .top-dock, .btn, .emo-chip, .stat, .h-item, .theme-opt, .accent-auto, .swatch, .glass-style-opt, .seg, .seg-pill';

export function initLiquid() {
  const root = document.documentElement;
  root.classList.toggle('lg-refract', canRefract());

  const reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

  /* ------------------------------------------------------------ 指针镜面高光 */
  const isLiquid = () => root.dataset.glass === 'on' && root.dataset.glassStyle === 'liquid';
  let activeEl = null;

  function resetGlint() {
    if (!activeEl) return;
    activeEl.style.removeProperty('--lgx');
    activeEl.style.removeProperty('--lgy');
    activeEl = null;
  }
  function applyGlint(x, y) {
    if (!activeEl || !activeEl.isConnected || !isLiquid()) { resetGlint(); return; }
    const r = activeEl.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const px = Math.max(0, Math.min(1, (x - r.left) / r.width));
    const py = Math.max(0, Math.min(1, (y - r.top) / r.height));
    activeEl.style.setProperty('--lgx', (px * 100).toFixed(1) + '%');
    activeEl.style.setProperty('--lgy', (py * 100).toFixed(1) + '%');
  }
  function onPointerMove(e) {
    if (!isLiquid()) { resetGlint(); return; }
    const el = e.target && e.target.closest ? e.target.closest(GLINT_SELECTOR) : null;
    if (el !== activeEl) {
      resetGlint();
      activeEl = el;
    }
    if (!activeEl) return;
    applyGlint(e.clientX, e.clientY);
  }
  if (!reduceMotion) {
    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerdown', onPointerMove, { passive: true });
    document.addEventListener('pointercancel', resetGlint, { passive: true });
    window.addEventListener('blur', resetGlint);
  }

  /* ------------------------------------------------------------ 底部导航液态指示器 */
  const inner = document.getElementById('tabs');
  let indicator = null;

  function ensureIndicator() {
    if (!inner || indicator) return;
    indicator = inner.querySelector('.nav-indicator');
    if (!indicator) {
      indicator = document.createElement('span');
      indicator.className = 'nav-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      inner.insertBefore(indicator, inner.firstChild);
    }
  }

  function placeIndicator() {
    ensureIndicator();
    if (!inner || !indicator) return;
    const tab = inner.querySelector('.tab.active') || inner.querySelector('.tab');
    if (!tab) return;
    const ir = inner.getBoundingClientRect();
    const tr = tab.getBoundingClientRect();
    if (!tr.width) return;
    const setPos = () => {
      indicator.style.setProperty('--ind-x', (tr.left - ir.left).toFixed(2) + 'px');
      indicator.style.setProperty('--ind-w', tr.width.toFixed(2) + 'px');
    };
    if (!indicator.dataset.ready) {
      // 首次出现：先无动画就位，再淡入，避免从最左侧滑过来
      indicator.style.transition = 'none';
      setPos();
      requestAnimationFrame(() => requestAnimationFrame(() => {
        indicator.style.transition = '';
        indicator.dataset.ready = '1';
      }));
    } else {
      setPos();
    }
  }

  window.addEventListener('emopulse:view', () => placeIndicator());
  window.addEventListener('resize', () => placeIndicator(), { passive: true });
  window.addEventListener('load', () => placeIndicator());
  if (inner && window.ResizeObserver) {
    try { new ResizeObserver(() => placeIndicator()).observe(inner); } catch { /* ignore */ }
  }
  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(() => placeIndicator()).catch(() => {});
  }
  placeIndicator();

  return {
    refractEnabled: canRefract(),
    placeIndicator,
  };
}
