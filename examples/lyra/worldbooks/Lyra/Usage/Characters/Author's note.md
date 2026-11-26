---
strategy:
  type: selective
---
Purpose: the author's note: text, frequency, position, depth, role, defaults

The author's note is a short instruction that belongs to one chat and is sent with the prompt to steer the story, such as "narrate in the third person" or "it is night now". It is opened from the chat's options menu (Author's Note). With no chat open, only the defaults for new chats can be edited.

## Settings

The note's text may contain macros. Insertion frequency decides how often it is sent: 0 turns it off, 1 sends it with every request, and a larger number n sends it on every nth user message.

Position decides where it goes. "After the main prompt" and "Before the main prompt" place it next to the preset's main prompt. "In chat @ depth", the default, inserts it into the chat history at the chosen depth (4 by default) with the chosen role: system (the default), user or assistant.

These settings are stored in the chat's metadata as note_prompt, note_interval, note_depth, note_position and note_role.

## Defaults

The default author's note sets the text, position, depth and role that new chats start with.

## Related

Worldbook entries can be positioned before or after the author's note (before_author_note and after_author_note) and then go wherever the note goes. A character has a separate note of its own, the Character's Note in Advanced Definitions, which is inserted into every chat with that character.
