---
strategy:
  type: selective
---
Purpose: what tools must ask, answering prompts, the change list, always allow, permission modes, limits

Before a tool reads or changes the user's files, or does anything outside the chat, myTavern asks the user. Permissions apply only to actions taken inside tool calls; this page describes what is asked, how to answer, and the three permission modes.

## What is asked

The prompt appears above the input box while the tool call runs, unless this chat already allows the action. These actions are asked:

- reading or changing worldbooks, presets and character cards (changing includes creating, renaming and deleting, and allowing a change also allows reading);
- running slash commands, with the command shown;
- changing or deleting chat messages;
- playing a character card in a tab of its own, which runs its scripts, sends requests and saves its chats;
- running commands on this computer, with the command shown (only when allowShell is on, Usage/Agent/Commands on this computer.md);
- calling a server plugin's routes, asked per plugin;
- searching the web, asked once for all searches, and reading pages, asked per site.

## Answering

The choices are Allow (for this reply), Always allow in this chat, and Deny, also available as the keys 1, 2 and 3; Esc denies. Text typed in the input box before denying is sent to the AI as the reason, together with the error. Stopping the generation counts as denying. When several read-only calls run together, one prompt lists them all.

## The change list

When a tool writes a worldbook, preset or character card, the prompt lists what the write changes, part by part: a worldbook's entries and settings; a preset's prompts, order, extension data and parameters; a character card's fields, embedded entries, extension data (such as scripts and regexes) and other information. Each part is marked as added, changed or deleted, can be expanded into a line-by-line comparison, and has a checkbox. Every write is listed separately, not once per reply.

Apply writes only the checked parts, and the tool's result tells the AI which parts were not applied, with the reason if one was typed. Always allow in this chat applies the checked parts and stops listing changes to that file for the rest of the chat. Deny writes nothing. Deleting or renaming a file, a new character card picture and a new character card are single changes, applied or denied as a whole.

Reads are still asked only once per reply, and a write that was applied lets the rest of the reply read that file.

## Always allow

What a chat always allows is saved in the chat file and carries over to its branches. The Agent panel lists this chat's grants, and each can be withdrawn there.

## Permission modes

The permission mode is chosen in the Agent panel.

| Mode | Behavior |
|---|---|
| Ask (default) | asks for everything this chat has not allowed |
| Accept automatically | asks nothing, except running commands on this computer and calling server plugins |
| Bypass permissions | asks nothing at all |

In the last two modes, no change lists are shown.

## Limits

Permissions cover only tool calls. The user's own actions are not asked, and neither are scripts running outside tool calls; such scripts cannot run commands on this computer at all, though. Scripts have the same rights as the page, so permissions keep the AI from going too far through its tools but do not protect against a malicious script. Whether a character's scripts may run at all is decided by Tavern Helper when the character is opened (Extensions/Tavern Helper/Scripts.md).
