@echo off
cd /d "%~dp0"
rem an empty PATH entry plus this variable stops cmd from finding npm
set NoDefaultCurrentDirectoryInExePath=
if not exist node_modules (
  echo Installing dependencies...
  call npm install || goto :error
)
if not exist dist\web\index.html (
  echo Building...
  call npm run build || goto :error
)
start "" http://127.0.0.1:8100
call npm start
echo.
echo The server has stopped. See the messages above.
pause
goto :eof
:error
echo Failed. See the messages above.
pause
