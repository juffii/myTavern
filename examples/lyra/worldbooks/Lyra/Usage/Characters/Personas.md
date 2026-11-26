---
strategy:
  type: selective
---
Purpose: personas: description position, locking to chats or characters, default, persona lorebook, backups

A persona is who the user plays in a chat: a name, an avatar and a description. The name is what {{user}} stands for in character cards, worldbooks and presets, and the description tells the AI who the user is. Personas are managed in Persona Management on the top bar, where they can be created, renamed, duplicated, deleted and given new avatars. A character can also be turned into a persona from its menu (Convert to Persona).

## The persona description

The description is sent to the AI according to its Position setting. With "In Story String / Prompt Manager" it goes where the preset puts the Persona Description marker, usually near the character's definition. With "In-chat @ Depth" it is inserted into the chat history at the chosen depth and role, like an author's note. With "None" it is not sent at all. The token count under the description shows how much it adds to every request.

## Which persona a chat uses

Clicking a persona makes it the current one for the chat that is open. To make the choice stick, a persona can be locked to the current chat or to the current character with the lock buttons: a locked chat or character switches to that persona whenever it is opened. The persona's Connections list shows the characters it is locked to. If "Allow multiple persona connections per character" is on and several personas are locked to one character, a popup asks which one to use.

A persona can also be made the default, which new chats use when no lock applies. Under Global Settings, "Auto-lock a chosen persona to the chat" locks whatever persona is picked in a chat, and "Show notifications on switching personas" reports each automatic switch.

Renaming happens only going forward: messages the user already sent keep the old name. "Set user name for all messages" renames every user message in the current chat to the current persona.

## Persona lorebook

A worldbook can be linked to a persona with the book button. It is then active in every chat while that persona is in use, alongside the global, character and chat worldbooks (Usage/World Info/Entries and activation.md).

## Backups

Backup saves all personas, with their descriptions and settings, to a file, and Restore reads such a file back.
