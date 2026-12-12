---
strategy:
  type: selective
---
Purpose: the workbench around a chat with a working directory (explorer on the left, editor on the right): the explorer, the editor, diffs of an AI's changes to accept or reject, the preview tab, background commands and the console, on a phone

The workbench sits on both sides of the chat, like Claude Code in VS Code, for the chat's folders (Usage/Agent/Files and commands on this computer.md): the explorer at the left edge of the page, the chat in the middle, and on the right the editor area's tabs (files, diffs of an AI's changes, the preview) with a panel below them (background commands, the preview's console).

## Opening and closing

A chat with a working directory opens the workbench, and the chat moves between the explorer and the editor. Closing it in such a chat keeps it closed in later ones, in this browser. The </> button in the top bar opens and closes it at any time. A status bar under the editor shows the preview's problems on the left (click for the console) and, on the right, switches for the explorer and the panel. Long lines wrap; nothing scrolls sideways. The explorer's right edge, the editor's left edge and the panel's top edge can be dragged to resize them; the sizes are remembered.

On a phone the workbench fills the screen, with a bar at the top to switch between the chat, the files, the editor and the commands. The </> button opens the files.

## The explorer

The working directory and each added folder are roots. In a git repository, files are marked M (modified), A (added), D (deleted), R (renamed), U (untracked) or C (conflict); a folder with changes inside gets a dot, and what .gitignore leaves out is faint. The tree follows changes on disk as they happen, made by an AI, a command or any other program.

Right click for New file, New folder, Open in the preview (folders and HTML files), Rename, Delete (a folder with everything in it) and Copy path. These are the user's own actions: nothing is asked, and they are not tool changes, so Lyra's /rewind does not take them back.

## The editor

Clicking a file opens it in a tab, with colors for JavaScript, TypeScript (with JSX), HTML, CSS, JSON and Markdown; pictures are shown. Ctrl+S saves it, keeping its line ends. A tab with unsaved changes shows a dot and asks before it closes.

When a file changes on disk, a tab without unsaved changes loads it again; a tab with some says so, and the user chooses Load it from disk or Keep mine. Saving a file that changed on disk after it was opened asks before overwriting. An AI must read a file again after it changed, the user's edits included, before it may write it.

## An AI's changes

When a tool call's change to a file on disk is asked about (its app is not allowed it yet, or the app asks on its own, as Lyra does before edits), each file's change also opens as a diff tab: the new text, with the removed lines marked. Accept or Reject it there, with a reason for the AI if wanted; a change of several files at once (an export) has Apply this change on each tab, then Apply the checked or Reject. Answering there or in the panel above the message box is the same, and the diff tabs close once answered.

## The panel

- Background commands: the chat's commands left running (as with Claude Code's run_in_background), newest first, with their status and exit code; the selected one's output as it grows; a running one can be stopped.
- Console: what the preview's pages logged, threw and failed to load (Usage/Agent/Previews.md).
