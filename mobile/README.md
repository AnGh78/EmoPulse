# EmoPulse 安卓独立安装包（Capacitor 8）

把 `emopulse/static/` 的离线界面 + MediaPipe 模型 / WASM + 纯 JS 本地后端打包成独立 APK，
**不需要电脑、不需要 Python、断网可用**；会话 / 情绪 / 心率数据保存在设备 WebView 的 IndexedDB。

## 结构

| 文件 | 作用 |
|---|---|
| `build-web.mjs` | 复制 `../emopulse/static/` → `www/`，并在 `www/index.html` 注入 `window.__EMOPULSE_NATIVE__ = true` 与版本号；同时复制 CHANGELOG / LICENSE |
| `capacitor.config.json` | Capacitor 配置（appId `com.emopulse.app`、appName `EmoPulse`、webDir `www`、androidScheme `https`） |
| `www/` | 构建生成的 Web 资产（不要手改，重跑 `npm run build:web`） |
| `android/` | Capacitor 原生工程 |
| `android/.../MainActivity.java` | 注册原生插件 `EmoPulseNativePlugin` |
| `android/.../EmoPulseNativePlugin.java` | 导出 CSV / JSON 文本到设备「下载/EmoPulse」 |
| `../emopulse/static/js/local-backend.js` | 本地后端：接口与 `server/app.py` 对齐，底层 `IDBStore`（也可注入 `MemoryStore` 做 Node 单测） |
| `../emopulse/static/js/local-analysis.js` | `server/analysis.py` 的 JS 版（分布 / 分段 / 峰值 / 耦合 / 生活化与详细总结） |
| `../emopulse/static/js/api.js` | 原生包内 `api()` 与 `Socket` 自动改走本地后端；网页版完全不变 |

## 依赖与构建

需要：
- Node.js 22+
- JDK 21（本机放在 `../.android-tools/jdk21/...`）
- Android SDK：`platforms;android-36`、`build-tools;36.0.0`（本机在 `../.android-tools/android-sdk`，路径写在 `android/local.properties`，不进仓库）

```bash
cd mobile
npm install
npm run sync          # build-web + cap sync android
cd android
# Git Bash 下：
export JAVA_HOME='C:/Users/G.H/WorkBuddy/2026-12-21-21-10-29/.android-tools/jdk21/jdk-21.0.13.1+2'
export PATH="/c/Users/G.H/WorkBuddy/2026-12-21-21-10-29/.android-tools/jdk21/jdk-21.0.13.1+2/bin:$PATH"
./gradlew.bat assembleDebug
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

修改网页代码后必须重新 `npm run sync` 再打包；不要在 `www/` 或 `android/app/src/main/assets/public/` 手改。

## 签名与发布

- 当前 APK 是 **debug 签名**，可直接侧载安装、但仅供测试；长期使用 / 上架前应生成正式 keystore：
  `keytool -genkeypair -v -keystore emopulse-release.keystore -alias emopulse -keyalg RSA -keysize 2048 -validity 10000`
  然后在 `android/app/build.gradle` 的 `signingConfigs.release` 里配置，并执行 `assembleRelease`。
- 应用版本在 `android/app/build.gradle` 的 `versionName` / `versionCode`，需与 `../emopulse/static/js/version.js` 同步。

## 已知边界

- Android WebView 不支持 Web Bluetooth：真实手环心率需后续加原生 BLE / Health Connect，当前可用「模拟心率」；网页版不受影响。
- 相机权限已在 `AndroidManifest.xml` 声明，Capacitor 的 `BridgeWebChromeClient` 会在页面调用 `getUserMedia` 时请求授权。
- 本地数据存 App WebView 的 IndexedDB，卸载 App 即清空；不做云同步。
- 导出文件写入公共「下载/EmoPulse」目录（Android 10+ 走 MediaStore）。
- 原生路径的回归：`node tests/local_backend_test.mjs`（本地后端逻辑）与 `.smoke/check_native_web.py`（在 Edge 中验证离线页面全流程）；真机相机 / 文件选择仍需在手机上实测。
