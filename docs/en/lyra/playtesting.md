# Play-testing and checking

This page describes how Lyra checks her own work: the static checks that run when a file is saved, what she can observe when she play-tests a character in a tab of its own, how she takes screenshots and reads saved chats, and the limits of these means.

## Checks on save

Every time Lyra saves a file of a character card, worldbook or preset with Write, Edit or Import, the tools check what was saved and return the errors and warnings with the result. These checks do not open the character; they only tell whether the file itself can work.

| File | What is checked |
|---|---|
| Regex | Whether the find expression compiles; a warning when no source is selected; when the replacement is a web page, whether it is wrapped in a code block, whether it applies to the display only, and the syntax of its `<script>` blocks |
| Script | JavaScript syntax; interpolations in template literals that are escaped and so would not work |
| Greeting | The syntax of its `<script>` blocks |
| Worldbook entry | Whether its EJS template compiles; whether an enabled entry is neither constant nor vectorized and has no keys; whether the content is empty; whether an image entry has no picture; when the name ends in `.json` or `.yaml`, whether the content is valid JSON or YAML |
| Preset prompt | Whether its EJS template compiles |

The EJS check is done by the Prompt Template extension; when the extension is off, the check is skipped for worldbook entries with a warning. The parser used for the script syntax check is loaded from the network on first use, and when that fails the check is likewise skipped with a note.

Static checks do not show what the AI is actually sent or how it replies, nor how a UI looks. That takes a play-test.

## The tab for play-testing

Lyra play-tests a character with the Eval tool. In the first call she names the character and the preset, and optionally the connection and extra global worldbooks; myTavern opens a new browser tab holding a complete myTavern page, set up to play that character card. Later calls run in the same tab, so a play-test can go on turn by turn. You can switch to the tab at any time to watch, and act in it yourself.

Before the tab opens, myTavern asks whether to allow Lyra to play the character card in a tab, since that means running its scripts, sending its prompts to the AI and saving its chats; the preset and the global worldbooks used are asked about as reading them. When the browser blocks the new tab, the notice **A tool wants to open a myTavern tab** appears in your page; click it, and the call waits for up to two minutes.

The character in the tab is what a player would get: the card's own scripts and regexes run, its bound worldbook is in effect, and Tavern Helper and Prompt Template are loaded. The tab differs from your page in these ways:

- The preset, connection and global worldbooks are the ones Lyra named, in effect in this tab only; the settings of your page do not change. The connection defaults to the one in use, the global worldbooks to none.
- Third-party extensions other than Tavern Helper and Prompt Template are not loaded, and the features that send requests of their own (context management, vectors and expressions) are off.
- Changes made in the tab to settings, global variables, character variables and the browser's local storage stay in the tab and are not saved.

Apart from that, the tab works on the real data. The new chat a play-test opens is saved like any other, and what the card's scripts change in character cards, worldbooks and presets is really changed.

After Lyra changes worldbook entries, the open tab uses the new content at once; after she changes scripts, regexes, the card's fields or the preset, she has to load the tab anew.

## What she can observe

Eval runs a piece of JavaScript that Lyra writes. The code runs inside the tab, where it can call the three operations the tab offers and reach the page itself: SillyTavern's context object, the functions of Tavern Helper and Prompt Template, and the page's DOM. What the code prints and returns is the result she sees.

| Operation | What it does | What comes back |
|---|---|---|
| Start | Opens a new chat of the character, optionally with a chosen greeting and with global, chat or message variables written first | The chat's file name, the greeting's text and the number of greetings, the variables as they are, and the problems that occurred |
| Preview a turn | Goes through everything a generation does up to the request, captures the request that would be sent, then puts the chat back as it was; nothing is sent to the AI | The messages that would be sent, the kind, label and token count of each part of the prompt, the activated worldbook entries, why each entry was or was not activated, and the problems that occurred |
| Send a turn | Sends a user message and waits for the reply: a real request to the AI | The reply's text and reasoning, the error if any, the variables before and after the turn, the activated worldbook entries and the reasons, the number of iframes rendered in the reply message, the input tokens the API reported, the messages actually sent, how long a start this turn's request shares with the previous turn's, and the problems that occurred |

The variables are the global variables, the chat variables and the message variables of the last message. After a turn is sent, the tool waits for the variables to stop changing before reading them, since scripts may update them after the reply has ended.

The problems are the errors and warnings the tab recorded during the operation: the console's error and warn lines, uncaught exceptions and unhandled promise rejections, including those of the frames a card's scripts run in.

The shared start is for checking the prompt cache: it gives the token at which the requests of two turns begin to differ, and which worldbook entry or prompt part the first difference comes from.

Since the code can reach the page's DOM, she can also inspect a card's UI, for example read the text a status bar shows, or measure whether an element overflows.

## Screenshots

A picture of a character card being played takes a command. Through Bash, Lyra runs the `mt-eval` command that comes with myTavern: it opens a page like her tab in a headless browser, runs code and saves the whole page or one element as a picture, which she then looks at with the Read tool. This needs `allowShell`, and Chrome or Edge on the computer.

A picture of a web page she wrote herself (a page in the chat's folders, or a dev server she started) needs no command: called with its screenshot option, Eval has the server's headless browser open the preview page and returns the picture. The default size is 1280×800, and a phone's size or the whole page can be asked for. This also needs Chrome or Edge; see [Previews](/en/agent/previews).

One picture takes about 1000 to 1600 tokens.

## Reading saved chats

Each character's saved chats appear under `chats/` in the file tree, read-only. A chat is two files: one with the messages, each under a line giving its number, name and role, and noting which swipe is shown and which tools were called; and one with the variables, holding the chat variables and the message variables of the latest message that has any.

When tracking down something like "why did yesterday's chat go wrong", she first looks at what actually happened with Read and Grep, and changes things afterwards. Reading a character's chats is asked about as reading that character card.

## Limits

- Sending a turn is a real request, paid by you. A turn of a large card can be tens of thousands of tokens; a preview costs nothing.
- The preset for a play-test cannot be the one selected in your chat with Lyra. When she does not know which preset you play the card with, you have to tell her.
- There is one tab. With another character, preset, connection or set of worldbooks, the same tab is loaded anew.
- One Eval call runs for 120 seconds by default and 600 at most; after a timeout the code may still be running in the tab.
- A result over 20000 characters is saved whole to the chat's scratch folder, and she sees only its start at first. In a chat's file, one message shows at most 20000 characters.
- While the tab is in the background the browser slows its timers, after five minutes to once a minute. The three operations start, preview and send are not affected, but a card's own script timers are; to watch something that depends on timing, bring the tab to the front.
- The tab has no panel that could ask you anything. When the character being played registers tools of its own, those tools can run commands, call server plugins or reach files on the computer only if that was allowed beforehand.
- Play-testing is not possible in **Plan mode**.
