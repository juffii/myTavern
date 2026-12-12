@echo off
cd /d "%~dp0"
rem a release package brings its own Node.js in the node folder
if exist "%~dp0node\node.exe" set "PATH=%~dp0node;%PATH%"
if not exist ".git" (
  echo This folder is not a Git checkout: unpack the new version over it, then run Start.bat.
  pause
  goto :eof
)
rem an earlier npm install may have rewritten package-lock.json: the file of the new version takes its place
git checkout -- package-lock.json 2>nul
git pull --ff-only || goto :error
call Start.bat
goto :eof
:error
echo Update failed. See the messages above.
pause
