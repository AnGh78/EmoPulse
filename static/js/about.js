// 设置页「关于作者」卡片资料（与 GitHub 仓库 https://github.com/AnGh78/EmoPulse 保持一致）。
// 换头像：把图片放到 static/img/author-avatar.png（或 jpg）后改 avatar 路径即可。
export const ABOUT = {
  author: 'AnGh78',
  signature: '万一呢？',
  github: 'https://github.com/AnGh78/EmoPulse',
  avatar: '/static/img/author-avatar.png',
};

let fallbackAvatarHtml = null;

export function initAbout() {
  const nameEl = document.getElementById('aboutAuthorName');
  const signEl = document.getElementById('aboutAuthorSign');
  const githubEl = document.getElementById('aboutGithub');
  const avatarEl = document.getElementById('authorAvatar');
  if (!nameEl && !signEl && !githubEl && !avatarEl) return;

  if (nameEl) nameEl.textContent = ABOUT.author || '待补充';
  if (signEl) signEl.textContent = ABOUT.signature || '';

  if (githubEl) {
    const raw = String(ABOUT.github || '').trim();
    if (raw) {
      const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
      const a = document.createElement('a');
      a.href = href;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      a.textContent = href.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      githubEl.textContent = '';
      githubEl.appendChild(a);
    } else {
      githubEl.textContent = '待补充';
    }
  }

  if (avatarEl) {
    if (fallbackAvatarHtml == null) fallbackAvatarHtml = avatarEl.innerHTML;
    const src = String(ABOUT.avatar || '').trim();
    if (src) {
      const img = new Image();
      img.alt = '';
      img.decoding = 'async';
      img.onload = () => {
        if (String(ABOUT.avatar || '').trim() !== src) return;
        avatarEl.textContent = '';
        avatarEl.classList.add('has-photo');
        avatarEl.appendChild(img);
      };
      img.src = src;
    } else {
      avatarEl.classList.remove('has-photo');
      avatarEl.innerHTML = fallbackAvatarHtml;
    }
  }
}
