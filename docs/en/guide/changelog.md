# Changelog

This page records the changes in each version of myTavern. Every release adds a section at the top that says what the version added, changed and fixed; the version numbers are those in `package.json`. A version that has not been released yet is marked "unreleased".

## Unreleased

### Added

- The example card Haiye: a rules-horror character card, complete and playable, made to show how agent-style roleplay is done: the rules of the game live in a script, and the model moves time forward, moves around, looks at things and makes checks with tools while it writes; a dungeon is structured data; the prompt is laid out for the cache; the interface and the tools share one state. It can be downloaded from the docs site, and the same file plays in SillyTavern too. See [The example card Haiye](/en/agent/example-card).
- A running tool can say what it is doing: the `host` a tool is given has `host.status(text)`, whose text shows on the call's card in place of "Running…" until the call ends. See [Registering AI tools](/en/dev/tools-api).

### Changed

- Every reply's thinking goes back with the chat history to the model that wrote it, in the form each API takes: the text on most APIs, only the signed thinking on Claude, OpenRouter and Gemini, nothing on the Chat Completions of OpenAI and xAI. The thinking of a reply another model wrote is not sent. Before, only Claude, OpenRouter and the services that read every turn's thinking during tool calls (DeepSeek, Kimi K3) received it.
- `/world` works as in SillyTavern: several worldbooks can be given, separated by commas, and names match without regard to case; `state` is on by default and can be `off` or `toggle`; each book gets a notice, none with `silent`; with no name, every global worldbook is deactivated.

### Fixed

- The World Info panel follows changes made elsewhere: when a tool call, a script or another page changes a worldbook, the open panel shows the new content at once, without reloading the page. Before, the panel kept showing what it had when it opened, and editing that book in the panel then overwrote the changes made elsewhere with that old copy. A worldbook created in another page now also shows in the list at once.
- When an extension redraws a message (Prompt Template after rendering one, for instance), a message of tool calls no longer turns into a centered block of raw text.
- `ConnectionManagerRequestService` reads messages, tools and the tool choice in SillyTavern's format: an extension's request no longer loses its tool calls, its thinking and its tools, and a tool it requires is called.
- A character's picture can be any image: on creating a character and on replacing its picture, a JPEG, WebP or other image is made a PNG, and a file that is not an image is refused. The new picture shows at once on this page and the others; a failed change is reported, and the same file can be picked again.

## 0.1.0 (2026-12-12)

The first public release. It contains the following:

- The chat as an agent session: within one reply the AI can call the tools that extensions, scripts and character cards provide, several times, and write on from the results. Calls and results are saved in the chat, and regenerations, swipes and branches each keep their own tool record. See [The chat as an agent session](/en/agent/overview).
- Permissions: tools ask before they change data, reach the network or run a command, and a write to a worldbook, preset or character card shows a list of the changes, of which only the checked parts can be applied. What you allow is recorded for the app the tool belongs to and can be withdrawn at any time. See [Permissions](/en/agent/permissions).
- Undoing tool changes: regenerating or deleting a message can also revert what its tools changed in character cards, worldbooks, presets and chat variables. See [Undoing tool changes](/en/agent/undo).
- SillyTavern's data formats: PNG and JSON character cards, worldbooks, Chat Completion presets, regex scripts, Quick Replies and JSONL chat files. The compatibility layer follows SillyTavern 1.19.0. See [Compatibility](/en/dev/compatibility).
- Runs on its own: SillyTavern is not required; when it is installed on the same computer, its character cards, worldbooks and presets show up directly, and changes are saved in myTavern's own library. See [Using SillyTavern data](/en/guide/sillytavern-data).
- Third-party extensions install from a Git URL, Tavern Helper and Prompt Template among them; SillyTavern's server plugins are supported as well. See [Installing and managing extensions](/en/extensions/installing) and [Server plugins](/en/extensions/server-plugins).
- Lyra, the built-in assistant: she reads and writes character cards, worldbooks and presets, play-tests characters in a tab and answers questions about myTavern. Her tools need Tavern Helper. See [Meet Lyra](/en/lyra/overview).
- The worldbook explorer: folders, entry types by extension and picture entries, and the activation history. See [World Info](/en/usage/world-info).
- Context Manager: context usage, usage and cost statistics, context compression and a prediction of prompt-cache hits. See [Context Manager](/en/extensions/context-manager) and [Prompt caching](/en/extensions/prompt-caching).
- Files and commands on this computer, previews and the workbench, and background generation that goes on after the page is closed. See [Files and commands on this computer](/en/agent/files-and-commands), [Previews and the workbench](/en/agent/previews) and [Background generation](/en/agent/background-generation).
- Built-in extensions that ship with myTavern: character expressions, image generation, the Data Bank, Quick Replies, Regex, Connection Profiles, vector storage and Context Manager. See [Installing and managing extensions](/en/extensions/installing).
- Access from a phone or another computer once an access password is set, and running with Docker. See [Remote access](/en/admin/remote-access) and [Running with Docker](/en/guide/docker).
- User accounts: several people share one myTavern, each signing in and having their own character cards, chats, settings and API keys; admins manage the users, and running commands and installing shared extensions are for admins only. The accounts' format, the login page and the panels are SillyTavern's. See [User accounts](/en/admin/accounts).
- Backup and sync: download a backup of a whole account, and replace the data with a backup (SillyTavern's user backup too); sync both ways with another myTavern or an encrypted S3 bucket, with both versions kept of a chat changed on both sides, overwritten files kept for 30 days, and undo of the last sync. See [Backup and sync](/en/admin/sync).
- Opening to people you do not know: open registration on the login page, signing in with GitHub or Discord (optionally only for the members of a Discord server), and storage quotas an admin can set for users; with accounts on, users who are not admins cannot make the server connect to private addresses on this computer or the local network, and `privateAddressWhitelist` in `config.json` controls this check for all requests. They are set on the **Sign-in & limits** page of the admin panel; see [User accounts](/en/admin/accounts#sign-in-limits).
