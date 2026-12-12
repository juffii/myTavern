---
strategy:
  type: selective
---
Purpose: requirements; installing, starting, stopping and updating myTavern

myTavern runs as a small server on the user's computer, and the interface is a web page that the browser opens from it. It needs Node.js 20.11 or later; the Windows release package brings its own. Git is needed too, but only for installing and updating third-party extensions and server plugins. A SillyTavern installation is not required; when there is one on the same computer, myTavern can show its character cards, worldbooks and presets (Getting started/myTavern and SillyTavern.md).

## Starting

On Windows, the simplest way is to double-click Start.bat in the myTavern folder. It installs whatever dependencies are missing, rebuilds the program if its files changed since the last start (as after an update), starts the server and, once it is ready, opens its address (http://127.0.0.1:8100 unless the port was changed) in the browser. A page opened while the server does not answer yet shows "Waiting for the myTavern server…" and continues by itself when it does.

On Linux and macOS, `./start.sh` does the same, opening the browser when there is a desktop. The release packages on the project's Releases page need no Git: the one for Windows contains Node.js and the dependencies, and the general one has the page already built. myTavern also runs in a container, from the docker-compose.yml in its folder; there a password is required (MYTAVERN_PASSWORD in a .env file), and data and config.json are kept in the docker folder next to that file.

From a terminal, `npm install` installs the dependencies, and `npm run build` followed by `npm start` builds and serves the app at http://127.0.0.1:8100. `npm run dev` starts the development mode instead, served at http://localhost:5173.

The first start writes config.json in the myTavern folder with the default settings (Administration/Configuration.md). config.json is read only when the server starts, so changes to it take effect after a restart.

To stop myTavern, press Ctrl+C in the server's terminal window or close that window. Server plugins are given the chance to finish their own shutdown first.

## Updating

To update, replace the program files (with `git pull` in the myTavern folder, or by copying in a new version) and start again with Start.bat, which notices the change and reinstalls and rebuilds as needed. Without Start.bat, run `npm install`, `npm run build` and `npm start`. In a Git checkout, UpdateAndStart.bat on Windows and `./start.sh --update` elsewhere run `git pull` and then start. A container is updated with `docker compose pull` and `docker compose up -d`.

The browser page has to be reloaded after an update. If the page reports that "the server does not provide an endpoint", the server is still running the old version: stop it and start it again.

Updates also bring the newest version of Lyra. On the next start her character card, worldbook and preset are replaced, so edits made to them are lost unless they were copied under other names first (Lyra/Using Lyra.md). Third-party extensions are not part of myTavern and are updated separately from Manage extensions (Extensions/Managing extensions.md).

## Where things are kept

Everything myTavern stores — its library of character cards, worldbooks, presets and chats, its settings and API keys, backups, installed extensions and the AI tools' folders — lives in its data folder, `data` by default, in the user folder `data/default-user` (Administration/Data and backups.md).

If a third-party extension breaks the page, adding `?safemode` to the address loads the page without any third-party extensions, so the broken one can be turned off.
