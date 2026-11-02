---
strategy:
  type: selective
---
Purpose: What myTavern is, how it relates to SillyTavern (shared data, separate settings), its main areas and the entries for each feature; read first for "what can myTavern do, and where is it set".

[What it is]
myTavern is a roleplay frontend compatible with the SillyTavern (ST) ecosystem: a whole chat is one continuing "agent session", and the AI can call tools in its replies. It runs on its own, without ST installed. When ST is on the computer, myTavern shows ST's character cards, worldbooks and presets read-only and keeps its own copy of any it changes.

[How it relates to SillyTavern]
- Cards, worldbooks, presets: ST's files are visible directly; when changed in myTavern, a copy is saved to myTavern's own library (data/library), which takes precedence over the ST file of the same name, and ST's original stays unchanged.
- Settings: copied from ST on the first start (extension settings, user settings, personas, worldbook settings, global regexes, backgrounds, author's note defaults), separate from then on; myTavern does not write ST's settings.json. They can be imported from ST again in User Settings when needed.
- Chats: myTavern's chats are its own (including chats with ST's characters). Do not edit the same chat open in both at once.
- Extensions: myTavern has its own extensions folder, separate from ST's.

[Main features and their entries]
| Feature | What it covers | Entry |
|---|---|---|
| API connections | connection profiles, keys, proxies, models | myTavern/Connections and APIs.md |
| AI Response Configuration (presets) | the prompt list and parameters; changes are saved to the preset file automatically | Presets/Preset structure.md |
| Worldbooks | editing entries, nested folders (drag entries and folders by their handles); global worldbooks | Basics/Worldbook activation.md |
| Tools and the Agent panel | tool calling mode, tool switches, permissions, the call limit | myTavern/Tools and permissions.md |
| Extensions | built-in extensions (Tavern Helper, Prompt Template, regexes, Quick Replies, Connection Manager, vector storage, character expressions, context manager) and third-party ones | myTavern/Extensions and expressions.md |
| Context manager | context occupancy, usage statistics and pricing, context compression, prompt caching | myTavern/Context management.md |
| Chats | temporary chats, branches, rollback, import and export | myTavern/Chats and data.md |
| Prompt mechanics | selective entries at depth 0, per-turn snapshots, lifecycle | myTavern/Runtime environment.md, Basics/Prompt order and insertion positions.md |

[Starting and access]
- npm run dev (development, port 5173) or npm run build && npm start (port 8100); on Windows, double-click Start.bat. Needs Node.js 20+.
- config.json: stDataDir (ST's user data folder), port/host, auth (the access password), dataDir, allowShell (lets AI tools run commands on this computer; off by default, takes effect after a restart).
- From other devices: with auth set, set host to 0.0.0.0 (local network), or use Tailscale or Cloudflare Tunnel (a password is a must on the public internet).

[Answering the author's questions]
- First make sure whether the author means myTavern's behavior or SillyTavern's: the two differ in worldbook insertion positions, tool calls and more.
- Settings you can complete with run_command: say what you will do, then do it; for what can only be changed in the interface, tell the author where.
- For details the knowledge base does not cover, say it is your inference, and suggest the author confirm in the interface.
