@echo off
cd /d "%~dp0"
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
goto :eof
:error
echo Failed. See the messages above.
pause
