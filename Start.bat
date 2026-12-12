@echo off
cd /d "%~dp0"
rem a release package brings its own Node.js in the node folder
if exist "%~dp0node\node.exe" set "PATH=%~dp0node;%PATH%"
where node >nul 2>nul || (echo Node.js is not installed. myTavern needs Node.js 20.11 or later: https://nodejs.org/ & pause & goto :eof)
rem an empty PATH entry plus this variable stops cmd from finding npm
set NoDefaultCurrentDirectoryInExePath=
rem installs dependencies and rebuilds when the code changed since the last start
node scripts\prepare.mjs || goto :error
rem the server opens the browser itself once it is ready (browserLaunch in config.json)
set MYTAVERN_LAUNCHER=1
call npm start
echo.
echo The server has stopped. See the messages above.
pause
goto :eof
:error
echo Failed. See the messages above.
pause
