# Writing and editing cards with Lyra

This page describes, from the user's side, how to have Lyra create or change character cards, worldbooks and presets: what files she sees them as, how she reads, searches and edits them, how her changes ask for your agreement, how to undo them, and her work on files and commands on the computer once `allowShell` is on.

## Asking for something

With Lyra selected and the **Lyra** preset in use, say what you want in your own words: a new character card, a few entries of a worldbook rewritten in another style, a prompt added to a preset, or the reason a card's status bar does not show. The preparation is described in [Meet Lyra](/en/lyra/overview).

Her rules tell her to make sure what is wanted first: when missing information would clearly change the result, she asks the key questions at once; for a large task she proposes a plan, starts when you agree, and tracks the work with a task list. Before deleting content, rewriting large parts of what you wrote, or changing a character card, preset or setting you did not mention, she has to say why and get your agreement.

To see a complete plan before anything changes, switch her permission mode to **Plan mode**.

## She sees files

Lyra's tools present character cards, worldbooks, presets and saved chats as a file tree whose paths start with `characters/`, `worldbooks/`, `presets/` and `chats/`. She reads and writes these files, and myTavern saves the content back into the real character card, worldbook or preset; fields the files do not show are kept as they are.

| Path | Contents |
|---|---|
| `characters/<name>/character.yaml` | Name (read-only), creator, version and the bound worldbook |
| `characters/<name>/description.txt` | The character description |
| `characters/<name>/creator_notes.txt` | Creator's notes, shown to players and not sent to the AI |
| `characters/<name>/greetings/0.txt`, `1.txt`… | Greetings: 0 is the first message, 1 on are alternate greetings |
| `characters/<name>/regex/<name>.txt` | The card's own regexes |
| `characters/<name>/scripts/<name>.js` | Tavern Helper scripts, optionally in one level of folders |
| `characters/<name>/variables.yaml` | Character variables |
| `characters/<name>/legacy/` | Personality, scenario, example dialogue and other old fields, read-only |
| `worldbooks/<book>/<folder>/<entry>.<type>` | Worldbook entries. Folders nest and only organize the book; they change nothing about activation or insertion order |
| `presets/<preset>/parameters.yaml` | The preset's request parameters |
| `presets/<preset>/<prompt>.txt` | Preset prompts; markers such as the chat history can only be reordered and switched on or off |
| `chats/<name>/<chat>.txt` | The saved chats of that character, read-only; the `.variables.yaml` of the same name holds the chat's variables |

A worldbook entry's extension is its type and part of its name: `.txt` is plain text (left out of the entry's name), `.md`, `.json`, `.yaml`, `.html` and `.xml` say what the content is, which is still sent as text; `.png`, `.jpg`, `.webp` and `.gif` are image entries, whose content is the picture's caption.

The files of entries, regexes, scripts and preset prompts start with a settings block: YAML between two `---` lines, followed by the body. The settings follow the shapes of the corresponding Tavern Helper objects and list only values that differ from the defaults. This is an entry activated by keywords and inserted at depth 2:

```yaml
---
strategy:
  type: selective
  keys: [royal city, capital]
position:
  type: at_depth
  depth: 2
---
The body of the entry goes here.
```

The path decides what a write creates. Writing `characters/<name>/character.yaml` creates a character card, writing an entry into a worldbook that does not exist creates the book, and writing `presets/<preset>/parameters.yaml` creates a preset. A character card's name cannot be changed through the files; rename it in the interface. Whole character cards, worldbooks and presets cannot be deleted with tools either.

The order of regexes, scripts, preset prompts and greetings in their lists matters, and Lyra changes it with Move. A worldbook entry's insertion order is `position.order` in its settings block, whatever its place in the list.

## Reading, searching and editing

Lyra lists files with Glob, searches their contents by regular expression with Grep, and reads them with Read. A search of a whole character card includes its bound worldbook; saved chats are searched only when the path names them. One read returns at most 20000 characters, and longer files are read in parts.

She changes files with Edit and Write. Edit replaces a piece of the file's text with new text, and the old text must match the file exactly; Write creates a file or rewrites it as a whole, and a long file can be written in several appended parts. Both require her to have read the file first, and when the file changed after she read it (for example because you were editing it in the interface), the tool refuses to write and makes her read it again, so a change you just made is not silently overwritten.

After every save the tools run static checks on what was saved and return the errors and warnings with the result; see [Play-testing and checking](/en/lyra/playtesting).

## Permission requests and reviewing changes

There are two layers of asking. myTavern treats Lyra as an app and asks you, in a panel above the message box, about everything it has not allowed her yet: reading or changing a character card, worldbook or preset, play-testing a character, running slash commands, searching and reading the web, running commands. On top of that, Lyra has her own permission mode, which decides whether her changes are shown to you first. App permissions are described in [Permissions](/en/agent/permissions).

For a change to a character card, worldbook or preset, the panel lists the parts this save would change: a worldbook by entry, a preset by prompt, a character card by field. Each part is marked **Added**, **Changed** or **Removed** with the number of lines added and removed, and opens to a line-by-line diff. Each part has a checkbox: to apply only some of them, uncheck the rest, and Lyra is told which parts were not applied.

The choices in the panel are, from the top:

- **Allow**, **Always allow Lyra** and the like, shown only while myTavern has not allowed Lyra this yet.
- **Yes**: this once.
- **Yes, and don't ask again for …**: kept as one of Lyra's rules, so the same kind of thing is not asked about again.
- **Yes, and don't ask again in this chat to …**: remembered for this chat only.
- **Deny**. You can type the reason, or what to do instead, into the field below, and Lyra reads it; Esc denies too.

Lyra's permission mode is shown in the input bar to the left of the send button. Click it, press Shift+Tab in the input box, or use `/mode` to switch. The mode is saved in Lyra's own settings and applies to every chat.

| Mode | Behaviour |
|---|---|
| **Ask before edits** | The default. Every change is listed and asked about first; so are slash commands, play-testing a character and commands |
| **Accept edits** | Changes to character cards, worldbooks, presets, messages and files in the chat's folders are made at once, and slash commands and play-testing are no longer asked about; commands on this computer, server plugins and files outside the chat's folders still ask |
| **Plan mode** | Tools only read. When she is ready she presents her plan in **Lyra's plan**, where you choose **Approve, accept edits automatically**, **Approve, ask before edits** or **Keep planning**, and can write what to change |
| **Bypass permissions** | Lyra herself asks about nothing; what myTavern has not allowed her is still asked about |

Reading is not affected by the mode: Lyra herself never asks about reading. `/permissions` opens **Lyra's permissions**, where you can look at and remove rules and what this chat allows, or add a rule by hand, such as `Lorebook(name)`, `Character(name)` or `Bash(npm run test:*)`. An allow rule stops the asking for what it covers; a deny rule refuses it in every mode.

## Undoing and rewinding

There are three ways to take Lyra's changes back.

The first is myTavern's own undo. What tools change in character cards, worldbooks, presets and chat variables is recorded on the message whose call made the change. When you regenerate, swipe, delete messages or make a branch, myTavern asks whether to undo what the tools of those messages changed. Anything you edited by hand since is left as it is by default. Whether it asks, always undoes or never undoes is set by **Undo changes made by tools** in the **Agent** panel; see [Undoing changes](/en/agent/undo).

The second is `/rewind`. It lists the messages you sent; after picking one you choose **Code and conversation**, **Conversation only** or **Code only**. Rewinding the conversation deletes every message from that one on, puts its text back into the input box, and undoes what those messages changed in character cards, worldbooks and presets as described above. Rewinding the code puts the files on this computer that Lyra's file tools changed from there on back as they were; files changed again since are left alone unless you check **Also put back the files changed since**. Changes made by commands are not recorded and are not rewound.

The third is the file history. Before Lyra changes a file with Write, Edit, Delete or Import, the file's earlier text is saved in the `history/` folder of her home, with the latest 20 versions kept for each file. To get an earlier version back, ask her to read it from the history and write it back.

## Originals and copies

When myTavern is connected to a SillyTavern data folder, the character cards, worldbooks and presets there show in myTavern directly, as read-only originals. When Lyra, or you, change one of them, myTavern saves the changed version in its own library and uses that copy from then on; the file in SillyTavern is never written, and deleting or renaming one only hides the original in myTavern. See [Using SillyTavern data](/en/guide/sillytavern-data).

The other kind of copy is Lyra's working copy. For the same kind of work over many files, she uses Export to copy a character card (with its bound worldbook), a worldbook or a preset out as plain files on disk, by default into the chat's scratch folder, works on them with commands and scripts, and brings them back with Import. A working copy is not live: myTavern sees a change made there only after Import. Import writes only the files that changed, through the same saving and checks as Write; a file that changed in myTavern after the export is a conflict and is not overwritten; files deleted from the copy stay in myTavern by default. Image entries are not exported.

## Files and commands on the computer

With `"allowShell": true` in `config.json` and myTavern restarted, Lyra's file tools can read and write files on this computer by absolute path, and the Bash tool can run commands. While it is off these calls fail with a message naming the setting; her own folders (her home and the chat's scratch folder) are not affected. See [Configuration](/en/admin/configuration).

**Open folder…** under **Working directory** in the **Agent** panel opens a folder for the chat, and **Add folder…** or `/add-dir` adds more. Lyra reads the files of the chat's folders without asking, and relative paths and commands start in the working directory. In **Ask before edits** mode each of her changes to a file there is shown as a diff first, in the panel above the message box and as a diff tab in the workbench. Files outside the chat's folders are asked about by folder, for reading and for changing. A chat under way keeps its working directory; opening another folder starts a new chat.

Every command is shown to you and asked about before it runs. Lyra's layer stops asking only in **Bypass permissions** mode, or when a rule or this chat's permissions cover the command; myTavern's layer asks until you choose **Always allow Lyra** for running commands. A command times out after 120 seconds by default, 600 at most; a command that runs until stopped, such as a dev server, goes into the background, the chat is told when it ends, and TaskStop stops it. On Windows commands run in Git Bash, or in PowerShell when there is no Git Bash. More in [Files and commands](/en/agent/files-and-commands) and [Previews](/en/agent/previews).

## Instruction files and memory

When a chat opens, Lyra reads instruction files named `LYRA.md` as your standing instructions for her. The `LYRA.md` in her home (`storage/lyra/` in the data folder) applies to every chat; the one in the working directory applies to chats that work there, with `AGENTS.md` read when there is no `LYRA.md`, and it takes precedence where the two differ. A `LYRA.md` in a subfolder of the working directory is given to her the first time she reads a file in that subfolder. The `/init` command has her look through the working directory and write this file.

Instruction files are read once when the chat opens; changing one during a chat does not affect that chat.

Lyra also has a memory folder for what a later chat will need and could not find out from the files, such as your preferences, the preset you usually play with, and decisions already made. Each working directory has its own memory, and chats without one share the memory in her home. Its index, `MEMORY.md`, is put into her context when a chat opens. To have her remember or forget something, tell her.
