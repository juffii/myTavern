---
strategy:
  type: selective
---
Purpose: presets: the prompt list, markers, positions, utility prompts, saving and importing, regexes and scripts in a preset

A preset (a Chat Completion preset) decides what is sent and how: the list of prompts in order and the request parameters. The character card provides the content, and the preset provides the frame around it, so the same character card can behave quite differently under another preset. Presets are edited in AI Response Configuration on the top bar.

The preset in use applies to every chat until another is chosen, from the dropdown at the top of the panel or with /preset <name>. Changes made in the panel are saved to the preset file automatically. The buttons next to the dropdown save the preset under a new name, rename, import, export, delete and restore it.

## The prompt list

The prompt list shows the preset's prompts in order, each with a switch, and the total token count. Prompts are reordered by dragging and edited with the pencil button. Insert prompt adds one of the preset's unused prompts back into the list, and New prompt creates one. The whole list can be exported and imported on its own.

Each prompt has a name, a role (system, user or AI assistant), its content, and a position. A Relative prompt is sent in list order, before or after the chat history depending on where it sits. An "In-chat @ Depth" prompt is inserted into the chat history at a depth, with an order value and a lifespan of single turn or persistent (Usage/Prompts/How the prompt is assembled.md). Triggers can limit a prompt to certain generation types.

Some entries in the list are not ordinary prompts. Main Prompt and Post-History Instructions are prompts a character card can override. Chat History, World Info (before), World Info (after), Char Description, Char Personality, Scenario, Persona Description and Chat Examples are markers: they have no text of their own, mark where that content goes, and can only be moved or switched off. A marker that is switched off sends nothing of its content.

## Utility prompts

The utility prompts cover special situations: the impersonation prompt, the continue prefill and postfix, the assistant prefill (for Claude), the scenario and personality format templates, and the text sent when the input box is empty. Squash system messages and Character Names Behavior are set here too.

## Regexes and scripts in a preset

A preset can carry its own regexes (the preset scope in Extensions/Regex.md) and Tavern Helper scripts. Both are active while the preset is in use.

## Storage

Presets are JSON files in data/default-user/OpenAI Settings. SillyTavern's presets are read from its own folder; changing one in myTavern saves a copy in myTavern's library.
