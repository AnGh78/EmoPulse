// 把仓库的 static/ 复制到 Capacitor 的 www/，并注入原生标记与版本号。
// 不改动网页版本体文件，Web 版继续由 Python 后端提供 /api 与 /ws。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '..', 'emopulse');
const srcStatic = path.join(repo, 'static');
const www = path.join(here, 'www');

const verSrc = fs.readFileSync(path.join(srcStatic, 'js', 'version.js'), 'utf8');
const m = /APP_VERSION\s*=\s*'([^']+)'/.exec(verSrc);
const version = m ? m[1] : '0.0.0';

fs.rmSync(www, { recursive: true, force: true });
fs.mkdirSync(www, { recursive: true });

// 复制 static（含 index.html、js/css、models、vendor）
fs.cpSync(srcStatic, path.join(www, 'static'), {
  recursive: true,
  filter: (src) => !src.includes(`${path.sep}__pycache__`) && !src.endsWith('_face_crop_test.jpg'),
});

// 生成 www/index.html：注入原生标记后再加载 app.js
let html = fs.readFileSync(path.join(srcStatic, 'index.html'), 'utf8');
const inject = `\n  <script>\n    // Capacitor 安卓独立包：启用本地后端（IndexedDB），不访问 /api 与 WebSocket\n    window.__EMOPULSE_NATIVE__ = true;\n    window.__EMOPULSE_VERSION__ = '${version}';\n  </script>\n`;
if (!html.includes('<head>')) throw new Error('index.html 缺少 <head>');
html = html.replace('<head>', `<head>${inject}`);
fs.writeFileSync(path.join(www, 'index.html'), html, 'utf8');

// 版本说明与许可证（版本说明弹窗会读取 /CHANGELOG.md）
for (const f of ['CHANGELOG.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md']) {
  const p = path.join(repo, f);
  if (fs.existsSync(p)) fs.copyFileSync(p, path.join(www, f));
}

const count = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, d) => n + (d.isDirectory() ? count(path.join(dir, d.name)) : 1), 0);
console.log(`[build-web] v${version} -> mobile/www (${count(www)} files, index + static/models + static/vendor)`);
