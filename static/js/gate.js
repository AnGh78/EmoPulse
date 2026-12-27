// EmoPulse 开屏门禁：本机账号 / 密码 + 免责声明强制确认。
// 说明：密码哈希只存浏览器 localStorage，用于防止他人随手打开本机页面；
// 不是数据加密，也不联网、不上传任何面部或会话数据。

const GATE_KEY = 'emopulse.gate.v1';
const AVATAR_KEY = 'emopulse.avatar.v1';

export const DISCLAIMER_TITLE = '使用前请阅读 · 仅供娱乐，不做任何医疗参考';

export const DISCLAIMER_ITEMS = [
  '仅供娱乐与自我观察：所有情绪、强度、心率相关结论都是基于面部动作与心率数值的粗略估计，不能当作心理测评、医学诊断、治疗依据或健康监测数据。',
  '不做任何医疗参考：本项目不是医疗器械，不评估抑郁、焦虑、压力障碍或任何疾病；如有关健康或情绪困扰，请咨询具备资质的专业人员。',
  '非适用场景：不得用于工作场所或教育机构中评估员工 / 学生，不得用于招聘面试、绩效考核、课堂专注度监控、测谎、判断他人真实想法，或对他人进行画像与打分。',
  '他人入镜需同意：录制含他人面部的视频或开启摄像头前，请取得当事人明确同意；不要偷偷采集他人面部信息。',
  '完全本地：摄像头画面、视频、面部特征与会话记录只在这台设备上处理并保存在本机浏览器 / 本地数据库，不上传到任何服务器，也不用于广告或模型训练。',
  '本地密码不是加密：开屏密码仅防止随手查看，不能阻止能接触这台设备的人绕过；如需真正保护记录，请使用系统账户锁屏或定期删除会话。',
];

export const DISCLAIMER_TEXT = DISCLAIMER_ITEMS.map((s, i) => `${i + 1}. ${s}`).join('\n');

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function loadGate() {
  try {
    const raw = JSON.parse(localStorage.getItem(GATE_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    if (!raw.user || !raw.salt || !raw.hash) return null;
    return {
      user: String(raw.user),
      salt: String(raw.salt),
      hash: String(raw.hash),
      remember: !!raw.remember,
      accepted: !!raw.accepted,
      createdAt: raw.createdAt || 0,
    };
  } catch { return null; }
}

function saveGate(obj) {
  localStorage.setItem(GATE_KEY, JSON.stringify(obj));
}

export function clearGate() {
  localStorage.removeItem(GATE_KEY);
}

/** 自定义头像：仅保存压缩后的方形 JPEG dataURL 在本机浏览器，不上传。 */
export function loadAvatar() {
  try {
    const s = localStorage.getItem(AVATAR_KEY);
    return s && /^data:image\/(jpeg|png|webp);base64,/i.test(s) ? s : null;
  } catch { return null; }
}

export function clearAvatar() {
  try { localStorage.removeItem(AVATAR_KEY); } catch { /* ignore */ }
}

function saveAvatar(dataUrl) {
  try {
    localStorage.setItem(AVATAR_KEY, dataUrl);
  } catch {
    throw new Error('本地存储空间不足，无法保存头像');
  }
}

/** 读取用户选择的图片：居中裁成正方形并压缩为 256×256 JPEG，避免撑爆 localStorage（约 5MB）。 */
async function fileToAvatarDataUrl(file) {
  if (!file) throw new Error('没有选择图片文件');
  if (file.type && !/^image\//i.test(file.type)) throw new Error('请选择图片文件（JPG / PNG / WebP 等）');
  if (file.size > 15 * 1024 * 1024) throw new Error('图片超过 15MB，请换一张小一点的图片');
  let src = null;
  try {
    if (typeof createImageBitmap === 'function') src = await createImageBitmap(file);
  } catch { src = null; }
  if (!src) {
    src = await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法解析这张图片，请换 JPG / PNG 格式')); };
      img.src = url;
    });
  }
  const w = src.width || src.naturalWidth || 0;
  const h = src.height || src.naturalHeight || 0;
  if (!w || !h) throw new Error('图片尺寸无效');
  const side = Math.min(w, h);
  const SIZE = 256;
  const cv = document.createElement('canvas');
  cv.width = SIZE; cv.height = SIZE;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, (w - side) / 2, (h - side) / 2, side, side, 0, 0, SIZE, SIZE);
  if (src.close) { try { src.close(); } catch { /* ignore */ } }
  return cv.toDataURL('image/jpeg', 0.86);
}

function randomHex(len = 16) {
  const a = new Uint8Array(len);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (let i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
  return Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** PBKDF2-SHA256 派生密码哈希；旧浏览器无 crypto.subtle 时降级为带盐摘要（并标注前缀）。 */
export async function hashPass(pass, salt) {
  const text = `${salt}::emopulse::${pass}`;
  if (globalThis.crypto && crypto.subtle) {
    try {
      const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(text), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits(
        { name: 'PBKDF2', salt: new TextEncoder().encode(salt), iterations: 100000, hash: 'SHA-256' },
        key,
        256,
      );
      return `pbkdf2:${toHex(bits)}`;
    } catch { /* 落到降级算法 */ }
  }
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `fnv:${h.toString(16).padStart(8, '0')}`;
}

function equalStr(a, b) {
  const x = String(a || ''), y = String(b || '');
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

function disclaimerHtml() {
  return `<div class="gate-disclaimer-body">
    <b>${esc(DISCLAIMER_TITLE)}</b>
    <ol>${DISCLAIMER_ITEMS.map((s) => `<li>${esc(s)}</li>`).join('')}</ol>
  </div>`;
}

export function logout() {
  const g = loadGate();
  if (!g) return false;
  saveGate({ ...g, remember: false });
  updateGateCard();
  updateUserDock();
  return true;
}

function avatarLetter(name) {
  const s = String(name || '').trim();
  return s ? Array.from(s)[0].toUpperCase() : '?';
}

function avatarColor(name) {
  let h = 0;
  for (const ch of String(name || '')) h = (h * 31 + ch.codePointAt(0)) % 360;
  return `hsl(${h} 58% 48%)`;
}

/** 同步左上角悬浮胶囊与设置页账户卡片的头像 / 账号名 */
export function updateUserDock() {
  const g = loadGate();
  const name = g ? g.user : '未登录';
  const letter = avatarLetter(name);
  const color = g ? avatarColor(g.user) : 'var(--muted)';
  const photo = g ? loadAvatar() : null;
  for (const id of ['userDockAvatar', 'accountAvatar']) {
    const el = $(id);
    if (!el) continue;
    if (photo) {
      el.classList.add('has-photo');
      el.textContent = '';
      el.style.background = `#1c2b33 url("${photo}") center / cover no-repeat`;
    } else {
      el.classList.remove('has-photo');
      el.style.background = color;
      el.textContent = letter;
    }
  }
  const dn = $('userDockName');
  if (dn) dn.textContent = name;
  const an = $('accountName');
  if (an) an.textContent = name;
  const info = $('accountInfo');
  if (info) {
    info.textContent = g
      ? `本机账号 · ${g.remember ? '已记住本机（免输）' : '每次打开需输入密码'}${g.createdAt ? ` · 创建于 ${new Date(g.createdAt).toLocaleDateString('zh-CN')}` : ''}`
      : '本机账号只保存在这台设备的浏览器里';
  }
  const reset = $('btnAvatarReset');
  if (reset) reset.hidden = !(g && photo);
  const pick = $('accountAvatarPick');
  if (pick) pick.title = g ? '点击上传或更换自定义头像（仅保存在本机浏览器）' : '请先设置本机账号后再上传头像';
}

/** 设置页常驻入口：查看完整声明、修改 / 重置密码（无论开屏是否跳过都要绑定） */
function bindGateSettingsUi({ openGate, notify } = {}) {
  const dmBody = $('disclaimerBody');
  if (dmBody) dmBody.innerHTML = disclaimerHtml();
  $('btnDisclaimer')?.addEventListener('click', () => {
    const dm = $('disclaimerMask');
    if (dm) dm.hidden = false;
  });
  $('btnDisclaimerClose')?.addEventListener('click', () => {
    const dm = $('disclaimerMask');
    if (dm) dm.hidden = true;
  });
  $('disclaimerMask')?.addEventListener('click', (e) => {
    if (e.target === $('disclaimerMask')) $('disclaimerMask').hidden = true;
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && $('disclaimerMask') && !$('disclaimerMask').hidden) $('disclaimerMask').hidden = true;
  });
  $('btnGateChange')?.addEventListener('click', () => openGate(loadGate() ? 'change' : 'setup'));
  $('btnLogout')?.addEventListener('click', () => {
    if (!window.confirm('退出登录？本机账号与密码会保留，下次打开需要重新输入；已有会话记录不会删除。')) return;
    if (logout()) {
      openGate('login');
      if (notify) notify('已退出登录，请重新输入本机密码');
    }
  });
  $('userDock')?.addEventListener('click', () => {
    document.querySelector('#bottomNav .tab[data-view="settings"]')?.click();
    setTimeout(() => $('gateCard')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  });
  $('btnGateReset')?.addEventListener('click', () => {
    if (!window.confirm('重置本机密码？此操作只清除密码设置，不会删除已有的会话记录，随后需重新设置账号与密码。')) return;
    clearGate();
    clearAvatar();
    updateGateCard();
    updateUserDock();
    openGate('setup');
    if (notify) notify('本机密码已重置，历史记录仍保留');
  });
  // 自定义头像：点击头像选择图片（仅保存在本机浏览器）
  $('avatarFile')?.addEventListener('change', async (e) => {
    const input = e.currentTarget;
    const file = input.files && input.files[0];
    if (input) input.value = '';
    if (!file) return;
    if (!loadGate()) { if (notify) notify('请先设置本机账号后再上传头像', true); return; }
    try {
      const dataUrl = await fileToAvatarDataUrl(file);
      saveAvatar(dataUrl);
      updateUserDock();
      if (notify) notify('头像已更新（仅保存在本机浏览器）');
    } catch (err) {
      if (notify) notify(`头像设置失败：${err && err.message ? err.message : String(err)}`, true);
    }
  });
  $('btnAvatarReset')?.addEventListener('click', () => {
    clearAvatar();
    updateUserDock();
    if (notify) notify('已恢复默认头像');
  });
  updateGateCard();
  updateUserDock();
}

/**
 * 启动门禁。已设置密码且记住本机 → 直接放行；否则显示开屏表单。
 * 只有在通过门禁后才调用 onUnlock()，避免未确认声明前启动模型或网络通道。
 */
export async function initGate({ onUnlock, notify } = {}) {
  const mask = $('gateMask');
  if (!mask) { if (onUnlock) onUnlock(); return; }

  let gate = loadGate();
  let mode = gate ? 'login' : 'setup'; // setup | login | change
  const openGate = (m) => {
    gate = loadGate();
    mode = m === 'change' && !gate ? 'setup' : m;
    mask.hidden = false;
    render();
  };
  bindGateSettingsUi({ openGate, notify });

  const form = $('gateForm');
  const title = $('gateTitle');
  const lead = $('gateLead');
  const err = $('gateError');
  const body = $('gateDisclaimer');
  const actions = $('gateActions');

  const setError = (msg) => { if (err) { err.textContent = msg || ''; err.hidden = !msg; } };

  function render() {
    setError('');
    if (title) title.textContent = mode === 'setup' ? '设置本机账号' : mode === 'change' ? '修改本地密码' : '欢迎回来';
    if (lead) {
      lead.textContent = mode === 'setup'
        ? '首次使用请先设置本机账号与密码，并阅读下方声明。全部数据只保存在这台电脑，不上传。'
        : mode === 'change'
          ? '验证当前密码后设置新密码；忘记密码可在设置页重置。'
          : `本机账号 ${gate.user}。请输入密码继续；勾选“记住本机”后下次打开免输。`;
    }
    if (body) {
      // 「阅读完成」勾选放在声明正文之后：首次注册与每次登录都要重新确认（改密码不需要）
      const needAccept = mode !== 'change';
      const acceptRow = needAccept ? `
        <label class="gate-check gate-read-check"><input id="gateAccept" type="checkbox" /><span>我已阅读完毕，愿意遵守软件相关的要求（仅供娱乐与自我观察，不做医疗参考）</span></label>` : '';
      body.innerHTML = `${disclaimerHtml()}${acceptRow}`;
      if (needAccept) body.open = true;
    }
    if (!form) return;
    const oldRow = mode === 'change' ? `
      <label class="gate-field"><span>当前密码</span><input id="gateOldPass" class="input" type="password" autocomplete="current-password" placeholder="输入当前密码" /></label>` : '';
    const userRow = mode !== 'change' ? `
      <label class="gate-field"><span>本机账号</span><input id="gateUser" class="input" type="text" maxlength="24" autocomplete="username" value="${mode === 'login' && gate ? esc(gate.user) : ''}" placeholder="自己起个名字，无需注册" /></label>` : '';
    const newRows = mode !== 'login' ? `
      <label class="gate-field"><span>${mode === 'change' ? '新密码' : '密码'}</span><input id="gatePass" class="input" type="password" autocomplete="new-password" placeholder="至少 6 位" /></label>
      <label class="gate-field"><span>确认密码</span><input id="gatePass2" class="input" type="password" autocomplete="new-password" placeholder="再输一遍" /></label>` : `
      <label class="gate-field"><span>密码</span><input id="gatePass" class="input" type="password" autocomplete="current-password" placeholder="输入本机密码" /></label>`;
    const rememberRow = mode !== 'change' ? `
      <label class="gate-check"><input id="gateRemember" type="checkbox" ${gate && gate.remember ? 'checked' : ''} /><span>记住本机（下次打开免输；仅本机有效）</span></label>` : '';

    form.innerHTML = `${userRow}${oldRow}${newRows}${rememberRow}`;
    if (actions) {
      actions.innerHTML = `<button id="gateSubmit" class="btn primary lg" type="button">${mode === 'setup' ? '设置并进入' : mode === 'change' ? '保存新密码' : '进入 EmoPulse'}</button>
        ${mode === 'login' ? '<button id="gateForgot" class="btn sm ghost" type="button">忘记密码？重置本机访问</button>' : ''}
        ${mode === 'change' ? '<button id="gateCancel" class="btn sm ghost" type="button">取消</button>' : ''}`;
    }

    const submitBtn = $('gateSubmit');
    submitBtn?.addEventListener('click', submit);
    $('gateAccept')?.addEventListener('change', () => {
      if ($('gateAccept').checked) {
        document.querySelector('.gate-read-check')?.classList.remove('warn');
        setError('');
      }
    });
    [...form.querySelectorAll('input'), ...(actions ? actions.querySelectorAll('input') : [])]
      .forEach((el) => el.addEventListener('keydown', (e) => { if (e.key === 'Enter') submit(); }));
    $('gateForgot')?.addEventListener('click', () => {
      if (!window.confirm('重置本机密码？此操作只清除密码设置，不会删除已有的会话记录，随后将重新设置账号与密码。')) return;
      clearGate();
      clearAvatar();
      gate = null;
      mode = 'setup';
      updateGateCard();
      updateUserDock();
      render();
      if (notify) notify('本机密码已重置，历史记录仍保留');
    });
    $('gateCancel')?.addEventListener('click', () => {
      mode = gate ? 'login' : 'setup';
      render();
    });
    const first = form.querySelector('input');
    if (first) setTimeout(() => { try { first.focus(); } catch { /* ignore */ } }, 30);
  }

  async function submit() {
    setError('');
    if (mode !== 'change' && !$('gateAccept')?.checked) {
      const label = document.querySelector('.gate-read-check');
      if (label) {
        label.classList.add('warn');
        label.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      }
      return setError('请先阅读完上方声明，并勾选「我已阅读完毕，愿意遵守软件相关的要求」');
    }
    const remember = !!$('gateRemember')?.checked;
    try {
      if (mode === 'setup') {
        const user = ($('gateUser')?.value || '').trim();
        const pass = $('gatePass')?.value || '';
        const pass2 = $('gatePass2')?.value || '';
        if (!user) return setError('请填写本机账号名称');
        if (pass.length < 6) return setError('密码至少需要 6 位');
        if (pass !== pass2) return setError('两次输入的密码不一致');
        const salt = randomHex();
        const hash = await hashPass(pass, salt);
        gate = { user, salt, hash, remember, accepted: true, createdAt: Date.now() };
        saveGate(gate);
      } else if (mode === 'change') {
        const oldPass = $('gateOldPass')?.value || '';
        const pass = $('gatePass')?.value || '';
        const pass2 = $('gatePass2')?.value || '';
        if (!equalStr(await hashPass(oldPass, gate.salt), gate.hash)) return setError('当前密码不正确');
        if (pass.length < 6) return setError('新密码至少需要 6 位');
        if (pass !== pass2) return setError('两次输入的新密码不一致');
        const salt = randomHex();
        gate = { ...gate, salt, hash: await hashPass(pass, salt), remember, accepted: true };
        saveGate(gate);
      } else {
        const user = ($('gateUser')?.value || '').trim();
        const pass = $('gatePass')?.value || '';
        if (!equalStr(user, gate.user) || !equalStr(await hashPass(pass, gate.salt), gate.hash)) {
          return setError('账号或密码不正确');
        }
        if (remember !== gate.remember) {
          gate = { ...gate, remember };
          saveGate(gate);
        }
      }
      mask.hidden = true;
      updateGateCard();
      updateUserDock();
      if (notify) notify(mode === 'login' ? `欢迎回来，${gate.user}` : '本机账号已设置，开始使用吧');
      if (onUnlock) onUnlock();
    } catch (e) {
      setError(`保存失败：${e && e.message ? e.message : String(e)}`);
    }
  }

  const api = { showDisclaimer: () => { $('disclaimerMask').hidden = false; }, setMode: (m) => { openGate(m); } };
  if (gate && gate.remember && gate.accepted) {
    mask.hidden = true;
    if (onUnlock) onUnlock();
    return api;
  }
  mask.hidden = false;
  render();
  return api;
}

/** 同步设置页「使用声明与本地密码」卡片状态 */
export function updateGateCard() {
  const g = loadGate();
  const note = $('gateCardNote');
  const status = $('gateCardStatus');
  if (note) note.textContent = g ? `本机账号 ${g.user}${g.remember ? ' · 已记住本机' : ' · 每次输入'}` : '未设置';
  if (status) {
    status.textContent = g
      ? '本机密码仅防止他人随手打开页面（PBKDF2 哈希保存在浏览器本地，不是数据加密，也没有找回服务器）；下方可以随时查看完整免责声明、修改或重置密码。重置密码不会删除会话记录。'
      : '首次打开时已要求设置本机账号与密码并勾选免责声明；重置后可在此重新设置。';
  }
  const change = $('btnGateChange');
  if (change) change.textContent = g ? '修改本地密码' : '设置本地密码';
  const logoutBtn = $('btnLogout');
  if (logoutBtn) logoutBtn.disabled = !g;
}
