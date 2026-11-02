---
strategy:
  type: selective
---
Purpose: What check, try_run, preview_prompt, playtest and shell can each verify, how to combine them, their costs and limits.

[What each one does]
| Tool | What it verifies | Cost |
|---|---|---|
| check | Static problems: do regexes compile, will UI regexes render, the syntax of scripts and of UIs' <script>, do EJS templates compile, do selective entries have keys, can the MVU schema parse the initial variables | Free, fast |
| try_run | One file's effect: a regex's replacement, an entry's EJS rendered with given variables, the schema's result on some data | Free |
| preview_prompt | The whole prompt the next turn sends, for the card in a given state: which entries are activated, their order, what EJS and macros produce, each part's tokens | Free; nothing is sent |
| playtest | A real turn of play: how the AI replies, how variables change, whether events fire, whether UIs render, script errors | One real request per turn |
| shell | Anything the others do not cover: counting and cross-checking, running code in the page with mt-eval, measuring a UI's layout, reading the saved playtest files | Free (unless the code sends requests) |

[When to use which]
- After writing a file: saving ran quick checks; after a group of changes, check the whole card once.
- After writing an entry with EJS: try_run with several sets of variables (at least one per branch) and confirm each branch.
- After writing a regex: try_run on a sample message in its real format (including one cut off mid-stream, with no closing tag).
- After writing a schema: try_run with the initial variables and a few values an AI may get wrong (numbers as strings, missing fields, out of range).
- When a system is done, or entries' positions or activation changed: preview_prompt, with match on the text you care about, to confirm it appears where you expect.
- When a card is mostly done, or its rules or output format changed: playtest 2–3 turns.
- When a UI is done: render it at phone width with mt-eval and measure it (see Tools/Shell and workspace.md).

[Using preview_prompt and playtest]
- They share one sandbox: myTavern opens a new, unsaved chat with this card in the background, with the given preset, connection and global worldbooks; the card's scripts, regexes, MVU and prompt templates run as in play. The card's own worldbook is always used; global worldbooks only those given in worldbooks.
- preset is the preset the author plays this card with — never Lyra's own. Ask the author if you do not know. The AI behaves very differently under different presets.
- connection is the API connection profile to play with, by name; without it, the one in use (this chat's). When the author plays the card with another model than they talk to you with, give that connection: the model changes the replies as much as the preset does.
- worldbooks are the global worldbooks the author plays this card with, if any (a book they turn on globally rather than binding it to the card); never your knowledge base.
- The preset, connection and worldbooks apply only inside the sandbox: the author's own setup and this chat are not changed. Do not switch the author's preset, connection or global worldbooks for a playtest.
- UIs that need clicks, such as an opening page or a character form, cannot be clicked in the sandbox: put the initial variables the UI would set in variables, and send the message it would send as input — the same as a player finishing the opening page.
- Players' presets often have output requirements of their own (choices, a status bar, chain of thought) that may duplicate or clash with the card's format: watch for two formats in a reply, and handle it as in Prompts/Output format protocols.md, on clashes with the player's preset.
- greeting picks the greeting; variables merges YAML into the greeting's variables, to test a state directly (a fight, affection 80) without playing up to it. variables or restart starts over.
- The same card, preset, connection, worldbooks and greeting called again continue where they were: playtest plays on turn by turn, and preview_prompt shows what the next turn would send (without moving on).
- preview_prompt returns an outline by default (each message's parts and tokens, the activated entries); match finds where a text appears, messages shows chosen messages in full. Every message in full is also saved to workspace/playtest/<card>/preview.txt.
- playtest returns the AI's reply (with its update block), the variable changes, the activated entries, how many UIs rendered, script errors and warnings, and blocked writes. From the second turn on there is also [Cache]: how much of this turn's request is the same as the start of the previous one, and which entry the first difference comes from. Ideally the requests are the same up to the previous turn's player input; a difference earlier means the card (or the preset) puts something that changes every turn early in the prompt — see Basics/Prompt order and insertion positions.md, on the cache.
- The result shows at most 12000 characters of the reply. The whole turn — the full reply, reasoning, variables before and after, and the request sent — is in workspace/playtest/<card>/turn-N.txt. Before concluding anything about what the result does not show (whether an update block is complete, what exactly was sent), read or grep that file.

[Judging the results]
- Variable changes: go through the update rules one by one — what should change did, what should not did not, and the amounts are reasonable.
- The AI's reply: the format (tags, status bar, choices) is complete; the content follows the rules; it does not act for the player (unless the card allows it); the prose style is right.
- One turn is partly chance: one failure does not prove a rule is wrong — play another turn or try another input. A problem that keeps coming back means the prompt needs changing.
- Messages from MVU in the problem list such as "schema registered" are not problems; read each error and warning.

[Limits]
- The sandbox writes no data: a script's changes to a worldbook last only for this playtest, and writes to anything else are blocked and listed.
- Under the author's permission settings, play-testing a card may be asked first (it runs the card's scripts and sends requests).
- playtest only reports that a UI rendered. To know how it looks, render it with mt-eval, take a screenshot (--shot) and look at it with read_file; measure it with mt-eval for precise layout questions.
- Each playtest turn is a full play request, and a large card's prompt can be tens of thousands of tokens: do not playtest over and over for small changes.
