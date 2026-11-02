---
strategy:
  type: selective
---
Purpose: A quick reference of common slash commands: chat and generation, messages, variables, worldbooks, presets and connections, UI interaction, Quick Replies, commands only myTavern has; run them with run_command when helping the author with settings.

For a command you are unsure of, try it once with the simplest arguments; the error explains the right form.

[Chat and generation]
| Command | What it does |
|---|---|
| /send text | sends a message as the user (no reply triggered) |
| /trigger | makes the AI reply |
| /sendas name=<character> text | sends a message as a character |
| /sys text | a narrator message |
| /gen prompt | generates in the background; the result goes to the pipe |
| /genraw prompt | generates in the background without the context |
| /continue, /regenerate, /impersonate, /stop | continue, regenerate, write for the user, stop |
| /setinput text | puts text into the input box |
| /newchat, /closechat, /tempchat | a new chat, close the chat, a temporary chat |

[Messages]
| Command | What it does |
|---|---|
| /messages range | message texts, such as /messages 0-5 |
| /hide range, /unhide range | hide / unhide messages (hidden ones are not sent to the AI) |
| /del count, /cut range | delete the last few / delete chosen messages |

[Variables]
/setvar, /getvar, /addvar, /incvar, /decvar, /flushvar (chat variables); /setglobalvar, /getglobalvar and the like (global); /listvar lists variables.

[Worldbooks]
| Command | What it does |
|---|---|
| /world name | switches a global worldbook on or off (state=on/off; silent=true without a notice) |
| /getglobalbooks, /getcharbook, /getchatbook | the names of the current global / character / chat worldbooks |
| /findentry file=<book> field=key text | finds an entry by a field; returns its uid |
| /getentryfield file=<book> field=content uid | an entry's field |
| /setentryfield file=<book> uid=… field=content value | changes an entry's field |
| /createentry file=<book> key=<keys> content | creates an entry |
When writing cards, change worldbooks with your file tools, which is clearer; these commands are for Quick Replies and scripts.

[Presets and connections]
| Command | What it does |
|---|---|
| /preset name | switches the preset (without an argument, returns the current one) |
| /profile name | switches the connection profile |
| /model name | switches the model (without an argument, returns the current one) |
| /api | shows or switches the API source |

[UI interaction (common in Quick Replies)]
| Command | What it does |
|---|---|
| /echo text | a notification (severity=info/warning/error/success) |
| /popup text | a popup |
| /input prompt | asks the user for text; the result goes to the pipe |
| /buttons labels=["甲","乙"] prompt | lets the user pick one of some buttons |
| /delay ms | waits |

[Injection]
/inject id=<name> position=chat depth=0 role=system text: injects a prompt (ephemeral=true for one use only); /listinjects, /flushinject <name>.

[Quick Replies]
/qr <number>, /qr-list, /qr-set <name> (enable), /qr-set-off <name>, /qr-create set=<set> label=<button> commands……; see STscript/Quick Replies.md.

[Only in myTavern]
| Command | What it does |
|---|---|
| /compact [what to focus on] | compacts the context now (generates a summary and replaces with it) |
| /ctx-open occupancy, usage, compress | opens the context occupancy, usage statistics, compression settings |
| /ctx-summary, /ctx-stats, /ctx-undo | shows the summary or statistics, undoes the replacement |
| /tools-list, /tools-register, /tools-unregister, /tools-invoke | shows and manages AI tools |
| /expression-set <label>, /costume <name> | character expressions |
| /vector-query text | tests vector retrieval |

[Watch for]
- Commands that change settings (switching presets, switching worldbooks on or off) change the setup the author is using: say so before, and afterwards tell them what changed and how to change it back.
- While talking to Lyra, the author uses the Lyra preset; when helping them switch over to play another card, remind them to switch both the preset and the global worldbooks.
