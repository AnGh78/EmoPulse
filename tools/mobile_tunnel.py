"""手机远程访问：用 Cloudflare 快速隧道把本机 8765 暴露成临时 HTTPS 地址。

- 自动获取 https://xxxx.trycloudflare.com 地址并写入 tools/mobile_url.txt；
- 自带看门狗：cloudflared 退出、或公网地址连续探测失败时自动重建隧道（地址会换新）；
- 只依赖 Python 标准库与同目录下的 cloudflared.exe。

用法：.venv/Scripts/python.exe tools/mobile_tunnel.py [--port 8765] [--protocol http2|quic]
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.request

BASE = os.path.dirname(os.path.abspath(__file__))
EXE = os.path.join(BASE, "cloudflared.exe")
URL_FILE = os.path.join(BASE, "mobile_url.txt")
LOG_FILE = os.path.join(BASE, "mobile_tunnel.log")
PORT_FILE = os.path.join(os.path.dirname(BASE), "data", "runtime_port.txt")
URL_RE = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com")
PROXY_KEYS = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]


def log(msg: str) -> None:
    line = f"[{time.strftime('%m-%d %H:%M:%S')}] {msg}"
    print(line, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def check_health(url: str) -> bool:
    """从公网地址探测本服务（绕过系统代理，直连 Cloudflare）。"""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(url.rstrip("/") + "/api/health", timeout=10) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
            return bool(data.get("ok"))
    except Exception:
        return False


def check_local(port: int, timeout: float = 1.5) -> bool:
    """探测本机服务是否已经就绪（绕过系统代理）。"""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8", "replace"))
            return bool(data.get("ok"))
    except Exception:
        return False


def resolve_port(fallback: int) -> int:
    """读取启动脚本写下的实际端口（端口被占时启动脚本会自动顺延）。"""
    try:
        with open(PORT_FILE, "r", encoding="utf-8") as f:
            port = int(f.read().strip())
        if 1 <= port <= 65535:
            return port
    except Exception:
        pass
    return fallback


def wait_local(port: int, timeout: float = 30.0) -> int:
    """等服务就绪；期间端口文件可能被写入，会顺带采用其中的端口。"""
    deadline = time.time() + timeout
    while time.time() < deadline:
        port = resolve_port(port)
        if check_local(port):
            return port
        time.sleep(1.0)
    return 0


def run_once(port: int, protocol: str) -> None:
    env = dict(os.environ)
    for k in PROXY_KEYS:
        env.pop(k, None)
    origin = f"http://127.0.0.1:{port}"
    cmd = [EXE, "tunnel", "--url", origin, "--no-autoupdate"]
    if protocol:
        cmd += ["--protocol", protocol]
    log("启动隧道：" + " ".join(cmd))
    proc = subprocess.Popen(cmd, cwd=BASE, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                            text=True, encoding="utf-8", errors="replace", bufsize=1)
    state = {"url": None}

    def reader() -> None:
        assert proc.stdout is not None
        for line in proc.stdout:
            line = line.rstrip()
            if not line:
                continue
            m = URL_RE.search(line)
            if m and not state["url"]:
                state["url"] = m.group(0)
                try:
                    with open(URL_FILE, "w", encoding="utf-8") as f:
                        f.write(m.group(0) + "\n")
                except OSError:
                    pass
                log("手机访问地址：" + m.group(0))
                log("（若手机页面加载缓慢，首次需下载约 7MB 的识别模型，请耐心等待并保持屏幕常亮）")
            elif "429" in line or "failed" in line.lower() or "error" in line.lower():
                log(line[:200])

    th = threading.Thread(target=reader, daemon=True)
    th.start()

    started = time.time()
    last_ok = time.time()
    fails = 0
    try:
        while proc.poll() is None:
            time.sleep(6)
            url = state["url"]
            if not url:
                if time.time() - started > 30:
                    log("30 秒内未拿到公网地址，重启隧道")
                    break
                continue
            if time.time() - last_ok >= 15:
                if check_health(url):
                    last_ok = time.time()
                    fails = 0
                else:
                    fails += 1
                    log(f"公网探测失败 {fails}/4")
                    if fails >= 4:
                        log("公网地址连续不可用，重建隧道")
                        break
    finally:
        if proc.poll() is None:
            try:
                proc.terminate()
                proc.wait(timeout=6)
            except Exception:
                try:
                    proc.kill()
                except Exception:
                    pass


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=None)
    ap.add_argument("--protocol", default="http2", choices=["http2", "quic", ""])
    args = ap.parse_args()
    if not os.path.exists(EXE):
        log("找不到 cloudflared.exe，请放到 tools/ 目录")
        return 1
    port = resolve_port(args.port or 8765)
    port = wait_local(port, timeout=40.0)
    if not port:
        log("本地服务 40 秒内没有就绪：请先双击「一键启动.bat」看是否有报错，")
        log("或确认 data/runtime_port.txt 中的端口能被浏览器打开后再试。")
        return 1
    log(f"手机隧道守护启动，本地端口 {port}")
    while True:
        try:
            run_once(port, args.protocol)
        except KeyboardInterrupt:
            log("已手动停止")
            return 0
        except Exception as exc:  # noqa: BLE001
            log(f"隧道异常：{exc}")
        time.sleep(8)


if __name__ == "__main__":
    sys.exit(main())
