---
strategy:
  type: selective
---
Purpose: scripts or UIs not running, entries not taking effect, no tool calls, page and server problems, costs

This page collects the problems users run into most often and what usually causes them. Before changing anything, look at what actually happened: the exact error text, the reply's Prompt button, an entry's Activation log, or Tavern Helper's log viewer.

## A character's scripts or UI do not run

Character cards with scripts or status-bar style UIs need Tavern Helper, and character cards with EJS templates need Prompt Template. Both are third-party extensions that must be installed and enabled (Extensions/Managing extensions.md).

The first time a character with scripts is opened, Tavern Helper asks whether to run them, and the Regex extension asks the same about the character's scoped regexes. If the user declined, the scripts stay off until they are allowed again in Tavern Helper's script library and the Regex panel.

Scripts often load code from CDNs. When that fails, for example because the network blocks the CDN, Tavern Helper's log viewer shows the error. Scripts also start only when the character's chat opens, so after a script is changed the chat has to be opened again.

## A worldbook entry does not take effect

The first thing to check is whether the book is active at all: it must be bound to the character, the chat or the persona, or turned on globally. /getcharbook, /getchatbook and /getglobalbooks list what is active. Constant entries before or after the character definition also need the preset's World Info (before) or (after) marker, enabled. For a selective entry, the Activation log tells whether its keys were found within the scan depth and, if not, why (Usage/World Info/Activation log.md). An entry with an EJS template that failed is sent unprocessed; the reply's Prompt button shows the text that was actually sent.

Entries at a depth and selective entries are evaluated once per turn. After such an entry is changed, regenerating reuses the turn's old version, and the change shows only from the next user message (Usage/Prompts/How the prompt is assembled.md).

## The AI does not call tools

Tool calling may be off, the tool may be switched off, or the tool call limit may be reached; all three are in the Agent panel. The connection's prompt post-processing may be one of the options without tools, which removes every tool from the request. Some models or APIs do not support tool calls; myTavern then falls back to a text protocol, which weaker models may not follow. Tools a character registers exist only while that character's chat is open.

## Connection errors

The meaning of the common HTTP errors is in Usage/Connections/API connections.md. API keys are entered by the user in the API Connections panel.

## Settings from one setup appear in another

Global worldbooks are active in every chat, and the preset in use stays in use when the user switches to another character. Content from one character therefore shows up in another until the books are turned off (/world state=off <book>) or the preset is switched (/preset <name>).

## The page or the server

"The server does not provide an endpoint" means the server is still running an old version after an update: stop it and start it again. A slow page usually comes from many long messages with UIs (a UI regex's max_depth limits how far back UIs render), too many loaded messages (# Messages to Load in User Settings), or a heavy extension. An extension that breaks the page can be turned off after opening the page with ?safemode. Devices that cannot connect are covered in Administration/Remote access.md, and a shell that reports commands are off needs "allowShell": true in config.json and a restart.

## Unexpected costs

Context Manager's usage statistics (/ctx-open usage) show what was spent and by which source: chats, tools' tabs, compression, vectors, extensions or subagents. Large character cards can send tens of thousands of tokens per turn; prompt caching and context compression reduce that (Extensions/Context Manager.md).
