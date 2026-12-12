<p align="center">
  <img src="docs/public/logo.svg" width="96" alt="myTavern">
</p>

<h1 align="center">myTavern</h1>

<p align="center">
  A roleplay frontend where the chat is the agent session, compatible with the SillyTavern ecosystem
</p>

<p align="center">
  <a href="https://jyf050709.github.io/myTavern/en/">Documentation</a> ·
  <a href="https://jyf050709.github.io/myTavern/en/guide/installation">Installation</a> ·
  <a href="README.md">简体中文</a>
</p>

---

myTavern is a roleplay frontend that runs on your own computer. It uses the same character cards, worldbooks, presets, regex scripts and Quick Replies as SillyTavern (ST), and installs ST's third-party extensions. Its starting point is to treat the whole chat as one continuing agent session: while writing a reply the AI can call tools and write on from the results, and the calls and results stay in the chat record.

<p align="center">
  <img src="docs/public/screenshots/en/chat.png" width="70%" alt="Mira calls the check_tide tool in her reply to look up the tides, then answers from the result">
  <img src="docs/public/screenshots/en/chat-phone.png" width="20%" alt="The same chat opened on a phone">
</p>

## Features

- **Tools inside the reply.** Within one reply the AI can call tools several times and continue from what they return. The tool record is part of the chat: regenerations, swipes and branches each keep their own.
- **Your ST content, as it is.** PNG / JSON character cards, worldbooks, Chat Completion presets and JSONL chat files are all in ST's formats. Third-party extensions such as Tavern Helper and Prompt Template install from a Git URL, the same way as in ST. The compatibility layer currently follows SillyTavern 1.19.0.
- **Lyra, the built-in assistant.** A character that ships with myTavern. She reads and writes character cards, worldbooks and presets, play-tests characters in a real tab and checks the result, and answers questions about myTavern. Her tools are a Tavern Helper script, so the Tavern Helper extension has to be installed first.
- **Ask first, undo after.** Tools ask before they change data, reach the network or run a command. What you allow is recorded for the app the tool belongs to (a character card, a preset, a script or an extension) and can be withdrawn at any time. Regenerating or deleting a message can also revert the changes its tools made to character cards, worldbooks, presets and chat variables.
- **A context you can see.** Context usage, usage and cost statistics, context compaction, and a prediction of prompt-cache hits.
- **Standalone, reachable anywhere.** ST is not required. When ST is installed on the same computer, its character cards, worldbooks and presets show up directly, and ST's files are never changed. With a password set, myTavern can be used from a phone or another computer.
- **Shared by several people.** With user accounts on, each person signs in to an account of their own with their own character cards, chats, settings and API keys, in ST's account format.
- **Backup and sync.** Download or import a backup of a whole account (ST's user backups import too), and sync it both ways with another myTavern or an encrypted S3 bucket; what a sync overwrites is kept for 30 days, and a sync can be undone.

## Quick start

[Node.js](https://nodejs.org/) 20.11 or later is required. Installing and updating third-party extensions also needs [Git](https://git-scm.com/).

```bash
git clone https://github.com/jyf050709/myTavern.git
cd myTavern
npm install
npm run build
npm start
```

Then open <http://127.0.0.1:8100> in the browser.

On Windows you can double-click `Start.bat` instead: it installs missing dependencies, rebuilds after an update, starts the server and opens the browser. On Linux and macOS, `./start.sh` does the same.

Other ways to install:

- **Release packages**: download from [Releases](https://github.com/jyf050709/myTavern/releases). The Windows package contains Node.js and the dependencies: unpack it and double-click `Start.bat`.
- **Docker**: see [Running with Docker](https://jyf050709.github.io/myTavern/en/guide/docker).

The first start creates `config.json` and the data folder `data` in the program folder. From there, [Your first chat](https://jyf050709.github.io/myTavern/en/guide/first-chat) walks through connecting an API, importing a character card and starting a chat.

## Documentation

The full documentation is at <https://jyf050709.github.io/myTavern/en/>, with the same content in Chinese and English.

| Section | Contents |
|---|---|
| [Guide](https://jyf050709.github.io/myTavern/en/guide/what-is-mytavern) | What myTavern is, installation and updating, your first chat, using SillyTavern data, FAQ |
| [Usage](https://jyf050709.github.io/myTavern/en/usage/connections) | API connections, character cards and personas, chats, presets and prompts, World Info, regex and Quick Replies, appearance and settings |
| [Agent](https://jyf050709.github.io/myTavern/en/agent/overview) | Tool calls, permissions, undoing tool changes, files and commands on this computer, previews and the workbench, background generation |
| [Lyra](https://jyf050709.github.io/myTavern/en/lyra/overview) | Meet Lyra, writing and editing cards with Lyra, play-testing and checking |
| [Extensions](https://jyf050709.github.io/myTavern/en/extensions/installing) | Installing and managing extensions, Tavern Helper and Prompt Template, character expressions, vector storage and Data Bank, image generation, Context Manager, prompt caching, server plugins |
| [Administration](https://jyf050709.github.io/myTavern/en/admin/configuration) | config.json, data and backups, remote access, user accounts, backup and sync |
| [Development](https://jyf050709.github.io/myTavern/en/dev/compatibility) | Compatibility, registering AI tools, contributing |

The sources are in [docs/](docs/), a VitePress site.

## If you already use SillyTavern

myTavern runs on its own and does not need ST. If ST is installed on the same computer, myTavern finds its user data folder and shows the character cards, worldbooks and presets in it. When you edit them in myTavern, the changes are saved in myTavern's own library and ST's files stay as they were. Chats, settings and API keys belong to myTavern and are not shared with ST. See [Using SillyTavern data](https://jyf050709.github.io/myTavern/en/guide/sillytavern-data).

## Security notes

- myTavern listens on `127.0.0.1` only by default. Before other devices can reach it, an access password must be set in `config.json`, or user accounts turned on with a password for every admin; see [Remote access](https://jyf050709.github.io/myTavern/en/admin/remote-access).
- Letting AI tools run commands on the computer and read or write files outside the tools' own folders requires `allowShell` in `config.json`, which is off by default. Read [Files and commands on this computer](https://jyf050709.github.io/myTavern/en/agent/files-and-commands) before turning it on.
- Third-party extensions, scripts inside character cards and server plugins are code. Install only what you trust.
- API keys are stored in the data folder. Take care not to hand them over when sharing or backing up that folder.

## Contributing

Bug reports and suggestions go to [Issues](https://github.com/jyf050709/myTavern/issues); pull requests are welcome.

```bash
npm run dev         # development mode, UI at http://localhost:5173
npm test            # unit tests
npm run typecheck   # type check
```

The directory layout, the browser tests and how to build the documentation site are described in [Contributing](https://jyf050709.github.io/myTavern/en/dev/contributing).

## Licence and credits

myTavern is released under the [AGPL-3.0](LICENSE) licence.

- The ST compatibility layer follows the implementation of [SillyTavern](https://github.com/SillyTavern/SillyTavern) (AGPL-3.0). The files written by `scripts/sync-st.ts` into `src/web/styles/`, `src/web/locales/`, `src/server/st/`, `public/img/` and `public/sounds/` come from SillyTavern.
- `src/web/st/function-sandbox.ts` comes from [ST-Prompt-Template](https://github.com/zonde306/ST-Prompt-Template) (AGPL-3.0).

Thanks to SillyTavern and to the authors and communities of Tavern Helper, Prompt Template and the other extensions.
