# Files and commands on this computer

Besides reading and changing tavern data such as character cards and worldbooks, tools can read and change files on the computer myTavern runs on and run commands there: to write code, sort assets, or call other programs. Only a small part of this is open by default; the rest has to be turned on in `config.json`. This page explains the areas files fall into, what `allowShell` turns on, who can use these features with user accounts on, which shell commands run in, which environment variables commands get, and how these actions get your consent.

## Three areas

For tools, the files of this computer fall into three areas that are treated differently.

The first is the tools' own folders, which myTavern creates and keeps in your user folder: every chat has a scratch folder, `data/default-user/scratch/<chat id>/`, and a branched chat gets one of its own; every tool can have a storage folder that is kept across chats, `data/default-user/storage/<name>/`. With user accounts on, both are in each user's own user folder, `data/<handle>/`. Tools read and write here without asking, and `allowShell` is not needed.

The second is the chat's folders: the working directory you opened for the chat and any folders you added to it. Opening a folder is itself the permission: the chat's tools read its files without asking, and myTavern does not ask about changes either. The app a tool belongs to may ask on top of that; Lyra, for example, shows every change as a diff first in her **Ask before edits** mode.

The third is everywhere else. Before a tool reads or changes a file there, myTavern asks you, folder by folder.

The second and third areas both need `allowShell`; with user accounts on, they are also for admins only.

## Turning on allowShell

`allowShell` is a key of `config.json` in the myTavern folder and is off by default. Set it to `true` and restart myTavern:

```json
{
  "allowShell": true
}
```

This turns on:

- tools running commands on this computer;
- tools reading and writing files outside their own folders, the chat's folders included;
- opening folders for a chat, and the explorer and editor of the workbench;
- previews of folders other than the tools' own, and of dev servers on ports of this computer, see [Previews and the workbench](/en/agent/previews).

While it is off, all of these fail with a message that says to set `allowShell` in `config.json`, and that message is what a tool gets as well. For the other keys of `config.json`, see [Configuration](/en/admin/configuration).

::: warning Before you turn it on
With `allowShell` on, the myTavern server runs commands and reads and writes any file when the page asks it to, with the rights of the system user myTavern runs as. The page asks you before a tool does this, but code that runs in the page, including character card scripts and extensions, has the same rights as the page, and the server cannot tell a request of myTavern's own from one of theirs. Turn it on only if you trust the character cards and extensions you load.

If myTavern can be reached from outside this computer, set a password or turn on user accounts, see [Remote access](/en/admin/remote-access).

What commands do and what is changed in files is outside [Undoing tool changes](/en/agent/undo). Open a dedicated folder for a chat, not your whole home folder, keep what matters under version control such as Git, and think twice before choosing **Always allow** for commands or giving an app **Full access**.
:::

## With user accounts on

With [user accounts](/en/admin/accounts) on, what `allowShell` turns on is for admins only. For a user who is not an admin, the server refuses these requests:

- running commands and background commands;
- reading and writing files outside the user's own `scratch` and `storage`, listing the drives and folders of this computer included;
- using Git on any folder, the tools' own folders included, since a repository's own configuration can make Git run commands;
- previews of ports of this computer, and of folders other than the tools' own.

For such a user, **Open folder…** and **Add folder…** in the **Agent** panel are unavailable, and the panel says that folders and commands on this computer are for admins only. When an app's tools try one of these actions, the result they get is the server's refusal, which says that this account may not do that. Tools reading and writing their own `scratch` and `storage` are not affected.

## Opening a folder for a chat

Click **Open folder…** under **Working directory** in the **Agent** panel and a dialog opens that browses the folders of this computer. Click your way down, move with the **Up** and **Drives** buttons, type a path and press Enter, or pick a recently used folder after **Recent:**; **New folder** creates one where you are. Then click **Open this folder**.

The working directory is a setting of each chat. While the chat has no message of yours yet, you can change it or drop it with **Close the folder**; a chat under way keeps its folder, and if you open another one then, myTavern asks whether to start a new chat there. In the **Manage chat files** dialog, **New chat in folder…** starts a chat with a working directory directly, and the list of chats can be filtered by working directory. Temporary chats cannot open a folder.

Besides the working directory, a chat can be given more folders with **Add folder…** or the slash command `/add-dir`:

```
/add-dir D:/projects/assets
```

Without a path, `/add-dir` opens the same dialog. Added folders are shown as badges; the cross on a badge removes it.

When a chat with a working directory is opened, the workbench appears next to the chat, see [Previews and the workbench](/en/agent/previews). Creating, editing, renaming and deleting files yourself in the workbench is never asked about.

## Where commands run

Commands run in bash. On Windows, myTavern looks for Git Bash: next to the Git on `PATH` first, then in the usual install locations; the bash of WSL is not used. If there is no Git Bash, PowerShell is used. On other systems it is `/bin/bash`, or `/bin/sh` when there is none.

To use another shell, set `shellPath` in `config.json` to the path of its executable. A file name containing `powershell` or `pwsh` is called the way PowerShell is, anything else the way bash is.

```json
{
  "allowShell": true,
  "shellPath": "C:/Program Files/Git/bin/bash.exe"
}
```

A chat's first command starts in the working directory, or in the chat's scratch folder when there is none. Each later command starts in the folder the previous one ended in, so a `cd` carries over. If a command ends outside the chat's folders, the next one goes back to the start.

| Limit | Value |
|---|---|
| Default timeout of a command | 120 seconds |
| Longest timeout a tool can set | 600 seconds |
| Output handed to the AI | 30,000 characters each of standard output and standard error; longer output keeps its start and its end |

On a timeout, or when you stop the generation, the command ends together with every process it started.

## Environment variables of commands

Commands run with these environment variables, with which scripts can find myTavern and its data, or send requests to myTavern's server:

| Environment variable | Contents |
|---|---|
| `MYTAVERN_URL` | The address of myTavern's server |
| `MYTAVERN_TOKEN` | The current user's token. A request with the header `X-MyTavern-Token: <token>` is handled as that user's, and needs no site password either |
| `MYTAVERN_AUTH` | The site password, as `username:password`; set only when `auth` is set and user accounts are off, empty otherwise |
| `MYTAVERN_ROOT` | myTavern's installation folder |
| `MYTAVERN_DATA`, `MYTAVERN_LIBRARY` | The current user's user folder, such as `data/default-user` |
| `MYTAVERN_SCRATCH` | The chat's scratch folder |

The token only works on requests from this computer itself: the connection has to come from a local address and carry none of the headers a proxy adds, `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP`, `Forwarded` and `X-Forwarded-Host`. A request passed on by a tunnel or reverse proxy is not accepted even with the token. The token is made anew each time myTavern starts and is never written to a file.

myTavern's `scripts/bin` (which holds `mt-eval`) and `node_modules/.bin` are put at the front of `PATH`.

## Background commands

A tool can leave a command running in the background, a dev server for instance, and go on with other work. The output of a background command is written to a file in the chat's scratch folder, for the AI to read later. The **Background commands** panel at the bottom of the workbench lists the current chat's background commands with their output, and a running one can be stopped with its square icon.

When a background command ends, the app that started it can have the chat notified. The notice is given to the AI as a message of yours: before the next step when a reply is being generated, otherwise it starts a new reply. Background commands end when the myTavern server exits.

## How commands and file changes get your consent

These actions use the same question panel described under [Permissions](/en/agent/permissions), with a few things to keep in mind.

For a command, the panel shows the command as written. Running commands is one single permission that covers every command: after **Allow**, the same app runs any command for the rest of this reply without asking; after **Always allow (the app)**, it runs any command from then on without asking.

Reading files outside the chat's folders is asked about by folder, for example "read files in D:/notes". Choosing **Always allow** for a folder includes every folder inside it.

For a change to a file outside the chat's folders, the panel shows the file before and after, and the workbench opens a diff tab at the same time; you can answer in either place. **Allow** holds for that one change. When a tool writes several files at once, the changes come in one list, and you can check only some of them.
