# Installation and updating

myTavern has two parts: a Node.js server that runs on your computer, and a page you open in a browser. This page covers what you need to run it, how to get the code and start it, how to stop and update it, and which files the first start creates.

## Requirements

You need Node.js 20.11 or newer; installing Node.js also installs npm. If `node --version` prints a version number in a terminal, it is ready.

Git is not needed to start myTavern, but the following things use it, so installing it is recommended:

- Getting the code with `git clone` and updating it with `git pull`.
- Installing and updating third-party extensions from a Git URL. Tavern Helper and Prompt Template are installed this way.
- Updating Git-cloned server plugins when the server starts.
- On Windows, AI tools run commands in Git Bash, which comes with Git, by default; when it is not found they use PowerShell.

Any current browser such as Chrome or Edge works. The first install needs an internet connection to download the dependencies.

## Getting the code

With Git installed, open a terminal where you want myTavern to live and clone the repository:

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
```

Without Git, download a release package from the project's Releases page and unpack it into a folder. There are two kinds. The one whose name ends in `windows-x64` contains Node.js and all dependencies: unpack it and double-click `Start.bat`, with no separate Node.js installation. The other works on every system and has the page already built, so the first start only installs the dependencies. Later updates are then a matter of unpacking the new package into the same folder.

To run myTavern in a container, see [Running with Docker](/en/guide/docker).

## Starting with Start.bat (Windows)

On Windows, double-click `Start.bat` in the folder. On every start it does the following, in order:

1. Checks the dependencies. If there is no `node_modules` yet, or the contents of `package.json` or `package-lock.json` differ from the last install, it runs `npm ci`, which installs the dependencies again in the versions `package-lock.json` records.
2. Checks the page. If the page has not been built yet, or the contents of the source differ from the last build, it runs `npm run build`.
3. Starts the server and keeps the window open to show its output.
4. Once the server is ready, opens its address in the default browser.

The first start downloads the dependencies and builds the page, which takes a few minutes; afterwards both steps are skipped when nothing changed. When the server is ready, lines like these appear in the window, and then the browser opens:

```text
myTavern 0.1.0 (SillyTavern 1.19.0 compatible)

  Data folder       D:\Apps\myTavern\data\default-user
  Generation log    summary, full prompts in D:\Apps\myTavern\data\default-user\logs\generations

myTavern server on http://127.0.0.1:8100
Keep this window open while you use myTavern. Ctrl+C stops the server.
Launching in a browser: default...
```

To keep it from opening the browser, or to open another browser, change `browserLaunch` in `config.json`; see [Configuration (config.json)](/en/admin/configuration). A page opened while the server does not answer yet (while it restarts, for example) shows **Waiting for the myTavern server…** and continues by itself once the server answers; there is no need to reload it.

When the install or the build fails, the window stops at `Failed. See the messages above.`, and the cause is in the output above that line.

## Starting from a terminal

On other systems, or when you want to control each step yourself, run these in the myTavern folder:

```bash
npm install
npm run build
npm start
```

`npm install` installs the dependencies. `npm run build` builds the page into `dist/web` and builds the built-in character Lyra. `npm start` starts the server, which serves both the page and the API at `http://127.0.0.1:8100`. If you skip the build and run `npm start` directly, the server starts but there is no page to open.

`npm run dev` is the development mode for people changing myTavern's own code: it starts the server and the Vite dev server together, the server restarts when the source changes, and the page opens at `http://localhost:5173`. See [Contributing](/en/dev/contributing).

On Linux and macOS you can also run `./start.sh`. It does what `Start.bat` does: it reinstalls and rebuilds when the dependencies or the source changed, then starts the server, and opens the browser when there is a desktop.

## Address and port

The default address is `http://127.0.0.1:8100`, which only this computer can reach. The port is the `port` key of `config.json`; a change takes effect after a restart, see [Configuration (config.json)](/en/admin/configuration). `Start.bat` always opens port 8100, so after changing the port you type the new address into the browser yourself. To use myTavern from a phone or another computer, see [Remote access](/en/admin/remote-access).

## Stopping

Close the window the server runs in, or press Ctrl+C in it, and the server stops. A page that is already open stays in the browser, but with the server stopped it can neither generate replies nor save changes; start the server again and reload the page to carry on.

## Updating

Updating takes three steps: get the new code, restart the server, reload the page.

With Git, run `git pull` in the myTavern folder. With an archive, unpack the new one into the same folder, over the old files. Your data lives in the `data` folder and in `config.json`, which are not part of the code, so neither way touches them.

Then close the running server and start it again. `Start.bat` notices by the rules above that the dependencies or the source changed, and reinstalls and rebuilds by itself. From a terminal, run `npm install`, `npm run build` and `npm start` again.

With a Git checkout, a script can do these steps: double-click `UpdateAndStart.bat` on Windows, or run `./start.sh --update` elsewhere. They run `git pull` first and then start as usual.

Finally, reload the page in the browser. The browser keeps the page on the device: it shows the kept copy first and fetches the new one in the background. If you have not touched the page yet it moves to the new version by itself; otherwise reload it once by hand. When the code was updated but the server was not restarted, the page reports that the server doesn't provide some endpoint; see the [FAQ](/en/guide/faq).

The built-in character Lyra is updated with myTavern: when a new version starts, it replaces Lyra's character card, worldbook and preset with the new ones, and your edits to them are lost, so duplicate them before editing if you want to keep changes. A Lyra you deleted is not installed again. Third-party extensions are not updated with myTavern; update them separately under **Manage extensions** in the **Extensions** panel, see [Installing extensions](/en/extensions/installing).

## What the first start creates

On its first start the server creates these in the myTavern folder:

- `config.json`: the server's configuration, written with the default value of every key. See [Configuration (config.json)](/en/admin/configuration).
- The `data` folder: all of your data, including character cards, worldbooks, presets, chats, settings and API keys. See [Data and backups](/en/admin/data-and-backups).
- The built-in character Lyra, with a worldbook and a preset both named Lyra. Lyra is the assistant that comes with myTavern; see [Lyra overview](/en/lyra/overview).
- A preset named Default. It is created only when there is no preset at all.
- A connection named **Mock (offline test)**. It calls no API and only returns a fixed mock reply, so you can check that the interface works before setting up a real connection.

If SillyTavern is installed on the computer, its character cards, worldbooks and presets show up directly as well; see [Using SillyTavern data](/en/guide/sillytavern-data). Next, follow [Your first chat](/en/guide/first-chat) to add a connection and start chatting.
