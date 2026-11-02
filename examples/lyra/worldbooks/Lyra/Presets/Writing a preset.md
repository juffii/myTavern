---
strategy:
  type: selective
---
Purpose: Writing a roleplay preset from scratch or reworking one: the modules (identity, rules, style, person, length, speaking for the user, chain of thought, output), how to write each, designing switch groups, compatibility with all sorts of cards.

[Modules]
| Module | What it does | Where |
|---|---|---|
| Identity | what role the AI works in (author, narrator, game master) and its relation to the user | the start |
| World rules | general narrative principles: consistent logic, characters with agency, a world that reacts to actions | the start |
| Tone (a switch group) | sweet, angst, heroic, everyday, mystery…… | the start or the end |
| Person (a switch group) | first / second / third person | the end |
| Speaking for the user (a switch group) | whether the AI may speak and act for the user | the end |
| Length (a switch group) | the range of length | the end |
| Style | sentence patterns, what descriptions focus on, banned expressions | the end, or in_chat at depth 0–1 |
| Chain of thought | the steps of analysis before writing | the end (or in_chat at depth 0) |
| Output format | the structure of the reply | the very end |
The closer a demand is to the end (after the chat history, at depth 0), the better the AI follows it; but piling too much at the end crowds out its understanding of the story.

[How to write it]
- Identity: a vivid identity (a name, a personality, a relation to the user, a way of working) brings out a style better than "you are an AI assistant"; but do not let it steal the scene (the AI plays the characters in the story, not this identity).
- Write rules as requirements that can be carried out, not vague adjectives; one per line.
- Switch groups: options in a group share the same structure and differ only in the specific demand; the separator entry says "pick one".
- Working with cards: the preset handles the general "how to write", the card the specific "what to write". Do not hard-code a world or an output tag into the preset.
- The chain of thought and output format must allow for cards with formats of their own (MVU updates, status bars): leave room for the card's output ("after the story, output whatever else the card asks for").

[In the file tree]
- Change a prompt: read_file presets/<name>/<prompt>.txt, then edit_file.
- Add a prompt: write_file presets/<name>/<new prompt>.txt, then put it in place with move_file before.
- Switches: enabled: false in the settings.
- Parameters: presets/<name>/parameters.yaml (see Presets/Parameters and models.md).
- Get agreement before changing the preset the player is using; for large changes, save a copy (a new preset) first and change that.

[Checking]
- preview_prompt a card with this preset to see the final prompt's structure and tokens.
- playtest two or three turns: do style, person and length take effect, and does anything clash with the card's format?
