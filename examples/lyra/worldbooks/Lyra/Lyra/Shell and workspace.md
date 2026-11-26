---
strategy:
  type: selective
---
Purpose: the workspace and file history, working copies, raw data through the server, mt-eval for screenshots, worked examples

Bash commands run on the computer myTavern runs on, starting in the workspace. This page covers what the workspace holds, how the file tree reaches commands, the server routes for raw data, and mt-eval, which opens a page like Eval's tab in a headless browser. Playing a character card needs no command: Eval does it (Lyra/Checking and playtesting.md).

## The workspace

workspace/ in the file tree is data/workspace/ on the user's computer, where Bash commands start, so a path in a command is relative to it. Besides your own files it holds:

| Path | What |
|---|---|
| memory/ | your memory across chats; MEMORY.md is its index |
| tree/ | working copies made by Export |
| tool-results/ | tool results too long for the context, saved whole |
| agents/ | subagents' transcripts |
| .lyra/history/ | the file history |
| .lyra/tree.json | the name map of working copies |
| .lyra/mt-eval/ | the open mt-eval sessions |

The environment has MYTAVERN_URL, MYTAVERN_AUTH (user:password, empty when myTavern has no login), MYTAVERN_ROOT, MYTAVERN_DATA, MYTAVERN_LIBRARY and MYTAVERN_WORKSPACE.

## The file history

Before Write, Edit, Delete or Import changes a file, its text is kept as a version under .lyra/history/, in a folder named after the file's tree path: the versions of worldbooks/Book/Rules.md are in .lyra/history/worldbooks/Book/Rules.md/. Each version is named by its time (UTC) and the tool that changed the file after it, such as 2026-11-26T14-05-33-120 Edit.txt. A file that did not exist before the change is kept as an empty "… (absent).txt". Up to 20 versions of each file are kept, and 200 MB in all. Changes made outside the file tools, by the user or by scripts, are not kept.

Glob lists the versions (workspace/.lyra/history/worldbooks/Book/**) and Read reads one. Taking a change back is writing the version's text back with Write, or deleting the file with Delete when the version is absent.

## Working copies

Export writes a character card (with its bound worldbook), a worldbook or a preset under workspace/tree/ as real files, with the same text Read shows. Commands and scripts can then grep, count, cross-check or rewrite them, and Import brings changed and new files back through the same checks as Write; dry_run lists what would change. Files changed in myTavern since the export are conflicts and are not written, and deletions happen only with delete: true. Characters a file name cannot hold are written full-width in the copy and mapped back on import.

## Raw data through the server

MYTAVERN_LIBRARY is myTavern's own library only; SillyTavern's files are not there. The server routes return both, in SillyTavern's raw JSON:

| Route | Returns |
|---|---|
| GET /api/characters | every character card (avatar is the file name, such as 名字.png) |
| GET /api/characters/<avatar> | one character card; data.extensions holds world, regex_scripts, tavern_helper |
| GET /api/characters/<avatar>/chats | the character card's chats |
| GET /api/chats/<avatar>/<chat file> | one chat: its header and messages |
| GET /api/worlds, /api/worlds/<name> | worldbook names; one book, entries keyed by uid |
| GET /api/presets, /api/presets/<name> | presets |

Names are URL-encoded, and with curl the login is -u "$MYTAVERN_AUTH": curl -s -u "$MYTAVERN_AUTH" "$MYTAVERN_URL/api/worlds". These routes are for reading; writes go through the file tools or Import.

The raw entry fields against the file settings: comment is the title, key and keysecondary are strategy.keys and keys_secondary.keys, selectiveLogic is keys_secondary.logic (0 and_any, 1 not_all, 2 not_any, 3 and_all), constant and vectorized give strategy.type, disable is enabled: false, position is 0 before_character_definition, 1 after_character_definition, 2 before_author_note, 3 after_author_note, 4 at_depth, 5 before_example_messages, 6 after_example_messages or 7 outlet, role is 0 system, 1 user or 2 assistant, excludeRecursion is prevent_incoming and preventRecursion prevent_outgoing; depth and order keep their names.

## mt-eval

mt-eval opens a page set up like Lyra's tab (Lyra/Checking and playtesting.md) in a headless Chrome or Edge, runs JavaScript in it and prints what the code returns (objects as JSON). It plays and changes the data as Eval does; what it adds is a screenshot, and a page of another size.

```
mt-eval [--session <name> [--close]] [--character <name>] [--preset <name>] [--connection <name>] [--worldbook <name>]… [--start] [--greeting <n>] [--width <px> --height <px>] [--shot <file.png> [--selector <css>]] [--timeout <seconds>] (-e '<code>' | <file.js>)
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

The code is the body of an async function. It gets ctx (SillyTavern.getContext()), TH (the Tavern Helper functions), tab, and print(...) for lines of output, as in Eval, and the page's globals, such as EjsTemplate and document, are there too.

## Examples

A worldbook in the file settings' shapes:

```
mt-eval -e 'const wb = await TH.getWorldbook("<book>"); return wb.map(e => ({ name: e.name, strategy: e.strategy.type, keys: e.strategy.keys, position: e.position }))'
```

Selective entries that constant entries' text would activate by recursion, in a node script (plain containment; regex keys and matching options are not handled):

```js
const [u, ...p] = (process.env.MYTAVERN_AUTH || '').split(':');
const headers = u ? { Authorization: 'Basic ' + Buffer.from(u + ':' + p.join(':')).toString('base64') } : {};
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
