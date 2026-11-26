---
strategy:
  type: selective
---
Purpose: where things are: top bar panels, welcome page, chat menus, debugging views

myTavern's interface follows SillyTavern's layout: a row of panels along the top, the chat in the middle, and the input box at the bottom.

## The top bar

Each icon on the top bar opens a panel. From left to right:

| Panel | What it holds |
|---|---|
| AI Response Configuration (sliders) | the preset in use: its prompt list and order, sampling parameters, utility prompts (Usage/Prompts/Presets.md) |
| API Connections (plug) | the provider, address, API key and model, and connection profiles (Usage/Connections/API connections.md) |
| AI Response Formatting (A) | custom stopping strings, Start Reply With, and reasoning formatting (Usage/Connections/Reasoning and thinking.md) |
| Agent (wrench) | tool calling, permissions, the tool call limit, web search, undoing tool changes (Usage/Agent/) |
| World Info (book) | worldbooks with their folders and entries, global worldbooks, activation settings (Usage/World Info/) |
| User Settings | UI language, theme and colors, custom CSS, Send on Enter, how many messages to load (Usage/Settings and appearance.md) |
| Backgrounds | chat backgrounds |
| Extensions (cubes) | the settings of every extension, and Manage extensions for installing and removing them (Extensions/) |
| Persona Management | the user's personas (Usage/Characters/Personas.md) |
| Character Management | the character list, each character card's fields, and groups (Usage/Characters/) |

## The welcome page

With no chat open, the welcome page shows the recent chats (pinned ones first; they can be renamed and deleted there), a Temporary Chat button, and shortcuts to API Connections, Character Management and Extensions. Any character can be made the welcome page assistant from its menu.

## The chat

Pressing Enter sends a message (configurable with Send on Enter), and a line starting with / runs slash commands instead. The wand menu to the left of the input box holds extension actions such as the Data Bank, attaching files, generating images and Quick Replies. The menu at the far left holds chat actions: start a new chat, manage chat files, the author's note, regenerate, continue, impersonate, delete messages, and close the chat.

AI messages have arrows for swiping between alternate replies. Every message can be edited and has a menu with branch, checkpoint, hide from the AI, copy and delete; AI messages also have a Prompt button that shows what was sent for that reply. Above the input box, Context Manager's status bar shows how full the context is and the predicted prompt cache. Approval prompts for tool calls appear in the same place, and tool calls show inside AI replies in the style chosen in the Agent panel.

## Seeing what happens

Three views help when something does not behave as expected. A reply's Prompt button shows each part of the request with its token count, the raw request, and how it differs from the previous one. A worldbook entry's Activation log explains why the entry did or did not activate (Usage/World Info/Activation log.md). When Tavern Helper is installed, its own prompt viewer, variable manager and log viewer are available too (Extensions/Tavern Helper/Overview.md).
