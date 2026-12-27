import { api } from './api.js';

// 应用版本号与版本说明弹窗。
// 版本号与项目根目录 CHANGELOG.md、server/app.py 的 FastAPI version 保持一致。
export const APP_VERSION = '0.10.15';

function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

/** 极简 Markdown 渲染：只支持标题（#/##/###）、无序列表、段落、行内代码与加粗，够版本说明用。 */
export function renderChangelog(md) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let inList = false;
  let para = [];
  const flushPara = () => {
    if (para.length) {
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
      para = [];
    }
  };
  const closeList = () => {
    if (inList) { out.push('</ul>'); inList = false; }
  };
  for (const raw of lines) {
    const line = raw.trimEnd();
    const t = line.trim();
    if (!t) {
      flushPara();
      closeList();
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(t);
    if (h) {
      flushPara();
      closeList();
      const level = Math.min(3, h[1].length);
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(t);
    if (quote) {
      flushPara();
      closeList();
      out.push(`<p class="hint">${inline(quote[1])}</p>`);
      continue;
    }
    const li = /^[-*]\s+(.*)$/.exec(t);
    if (li) {
      flushPara();
      if (!inList) { out.push('<ul>'); inList = true; }
      out.push(`<li>${inline(li[1])}</li>`);
      continue;
    }
    closeList();
    para.push(t);
  }
  flushPara();
  closeList();
  return out.join('\n');
}

export function initVersion() {
  document.querySelectorAll('[data-app-version]').forEach((el) => {
    el.textContent = `v${APP_VERSION}`;
  });
  const mask = document.getElementById('changelogMask');
  const openBtn = document.getElementById('btnChangelog');
  const closeBtn = document.getElementById('btnChangelogClose');
  const body = document.getElementById('changelogBody');
  if (!mask || !openBtn || !body) return;

  let loaded = false;
  const close = () => { mask.hidden = true; };
  const open = async () => {
    mask.hidden = false;
    if (closeBtn && closeBtn.focus) { try { closeBtn.focus(); } catch { /* ignore */ } }
    if (loaded) return;
    try {
      const data = await api('/api/changelog');
      body.innerHTML = renderChangelog((data && data.markdown) || '');
      if (!data.markdown) body.innerHTML = '<p class="hint">暂无版本说明（项目根目录缺少 CHANGELOG.md）。</p>';
      loaded = true;
    } catch (err) {
      body.innerHTML = `<p class="hint">版本说明加载失败：${esc(err && err.message ? err.message : String(err))}（也可以直接查看项目根目录的 CHANGELOG.md）。</p>`;
    }
  };
  openBtn.addEventListener('click', open);
  if (closeBtn) closeBtn.addEventListener('click', close);
  mask.addEventListener('click', (e) => { if (e.target === mask) close(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !mask.hidden) close(); });
}
