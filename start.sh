#!/usr/bin/env sh
# Linux / macOS / Termux: what Start.bat does on Windows. Installs dependencies and rebuilds when the code
# changed since the last start, then starts the server.
#   ./start.sh            start
#   ./start.sh --update   git pull first, then start
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. myTavern needs Node.js 20.11 or later: https://nodejs.org/"
  exit 1
fi

if [ "$1" = "--update" ]; then
  if [ -d .git ] && command -v git >/dev/null 2>&1; then
    # an earlier npm install may have rewritten package-lock.json: the file of the new version takes its place
    git checkout -- package-lock.json 2>/dev/null || true
    git pull --ff-only
  else
    echo "Not a Git checkout (or Git is missing): unpack the new version over this folder instead."
  fi
fi

node scripts/prepare.mjs
# the server opens the browser itself once it is ready (browserLaunch in config.json)
MYTAVERN_LAUNCHER=1 exec npm start
