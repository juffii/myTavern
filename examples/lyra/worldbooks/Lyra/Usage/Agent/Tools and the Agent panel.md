---
strategy:
  type: selective
---
Purpose: how tool calls work, where tools come from, the Agent panel's settings, web pages, subagents, stopping

The AI can call tools during a reply: functions that scripts and extensions register, such as reading a worldbook or generating an image. This page explains how tool calls run in a chat and what the Agent panel (the wrench icon) controls. What the user is asked before a tool acts is in Usage/Agent/Permissions.md.

## How tool calls work

A whole chat works as one agent session. An AI reply may call tools; the calls and their results are kept in the chat history, and the AI continues writing after seeing the results, until it answers without calling any more. When one step contains several calls that declare themselves read-only, they run at the same time; other calls run one after another. Either way, the results go back in the order the calls were written.

## Where tools come from

myTavern registers no tools of its own. They come from character cards' scripts through Tavern Helper, from extensions (Image Generation's GenerateImage, for example) and from the /tools-register command. Tools a character's scripts register exist only while that character's chat is open; Lyra's tools, for instance, are registered by her own script. How to register a tool is described in Scripting/Registering AI tools.md.

## The Agent panel

| Setting | What it does |
|---|---|
| Tool calling | native, the text protocol, or off, for every connection. When an API refuses native tool calls, the request is retried with the text protocol |
| App permissions | what each app (a character card's scripts, an extension) is always allowed, each grant withdrawable, and Full access (Usage/Agent/Permissions.md) |
| Tool Call Recurse Limit | the most requests one generation may make, the final answer included; at the limit, the last step is sent without tools. It can be unlimited, and it is the same setting as in AI Response Configuration |
| Web search | the service search tools use: DuckDuckGo (no key, but it may refuse many searches in a row), SearXNG (an instance's address), or Tavily, Serper, SerpApi or Z.AI with an API key saved there |
| Message display | tool calls shown as a timeline, collapsed, in SillyTavern's style, or hidden |
| Undo tool changes | what happens to tools' changes when messages are discarded (Usage/Agent/Undoing tool changes.md) |
| Available tools | the tools registered right now and who registered them; each can be switched off |

If the connection's prompt post-processing is one of the options that remove tools, the panel warns that no tool can be used.

## Reading web pages

Tools can fetch web pages over http and https, on the standard ports and by domain name. Addresses on this computer or on the local network are always refused, and this is checked again at every redirect. Pages may be up to 10 MB.

## Subagents

A tool can start a subagent: a separate conversation, on the same connection and with the chat's tools, that carries out one task and returns its answer. The subagent's tool calls run inside the call that started it, so permission prompts name its own calls and undoing that call also undoes the subagent's changes. Stopping the generation stops the subagent too, and a subagent cannot start subagents of its own. Its requests appear in the usage statistics under the source "agent".

## Stopping

Stopping a generation prevents any further tool call or request. Actions already carried out outside myTavern cannot be taken back, and calls that were interrupted before their result was known are not run again.
