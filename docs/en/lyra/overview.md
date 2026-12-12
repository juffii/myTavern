# Meet Lyra

Lyra is the assistant character built into myTavern. This page explains what she can do, what she consists of, which connection and settings she needs, which tools she brings, and how she is updated with myTavern.

## What Lyra can do

Lyra appears in the character list like any other character, and a chat with her is an agent session: she calls tools while she replies, reads their results and carries on until the task is done or something needs your decision.

Her tools read and write myTavern's character cards, worldbooks and presets as files. You can ask her to create a character card, rewrite a few worldbook entries, reorder the prompts of a preset, or find out why a card does not behave as expected. She can play-test a character in a browser tab of its own and look at the prompt a turn actually sends, the AI's reply, how the variables changed and what errors the scripts reported. She can also read saved chats, run slash commands, search and read the web, and hand a task that can be specified completely to a subagent.

myTavern's documentation is kept in her worldbook. When you ask where a setting is, how the prompt is assembled or why a feature does not work, she reads the relevant pages before she answers.

![Asked how worldbook entries trigger on keywords, Lyra first reads the docs page on entry activation with the Read tool, then answers](/screenshots/en/lyra.png)

With `allowShell` turned on in the configuration file, she can also read and write files on this computer, run commands, and write programs in a folder you open for the chat. See [Writing and editing cards with Lyra](/en/lyra/writing-cards) and [Files and commands](/en/agent/files-and-commands).

Lyra replies in the language you write in.

## What Lyra consists of

Lyra is a character card, a worldbook and a preset, all three named Lyra, installed with myTavern.

| Part | Contents |
|---|---|
| Character card Lyra | Carries her tool script (a Tavern Helper script) and is bound to the worldbook Lyra. Its description and greeting are empty: who she is and how she works is written in the preset |
| Worldbook Lyra | myTavern's documentation, in six folders: Getting started, Usage, Extensions, Scripting, Administration and Lyra. The index of the pages is in her context; she reads a page with the Read tool when she needs it |
| Preset Lyra | Four prompts: Lyra (identity and personality), Rules (how she works), and the two markers for the worldbook position and the chat history; plus a set of request parameters |
| Tool script | Kept in the character card. It registers her tools when a chat with Lyra opens, and the tools go with the script when you leave that chat |

## The connection and settings she needs

Lyra's tools are a Tavern Helper script, so install the [Tavern Helper](/en/extensions/tavern-helper) extension first. As a built-in character, her scripts and regexes run without the trust prompt once it is installed.

She works entirely through tool calls. In the **Agent** panel of the top bar, **Tool calling** has to be **Native tool calling** or **Text protocol (for APIs without tool calling)**; when the API rejects native calls, myTavern retries the request with the text protocol. If the connection's **Prompt Post-Processing** is set to an option that removes tools, the panel shows a notice, and it has to be changed to an option that keeps them. Connections are described in [Connections](/en/usage/connections).

Lyra's preset sets the context size to 200000 tokens and the response limit to 32000 tokens, and one task often takes dozens of tool calls in a row. She therefore needs a model with a large context and reliable tool calling; weaker models tend to go wrong partway through a long task.

**Tool Call Recurse Limit** is the most requests to the model per generation. The default is 6, and at the limit the last step is sent without tools. For work with Lyra, set it to 30 or more, or check **Unlimited (until the model stops calling tools, or you stop it)**. The setting in the **Agent** panel and the one in **AI Response Configuration** are the same.

To play-test a character she opens a new browser tab. Allow pop-ups for myTavern's site in the browser; otherwise you have to click a notice in the page each time the tab opens.

## Her tools at a glance

Once a chat with Lyra is open, **Available tools** in the **Agent** panel lists the tools below, and each can be switched off on its own.

| Tool | Purpose |
|---|---|
| `Read` | Reads a file: a file of a character card, worldbook, preset or saved chat, or a file on this computer; a picture is given to the model as a picture |
| `Write` | Creates a file, or replaces a whole file |
| `Edit` | Replaces one piece of text in a file with another |
| `Delete` | Deletes one file, such as an entry, regex, script, greeting or preset prompt; whole character cards, worldbooks and presets cannot be deleted with tools |
| `Move` | Renames or moves a file, or changes its place in its list |
| `Glob` | Lists files by a glob pattern |
| `Grep` | Searches file contents with a regular expression |
| `Export` | Copies a character card, worldbook or preset into a folder on disk, as a working copy that commands and scripts can work on |
| `Import` | Brings the changes of a working copy back into myTavern |
| `TodoWrite` | Keeps a task list for work of several steps |
| `SlashCommand` | Runs slash commands (STscript) in the page |
| `Eval` | Runs JavaScript in her own tab to play-test a character; it can also run in the preview, or take a screenshot of a preview page |
| `Bash` | Runs a command on the computer myTavern runs on, optionally in the background; needs `allowShell` |
| `TaskStop` | Stops a background command |
| `Agent` | Starts a subagent that does one self-contained task and brings back only its final report |
| `WebSearch` | Searches the web |
| `WebFetch` | Reads the main text of a web page, or a picture |
| `ExitPlanMode` | In plan mode, presents her plan for your approval; offered only while plan mode is on |

Lyra also registers a few slash commands for you to use.

| Command | What it does |
|---|---|
| `/mode` | Switches Lyra's permission mode; without an argument, to the next one |
| `/permissions` | Shows and edits Lyra's permission mode, her rules and what this chat allows |
| `/rewind` | Rewinds to one of your messages; alias `/checkpoint` |
| `/init` | Asks Lyra to look through the chat's working directory and write its `LYRA.md` |

## Starting a chat with Lyra

1. Install Tavern Helper, and make sure the connection in use can call tools.
2. Select Lyra in the character list. She has no greeting, so a new chat is empty.
3. Switch the preset to **Lyra**.
4. Write your question or request.

The first time she reads or changes something, a permission request appears above the message box. The input bar shows her current permission mode to the left of the send button; the default is **Ask before edits**. Permissions are described in full in [Permissions](/en/agent/permissions).

## Switching between Lyra and ordinary roleplay

Lyra's identity and rules are in her preset, so use the **Lyra** preset when you talk to her, and switch back to your usual preset when you return to roleplay.

Her preset has the marker for the worldbook position, so global worldbooks that are switched on enter her prompt too. While talking to Lyra, switch off the global worldbooks meant for other characters, and switch them on again when you go back to playing. Her own worldbook is bound to her character card and does not need to be activated by hand.

Play-testing is not affected by these two settings. Lyra's tab uses the preset, connection and global worldbooks she names in the tool call, and the settings of your own page stay as they are. The preset for a play-test cannot be the one selected in your chat with her, so she needs to know which preset you play the card with, and asks when she does not.

## Updates

Lyra is packed into the app when myTavern is built, and the server installs her into your library when it starts. At every later start the server compares the built-in version with the installed one and, when the contents differ, replaces the character card Lyra, the worldbook Lyra and the preset Lyra with the new version. When you start with `Start.bat`, dependencies are reinstalled and the app is rebuilt after the code changes, so Lyra is updated when you restart after updating myTavern.

::: warning
An update replaces all three as a whole, and changes you made to Lyra's character card, worldbook or preset are lost. To keep your own changes, save them under another name.
:::

If you deleted Lyra's character card, later updates do not install her again. To reinstall her, remove the `Lyra` item from `builtin.json` in the data folder and restart myTavern.
