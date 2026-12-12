# Permissions

Tools can read and change your character cards, worldbooks and presets, run slash commands and use the web, and, once the feature is turned on, read and change files and run commands on this computer. This page explains which of these need your consent first, what the question looks like, where your answers are kept, and how to take them back.

## Permissions are kept per app

myTavern does not keep permissions per tool but per app, the party a tool belongs to. The app is whoever registered the tool:

| Who registered the tool | Its app |
|---|---|
| A Tavern Helper script in a character card | That character card |
| A Tavern Helper script in a preset | That preset |
| A global Tavern Helper script | That script |
| An extension | That extension |
| The `/tools-register` command | STscript |
| Anything else, such as code typed into the browser console | **This page** |

Permissions are checked only while one of the AI's tool calls is running: everything the tool asks of myTavern in that time is counted to its app. What you do yourself in the interface, and what scripts do outside a tool call, does not go through these questions.

## What needs permission

| Object | What is asked | How far one permission reaches |
|---|---|---|
| Worldbooks | Reading, changing | One worldbook |
| Presets | Reading, changing | One preset |
| Character cards | Reading, changing; creating character cards; playing a card in a tab | One character card |
| Slash commands | Running | One command |
| Chat messages | Deleting messages of this chat | The current chat |
| Files on this computer | Reading or changing the files in a folder | One folder, with the folders inside it |
| Commands on this computer | Running commands | One permission covers every command |
| The web | Reading pages from a site; searching the web | One site; searching is a permission of its own |
| Server plugins | Calling | One plugin |

Permission to change includes permission to read, and changing here also means creating, renaming and deleting. Listing the names of worldbooks, presets or character cards needs no permission.

The chat's own folders and the tools' own folders are not asked about, see [Files and commands on this computer](/en/agent/files-and-commands). Playing a character card in a tab means running its scripts, sending its prompts to the AI and saving the chats this produces, see [Previews and the workbench](/en/agent/previews).

## The question panel

When an app has not been allowed something yet, the tool call pauses and a panel appears above the message box. Its heading reads "Allow (the app) to (do something)?"; below it the panel names the tool that asked and shows the arguments of the call, or the command itself when a command is to be run.

The choices are numbered from the top. Click one, press its number, or pick one with the arrow keys and press Enter:

| Choice | Meaning |
|---|---|
| **Allow** | For the rest of this reply: until the reply ends, the same app is not asked again about the same thing |
| **Always allow (the app)** | Keeps this permission for the app, so it is not asked about again in any chat |
| **Always allow (the app) to read all lorebooks** and the like | Keeps the permission for every object of that kind: all worldbooks, all presets, files anywhere on this computer, any website, any slash command. Running commands and searching the web have no such choice, as each is a single permission already |
| **Deny** | Refuses this once |

Below the choices is a text box that reads **Deny and tell the AI what to do instead**. Type a sentence there and press Enter to deny and pass the sentence to the AI. Esc denies too. A denied action fails, the AI reads why and what you wrote, and usually tries something else. Stopping the generation counts as denying the question that is waiting.

When several read-only calls run at the same time, the panel says the question comes from one of them; if they need the same permission, you are asked once.

## The change list

When a tool is about to write to a worldbook, preset or character card and its app has no permission to change it yet, the panel shows a change list in place of the arguments: what the write would change, part by part. A worldbook is listed by entry, a preset by prompt, a character card by field, with further groups for the embedded lorebook, extension data, parameters and so on. Each part is marked **Added**, **Changed** or **Removed** with the number of lines added and removed, and opens into a line-by-line comparison.

Each part has a checkbox. Unchecked parts are not written, and **Allow** then carries the note "Apply the N checked of M". When only some parts are applied, myTavern tells the AI which ones were left out, and you can give the reason in the text box. Writes that cannot be split, such as deleting, renaming, replacing a card's picture or importing a file, can only be allowed or denied as a whole.

**Allow** on a change list holds for that change only; the next write is shown to you again. Once the app has the permission to change the object, writes go through directly and no list is shown.

## Where permissions are kept

**Allow** lasts for the current reply only and is gone when the reply ends.

Both kinds of **Always allow** are saved in myTavern's settings, per app, and hold in every chat. They are not saved with a chat and are not written into a character card. Since the tools a card's scripts register have that card as their app, what you allow them is in effect allowed to the card.

**App permissions** in the **Agent** panel shows these permissions and lets you change them. It lists every app that has been allowed something, and the apps of the tools registered right now, one row each:

- every permission is a badge, and the cross on a badge is **Withdraw** for that one;
- the trash can is **Withdraw everything**;
- with **Full access** checked, the app's tools read and change anything, and run commands, without asking you. Uncheck it to take that back.

An app that has been allowed nothing reads "Nothing allowed yet: asked when needed". You can give an app **Full access** here in advance, before it ever asks.

## An app's own policy

An app can add a policy of its own on top of myTavern's permissions: for each thing its tools do, the policy first decides whether to let it through, refuse it, or ask you a question of its own in the same panel. A policy can only ask more; it cannot get around your consent. If the policy lets something through that you have not allowed the app, myTavern still asks. For an app with a policy, writes to worldbooks, presets and character cards are always turned into a change list first and handed to the policy.

myTavern itself has no "permission modes". Lyra builds hers this way: the four modes **Ask before edits**, **Accept edits**, **Plan mode** and **Bypass permissions**, and rules of her own, described under [Lyra](/en/lyra/overview).

## Limits that always apply

A few things hold whatever has been allowed:

- Commands run only during one of the AI's tool calls. Running commands, and reaching files outside the tools' own folders, also needs `allowShell` turned on in `config.json`, see [Files and commands on this computer](/en/agent/files-and-commands).
- A tab that a tool opened to play a card has no panel to ask in. There, running commands, calling server plugins and reaching files on this computer work only if the app was allowed them beforehand.
- When a tool reads a web page through myTavern, addresses on this computer and on the local network are refused.
