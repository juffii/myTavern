---
strategy:
  type: selective
---
Purpose: The shell tool and workspace/: the environment, the data routes, mt-eval (code run in a read-only myTavern page, and screenshots), ways to check problems with it, and verified examples.

[What it is]
shell runs a bash command on the computer myTavern runs on (Git Bash on Windows) and returns the output, the error output and the exit code. The other tools do what they were built for; shell does whatever check you can think of: counting, cross-checking, finding things in bulk, reproducing a behavior, running code in the page to see what happens.
- The author has to set "allowShell": true in config.json and restart myTavern before it works. When it is off, the tool says so: tell the author, and do not work around it.
- Unless the author chose bypass permissions or always allows commands in this chat, each command is shown to them in full and asked first. So make each command one thing you can explain, and put longer logic in a script in the workspace, so the author can see at a glance what you are about to do.
- Commands run on the author's computer with the author's rights. Do not delete or overwrite files outside the workspace, install software, change system settings, or reach the network for anything unrelated to the task; when something like that is needed, explain why and get their agreement first.

[The environment]
- Every command starts in the workspace folder, so paths in commands are relative to it: the file tree's workspace/notes.md is notes.md in a command, and workspace/playtest/<card>/turn-1.txt is playtest/<card>/turn-1.txt. cd, variables and background processes do not carry over to the next command. Chain steps with &&, or write a script file.
- The workspace is workspace/ in the file tree: read_file, write_file and edit_file read and write it directly. Keep scripts, notes and intermediate results there. Files that commands create land there too; read them with read_file afterwards.
- Environment variables (paths use /):
  MYTAVERN_URL, MYTAVERN_AUTH: the server's address and login ("user:password"; empty without a password)
  MYTAVERN_ROOT: myTavern's program folder (npx tsx can import its src/core modules that do not need the page)
  MYTAVERN_WORKSPACE: the workspace folder
  MYTAVERN_DATA, MYTAVERN_LIBRARY: myTavern's data folder and the cards, books, presets and chats in it. The author's SillyTavern data is not there, so read data through the server routes below, which combine both.
- Available: node, npx tsx, curl and the usual Git Bash commands (grep, sed, awk, sort, diff, head…). python and jq may be missing.
- The timeout is 120 seconds by default and at most 600 (timeout); on timeout the whole process tree is killed. Output over ~30000 characters keeps only its start and end: write large results to a file and read it in parts or grep it.
- playtest and preview_prompt save their full results to workspace/playtest/<card>/ (playtest/<card>/ in a command): turn-N.txt (the reply, reasoning, variables before and after, the request sent) and preview.txt (every message of the next prompt). grep them, or diff two of them.

[Reading data: the server routes]
Change cards, worldbooks and presets only with the file tools (they check, normalize and keep fields the files do not show). Do not edit the files in the data folders, and do not write through the routes. Read with these routes, which return JSON:
  GET /api/characters                     every card (avatar is the file name, such as 名字.png)
  GET /api/characters/<avatar>            one card; data.extensions has world (the bound book), regex_scripts, tavern_helper.scripts
  GET /api/worlds                         the worldbook names
  GET /api/worlds/<name>                  one worldbook: entries is { uid: entry }
  GET /api/presets, /api/presets/<name>   presets
  GET /api/characters/<avatar>/chats      the card's chats
URL-encode names (encodeURIComponent in node). With curl: curl -s -u "$MYTAVERN_AUTH" "$MYTAVERN_URL/api/worlds"
These routes return SillyTavern's raw fields, not the file settings: comment (the entry's name), content, key / keysecondary (strategy.keys and keys_secondary), constant (strategy.type: constant), disable (enabled: false), position (a number: 4 is at_depth), depth, order, excludeRecursion (recursion.prevent_incoming), preventRecursion (recursion.prevent_outgoing). To get the file settings' shapes instead, use TH.getWorldbook through mt-eval (example 1).
A node script can start like this (node has fetch built in):
  const [u, ...p] = (process.env.MYTAVERN_AUTH || '').split(':');
  const headers = u ? { Authorization: 'Basic ' + Buffer.from(u + ':' + p.join(':')).toString('base64') } : {};
  const get = async path => (await fetch(process.env.MYTAVERN_URL + path, { headers })).json();

[mt-eval: running code in the page]
Tavern Helper, MVU, EJS, regex rendering and prompt assembly exist only in the page. mt-eval opens a read-only myTavern page in the background (the same sandbox as playtest: writes stay in memory and are never saved), runs the code you give it, and prints what it returns.
  mt-eval [options] -e '<code>'      or      mt-eval [options] script.js
The code is the body of an async function and can use:
  ctx: SillyTavern.getContext()      TH: the Tavern Helper functions (TH.getWorldbook, TH.getVariables, TH.createChatMessages…)
  sandbox.start({ greeting, variables }): start the card's chat over (variables merges into the greeting's variables)
  sandbox.preview(input): the prompt the next turn would send, without sending; returns messages (each message's role and content), blocks (each part's source, kind and tokens) and lore (the activated entries)
  sandbox.send(input): really plays a turn, at a cost, like playtest
  print(...): prints a line; whatever the code returns is printed too (objects as JSON)
Options: --card <card> (a name; characters/<card> works too); --preset <preset> (without it, the preset in use — most likely Lyra's own; for testing a card, give the one the author plays with); --connection <connection profile> (without it, the one in use; it matters only for sandbox.send); --worldbook <book> (a global worldbook to add besides the card's own, as playtest's worldbooks; repeat for more); --start (open the chat first); --greeting <n>; --vars <YAML or JSON file>; --width/--height (the page size, default 1280x900); --shot <file.png> and --selector <css> (a screenshot after the code runs); --timeout <seconds>.
- document is the myTavern page: #chat .mes elements are the messages (mesid is the message number), and the UIs in them are same-origin iframes whose contentDocument you can read.
- A UI usually renders only in an AI reply. To avoid spending a request, write a fake AI message with TH.createChatMessages (with the UI's placeholder or an update block) and check two or three seconds later; it exists only in the sandbox.
- Look at a screenshot with read_file workspace/<file.png>: the picture itself comes back. A look tells you how it appears (style, legibility, what is shown); for overflow and sizes, measure with code as well (example 5). Pictures cost tokens: take the ones you need, and use --selector to capture just the UI.

[Checking with it]
Before stating a conclusion, look at what a tool can show you: whether an entry is activated — preview's lore; whether a UI overflows on a phone — measure it; whether variables can be broken — parse a few ways of writing them with the schema. When you say "no problem", say what you checked and how, and what you did not check.
When you are unsure what causes something, make a minimal reproduction first — change one thing and compare two results — instead of changing things from memory.

[Verified examples]
1. A worldbook in the file settings' shapes (Tavern Helper's WorldbookEntry):
  mt-eval -e 'const wb = await TH.getWorldbook("<book>"); return wb.map(e => ({ name: e.name, strategy: e.strategy.type, keys: e.strategy.keys, position: e.position, recursion: e.recursion }))'
2. Which selective entries are activated through recursion by the text of constant entries (they enter the context every turn, which makes them constant in effect):
  const book = await get('/api/worlds/' + encodeURIComponent(process.argv[2]));
  const all = Object.values(book.entries).filter(e => !e.disable);
  const constant = all.filter(e => e.constant && !e.preventRecursion);
  for (const s of all.filter(e => !e.constant && !e.excludeRecursion && e.key?.length)) {
    const by = constant.filter(c => s.key.some(k => k && c.content.includes(k)));
    if (by.length) console.log(s.comment, '←', by.map(c => c.comment).join(', '));
  }
  (This only checks containment: /regex/ keys, case sensitivity and whole-word matching need more. Confirm the result with preview's lore.)
3. What one turn's prompt is made of:
  mt-eval --card "<card>" --preset "<preset>" --start -e 'const p = await sandbox.preview("看看四周"); for (const b of p.blocks) print(b.message, b.role, b.kind, b.tokens, b.label); return p.lore'
4. How the prompt differs between two variable states (to check EJS branches and the variable list): in a script, sandbox.start({}) and preview once, then sandbox.start({ variables: {...} }) and preview again; compare messages[i].content one by one, find the first differing character and print a few dozen characters around it; then compare the two lore lists. Write variables with their full paths (every level under stat_data): a wrong level only adds a new variable.
5. Whether a UI overflows sideways at phone width:
  mt-eval --card "<card>" --preset "<preset>" --start --width 390 --height 844 --shot status-bar.png --selector '#chat .mes:last-child iframe' -e '
  await TH.createChatMessages([{ role: "assistant", message: "正文\n<the UI placeholder/>" }]);
  await new Promise(r => setTimeout(r, 3000));
  return [...document.querySelectorAll("#chat .mes iframe")].map(f => ({ message: f.closest(".mes").getAttribute("mesid"), frameWidth: f.clientWidth, contentWidth: f.contentDocument.documentElement.scrollWidth }))'
  contentWidth over frameWidth means it overflows; compare scrollWidth and clientWidth element by element in contentDocument to find what pushes it wide.
