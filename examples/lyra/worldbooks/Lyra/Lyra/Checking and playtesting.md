---
strategy:
  type: selective
---
Purpose: the checks on saved files; Lyra's tab and Eval: what it plays and changes, tab.start, preview and send and what each returns, worked examples; trying regexes and templates; UIs

A character card can be verified at two levels. Every file the file tools save is checked statically, for free. Everything else — what a turn sends, what the AI replies, what scripts and UIs do — is tried in Lyra's tab with Eval.

## Checks on saved files

Write, Edit, Move and Import check what they saved and return the errors and warnings with their result. The checks cover whether regexes compile, whether a regex that outputs HTML will render as a UI, the syntax of scripts and of the <script> in HTML, whether EJS templates compile (when Prompt Template is installed), whether an entry can be activated at all, and whether .json and .yaml entries parse. They know no framework's conventions, and they say nothing about what the AI is sent or does, how a UI looks, or what a script does when it runs.

## The tab

Lyra's tab is a myTavern page in a browser tab of its own, open on one character card with the preset, connection and global worldbooks Eval opened it with. The user can switch to it, watch and act in it. A browser lets a page open a tab only on a click: unless the user allows pop-ups for myTavern's site, a notice in their page asks them to click the first time, and Eval waits up to two minutes. Without a connection the one in use is used; without worldbooks only the character card's own books are active. Among third-party extensions only Tavern Helper and Prompt Template are loaded, and Context Manager, Vector Storage and Character Expressions are off. When Lyra's chat runs on the server (Usage/Agent/Running chats on the server.md), the tab opens in the server's headless browser instead, with no click needed, and the user looks at it with "Watch the run page".

The tab works on the real data. tab.start opens a new chat of the character card, saved like any other: the user can open it, and it can be read under chats/. What the card's scripts change while it plays — its worldbooks, the card, presets — is changed, as when the user plays, and is not in Lyra's file history. Only the tab's own state stays in it: its settings (the preset, connection and global worldbooks it plays with, global and character variables) and its local storage, so the user's own setup does not change.

The tab stays open between Eval calls, as the last call left it. A call that gives another character card, preset, connection or worldbooks, or restart: true, loads it anew; when the user has closed it, the next call opens it again. Worldbook entries saved in the meantime reach it at once. Scripts, regexes, the card's own fields and the preset are loaded when the tab loads, so after changing them, restart: true; the greeting and starting variables are made by tab.start. Playing several turns and looking at each before choosing the next input is a series of Eval calls.

While the tab is in the background, the browser slows its timers, after five minutes to once a minute. tab.start, preview and send wait on the timers of the user's page instead; code's own setTimeout and the card's scripts are slowed down.

## Eval's code

The code is the body of an async function run inside the tab. What it returns comes back as JSON, and print(...) adds lines of output. In scope are tab, ctx (the tab's SillyTavern.getContext()), TH (the Tavern Helper functions, null when it is not installed), EjsTemplate (Prompt Template, likewise) and the tab's own window and document. tab has three functions:

```js
await tab.start({ greeting: 0, variables: { chat: { day: 3 } } })
// → { chat, greeting, greetings, variables, problems }
await tab.preview('look around')
// → { messages, blocks, lore, loreTrace, problems }; nothing is sent
await tab.send('look around')
// → { reply, reasoning, error, variablesBefore, variablesAfter, lore, loreTrace, frames, promptTokens, request, cache, problems }
```

start opens a new chat of the character card at a greeting (0 is the first message, 1 and on the alternates). variables is merged into the starting variables by scope: global, chat (the variables /setvar sets) and message (the greeting's message variables). A value at the wrong level adds a new variable instead of changing the intended one. It returns the chat's name, the greeting's text, how many greetings there are, the variables by scope, and what scripts logged.

preview returns the prompt the next turn would send with that input, and puts the chat back as it was: messages (role and content of each message), blocks (each part of the prompt: the message it is in, role, kind, tokens and a label), lore (the activated entries), and loreTrace (for each entry of the scanned books, whether it activated and why: via says how, reason why not, detail the particulars, matches the keys that matched and where).

send plays a real turn, which is a paid request: it sends the input as the player, waits for the reply and for the scripts to finish, and returns:

| Field | What it is |
|---|---|
| reply, reasoning | the AI's reply and its reasoning |
| error | why the request failed, or null |
| variablesBefore, variablesAfter | the variables by scope before and after the turn |
| lore, loreTrace | the activated entries, and why each entry did or did not activate |
| frames | how many UIs the reply rendered |
| promptTokens | the prompt's size, when the API reports it |
| request | the messages sent |
| cache | the prompt cache against the previous turn: matchedTokens of totalTokens are the same; complete tells whether the shared start reaches the previous turn's player input; at is the first difference (message, role, the text before it, the previous and current text, and the entry or prompt each comes from) |
| problems | what scripts logged as warnings and errors |

When the requests are the same up to the previous turn's player input, the character card and preset add no cache misses (Usage/Prompts/How the prompt is assembled.md, on the prompt cache). A single turn is partly chance: it shows what can happen, not what always happens. A large character card's turn can be tens of thousands of tokens, and a result is cut at 20000 characters, so return the fields you need rather than whole objects.

## Worked examples

The prompt of the first turn, part by part, with character and preset given to open the page:

```js
// Eval { character: "characters/<name>", preset: "presets/<preset>", code: … }
await tab.start();
const p = await tab.preview('look around');
for (const b of p.blocks) print(b.message, b.role, b.kind, b.tokens, b.label);
return p.lore;
```

Why an entry did not activate:

```js
const p = await tab.preview('the old mill');
return p.loreTrace.filter(e => e.entry.includes('Mill'));
```

A play-test turn by turn, each call after the first giving code only:

```js
const t = await tab.send('hello');
return { reply: t.reply, error: t.error, before: t.variablesBefore.message, after: t.variablesAfter.message, problems: t.problems };
```

After the second turn, t.cache says whether the prompt cache held: when complete is false, at.currentSource names the entry or prompt that broke it.

## Trying one file

A regex or a template can be tried on its own in the tab, without playing a turn. TH.formatAsTavernRegexedString(text, source, destination, { depth }) applies the active regexes to a text as myTavern would, source being user_input, ai_output, slash_command, world_info or reasoning, and destination display or prompt (Extensions/Tavern Helper/Regexes.md). EjsTemplate.evalTemplate(content, data) renders a template with Prompt Template, data holding the values the template reads (Extensions/Prompt Template/Functions and variables.md). A regex can also be run in node with Bash, but macros, Trim Out and the placement options only behave as in myTavern inside a page.

## UIs

A UI usually renders only in an AI reply. TH.createChatMessages([{ role: 'assistant', message: '…' }]) adds a reply to the play chat without a request. Messages are #chat .mes elements of the tab's document (mesid is the message number), and UIs are same-origin iframes in them whose contentDocument can be read: what elements are there, their text, and whether one overflows (scrollWidth against clientWidth). Eval cannot take a picture; the user can look at the tab, and a screenshot needs Bash with mt-eval (Lyra/Files and commands.md).
