# Tavern Helper and Prompt Template

Tavern Helper (repository name JS-Slash-Runner) and Prompt Template (repository name ST-Prompt-Template) are two third-party extensions widely used in the SillyTavern community. myTavern does not ship them and does not modify them: as in SillyTavern, they are installed from their Git repositories and run unmodified. This page covers installing them, what each is for, what myTavern provides so they work, and what to know when using them in myTavern.

## Installing

Open the **Extensions** drawer, click **Manage extensions**, then **Install extension**, and install each of these two addresses:

```
https://github.com/N0VI028/JS-Slash-Runner
https://github.com/zonde306/ST-Prompt-Template
```

Installing needs Git. Both extensions load as soon as they are installed; afterwards you check for updates, update or delete them in the extension manager. Tavern Helper's own update function calls SillyTavern's extension update endpoint, which myTavern answers as well. The details of installing and managing are in [Installing and managing extensions](/en/extensions/installing).

## What they are for

Tavern Helper lets character cards, presets and global scripts run JavaScript in the page: scripts can be bound to a character card or preset and load with it, and messages can render complete front-end interfaces (status bars, panels, mini games and so on). Through its `TavernHelper` interface scripts read and change chat messages, variables, worldbooks, presets and character cards, or start generations. Many character cards with interfaces or variable systems depend on it.

Prompt Template evaluates EJS templates (the `<% %>` syntax) when the prompt is built, so that the content of worldbook entries, preset prompts and messages can change with variables and conditions, and it provides the `EjsTemplate` interface.

How to use them, how to write scripts and their API are described in their own documentation; this site does not repeat it.

## The environment myTavern provides

These extensions expect SillyTavern's environment, and myTavern provides the same environment in its own page:

The page globals are SillyTavern's, including jQuery, toastr, lodash, YAML, zod, showdown, DOMPurify, highlight.js and the `SillyTavern` object; `SillyTavern.getContext()` has every key of SillyTavern's context. The SillyTavern modules extensions import by relative path (`script.js`, `scripts/extensions.js`, `scripts/world-info.js` and so on) are answered by myTavern, exporting the same names as SillyTavern 1.19.0, backed by myTavern's implementation.

SillyTavern's events (`eventSource` and `event_types`) fire at the corresponding moments with the same data; slash commands and STscript, macros, and the custom macros extensions register are all available. The SillyTavern server endpoints these extensions call directly are answered by myTavern too, such as reading and saving character cards (including SillyTavern's character edit form), chats, worldbooks, presets, settings, persona avatars and extension updates.

Generation goes through myTavern's own prompt assembly and connection: Tavern Helper's `generate` and `generateRaw` use the same preset, worldbooks and regexes as sending a message normally. The global regex list is SillyTavern's `extension_settings.regex`, so the filter regex Prompt Template adds for the duration of a generation works as usual. The global worldbook settings and the Author's Note have the same controls as in SillyTavern, so the ways Tavern Helper changes worldbook settings and reads a chat's Author's Note work.

## Character card scripts and front-end interfaces in messages

Tavern Helper's character card scripts are stored in the card's data under `extensions.tavern_helper` and are kept when you import, export or edit the card in myTavern. Whether a card's scripts are enabled is asked and remembered by Tavern Helper itself.

Tavern Helper runs the front-end interfaces in messages and its scripts in frames (iframes) inside the page. myTavern puts a short prelude before the code of every same-origin frame, so that the frame's requests to myTavern get the same permission checks as the page's own: while the AI is calling a tool, reading or changing character cards, worldbooks and presets asks you first; at other times nothing changes. Tools a Tavern Helper script registers for the AI are attributed, in the permission settings, to the character card, preset or script they come from. See [Permissions](/en/agent/permissions).

## What to know in myTavern

The tools of Lyra, the assistant built into myTavern, are a Tavern Helper script, so Tavern Helper must be installed before you use Lyra; see [Lyra](/en/lyra/overview).

Keep `performance.lazyLoadCharacters` in `config.json` at its default, `false`. When it is on, character cards that have not been opened hold only the fields the character list needs; Tavern Helper saves a changed character card based on its list entry, so a card that was never opened could lose its description and other content. The configuration keys are described in [Configuration](/en/admin/configuration).

Safe mode, entered by adding `?safemode` to the address, skips every third-party extension, these two included. The tab the agent opens to play-test character cards is also in safe mode but keeps Tavern Helper and Prompt Template, so that cards' scripts, front-end interfaces and templates run as usual; see [Playtesting](/en/lyra/playtesting).

The settings panels of both extensions are in the **Extensions** drawer, where they are in SillyTavern. When loading fails, follow the section "When an extension fails to load" in [Installing and managing extensions](/en/extensions/installing). A browser console warning containing `is not available in myTavern` means the extension used a SillyTavern function myTavern does not implement yet; you can report it, with the error, in myTavern's GitHub repository.
