---
strategy:
  type: selective
---
Purpose: what Tavern Helper is, its panels, the API globals, which page covers what, its macros

Tavern Helper (JS-Slash-Runner, https://github.com/N0VI028/JS-Slash-Runner) is a third-party extension that runs JavaScript in iframes, both as background scripts and as interactive interfaces inside messages. It gives that code an API over the chat, variables, worldbooks, character cards, presets, regexes and generation. Its official documentation is at https://n0vi028.github.io/JS-Slash-Runner-Doc/; this docs follows version 4.12.

## Its panels

Tavern Helper's settings are under Extensions → Tavern Helper. The renderer turns code blocks in messages into iframes (Extensions/Tavern Helper/Frontend UIs.md) and has display options, such as collapsing code blocks. The script library holds global, preset and character scripts (Extensions/Tavern Helper/Scripts.md). The toolbox contains a prompt viewer that shows the prompt actually sent, a variable manager for viewing and editing every type of variable, a log viewer for the console output of scripts and interfaces, and an audio player. There are also a few tweaks to SillyTavern's page.

## The API

Inside scripts and message iframes, every Tavern Helper function is a global, such as getVariables, eventOn or generate, together with tavern_events, iframe_events and the libraries listed in Extensions/Tavern Helper/Other functions.md. Outside them, in other extensions or the browser console, the same functions are on window.TavernHelper.

The functions are described by subject:

| Page | Covers |
|---|---|
| Variables.md | the variable types and functions |
| Messages.md | reading, creating, changing and deleting messages |
| Worldbooks.md | worldbooks, their entries and which books are bound where |
| Characters and personas.md | character cards and personas |
| Presets.md | presets and their prompts |
| Regexes.md | SillyTavern's regexes |
| Generation and injection.md | generate, generateRaw, injectPrompts and custom macros |
| Events.md | listening to and emitting events |
| Other functions.md | slash commands, audio, files, importing, extensions, versions, shared globals and helpers |

Some functions are marked deprecated by Tavern Helper, such as getLorebooks, getLorebookEntries, setChatLorebook and the other …Lorebook… functions, and eventOnButton. They still work, but each has a replacement.

## Macros it adds

Tavern Helper adds macros that read its variables: {{get_message_variable::path}}, {{format_message_variable::path}} and {{format_message_variable_quoted::path}}, and the same with chat, character, preset or global in place of message (Extensions/Tavern Helper/Variables.md).
