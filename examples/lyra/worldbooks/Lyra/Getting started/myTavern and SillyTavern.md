---
strategy:
  type: selective
---
Purpose: what myTavern is; using an ST install's data; which ST features it has; where it differs

myTavern is a roleplay chat frontend compatible with the SillyTavern (ST) ecosystem. It reads ST's character cards, worldbooks (World Info) and Chat Completion presets, runs ST's regexes, Quick Replies and STscript, and loads third-party ST extensions such as Tavern Helper and Prompt Template. What sets it apart is that a whole chat is one continuing agent session: the AI can call tools in its replies, and the calls and their results stay in the chat history (Usage/Agent/Tools and the Agent panel.md).

## Using an existing SillyTavern installation

myTavern does not need SillyTavern, but it can use the data of an ST installation on the same computer. config.json's stDataDir points to ST's user data folder, such as D:/SillyTavern/data/default-user; on the first start myTavern looks in a few common places and fills it in when it finds one.

With stDataDir set, ST's character cards, worldbooks and presets appear in myTavern alongside its own. ST's files are never written. When one of them is changed in myTavern, the changed version is saved in myTavern's own library (data/default-user), and from then on that copy takes precedence over the ST file of the same name. ST keeps seeing its original. With user accounts on, only the default user sees ST's data (Administration/User accounts.md).

Settings and API keys are not taken from ST on their own: myTavern starts from its defaults for connections, the selected preset, worldbook settings and global regexes. "Re-import from SillyTavern" under Miscellaneous in User Settings, shown when stDataDir is set (and with user accounts, to admins only), reads ST's settings.json and secrets.json once the user confirms a list of what it does. It adds ST's chat completion connection profiles under their ST names (a name myTavern already has gets " (2)"), each with the API keys of its source as new keys and its proxy password, and overwrites only the worldbook settings, the global worldbooks, the personas with the selected one, and the selected preset. Existing profiles and keys stay; sources myTavern has no connection type for are left out. myTavern never writes ST's settings.

Some things are always myTavern's own: chats (including chats with ST's characters), group chats, persona avatars, backgrounds, Quick Reply sets, themes, and installed extensions. myTavern has its own extensions folder and does not load ST's.

Chats are saved in ST's JSONL format, so ST can open them, but ST ignores what only myTavern uses, such as tool calls, worldbook snapshots and picture entries.

## Features

myTavern connects to models through Chat Completion APIs only (Usage/Connections/API connections.md). Text Completion, instruct and context templates, NovelAI, Stable Horde, KoboldAI and similar text backends are not supported, and neither are TTS, the Extras API (with the extensions that need it), image captioning, Summarize, Translate, the Gallery, the token counter extension and the Assets downloader.

Built in are ST's Regex, Quick Replies, Connection Manager, Vector Storage, Data Bank, Image Generation and Character Expressions extensions, together with myTavern's own Context Manager (Extensions/Managing extensions.md). Group chats, personas, the author's note, backgrounds, themes, STscript with its slash commands, and server plugins work as they do in ST.

## Where myTavern behaves differently

The most important difference is how the prompt is put together. Selective worldbook entries are always inserted right after the latest user message, and entries at a depth, selective entries and in-chat preset prompts are evaluated once per turn and carry a lifecycle (Usage/Prompts/How the prompt is assembled.md). Tools, permissions and undoing tool changes have no ST counterpart (Usage/Agent/), and neither do worldbook folders, entry types and picture entries (Usage/World Info/Folders, entry types and images.md).

When a user asks how something works in SillyTavern, the answer should describe what myTavern does and point out where that differs.
