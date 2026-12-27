@echo off
setlocal
cd /d "%~dp0"

if /i "%PROCESSOR_ARCHITECTURE%"=="x86" if not defined PROCESSOR_ARCHITEW6432 goto :not64

set "PY=%~dp0runtime\python\python.exe"
if not exist "%PY%" set "PY=%~dp0.venv\Scripts\python.exe"
if not exist "%PY%" goto :nopy

title EmoPulse
"%PY%" run.py --port 8765
set "RC=%ERRORLEVEL%"
echo.
if not "%RC%"=="0" (
  echo [EmoPulse] 启动失败（错误码 %RC%）。请把上面的文字截图或复制下来排查。
) else (
  echo [EmoPulse] 服务已结束。
)
pause
exit /b %RC%

:not64
echo [EmoPulse] 当前是 32 位 Windows，本便携包只支持 64 位 Windows 10 / 11。
pause
exit /b 1

:nopy
echo [EmoPulse] 没有找到运行环境（runtime\python\python.exe）。
echo 请先把整个压缩包完整解压到普通文件夹，再双击本文件；不要在压缩软件里直接双击。
pause
exit /b 1
