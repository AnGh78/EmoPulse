@echo off
setlocal
cd /d "%~dp0"

if /i "%PROCESSOR_ARCHITECTURE%"=="x86" if not defined PROCESSOR_ARCHITEW6432 goto :not64

set "PY=%~dp0runtime\python\python.exe"
if not exist "%PY%" set "PY=%~dp0.venv\Scripts\python.exe"
if not exist "%PY%" goto :nopy
if not exist "%~dp0tools\cloudflared.exe" goto :notunnel

title EmoPulse Mobile
echo [EmoPulse] 正在后台启动本地服务并建立手机访问隧道，请稍候...
start "EmoPulse Server" /min "%PY%" run.py --port 8765 --no-browser
"%PY%" tools\mobile_tunnel.py
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" (
  echo [EmoPulse] 手机访问未能启动（错误码 %RC%）。请先确认「一键启动.bat」能正常打开页面。
) else (
  echo [EmoPulse] 手机访问已结束。
)
pause
exit /b %RC%

:not64
echo [EmoPulse] 当前是 32 位 Windows，本便携包只支持 64 位 Windows 10 / 11。
pause
exit /b 1

:nopy
echo [EmoPulse] 没有找到运行环境（runtime\python\python.exe）。
echo 请先把整个压缩包完整解压到普通文件夹，再运行本文件。
pause
exit /b 1

:notunnel
echo [EmoPulse] 未找到 tools\cloudflared.exe。
echo 便携包为减小体积没有附带它（约 54MB）：请从 Cloudflare 官方下载
echo   https://github.com/cloudflare/cloudflared/releases/latest
echo 下载 cloudflared-windows-amd64.exe，改名为 cloudflared.exe 放入 tools 文件夹后再运行。
pause
exit /b 1
