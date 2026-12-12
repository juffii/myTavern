# Undoing tool changes

What a tool changes during a reply, such as an entry of a worldbook or a chat variable, does not go back by itself when you regenerate that reply. myTavern keeps a record of the changes tool calls make and can put them back when you drop the messages they belong to. This page explains what is recorded, when it is undone, and what cannot be undone.

## What is recorded

While a tool call runs, changes to four kinds of things are recorded:

- worldbooks: creating, changing, renaming, deleting;
- presets: creating, changing, renaming, deleting;
- character cards: creating and changing;
- the chat variables of the current chat.

The record holds each changed value as it was before the change, down to one field of a worldbook entry, one prompt of a preset, one field of a character card, or one variable. It is attached to the tool call that made the change and saved with the chat's messages in the chat file, so the changes can still be undone after you close the page and come back days later.

Changes made by a subagent that a tool started inside its call are recorded on that call. Scripts can also register changes of their own on a message, and these are then handled together with the tools' changes.

## When changes are undone

There is no separate undo button. Changes are undone when you drop messages:

| Action | Which changes are undone |
|---|---|
| Regenerating | Those of the last reply, in all of its swipes and steps |
| Swiping right to generate a new reply | Those of the swipe currently shown |
| Deleting a message | Those of the deleted messages; with **Delete only this swipe**, those of the swipe shown |
| Deleting from one message to the end | Those of all the deleted messages |
| Creating a branch | Those of the messages after the branch point |

Creating a checkpoint, editing a message and moving between existing swipes do not undo anything. Swiping back to an earlier swipe does not make its changes again either.

When a branch is created, chat variables are put back in the new branch's own copy, and the original chat's variables stay as they are. Worldbooks, presets and character cards are shared by all chats, so undoing changes to them affects the original chat as well.

## The dialog

**Undo changes made by tools** in the **Agent** panel decides what happens at that moment:

| Option | Behavior |
|---|---|
| **Always ask** (default) | A dialog opens and you decide |
| **Always undo** | The changes are undone without asking |
| **Never undo** | Nothing is done |

The dialog is titled "Undo changes made by tools and scripts?". It lists what can be put back, object by object: how many values of a worldbook are restored, a preset that these messages created and that will therefore be deleted, a worldbook they deleted and that will be restored. Below are three buttons, here for regenerating:

- **Undo and regenerate**: undoes the changes, then regenerates;
- **Keep changes and regenerate**: regenerates without undoing anything;
- **Cancel**: does neither.

If the messages to be dropped hold no changes, or all of them have been undone already, no dialog appears and the action goes ahead. If undoing fails, an error is shown and the action does not go ahead.

Afterwards a notice reading "Undid N changes. Click to revert" stays on screen for about 15 seconds. Click it before it goes and the undo itself is reverted: everything is as it was before the undo.

## Values changed again since

Undoing works value by value, from the newest change backwards. myTavern remembers what each value became when the tool changed it. A value that is no longer that has been changed again since, by you or by a tool in another chat. Such values are left as they are by default; the dialog lists them separately and offers a checkbox, "Also restore these N (overwriting the later changes)". With it checked, these values also go back to what they were before the tool changed them, and the later changes are overwritten.

Values that already are what they were before the change are skipped. A worldbook or preset that a tool created and that was changed afterwards follows the same rule: by default it is not deleted. With **Always undo**, everything changed again since is left as it is.

## What cannot be undone

The dialog lists those of the following that concern character cards under "Cannot be undone automatically". What cannot be undone:

- replacing a character card's avatar image;
- deleting a character card, and renaming one;
- anything that came of writing or deleting files on this computer, or of running commands;
- what slash commands did;
- changes a script made without registering them on a message;
- the deleted messages themselves.

Files on this computer are outside this record. Lyra's file tools keep earlier versions of the files they change on their own, see [Lyra](/en/lyra/overview). For folders that matter, protect them yourself with version control such as Git, see [Files and commands on this computer](/en/agent/files-and-commands).
