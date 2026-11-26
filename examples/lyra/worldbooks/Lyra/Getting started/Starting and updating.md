---
strategy:
  type: selective
---
Purpose: requirements; installing, starting, stopping and updating myTavern

myTavern runs as a small server on the user's computer, and the interface is a web page that the browser opens from it. It needs Node.js 20 or later. Git is needed too, but only for installing and updating third-party extensions and server plugins. A SillyTavern installation is not required; when there is one on the same computer, myTavern can show its character cards, worldbooks and presets (Getting started/myTavern and SillyTavern.md).

## Starting

On Windows, the simplest way is to double-click Start.bat in the myTavern folder. It installs whatever dependencies are missing, rebuilds the program if its files changed since the last start (as after an update), starts the server and opens http://127.0.0.1:8100 in the browser.

From a terminal, `npm install` installs the dependencies, and `npm run build` followed by `npm start` builds and serves the app at http://127.0.0.1:8100. `npm run dev` starts the development mode instead, served at http://localhost:5173.

The first start writes config.json in the myTavern folder with the default settings (Administration/Configuration.md). config.json is read only when the server starts, so changes to it take effect after a restart.

To stop myTavern, press Ctrl+C in the server's terminal window or close that window. Server plugins are given the chance to finish their own shutdown first.

## Updating

To update, replace the program files (with `git pull` in the myTavern folder, or by copying in a new version) and start again with Start.bat, which notices the change and reinstalls and rebuilds as needed. Without Start.bat, run `npm install`, `npm run build` and `npm start`.

The browser page has to be reloaded after an update. If the page reports that "the server does not provide an endpoint", the server is still running the old version: stop it and start it again.

Updates also bring the newest version of Lyra. On the next start her character card, worldbook and preset are replaced, so edits made to them are lost unless they were copied under other names first (Lyra/Using Lyra.md). Third-party extensions are not part of myTavern and are updated separately from Manage extensions (Extensions/Managing extensions.md).

## Where things are kept

Everything myTavern stores — its library of character cards, worldbooks, presets and chats, its settings and API keys, backups, installed extensions and the AI tools' workspace — lives in its data folder, `data` by default (Administration/Data and backups.md).

If a third-party extension breaks the page, adding `?safemode` to the address loads the page without any third-party extensions, so the broken one can be turned off.
