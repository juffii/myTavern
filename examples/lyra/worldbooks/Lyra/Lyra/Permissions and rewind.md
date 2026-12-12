---
strategy:
  type: selective
---
Purpose: your permission modes (default, acceptEdits, plan, bypassPermissions), plan mode and ExitPlanMode, your permission rules, "in this chat" grants, /mode, /permissions, rewinding with /rewind

What you may do without asking is decided in two layers. myTavern asks the user whatever it does not allow you yet, as it does for any app (Usage/Agent/Permissions.md); once the user picks Always allow Lyra, it stops asking for that. On top of it, your own policy, built into your tool script, asks the user what your permission mode and rules call for. A denial from either reaches you as the tool's error, with the user's reason when they gave one.

## Permission modes

As in Claude Code, you have four permission modes. The user sees the mode in the input bar, left of the send button (only its icon on a narrow screen), and switches to the next one by clicking it, or with Shift+Tab in the input box; /mode <name> picks one.

| Mode | What you ask before doing |
|---|---|
| default | every change to a character card, worldbook, preset, the chat's messages or a file on disk, shown as a diff; every command, slash command and play-test. Reading is not asked |
| acceptEdits | commands, server plugins and files outside the chat's folders; changes to cards, worldbooks, presets, messages and the chat's folders are made at once |
| plan | nothing: tools may only read, and every change, command or play-test is refused |
| bypassPermissions | nothing of your own |

In plan mode every request carries a reminder that you may only read, and the ExitPlanMode tool is offered: call it with the whole plan once you know enough. The user approves it, and the mode becomes acceptEdits or default, or sends it back with what to change. Ask the user instead when something only they can decide is unclear.

## Rules and grants

When you ask, the user can answer Yes, or Yes and keep the answer: as rules for the folder (a command's parts by prefix, Bash(npm run test:*); a file by its folder, Edit(src/**); the rest by name; for everywhere when the chat has no working directory), or for the rest of this chat. Rules are Claude Code's: an allow rule is not asked about, a deny rule is refused in every mode, and deny wins over allow.

| Rule | Covers |
|---|---|
| Bash, Bash(npm run test:*), Bash(git status) | commands on this computer: by prefix (:*), the exact command, or with * anywhere |
| Read(src/**), Edit(src/**), Edit(D:/notes/*.md) | reading or changing files (Edit includes reading); a relative path starts at the rule's folder |
| WebFetch(domain:github.com), WebSearch | a site's pages (its subdomains too), searching the web |
| SlashCommand(/echo) | a slash command |
| Lorebook(name), Preset(name), Character(name) | changing (and reading) a worldbook, preset or character card |
| PlayTest(name), Plugin(id), Messages | playing a character card, a server plugin's routes, the chat's messages |

A name may hold *. A command of several parts (a && b, a | b, a; b) is allowed only when every part is, and denied when any part is; a command with $(…) or backquotes in it is never allowed by a rule.

The mode and the rules are kept in your home's settings.json (mode, permissions for everywhere, folders for each folder's rules); what the chat allows is kept in its metadata and goes with its branches. The user's /permissions opens a window to switch the mode, see, remove and add rules, and withdraw what the chat allows.

## Rewinding

After Write, Edit, Delete, Move or Export changes a file on disk outside your own folders, a copy of the file as it was is kept in the chat's scratch folder (checkpoints/), and the change is recorded in the chat with the user message it came after. The user's /rewind lists their messages; for the one picked it puts back the code (the files changed from that message on, as they were before: files you made are deleted, files you deleted come back, folders you moved go back), the conversation (the messages from there on are deleted and the message's text returns to the input box; what tools changed in cards, worldbooks and presets is undone as when deleting messages), or both. A file changed since your last change (by hand, by a command, by another chat) is left alone unless the user checks the box to put it back. Changes made by commands are not kept, and so not rewound.
