---
strategy:
  type: selective
---
Purpose: Chat features (temporary chats, branches, editing and regenerating, rolling back tool changes, import and export) and data safety (backups, files shared with ST, trusting scripts, the access password).

[Temporary chats]
Sending a message straight from the welcome page, clicking "Temporary chat", or /tempchat: a conversation with Assistant using the current connection, preset, persona and global worldbooks, with no character card. Nothing is saved; it is cleared on closing, switching or reloading. It can be exported as JSONL/TXT, or a JSONL imported to continue. No checkpoints or branches.

[Editing, regenerating, branching]
- Editing an old user message changes only its text: it does not regenerate, delete later messages, or run old tools.
- The message menu has an explicit "Branch", opening a new chat from that message.
- Each swipe carries its own chain of tool calls; continue goes on from the current swipe.
- "Undo tool changes" in the Agent panel: when messages are discarded, the changes tools in them made to cards, worldbooks, presets and chat variables can be undone.

[Worldbook and preset content within the chat]
Constant entries at depth, selective entries, and the preset's in_chat prompts are evaluated at each turn's first generation and kept as a snapshot, reused by that turn's tool steps, continue and regeneration; changes to entries take effect from the next turn. Details: myTavern/Runtime environment.md.

[Data and backups]
- Cards, worldbooks, presets and chats are the same files, so ST and myTavern both see changes; when myTavern changes an ST file, it saves a copy to its own library.
- Chats are backed up to data/backups/ before every overwrite.
- Do not edit the same chat open in ST and myTavern at once.

[Safety]
- Opening a card with Tavern Helper scripts or local regexes asks whether to allow them: scripts have the same rights as the page (including network access). Allow only trusted cards; this can be changed later in the extensions drawer.
- The permission system (myTavern/Tools and permissions.md) keeps the AI from overstepping through ordinary tools; it cannot restrain a malicious script.
- When listening on an address other than this computer, an access password is required (auth in config.json).
- Commands on this computer (allowShell in config.json) run with the user's own rights; they are off by default and run only from a tool call, after the author allows each one (unless the permission mode is bypass).

[Exporting cards]
Exporting a card embeds the bound worldbook in it, and players importing it are asked whether to import the embedded worldbook. External resources the card depends on (scripts and images on CDNs) are not packed in; mention them in the creator notes.
