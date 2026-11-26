---
strategy:
  type: selective
---
Purpose: STscript syntax, closures and conditions, variables, common slash commands, myTavern's commands

STscript is SillyTavern's scripting language, made of slash commands. A command is typed into the input box as a line starting with /, and it can also run from Quick Replies, from Tavern Helper's triggerSlash('/…'), from Prompt Template's execute('/…'), and from AI tools that run commands. /help commands lists every command, and typing / in the input box shows completions.

## Syntax

A command is written /name named=value unnamed, and values containing spaces are quoted: "a value". Commands joined with | pass their result, the pipe, to the next command as its unnamed argument; {{pipe}} also stands for the previous result. A literal | is written \|, and /# starts a comment.

```
/gen Write one line of weather | /echo {{pipe}}
```

Closures, written {: … :}, hold commands to run later, as the branches of /if or the body of a loop. Conditions compare left and right with a rule: eq, neq, lt, lte, gt, gte, in, nin or not.

```
/if left={{getvar::score}} rule=gte right=50 {: /echo high :} else={: /echo low :}
/times 3 {: /echo {{timesIndex}} :}
/while left={{getvar::n}} rule=lt right=5 {: /incvar n :}
```

## Variables

Chat variables are saved in the chat: /setvar key=name value sets one, /getvar name reads it, /addvar key=name value adds a number or appends to a list, /incvar and /decvar count up and down, /flushvar deletes it, and /listvar lists them all. Global variables, shared by all chats, have the same commands with global in the name: /setglobalvar, /getglobalvar, /addglobalvar, /incglobalvar, /decglobalvar and /flushglobalvar. /let x 1 and /var x 2 create variables that exist only while the script runs, read with {{var::x}}. Macros read the same chat and global variables (Usage/Prompts/Macros.md).

## Chat and generation

| Command | What it does |
|---|---|
| /send text | adds a user message without a reply |
| /trigger | makes the AI reply |
| /sendas name=<character> text | adds a message as a character |
| /sys text | adds a narrator message |
| /gen prompt | generates in the background with the chat as context; the result goes to the pipe |
| /genraw prompt | generates in the background without the chat |
| /continue, /regenerate, /impersonate, /stop | the same as the buttons |
| /setinput text | puts text in the input box |
| /newchat, /closechat, /tempchat | start, close, or open a temporary chat |

## Messages

/messages 0-5 returns the text of messages, /hide and /unhide hide a range of messages from the AI or show it again, /del n deletes the last n messages, and /cut removes a range.

## Worldbooks

/world <name> switches a global worldbook on or off (state=on or off, silent=true). /getglobalbooks, /getcharbook and /getchatbook return book names. /findentry file=<book> field=key text finds an entry's uid, /getentryfield file=<book> field=content <uid> reads a field, /setentryfield file=<book> uid=… field=content value changes one, and /createentry file=<book> key=<keys> content creates an entry.

## Presets, connections and interaction

/preset <name> switches the preset, or returns the current one without a name; /profile, /model and /api do the same for the connection profile, model and API. /echo text shows a notification (severity=info, warning, error or success), /popup text shows a dialog, /input prompt asks the user for text, /buttons labels=["A","B"] prompt asks the user to choose, and /delay ms waits.

## Injection

/inject id=<name> position=chat depth=0 role=system text adds text to the prompt of every generation until it is removed; ephemeral=true uses it once. /listinjects lists the injections, and /flushinject <name> removes one.

## Other commands

Extensions add their own commands: /go and the /member-… commands for group chats (Usage/Characters/Group chats.md), /qr-… for Quick Replies (Extensions/Quick Replies.md), /db… for the Data Bank, /expression-set and /costume for expressions, /imagine for images, and /vector-query for Vector Storage. myTavern adds these:

| Command | What it does |
|---|---|
| /compact [focus] | compresses the context now |
| /ctx-open occupancy, usage or compress | opens a Context Manager view |
| /ctx-summary, /ctx-stats, /ctx-undo | shows the summary or statistics, or undoes the last replacement |
| /tools-list, /tools-register, /tools-unregister, /tools-invoke | list and manage AI tools |
