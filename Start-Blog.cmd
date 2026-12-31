@echo off
setlocal EnableExtensions DisableDelayedExpansion
cd /d "%~dp0" || exit /b 1
if /i not "%~d0"=="D:" (
  echo This local launcher expects the blog on D:.
  pause
  exit /b 1
)
set "NODE=D:\Program Files\nodejs\node.exe"
if not exist "%NODE%" (
  echo Node.js was not found on D:.
  pause
  exit /b 1
)
if not exist ".npm-cache" mkdir ".npm-cache"
set "TEMP=%CD%\.npm-cache"
set "TMP=%TEMP%"
set "HOME=%TEMP%"
set "APPDATA=%TEMP%"
set "LOCALAPPDATA=%TEMP%"
set "USERPROFILE=%TEMP%"
set "npm_config_cache=%TEMP%"
set "PATH=D:\Program Files\nodejs;D:\Program Files\Git\cmd;%PATH%"
set "NODE_OPTIONS="
set "NODE_COMPILE_CACHE="
set "HOST=127.0.0.1"
set "BLOG_STORAGE=local"
if not exist "node_modules\esbuild\bin\esbuild" (
  echo Dependencies missing. Run npm.cmd ci --cache .npm-cache in this folder first.
  pause
  exit /b 1
)
"%NODE%" node_modules\esbuild\bin\esbuild src/editor/index.js --bundle --minify --format=esm --outfile=public/writing-editor.bundle.js
if errorlevel 1 goto failed
echo Keep this window open to use the blog. Press Ctrl+C to stop.
"%NODE%" --env-file-if-exists=.env --env-file-if-exists=.env.admin src/server.js
if not errorlevel 1 exit /b 0
:failed
echo Blog startup failed. If the port is in use, check the existing blog window.
pause
exit /b 1
