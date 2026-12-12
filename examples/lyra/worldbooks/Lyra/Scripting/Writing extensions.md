---
strategy:
  type: selective
---
Purpose: an extension's manifest, what it can use (getContext, ST module imports, routes), what myTavern adds, limits

A myTavern extension is a SillyTavern extension: a folder with a manifest and a script that runs in the page. Most of SillyTavern's extension interfaces work unchanged, and myTavern adds a few of its own.

## The manifest

An extension is a folder in data/default-user/extensions/<name>/, or a Git repository installed from Manage extensions (Extensions/Managing extensions.md), with a manifest.json at its root:

```json
{
  "display_name": "My Extension",
  "loading_order": 100,
  "js": "index.js",
  "css": "style.css",
  "author": "…",
  "version": "1.0.0",
  "homePage": "https://github.com/…"
}
```

js is loaded as an ES module in the page. The optional fields are i18n for locale files, dependencies for other extensions it needs (built-in ones count), minimum_client_version, generate_interceptor, the name of a global function called with the chat array before each generation, and hooks for activate, install, update, delete, enable and disable. requires names Extras API modules, and an extension that requires any does not load in myTavern, which has no Extras API.

## What it can use

SillyTavern.getContext() returns the chat, characters, groups, chatMetadata, extensionSettings, saveSettingsDebounced, eventSource and event_types, registerSlashCommand and SlashCommandParser, generate and generateRaw, getRequestHeaders, callPopup and Popup, registerFunctionTool, and more. An extension keeps its settings in extension_settings[<name>] and saves them with saveSettingsDebounced().

Extensions can also import SillyTavern's modules by their usual relative paths, such as '../../../../script.js', '../../../extensions.js' or '../../../popup.js'. myTavern serves these modules with SillyTavern's export names, connected to its own implementation. An export myTavern does not provide can still be imported, but calling it logs a warning. /lib.js exports SillyTavern's libraries under the same names. The ones the page itself uses (lodash, DOMPurify, highlight.js, Handlebars, showdown, moment and others) are the page's own instances, the same objects as the globals such as `_` and `DOMPurify`.

The server routes of SillyTavern that myTavern implements, such as /api/characters/…, /api/worldinfo/…, /api/files/… and /api/backgrounds/…, can be called as well.

## What myTavern adds

getContext() has these additions:

| Name | What it does |
|---|---|
| registerFunctionTool's readOnly | marks tools that write nothing (Scripting/Registering AI tools.md) |
| runSubagent({ system, prompt, exclude?, maxSteps?, onCall? }) | runs a subagent from inside a tool call; returns { text, steps, usage, stopped } |
| shell(command, { timeout? }) | runs a command on this computer from a tool call, after asking, where the chat's last one ended; returns { shell, code, stdout, stderr, timedOut, aborted, cwd } and a note when the folder was reset (Usage/Agent/Files and commands on this computer.md) |
| tasks | start(command, { description? }), list() and stop(id) for commands left running; the chat is told when one ends |
| files | files on this computer by absolute path, asked about as the tools' files are: folders() gives the chat's { cwd, dirs, scratch }, storage(name) a tool's own folder; stat, read, dataUrl, list, glob({ path, pattern, limit?, details? }), grep({ pattern, path, glob?, type?, output?, ignoreCase?, multiline?, before?, after?, limit?, offset? }), git(path), write, writeMany (one ask for many files), remove, move |
| tab | open, window, options and close of a tool's tab, a myTavern page in a browser tab of its own that plays a character card; its window has __mytavernTab with start, preview and send |
| recordChanges, rollbackChanges | record and undo changes on messages (Usage/Agent/Undoing tool changes.md) |

Worldbook entries and preset prompts can carry myTavern's own fields under mytavern: lifecycle, folder and image (Usage/World Info/Folders, entry types and images.md). Saving through SillyTavern's saveWorldInfo or the preset manager keeps them.

## Limits

Extensions that depend on SillyTavern's internal state or exact page structure may partly fail. Adding ?safemode to the address opens the page without any third-party extension.
