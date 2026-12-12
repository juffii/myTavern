# Regex and Quick Replies

Regex scripts find and replace text before a message is displayed or before it is sent to the model; Quick Replies turn frequently used text and commands into buttons above the input box. Both are in the **Extensions** drawer of the top bar, and their file formats are the same as SillyTavern's, so existing regex scripts and Quick Reply sets can be imported as they are. This page covers their fields and how to manage them, and briefly introduces the slash commands Quick Replies rely on.

## The three scopes of regex scripts

The **Regex** panel has three groups of scripts, which differ in where they are saved and what they apply to.

| Scope | Saved in | Applies when |
|---|---|---|
| Global Scripts | Local settings | Applies to all characters and presets |
| Preset Scripts | The preset file | Applies while that preset is in use, and the switch beside this group's title must be on |
| Scoped Scripts | The character card | Applies in chats with that character, and the switch beside this group's title must be on |

Preset and scoped scripts are distributed with presets and character cards and come from other people, so they do not run by default. The switch is remembered per preset and per character: allowing one character's scoped scripts does not affect other characters.

When a piece of text is processed, the scripts run in the order global, preset, scoped; within each group they run from top to bottom of the list, each script passing its result to the next. Drag the handle on the left of a script to change its order within the group.

## Script fields

Click **New Global Scripts**, **New Preset Scripts** or **New Scoped Scripts**, or click the pencil icon of an existing script, to open the editing window.

| Field | Notes |
|---|---|
| Script Name | The name shown in the list |
| Save to | The scope the script belongs to. Changing it moves the script to another group |
| Find Regex | Written in the form `/expression/flags`, or as the bare expression |
| Replace With | The replacement text. `{{match}}` or `$0` stands for the whole match, `$1`, `$2` for capture groups, and `$<name>` for a named capture group. Empty means the match is deleted. Macros can be used |
| Trim Out | One piece of text per line. These are removed from the capture groups' content before it is put into the replacement |
| Affects | Which text the script processes: User Input, AI Output, Slash Commands (text written into the chat by slash commands), World Info (entry content), Reasoning (the chain of thought) |
| Disabled | Keeps the script without running it |
| Only Format Display, Only Format Prompt | Decide at which stage the script runs; see the next section |
| Run On Edit | Also runs this script after a message is edited by hand |
| Macros in Find Regex | Whether macros in the find expression are substituted first: not substituted, substituted as is, or substituted with regex special characters escaped |
| Min Depth, Max Depth | Only processes messages whose depth is in this range. 0 is the latest message, counting up one by one going back. Empty or -1 means no limit |

The **Test** area at the bottom of the window lets you enter some text and see the current expression's replacement at once, without saving.

## Stages

The same script can act at three different stages, decided by the two options **Only Format Display** and **Only Format Prompt**.

With neither checked, the script changes the message text directly: user input is processed when sent, AI output when received, and the changed text is saved in the chat history. From then on, what you see and what is sent to the model are both the replaced content.

With **Only Format Display** checked, the original text in the chat history stays unchanged and the replacement happens only when the message is displayed. This is often used to render markup output by the model as interface elements, or to hide parts you do not want to see.

With **Only Format Prompt** checked, neither the original text nor the display changes; only the content sent to the model is replaced when the request is assembled. Scripts that affect **World Info** run only at this stage, so this option must be checked for them to take effect.

With both checked, the script applies to both the display and the prompt, and the original text in the chat history still stays unchanged. Depth limits apply to both the display and the prompt stage.

## Managing scripts

**Import** first asks which group to import into, then for one or more JSON files. A file can hold a single script or an array of scripts, and existing scripts are not overwritten. The ellipsis button on the right of each script has move up, move down, duplicate, export and move to another scope; exported files are named like `regex-script name.json`.

With **Bulk Edit** on, a checkbox appears before each script, and the selected scripts can be enabled, disabled, moved, exported or deleted together.

**Regex Presets** saves a set of switches and an order: which scripts are enabled and in what sequence. It does not save the content of the scripts. Use it to switch quickly between several combinations, for example a set of regex scripts for each preset. When the current state differs from the selected regex preset, **Modified** shows beside the title.

The **Debugger** is for working out the combined result of several scripts. Choose what the scripts affect, the processing stage and the message depth, enter some text and run it; it lists, in actual order, the text before and after each script, as well as the scripts that were skipped and why.

## Quick Replies

Quick Replies are a row of buttons above the input box. A button holds a piece of text or a slash command script starting with `/`. When the button is clicked, text is sent as a user message, and a script is run.

The button bar appears only after **Enable Quick Replies** is checked in the **Quick Reply** panel of the **Extensions** drawer. **Combine Quick Replies** puts the buttons of several sets in one row, and **Show Popout Button (on Desktop)** adds a button that pops the button bar out into a floating window.

Buttons are managed in sets. For a set to be shown, it has to be added to one of these three lists:

- **Global Quick Reply Sets**: shown in all chats.
- **Chat Quick Reply Sets**: shown only in the current chat.
- **Character Quick Reply Sets (Private)**: shown in chats with the current character, recorded in the local settings.

The **Buttons** checkbox after each set in a list only controls whether its buttons are shown; with it unchecked, the set's auto-execution still works.

The **Edit Quick Replies** area maintains the sets themselves: new, rename, duplicate, delete, plus **Import set** and **Export set**. A set has a few options of its own:

| Option | Notes |
|---|---|
| Disable Send (Insert Into Input Field) | Clicking a button fills the text into the input box instead of sending it |
| Place Quick Reply Before Input | When joined with text already in the input box, the Quick Reply's text goes first |
| Inject user input automatically | Clicking a button takes the text already in the input box along with it. When unchecked, the `{{input}}` macro can mark where that text goes |
| Color, Only use color as border accent | The colour of this set's buttons |

Each Quick Reply in a set has a label and content, which can be changed directly in the list. The pencil icon opens the full editing window, where you can also set the title (the tooltip on hover), an icon, whether it is invisible, and the auto-execute options below.

| Option | When it runs |
|---|---|
| Execute on startup | When the myTavern page finishes loading |
| Execute on user message | When a user message is displayed |
| Execute on AI message | When an AI reply is displayed, except the first message |
| Execute on chat change | When a chat is opened or switched |
| Execute on new chat | When a new chat is created |
| Execute before generation | Before each generation starts |
| Automation ID | When a World Info entry with the same automation ID activates |
| Prevent auto-execute when triggered by another QR | While this Quick Reply runs, no other auto-execution is triggered |

A Quick Reply marked **Invisible (auto-execute only)** shows no button and is triggered only at the times above. **Context Menu** can attach other sets to a button, popping up as a menu when the button is right-clicked. A single Quick Reply can also be exported, imported, copied to the clipboard or transferred to another set.

The script editor in the editing window has syntax highlighting and command completion. The **Test and debug** area below it can run the script directly, or step through it with breakpoints set and show the result of each step.

## Slash commands

myTavern supports SillyTavern's slash commands and the STscript scripting language. Input starting with `/` sent from the chat input box is run as a command instead of being sent to the model. Several commands are joined with `|`, each passing its result to the next.

After typing `/`, a completion list pops up with the available commands and arguments; how completion is shown is adjusted in **AutoComplete Settings** in the **User Settings** drawer. These two commands show help:

```
/help
/help command-name
```

The first lists all commands; the second shows the arguments and description of one command, and can also be written as `/?`. Extensions can register their own commands, such as the Context Manager's `/compact` and Quick Reply's `/qr-list`, used the same way as built-in commands. For more of what character cards and extension scripts can do, see [Tavern Helper and Prompt Template](/en/extensions/tavern-helper).
