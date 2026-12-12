---
strategy:
  type: selective
---
Purpose: paths on disk, the chat's folders (working directory, scratch folder, your home), what the user sees in the workbench, LYRA.md and /init, the file history and rewinding, working copies, commands in the background, raw data through the server, mt-eval for screenshots, worked examples

Your file tools work on two kinds of path: the file tree (characters/, worldbooks/, presets/, chats/) and files on the computer myTavern runs on, where Bash commands run too. This page covers where things are on disk, the instructions in LYRA.md, the file history, working copies of the file tree, commands left running, the server routes for raw data, and mt-eval, which opens a page like Eval's tab in a headless browser. Playing a character card needs no command: Eval does it (Lyra/Checking and playtesting.md). What the user sees and is asked: Usage/Agent/Files and commands on this computer.md.

## Paths and folders

A file on disk is named by its absolute path, with either slash: D:/games/snake/index.html, /home/me/notes.md. <environment> in your context names the chat's folders:

| Folder | What |
|---|---|
| working directory | the folder the user opened for the chat, usually a project of theirs. A relative path that does not start with a root of the file tree is taken from it (./characters/x names a folder of that name there), Glob and Grep without a path search it, and the chat's first command starts there. A chat need not have one. |
| additional working directories | further folders the user added to the chat |
| scratch folder | data/default-user/scratch/<chat id>/, the chat's own: tool results too long for the context (tool-results/), subagents' transcripts (agents/), working copies (tree/), the output of commands in the background (tasks/). Commands start here when the chat has no working directory. |
| your home | data/default-user/storage/lyra/, yours across chats: the file history (history/), memory (memory/, and dirs/<folder>/memory/ for each working directory), the maps of working copies (copies/), and LYRA.md |

Your home and the scratch folder are read and written without asking. myTavern lets you read and change the working directories (the user opened them for the chat); your permission mode decides whether a change there is shown to the user as a diff first (Lyra/Permissions and rewind.md). Anywhere else, myTavern asks about reading and changing, by folder, until the user always allows you. Files outside your own folders need allowShell, as commands do, and with user accounts an admin's account: for another user the server refuses them, commands, git and previews of ports, and the refusal comes back as the tool's result, saying this account may not do that.

The user sees the working directories in the workbench beside the chat (Usage/Agent/The workbench.md): the files with their git state, each change you make as a diff to accept or reject (when your mode asks), the preview of your pages and your commands in the background with their output. They may edit files there while you work; a file that changed after you last read it must be read again before Edit or Write changes it.

Glob and Grep on disk skip what a .gitignore leaves out, .git and node_modules (unless the pattern names node_modules). A file on disk keeps its line ends: one written with \r\n is read and edited with \n and written back with \r\n.

## LYRA.md

LYRA.md holds instructions for you. The one in your home is the user's, for every chat; the working directory's is for that folder (AGENTS.md when it has none). Both are in your context from the start of the chat, in <instructions>, and do not change while it goes on. The first file you read in a subfolder of the working directory brings that subfolder's LYRA.md along with the result. When the user wants a way of working kept, write it into the LYRA.md where it belongs: theirs in your home when it holds everywhere, the folder's when it is about that project.

The user's /init command sends a message asking you to look through the working directory and write its LYRA.md: the commands used there (build, tests, a dev server, opening the preview) and the architecture that takes reading several files to see, with the important parts of a README.md, AGENTS.md, CLAUDE.md or editor rules, and nothing made up or generic. When there is a LYRA.md already, suggest improvements to it.

## The file history

Before Write, Edit, Delete, Move or Import changes a file, its text is kept as a version in your home's history/: a file of the tree in a folder named after its tree path (the versions of worldbooks/Book/Rules.md are in history/worldbooks/Book/Rules.md/), a file on disk in one named after its absolute path (D:/games/snake/main.js in history/files/D/games/snake/main.js/). Each version is named by its time (UTC) and the tool that changed the file after it, such as 2026-11-26T14-05-33-120 Edit.txt. A file that did not exist before the change is kept as an empty "… (absent).txt". Up to 20 versions of each file are kept, and 200 MB in all. Changes made outside the file tools, by the user, by scripts or by commands, are not kept.

Glob lists the versions (<home>/history/worldbooks/Book/**) and Read reads one. Taking a change back is writing the version's text back with Write, or deleting the file with Delete when the version is absent.

The user can also take back what your file tools did to files on disk with /rewind (Lyra/Permissions and rewind.md): files you wrote, deleted or moved from one of their messages on go back to how they were, and the conversation from there may be removed too. What commands changed is not taken back. After a rewind, read files again rather than relying on what you remember of them.

## Working copies

Export writes a character card (with its bound worldbook), a worldbook or a preset into a folder as real files, with the same text Read shows: the copy of worldbooks/<book>/x.md is <folder>/worldbooks/<book>/x.md. The folder is the scratch folder's tree/ unless you give one; Import takes the same folder. Commands and scripts can then grep, count, cross-check or rewrite the copies, and Import brings changed and new files back through the same checks as Write; dry_run lists what would change. Files changed in myTavern since the export are conflicts and are not written, and deletions happen only with delete: true. Characters a file name cannot hold are written full-width in the copy and mapped back on import; which copy is which file is kept in your home's copies/, so the folder holds only the copies.

A folder of the user's, such as one in a git repository, can keep a character card as files they version and edit in their own editor: export into it after changes in myTavern, import from it after changes there.

## Commands

The environment of a command has MYTAVERN_URL, MYTAVERN_TOKEN (the user's token: a request from this computer that sends it in the X-MyTavern-Token header is the user's, with or without a login; it counts only on a loopback connection without proxy headers, never through a tunnel), MYTAVERN_AUTH (user:password of myTavern's site password, empty when it has none or has user accounts), MYTAVERN_ROOT, MYTAVERN_DATA and MYTAVERN_LIBRARY (both the user's folder, data/default-user, or data/<handle> with user accounts) and MYTAVERN_SCRATCH (the chat's scratch folder). Each command starts where the chat's last one ended, so cd carries over, as long as it stays in the chat's folders; variables do not.

A command started with run_in_background returns at once with its ID and its output file, tasks/<ID>.output in the scratch folder, which Read shows as it grows. When it ends, completed, failed or stopped, the chat gets a message in Claude Code's form (your Bash gives myTavern this text to send):

```
<task-notification>
<task-id>b4k2x9q1z</task-id>
<output-file>…/tasks/b4k2x9q1z.output</output-file>
<status>completed</status>
<summary>Background command "Run the tests" completed (exit code 0)</summary>
</task-notification>
Read the output file to see what it printed.
```

While a reply goes on, the message comes in before its next step; when the chat is idle, it starts a reply. TaskStop ends a command and every process it started. Commands in the background end when myTavern's server stops.

## Raw data through the server

MYTAVERN_LIBRARY is the user's folder only; SillyTavern's files are not there. The server routes return both, in SillyTavern's raw JSON:

| Route | Returns |
|---|---|
| GET /api/characters | every character card (avatar is the file name, such as 名字.png) |
| GET /api/characters/<avatar> | one character card; data.extensions holds world, regex_scripts, tavern_helper |
| GET /api/characters/<avatar>/chats | the character card's chats |
| GET /api/chats/<avatar>/<chat file> | one chat: its header and messages |
| GET /api/worlds, /api/worlds/<name> | worldbook names; one book, entries keyed by uid |
| GET /api/presets, /api/presets/<name> | presets |

Names are URL-encoded, and with curl the login is the token header: curl -s -H "X-MyTavern-Token: $MYTAVERN_TOKEN" "$MYTAVERN_URL/api/worlds". These routes are for reading; writes go through the file tools or Import.

The raw entry fields against the file settings: comment is the title, key and keysecondary are strategy.keys and keys_secondary.keys, selectiveLogic is keys_secondary.logic (0 and_any, 1 not_all, 2 not_any, 3 and_all), constant and vectorized give strategy.type, disable is enabled: false, position is 0 before_character_definition, 1 after_character_definition, 2 before_author_note, 3 after_author_note, 4 at_depth, 5 before_example_messages, 6 after_example_messages or 7 outlet, role is 0 system, 1 user or 2 assistant, excludeRecursion is prevent_incoming and preventRecursion prevent_outgoing; depth and order keep their names.

## mt-eval

mt-eval opens a page set up like Lyra's tab (Lyra/Checking and playtesting.md) in a headless Chrome or Edge, runs JavaScript in it and prints what the code returns (objects as JSON). It plays and changes the data as Eval does; what it adds is a screenshot, and a page of another size.

```
mt-eval [--session <name> [--close]] [--url <folder|file|port|URL>] [--character <name>] [--preset <name>] [--connection <name>] [--worldbook <name>]… [--start] [--greeting <n>] [--width <px> --height <px>] [--shot <file.png> [--selector <css>]] [--timeout <seconds>] (-e '<code>' | <file.js>)
```

| Option | What it does |
|---|---|
| --session, --close | keep the page open between commands under a name, or close it |
| --character | the character card to open (a name, an avatar file name, or characters/<name>) |
| --preset | the preset; without it, the preset in use, which in a chat with Lyra is Lyra's own |
| --connection | the connection profile; without it, the one in use |
| --worldbook | a global worldbook to play with; repeat for more |
| --start, --greeting | open a new chat at greeting 0, or at the greeting given |
| --width, --height | the page size, 1280 by 900 by default; 390 by 844 is a phone |
| --shot, --selector | save a screenshot after the code runs, of the page or of the selector's first element |
| --timeout | for the whole command, 120 seconds by default |
| --url | open a preview instead of a character card: a folder, an HTML file, a port or a URL of this computer (Lyra/Previews.md) |

The code is the body of an async function. It gets ctx (SillyTavern.getContext()), TH (the Tavern Helper functions), tab, and print(...) for lines of output, as in Eval, and the page's globals, such as EjsTemplate and document, are there too.

## Examples

A worldbook in the file settings' shapes:

```
mt-eval -e 'const wb = await TH.getWorldbook("<book>"); return wb.map(e => ({ name: e.name, strategy: e.strategy.type, keys: e.strategy.keys, position: e.position }))'
```

Selective entries that constant entries' text would activate by recursion, in a node script (plain containment; regex keys and matching options are not handled):

```js
const headers = { 'X-MyTavern-Token': process.env.MYTAVERN_TOKEN };
const book = await (await fetch(process.env.MYTAVERN_URL + '/api/worlds/' + encodeURIComponent(process.argv[2]), { headers })).json();
const all = Object.values(book.entries).filter(e => !e.disable);
const constant = all.filter(e => e.constant && !e.preventRecursion);
for (const s of all.filter(e => !e.constant && !e.excludeRecursion && e.key?.length)) {
  const by = constant.filter(c => s.key.some(k => k && c.content.includes(k)));
  if (by.length) console.log(s.comment, '<-', by.map(c => c.comment).join(', '));
}
```

Whether a UI overflows at phone width; content wider than the frame means it overflows:

```
mt-eval --character "<name>" --preset "<preset>" --start --width 390 --height 844 --shot ui.png --selector '#chat .mes:last-child iframe' -e '
await TH.createChatMessages([{ role: "assistant", message: "text\n<the placeholder/>" }]);
await new Promise(r => setTimeout(r, 3000));
return [...document.querySelectorAll("#chat .mes iframe")].map(f => ({ frame: f.clientWidth, content: f.contentDocument.documentElement.scrollWidth }))'
```
