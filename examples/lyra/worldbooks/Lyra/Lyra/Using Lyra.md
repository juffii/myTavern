---
strategy:
  type: selective
---
Purpose: what Lyra needs to work, updates to her, what she keeps between chats, the limits of one reply

Lyra is a character card built into myTavern, together with a preset and a worldbook of the same name; the worldbook is this documentation. Her tools are a Tavern Helper script that comes with her, so they exist only in chats with her, and without Tavern Helper installed she can only talk.

## What she needs

Tavern Helper must be installed (Extensions/Managing extensions.md). The scripts and regexes in her character card are trusted when she is installed, so no trust prompt appears for them. While talking to her, the "Lyra" preset should be in use; when playing other characters, the preset used for those. Global worldbooks are sent with every chat, hers included, so books meant for other characters end up in her prompt unless they are switched off.

Her work often takes many tool calls in one reply, so the Tool Call Recurse Limit, in the Agent panel or AI Response Configuration, should be 30 or more, or unlimited. The connection needs a model with native tool calls and a prompt post-processing option that keeps tools (Usage/Connections/API connections.md). She tries out character cards with Eval, in her tab, a myTavern page in a browser tab of its own (Lyra/Checking and playtesting.md); allowing pop-ups for myTavern's site lets her open it without asking for a click. Her Bash tool, for commands and scripts on the computer, and her file tools beyond her own folders need "allowShell": true in config.json, followed by a restart (Usage/Agent/Files and commands on this computer.md); web pages she writes open in the preview, a tab of the workbench beside the chat (Lyra/Previews.md, Usage/Agent/The workbench.md); screenshots also need Chrome or Edge.

What myTavern asks the user for her is described in Usage/Agent/Permissions.md: Always allow Lyra, or Full access in the Agent panel, stops those prompts. What she asks on her own follows her permission mode and rules (Lyra/Permissions and rewind.md): the acceptEdits mode, a rule, or "don't ask again in this chat" reduces them.

## Updates

Every build of myTavern contains Lyra's current version. When myTavern starts and finds a newer version, it replaces her character card, worldbook and preset, and edits made to them are lost; to keep changes, copy them under other names. If she was deleted, she is not installed again.

## What she keeps

What she keeps across chats is in her home, data/default-user/storage/lyra/ (Lyra/Files and commands.md):

| Folder | Contents |
|---|---|
| memory/ | her memory across chats without a working directory: one file per memory, with MEMORY.md as the index, which she sees at the start of every chat |
| dirs/<folder>/memory/ | her memory of each working directory, kept the same way |
| history/ | earlier versions of every file her tools wrote or deleted, of the file tree and on disk, up to 20 per file and 200 MB in all, in folders named after the files' paths |
| copies/ | which working copy is which file of the tree |
| LYRA.md | the user's instructions for her, in every chat |

What only serves one chat is in that chat's scratch folder, data/default-user/scratch/<chat id>/: working copies made by Export (tree/), tool results too long for the context (tool-results/), subagents' transcripts (agents/) and the output of commands in the background (tasks/).

Her todo list and the chat's permission grants are stored in the chat itself.

## The limits of one reply

A tool result enters the context with at most 20000 characters. Longer results are returned in pages, or saved whole to tool-results/ with a preview in the context. Everything she has read stays in the context for the rest of the chat, until it is compressed.

A single reply, tool arguments included, can only be so long, so long files are written in parts: Write, then Write with append.

Long chats are compressed by Context Manager (Extensions/Context Manager.md). After a summary, file contents read earlier are no longer in the context, and old tool results may be replaced by placeholders. A subagent, started with the Agent tool, does a task in a context of its own and returns only its answer.
