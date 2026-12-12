# Contributing

This page is for contributors who want to change myTavern's code or documentation: what the development environment needs, how to start the development servers, how the source tree is laid out, testing and building, how files are synced from SillyTavern, building the documentation site, and the licence and where to send feedback.

## Requirements

- Node.js 20 or later.
- Git: needed to install third-party extensions and for automatic updates of server plugins.
- A Chromium-based browser (Chrome, Edge or Chromium): only needed to run the browser tests.

After cloning the repository, run `npm install` in the project root to install the dependencies. `sillytavern-transformers`, used for local vector computation, is an optional dependency; if it fails to install, nothing else is affected.

## Running in development

```
npm run dev
```

This starts two processes at once:

- The server: `tsx watch src/server/index.ts`, listening on `127.0.0.1:8100` by default (the port comes from `port` in `config.json` or the `MYTAVERN_PORT` environment variable). It restarts when files under `src/server` change.
- The page: the Vite development server on port 5173, with hot reloading. It forwards `/api/`, `/scripts/`, `/script.js`, `/lib.js`, `/characters/`, `/backgrounds/`, `/User Avatars/`, `/user/images/`, `/user/files/`, `/thumbnail`, `/csrf-token` and `/version` to the server on port 8100.

During development, open `http://localhost:5173` in the browser. If there is no `config.json` on first start, the server writes one with the defaults.

`npm start` starts only the server, which serves the built page from `dist/web` on port 8100; this is what `Start.bat` uses. `Start.bat` first runs `scripts/prepare.mjs`, which reinstalls dependencies when `package.json` or `package-lock.json` changed and rebuilds when the sources changed, judging changes by content hashes.

The server also reads these environment variables, often used for testing and debugging:

| Variable | Effect |
|---|---|
| `MYTAVERN_PORT` | Server port; `0` means a random port |
| `MYTAVERN_DATA_DIR` | myTavern's data directory, `data` by default |
| `ST_DATA_DIR` | SillyTavern user data directory, such as `.../SillyTavern/data/default-user` |
| `MYTAVERN_LOG` | Generation log: `summary`, `full` or `off` |
| `MYTAVERN_AUTH` | `off` ignores the access password in `config.json` |
| `MYTAVERN_ALLOW_SHELL` | `1` lets AI tools run commands on this computer |
| `MYTAVERN_SERVER_PLUGINS` | `1` loads server plugins |
| `MYTAVERN_LAZY_CHARACTERS` | `1` or `0`, overrides `performance.lazyLoadCharacters` |

## Directory layout

| Directory | Contents |
|---|---|
| `src/core` | Core logic independent of where it runs: prompt assembly, worldbook scanning, macros, regex, the STscript parser, quick replies, the agent loop and permissions, connection source definitions, context usage and pricing |
| `src/server` | The server (Hono): the data directory and reading SillyTavern's data, the SillyTavern-compatible endpoints, forwarding to model providers, extensions and server plugins, vectors, image generation, expression sprites, and the files, commands and preview endpoints the agent's tools use. `src/server/st` holds the files synced from SillyTavern |
| `src/web` | The page: `ui` is the React interface; `st` is the SillyTavern compatibility layer (`getContext`, modules, events, slash commands, built-in extensions and so on); `locales` are SillyTavern's locale files and `strings` myTavern's own UI text; `styles` are SillyTavern's stylesheets |
| `public` | Static files served at SillyTavern's addresses: built-in extension templates and scripts, images, sounds |
| `examples/lyra` | The source of Lyra, the built-in assistant: character card, docs worldbook, preset and tool script, built by `examples/lyra/build.ts` |
| `scripts` | Development scripts: syncing from SillyTavern, preparing before start, running the browser tests in bulk, `mt-eval` and others |
| `tests` | Unit tests (`*.test.ts`) and the browser tests in `tests/browser` |
| `docs` | This documentation site (VitePress) |

myTavern runs without SillyTavern and the repository holds no copy of it: code taken from SillyTavern is ported into myTavern's own directories, or used through npm packages of the matching versions.

## Tests

```
npm test
npm run typecheck
```

`npm test` runs `tests/**/*.test.ts` with Vitest; `npm run typecheck` checks the types of the whole project with TypeScript.

The browser tests start a real server and a headless browser and check the page's behaviour step by step:

```
npm run test:browser:all
npm run test:browser:all -- smoke extensions
```

`test:browser:all` first builds `dist/web`, then runs every test in `tests/browser` in parallel, or only the ones named as arguments. Each test uses its own data directory (preparing a test character card, worldbook and preset under `data/browser-*`) and a random port, so they do not interfere. A test that runs over 240 seconds fails; the `BROWSER_TEST_TIMEOUT` environment variable (in seconds) changes that. The `test:browser:<name>` scripts in `package.json` run a single test against the existing build, so run `npm run build` first.

The browser tests need Chrome or Edge installed in the default location, or the `BROWSER_EXECUTABLE` environment variable pointing to a Chromium-based browser. Tests that depend on Tavern Helper and Prompt Template (such as `upstream-extensions`) copy the two extensions from a SillyTavern install: point `ST_EXTENSIONS_DIR` at an extensions folder that contains `JS-Slash-Runner` and `ST-Prompt-Template`; by default they look in `SillyTavern/data/default-user/extensions` next to myTavern. Without them, these tests are skipped.

## Building

```
npm run build
```

The build has two steps: Vite builds the page into `dist/web` and, in `mt-assets`, saves a brotli (`.br`) and a gzip (`.gz`) copy beside each script and stylesheet, which the server sends as they are to a browser that accepts that encoding; `examples/lyra/build.ts --builtin` builds Lyra and writes `dist/builtin/Lyra.json`, which the server installs into the data directory on start.

## Syncing files from SillyTavern

myTavern's compatibility layer follows a specific SillyTavern version (currently 1.19.0). To upgrade, run this against the SillyTavern folder of the target version:

```
npx tsx scripts/sync-st.ts <SillyTavern folder>
```

It refreshes: the stylesheets in `src/web/styles`; the HTML templates of the Data Bank and Image Generation in `public/scripts/extensions`; the images, sounds, and the prompt itemization and key manager templates in `public`; SillyTavern's locale files in `src/web/locales` for the languages myTavern has its own text for (zh-cn, zh-tw); and in `src/server/st` the export names of every module (`modules.json`, which also records the version), `lib.js`, `constants.js`, the connection panel's model lists, the default chat completion preset and the default ComfyUI workflows. Image Generation's `index.js` is a copy myTavern maintains and is not overwritten by this script. The libraries SillyTavern ships as files (jQuery, jQuery UI, toastr, select2, Font Awesome, Noto Sans) are pinned in `package.json` to the versions SillyTavern uses.

The declarations and help text of STscript commands are generated from SillyTavern's source by a separate script, into `src/core/stscript-native-metadata.ts`:

```
node scripts/sync-stscript-metadata.mjs <SillyTavern folder>
```

## Building the documentation site

The documentation lives in `docs` as a separate VitePress project: Chinese pages under `docs/`, English pages under `docs/en/`, with the same structure.

```
npm run docs:install
npm run docs:dev
npm run docs:build
npm run docs:preview
```

`docs:install` installs the documentation site's own dependencies; run it once before first use. `docs:dev` starts a preview with hot reloading, `docs:build` builds the static site into `docs/.vitepress/dist`, and `docs:preview` previews the build.

## Licence and feedback

myTavern is released under the AGPL-3.0 licence; the full text is in `LICENSE` at the repository root. Code taken from SillyTavern keeps SillyTavern's AGPL-3.0 licence; attributions for some files are in `src/core/stscript-parser.NOTICE.md`.

Please send bug reports and contributions as Issues and Pull Requests in the GitHub repository. Before submitting code, run `npm test` and `npm run typecheck`, and when the change affects the page's behaviour, the related browser tests too.
