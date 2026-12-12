---
strategy:
  type: selective
---
Purpose: allowShell, admins only with user accounts, a chat's folders (working directory, scratch folder, tools' storage), what is asked about files, how commands run, commands in the background and their notice, their environment, risks

AI tools can read and write files on the computer that runs myTavern and run commands there, the way Claude Code works in a folder: to write a program and run its tests, or to process files in bulk. Beyond the tools' own folders this is off by default and must be turned on in the configuration.

## Turning it on

Set "allowShell": true in config.json and restart myTavern (Administration/Configuration.md). It is off by default because any script in the page, including a character's scripts, can call the server the same way the interface does, and the server cannot tell them apart.

## With user accounts

With user accounts on (Administration/User accounts.md), what allowShell opens is for admins only. For another user the server refuses (403) commands and background commands, files outside the user's own scratch and storage folders (listing the computer's drives included), git on any folder (a repository's own config can make git run commands), and previews of ports and of folders other than the tools' own. Open folder… and Add folder… in the Agent panel are off for such a user, saying folders and commands on this computer are for admins only, and an AI tool that tries one of these gets the refusal as its result. Each user's scratch and storage folders are in its own folder, data/<handle>/, and stay open to it.

## A chat's folders

A chat can have a working directory: the folder the user opened for it, usually a project, like the folder Claude Code is started in. Further folders can be added to it, as with Claude Code's /add-dir. Both are kept in the chat (mytavern_cwd and mytavern_dirs in its metadata), so a branch takes them along. A chat need not have a working directory.

A folder is opened in the Agent panel, under Working directory (Open folder…, Add folder…; an added folder can be removed again), with New chat in folder… in the chat files list, or with /add-dir followed by a path (without one, the picker opens). The picker browses the computer's folders through the server: a path can be typed, a new folder made, and the folders opened lately are listed. A chat with no message from the user yet can change its working directory; a chat under way keeps its own, and opening another folder starts a new chat there. The chat files list shows each chat's working directory and can be filtered by it.

Every chat also has a scratch folder of its own, data/default-user/scratch/<chat id>/, where tools keep what only serves the chat: long tool results, subagents' transcripts, working copies, the output of commands in the background. A branch gets its own. Tools keep what they need across chats in their own storage, data/default-user/storage/<name>/; Lyra's is data/default-user/storage/lyra/. Both folders hold a package.json that names no module type, so Node scripts in them may use require and import alike. The data/workspace/ folder of older versions is moved to data/default-user/storage/workspace/ on start.

## What is asked

| Where | Reading | Changing |
|---|---|---|
| the scratch folder, the tools' storage | never asked | never asked |
| the working directory and added folders | not asked | not asked: opening a folder for the chat allows the chat's tools to change it |
| anywhere else | asked, by folder, until the tool's app is always allowed | the change is shown and asked about, until the tool's app is always allowed |

This is what myTavern asks (Usage/Agent/Permissions.md). The tool's app can ask more on its own: Lyra, for one, shows a change to the working directory as a diff and asks first, unless her mode is acceptEdits (Lyra/Permissions and rewind.md).

Outside the tools' own folders and the chat's folders, files are read and changed only from a tool call; scripts may change the chat's folders outside tool calls too, as Lyra does when she rewinds them. A change asked about shows the whole file's differences line by line and is allowed or denied as a whole; a write of many files at once, such as an export, is asked about once, and files can be unchecked one by one.

## How commands run

Commands run only inside a tool call. Until the tool's app is always allowed to run commands, each one is asked, with the command shown. They run with the user's own rights on the computer.

The shell is bash, which on Windows is Git Bash; when bash is missing, PowerShell is used. shellPath in config.json chooses a different shell. A command has 120 seconds by default and at most 600. When the time runs out or the generation is stopped, the command and every process it started are ended. Of each output stream, about 30000 characters are kept, from the start and the end.

A chat's first command starts in its working directory, or in its scratch folder when it has none. Each later one starts where the last ended, so cd carries over; one that ends outside the chat's folders sends the next back to the start, and the result says so.

## Commands in the background

A tool can start a command and leave it running, as Claude Code's run_in_background does: a dev server, a watcher, a long build or test run (getContext().tasks.start(command, { description, notify })). It is asked about like any command. Its output goes to a file in the chat's scratch folder. When it ends, completed, failed or stopped, the pages that have the chat open get the event mytavern_task_ended with the task. When the tool gave a notify text, the chat also gets it as the user's message, with {id}, {status}, {code}, {output} (the output file) and {summary} filled in; Lyra's Bash sends Claude Code's <task-notification> this way. During a reply the message comes in before the reply's next step, and an idle chat answers it. When no page has the chat open, it arrives when the chat is next opened; a chat run on the server gets it there (Usage/Agent/Running chats on the server.md). Commands in the background end when myTavern's server stops.

## The environment

These environment variables are set:

| Variable | Value |
|---|---|
| MYTAVERN_URL | the address of myTavern's server |
| MYTAVERN_TOKEN | the user's token: a request from this computer with it in the X-MyTavern-Token header is the user's, and passes the site password. It counts only from a loopback address with no proxy headers (X-Forwarded-For, X-Real-IP, CF-Connecting-IP, Forwarded, X-Forwarded-Host), so not through a tunnel; it is made anew at every start and never written to disk |
| MYTAVERN_AUTH | user:password of the site password, when myTavern has one and no user accounts |
| MYTAVERN_ROOT | myTavern's installation folder |
| MYTAVERN_DATA, MYTAVERN_LIBRARY | the user's folder, data/default-user: character cards, chats, settings, extensions |
| MYTAVERN_SCRATCH | the chat's scratch folder |

myTavern's scripts/bin folder, which holds mt-eval, and node_modules/.bin are on the PATH.

## Risks

While allowShell is on, anyone who can log in to myTavern (with user accounts, any admin) can have the server run commands and read and write any file. Take particular care when myTavern can be reached from other devices (Administration/Remote access.md).
