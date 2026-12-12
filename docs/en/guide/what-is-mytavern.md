# What is myTavern

myTavern is a roleplay frontend that runs on your own computer and is compatible with the SillyTavern (ST) ecosystem. Character cards, worldbooks, presets, regex scripts and Quick Replies work here as they are, and ST's third-party extensions can be installed. Its starting point is to treat the whole chat as one continuing agent session: the AI does not only answer with text, it can also call tools inside its reply.

## The chat as an agent session

While it writes a reply, the AI can call tools: read or change character cards, worldbooks and chat variables, run slash commands, or, when allowed, read and write files and run commands on the computer. Tools are provided by extensions, scripts and character cards; myTavern has no built-in tools of its own. Every call and the result it returned are written into the chat record. The AI sees the result and writes on, until the reply needs no more tools.

![In one reply, Mira first calls the check_tide tool of an extension; the tool's arguments and result show in the reply, and she answers from the result](/screenshots/en/chat.png)

The tool record is part of the chat. When a message is regenerated, swiped, or branched from, each version keeps its own tool record, and what the tools of a discarded message changed in character cards, worldbooks, presets and chat variables can be reverted along with it. A tool asks before it changes data or runs a command; what you allow is recorded for the app the tool belongs to (a character card, a preset, a script or an extension) and can be reviewed and withdrawn at any time. The details are in [The chat as an agent session](/en/agent/overview) and [Permissions](/en/agent/permissions).

![The permission prompt above the input box when a tool wants to add a worldbook entry: the entry to be written, then the options Allow, Always allow and Deny](/screenshots/en/permission.png)

When no tool is available, myTavern is an ordinary chat frontend, used the same way as ST.

## The ST ecosystem, kept

myTavern reads and writes ST's data formats: PNG and JSON character cards, worldbooks, Chat Completion presets and JSONL chat files. It runs on its own and does not need ST to be installed. If ST is installed on the same computer, myTavern shows its character cards, worldbooks and presets directly and never changes ST's files; see [Using SillyTavern data](/en/guide/sillytavern-data).

Extensions are the same ones too. Third-party extensions such as Tavern Helper and Prompt Template are installed from a Git URL as in ST, and the scripts, regex scripts and front-end UIs bound to a character card work along with the card; see [Installing and managing extensions](/en/extensions/installing). Which interfaces are supported and which are not is listed in [Compatibility](/en/dev/compatibility).

## Lyra, the built-in assistant

Lyra is a character that ships with myTavern, and the most direct use of the agent session. She brings her own set of tools: she creates and changes character cards, worldbooks and presets as you ask, puts a character into a real tab to play-test it, and goes on editing from what she sees. Questions about myTavern itself can be put to her as well. Her tools are a Tavern Helper script, so the Tavern Helper extension has to be installed first. See [Meet Lyra](/en/lyra/overview).

## What it is made of

myTavern is a Node.js program. When started, it runs a small server on the computer, and the interface is a web page the browser opens from that server, at `http://127.0.0.1:8100` by default. Character cards, chats, settings and API keys are kept in the data folder inside the program folder and pass through no third-party service; model requests go only to the API addresses you configure.

By default only the computer itself can reach it. With an access password set, a phone or another computer can use the same myTavern over the local network or a tunnel; see [Remote access](/en/admin/remote-access).

## Where to start

- New to it: [Installation and updating](/en/guide/installation), then follow [Your first chat](/en/guide/first-chat) to connect an API and start chatting.
- Already using ST: [Using SillyTavern data](/en/guide/sillytavern-data) says which data shows up directly and which is kept separately.
- Curious about tool calls: start with [The chat as an agent session](/en/agent/overview).
- Card authors: [Meet Lyra](/en/lyra/overview) and [Tavern Helper and Prompt Template](/en/extensions/tavern-helper).
- Extension and script authors: [Compatibility](/en/dev/compatibility) and [Registering AI tools](/en/dev/tools-api).
