---
strategy:
  type: selective
---
Purpose: chat files, temporary chats, swipes and editing, branches and checkpoints, import and export, storage and backups

Every conversation with a character is saved as a chat file, and a character can have many chats. Opening a character opens its most recent chat; "Start new chat" in the options menu begins another with the first message, and "Manage chat files" lists all of the character's chats to open, rename, export or delete. Its "Import Chat" adds chat files as new chats: SillyTavern's JSONL chats (Chub's exports too), and the JSON chats of KoboldAI Lite, CAI Tools, oobabooga, Agnai and RisuAI; a group chat takes only SillyTavern's JSONL. The welcome page lists recent chats across all characters, where they can also be pinned, renamed and deleted.

## Temporary chats

A temporary chat is a conversation with the Assistant that is never saved. It starts when the user sends a message from the welcome page, presses Temporary Chat, or runs /tempchat, and uses the current connection, preset, persona and global worldbooks without any character. It disappears when it is closed, when another chat is opened, or when the page reloads. It can be exported as JSONL or TXT, and an exported JSONL can be imported to continue it. Temporary chats have no branches or checkpoints.

## Working with messages

The arrows on an AI message generate a new alternate reply (a swipe) or switch between existing ones. Each swipe keeps its own tool calls. Continue extends the swipe that is shown.

Editing a message changes only its text: nothing is regenerated, no later messages are removed, and no tools run again. Hiding a message, from its menu or with /hide, keeps it in the chat but leaves it out of the prompt. Messages are deleted with Delete messages in the options menu, or with /del and /cut.

Regenerating, swiping, deleting and branching discard messages. If tools in those messages changed character cards, worldbooks, presets or chat variables, the changes can be undone at the same time (Usage/Agent/Undoing tool changes.md).

## Branches and checkpoints

Both are made from a message's menu. A branch saves the chat up to that message as a new chat and switches to it. A checkpoint also saves a named copy up to that message, but stays in the current chat and leaves a link on the message for opening the checkpoint later.

## Import and export

Chats export as JSONL, which keeps everything, or as TXT, which keeps only the text. SillyTavern's JSONL chats can be imported.

## Storage and backups

Chats are JSONL files in data/default-user/chats/<character>/, and group chats in data/default-user/group chats/, the same layout SillyTavern uses. Tool calls are kept in each message's extra.tool_invocations, and worldbook snapshots and picture attachments in extra.mytavern. Before a chat file is overwritten, the previous version is copied to data/default-user/backups/, where backups are kept for 7 days. The same chat should not be open in two tabs or two programs at once, since the last save wins.
