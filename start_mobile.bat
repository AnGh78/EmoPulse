@echo off
chcp 65001 >nul
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo [EmoPulse] 未找到 .venv，请先运行 start.bat 完成环境安装。
  pause
  exit /b 1
)
curl -s -o nul --max-time 2 http://127.0.0.1:8765/api/health
if errorlevel 1 (
  echo [EmoPulse] 正在启动本地服务...
  start "EmoPulse Server" /min ".venv\Scripts\python.exe" run.py --port 8765 --no-browser
  timeout /t 3 /nobreak >nul
)
echo [EmoPulse] 正在建立手机访问隧道，请保持此窗口开启（Ctrl+C 可关闭隧道）...
echo [EmoPulse] 手机访问地址会显示在下面，同时写入 tools\mobile_url.txt
".venv\Scripts\python.exe" tools\mobile_tunnel.py --port 8765
pause
