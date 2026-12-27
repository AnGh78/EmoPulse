"""启动脚本：python run.py [--port 8765] [--host 127.0.0.1] [--no-browser]

启动流程做了几件对另一台电脑更稳的事：
1. 等服务真正就绪（/api/health 返回 ok）后再打开浏览器，不再按固定秒数盲开，
   冷启动较慢的 Win10 上不会出现"浏览器打开了但网页无法访问"。
2. 目标端口若被其他程序占用，自动顺延到下一个空闲端口，并把实际端口写到
   data/runtime_port.txt，手机隧道脚本会读取它。
3. 目标端口上已经是 EmoPulse 在运行时，直接打开页面，不重复启动。
4. 默认浏览器是 IE 或打开失败时，改用本机的 Edge / Chrome 打开。
"""
from __future__ import annotations

import argparse
import json
import os
import socket
import subprocess
import sys
import threading
import time
import webbrowser

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

DATA_DIR = os.path.join(BASE_DIR, "data")
PORT_FILE = os.path.join(DATA_DIR, "runtime_port.txt")
MAX_PORT_TRIES = 20
OPEN_WAIT_SECONDS = 45


# ------------------------------------------------------------------ 探测工具
def _local_health(port: int, timeout: float = 1.0):
    """请求 127.0.0.1 的健康检查（不走系统代理）。返回版本号字符串或 None。"""
    import urllib.request

    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
    except Exception:
        return None
    if isinstance(data, dict) and data.get("ok") is True:
        return str(data.get("version") or "")
    return None


def _port_free(bind_host: str, port: int) -> bool:
    s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    try:
        s.bind((bind_host, port))
        return True
    except OSError:
        return False
    finally:
        s.close()


def _write_port(port: int) -> None:
    try:
        os.makedirs(DATA_DIR, exist_ok=True)
        with open(PORT_FILE, "w", encoding="utf-8") as f:
            f.write(str(port))
    except OSError:
        pass


# ------------------------------------------------------------------ 打开浏览器
def _is_legacy_browser(prog_id: str) -> bool:
    p = (prog_id or "").lower()
    return p.startswith("ie.") or "microsoftedge" in p


def _default_browser_progid() -> str:
    if os.name != "nt":
        return ""
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER,
            r"Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice",
        ) as key:
            return str(winreg.QueryValueEx(key, "ProgId")[0])
    except Exception:
        return ""


def _find_modern_browser() -> str | None:
    """找一个能跑本页面的 Chromium 内核浏览器（优先 Edge，其次 Chrome）。"""
    if os.name != "nt":
        return None
    names = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
    roots = [os.environ.get("ProgramFiles(x86)"), os.environ.get("ProgramFiles"), os.environ.get("LOCALAPPDATA")]
    for name in names:
        for root in roots:
            if not root:
                continue
            path = os.path.join(root, name)
            if os.path.isfile(path):
                return path
    return None


def _open_browser(url: str) -> None:
    """用默认浏览器打开；默认浏览器是 IE/旧 Edge 或打开失败时改用 Edge/Chrome。"""
    if os.name == "nt":
        prog = _default_browser_progid()
        if _is_legacy_browser(prog):
            modern = _find_modern_browser()
            if modern:
                try:
                    subprocess.Popen([modern, url], close_fds=True)
                    return
                except OSError:
                    pass
    try:
        if webbrowser.open(url, new=2):
            return
    except Exception:
        pass
    if os.name == "nt":
        modern = _find_modern_browser()
        if modern:
            try:
                subprocess.Popen([modern, url], close_fds=True)
                return
            except OSError:
                pass
        try:
            os.startfile(url)  # type: ignore[attr-defined]
        except Exception:
            pass


def _open_when_ready(port: int, timeout: float = OPEN_WAIT_SECONDS) -> None:
    url = f"http://127.0.0.1:{port}/"
    deadline = time.time() + timeout
    while time.time() < deadline:
        if _local_health(port, timeout=0.8) is not None:
            time.sleep(0.15)
            _open_browser(url)
            return
        time.sleep(0.25)
    print(f"\n  [提示] 服务在 {int(timeout)} 秒内仍未就绪，请检查上面的报错信息。")
    print(f"  若服务其实已启动，请手动在 Chrome / Edge 打开：{url}\n")


# ------------------------------------------------------------------ 主流程
def _resolve_port(bind_host: str, preferred: int) -> tuple[str, int | None]:
    """返回 (状态, 端口)：状态为 'running'（已有本服务）、'free'（可用）或 'none'。"""
    for offset in range(MAX_PORT_TRIES):
        port = preferred + offset
        if _local_health(port, timeout=0.6) is not None:
            return "running", port
        if _port_free(bind_host, port):
            return "free", port
    return "none", None


def main() -> int:
    parser = argparse.ArgumentParser(description="EmoPulse 本地服务")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    args = parser.parse_args()

    bind_host = args.host if args.host not in ("", "0.0.0.0", "::") else "127.0.0.1"
    state, port = _resolve_port(bind_host, args.port)

    if state == "running" and port is not None:
        _write_port(port)
        url = f"http://127.0.0.1:{port}/"
        print(f"\n  EmoPulse 已经在运行：{url}\n")
        if not args.no_browser:
            _open_browser(url)
        return 0

    if port is None:
        print(f"\n  [错误] 端口 {args.port} 到 {args.port + MAX_PORT_TRIES - 1} 都被占用了，无法启动服务。")
        print("  请关闭占用端口的程序后重试。\n")
        return 1

    if port != args.port:
        print(f"\n  [提示] 端口 {args.port} 被其他程序占用，改用 {port}。")

    _write_port(port)
    url = f"http://127.0.0.1:{port}/"

    print("\n" + "=" * 56)
    print(f"  EmoPulse 情绪脉搏 · 本地地址：{url}")
    print("  保持本窗口开启即可；关闭窗口会停止服务。")
    print("  如浏览器没有自动打开，请手动把上面的地址粘贴到 Chrome / Edge。")
    print("=" * 56 + "\n")

    if not args.no_browser:
        threading.Thread(target=_open_when_ready, args=(port,), daemon=True).start()

    try:
        import uvicorn

        from server.app import app
    except Exception as exc:  # noqa: BLE001
        print(f"  [错误] 加载服务失败：{exc}")
        print("  请确认压缩包已完整解压（需要 runtime 文件夹与 server 文件夹），或重新下载完整包。\n")
        return 1

    try:
        uvicorn.run(app, host=args.host, port=port, log_level="warning", access_log=False)
    except KeyboardInterrupt:
        pass
    except OSError as exc:
        print(f"  [错误] 无法监听端口 {port}：{exc}")
        print("  请关闭占用该端口的程序，或重新运行本脚本让它自动换一个端口。\n")
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
