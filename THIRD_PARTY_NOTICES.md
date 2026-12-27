# 第三方组件与许可说明

EmoPulse 本体代码按 **MIT License** 发布（见 [LICENSE](LICENSE)）。
以下列出运行、测试与可选工具中用到的第三方组件。它们各自保留原有许可，本文件不改变其条款；本项目的 MIT 许可也不覆盖第三方组件、模型与测试素材。

核对日期：2026-12-24。Python 包许可取自当前 `.venv` 的安装元数据（`importlib.metadata`）；再分发二进制（便携包、安装包）前建议按所用版本重新核对。

## 1. 浏览器端静态资源

| 组件 | 位置 | 许可 | 说明 |
|---|---|---|---|
| MediaPipe Tasks Vision（JS 运行时与 WASM，SIMD / 非 SIMD 两套） | `static/vendor/mediapipe/` | Apache-2.0 | Google LLC；随包分发时保留其版权与许可声明 |
| MediaPipe Face Landmarker 模型包（`face_landmarker.task`，内含 BlazeFace Short Range、Face Mesh V2、Blendshape V2） | `static/models/face_landmarker.task` | Apache-2.0（按官方模型卡） | Google LLC。使用须遵守模型卡写明的边界：不得用于监控、身份识别或与人身安全相关的自动决策；模型不存储、也不输出身份特征 |

前端只使用原生 ES Modules 与系统字体，未引入第三方前端框架或字体文件。

## 2. 后端 Python 依赖

直接依赖（`requirements.txt`）：

| 组件 | 许可 | 用途 |
|---|---|---|
| FastAPI | MIT | HTTP / WebSocket 服务 |
| Uvicorn | BSD-3-Clause | ASGI 服务器 |
| websockets | BSD-3-Clause | WebSocket 协议实现 |
| httpx | BSD-3-Clause | 测试与接口调用 |
| bleak | MIT | Windows / macOS / Linux 的 BLE 心率手环连接 |

安装时会带入的主要传递依赖（当前环境实测）：

| 组件 | 许可 |
|---|---|
| Starlette、httpcore、idna | BSD-3-Clause |
| Pydantic、pydantic-core、annotated-types、annotated-doc、typing-inspection、AnyIO、h11、httptools、python-dotenv、PyYAML、watchfiles | MIT |
| click | BSD-3-Clause |
| typing_extensions | PSF-2.0 |
| certifi | MPL-2.0 |
| opentelemetry-api | Apache-2.0 |
| winrt-runtime 及 winrt-Windows.* 系列 | MIT |
| Pillow（仅本地测试 / 截图脚本可选安装，非运行必需） | MIT-CMU |

`uvicorn[standard]` 等包的完整传递依赖以实际安装版本的 `METADATA` 与各自 `LICENSE` 为准。

## 3. 运行时、可选工具与标准库

| 组件 | 位置 / 获取方式 | 许可 | 说明 |
|---|---|---|---|
| cloudflared（Windows 可执行文件） | `tools/cloudflared.exe`（约 56 MB） | Apache-2.0 | Cloudflare；仅“手机公网隧道”功能需要，核心识别与记录不依赖。上游仓库许可为 Apache-2.0，发布前建议核对所带二进制的版本与随附许可文本 |
| 内嵌 Python 运行时（仅便携包） | `.pkg-build/` 构建时放入 | PSF License Agreement（Python 2.0/3.x 系列许可） | Python Software Foundation；便携包内应保留其 `LICENSE.txt` |
| SQLite | Python 标准库 `sqlite3` | 公有领域（Public Domain） | SQLite Consortium 声明 |
| 字体 | 系统自带（微软雅黑、宋体、Consolas 等） | 各自系统授权 | 不随项目分发字体文件 |

## 4. 媒体与测试素材

| 素材 | 来源与许可 | 分发说明 |
|---|---|---|
| `data/eval/source_h264.mp4`、`data/eval/manifest.json`、`data/eval/report.*` | 原始视频为用户提供的第三方短视频录屏（含 App 界面与人物），经转码用于本地评测；**著作权归原作者，不在本项目许可范围内**；`manifest.json` 中的窗口标签与说明为本项目标注 | 仅用于本地评测与回归，**不要提交到公开仓库，也不要打进发布包** |
| `.smoke/sample.webm`、`.smoke/sample6.webm`、`.smoke/face.y4m`、`.smoke/*.png` | 项目自行录制 / 生成的测试素材（含测试用合成人脸） | 可随仓库保留或放入测试夹具；发布包中如不需要可排除 |
| `.smoke/` 下的回归脚本 | 项目自有代码（MIT） | 可随仓库保留 |

## 5. 如何核对

```bash
# 查看当前 Python 环境的包与许可字段
.venv/Scripts/python.exe - <<'PY'
from importlib.metadata import distributions
for d in sorted(distributions(), key=lambda x: (x.metadata.get("Name") or "").lower()):
    n = d.metadata.get("Name")
    lic = d.metadata.get("License-Expression") or d.metadata.get("License") or ""
    print(f"{n}\t{lic}")
PY
```

如发现遗漏或版本变化，请在发布前更新本文件，并同步检查 `LICENSE` 与 `README.md` 中的许可说明。
