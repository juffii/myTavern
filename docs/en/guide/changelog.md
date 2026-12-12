# Changelog

This page records the changes in each version of myTavern. Every release adds a section at the top that says what the version added, changed and fixed; the version numbers are those in `package.json`. A version that has not been released yet is marked "unreleased".

## 0.1.0 (unreleased)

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
