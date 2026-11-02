---
strategy:
  type: selective
---
Purpose: myTavern's tool calls and permissions: the Agent panel's settings (tool calling mode, tool switches, the call limit, display, undoing tool changes), each chat's permissions and the approval prompt, the permission modes, tools registered by cards and extensions.

[How tool calls work]
- A whole chat is one agent session: the AI's reply can call tools, the results stay in the chat history, and the AI writes on after seeing them, until it calls no more tools.
- Tools are registered by character cards' scripts (Tavern Helper), extensions, or the /tools-register command. Lyra's tools are registered by the Lyra card's script and exist only in chats with Lyra.
- Native tool calls are supported; when an API rejects native calls, the request is retried with a text protocol.

[The Agent panel]
- Tool calling: native / text / off. When off, no tool a card registers is available.
- The available tools: each can be switched off on its own (no longer offered to the AI), with who registered it. The switches apply only to tools registered now.
- Tool Call Recurse Limit (the same setting as in AI Response Configuration): at most how many requests to the model per generation (the final answer included); at the limit the last step is sent without tools. Can be unlimited. Lyra often needs dozens of calls for a card: 30 or more, or unlimited, is recommended.
- How tool calls show in messages: timeline / collapsed / SillyTavern style / hidden.
- Undoing tool changes: when regenerating, swiping, deleting messages or branching, whether the changes tools made to cards, worldbooks, presets and chat variables in the discarded messages are undone (what the user changed by hand is left alone by default).

[Permissions]
What the AI may do is decided by each chat's own permissions. While a tool call runs, these are asked above the message box when the chat has not allowed them yet:
- reading or changing worldbooks, presets and character cards (changing includes creating, renaming and deleting, and implies reading);
- running slash commands (the command text is shown);
- changing or deleting chat messages;
- play-testing a card (running its scripts in the background and sending requests to the AI);
- running commands on this computer (shell; the command text is shown; only when config.json has "allowShell": true).
The choices: allow (for this reply), always allow in this chat, deny (keys 1/2/3, Esc denies); a denial can carry a reason, which the AI reads. Stopping the generation counts as a denial.
"Always allow" is stored in the chat file and goes along with branches; see and withdraw grants in the Agent panel.
The permission mode in the Agent panel: ask unless allowed in this chat (default); accept automatically (nothing is asked except commands on this computer); bypass permissions (nothing is asked, commands included).
The user's own actions, and scripts outside tool calls, are not affected; scripts outside tool calls cannot run commands on this computer at all.

[For Lyra]
- A denied action comes back to you as an error with the author's reason: adjust to the reason, and do not reach the same goal another way.
- When one reply has to read and write many files, the author may choose "always allow in this chat"; if they find the asking too much, tell them about that choice or the permission modes.

[Tools registered by cards]
A card's script can register tools for the story AI (dice, lookups); how: Tavern Helper/Registering AI tools.md.
