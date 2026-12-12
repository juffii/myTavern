---
strategy:
  type: selective
---
Purpose: read before writing files: the file tree and every kind of file's settings and defaults

## The file tree
```
characters/<name>/
  character.yaml            name (read-only), creator, version, worldbook
  description.txt
  creator_notes.txt
  greetings/<n>.txt         0 is the first message, 1… the alternate greetings; numbered without gaps
  regex/<name>.txt          the character's scoped regexes, in order
  scripts/<name>.js         Tavern Helper scripts; scripts/<folder>/<name>.js inside a script folder
  variables.yaml            Tavern Helper's character variables; only listed when not empty
  legacy/                   read-only: personality.txt, scenario.txt, example_dialogue.txt, system_prompt.txt,
                            post_history_instructions.txt, character_note.txt
worldbooks/<book>/[<folder>/…/]<entry>.<type>
presets/<preset>/
  parameters.yaml
  <prompt>.txt              in the preset's order
D:/…, /home/…               files on disk, by absolute path; relative paths from the working directory (Lyra/Files and commands.md)
```
- A new character: write characters/<name>/character.yaml. worldbook names the bound book; a name that does not exist creates an empty book.
- A new worldbook: write an entry into worldbooks/<new book>/. A folder exists while it holds entries; Move moves entries and whole folders.
- A new preset: write presets/<new>/parameters.yaml; with copy_from: <preset> it starts as a copy of that preset, else with only the markers.
- Whole character cards, worldbooks and presets cannot be deleted with the tools; parameters.yaml and markers cannot be deleted either.
- An entry's extension is its type: .txt (plain, left off the title), .md, .json, .yaml, .html, .xml; .png, .jpg, .webp, .gif are picture entries (Usage/World Info/Folders, entry types and images.md). A picture entry's file is its caption and settings; writing it keeps the picture. Move of a picture on disk to worldbooks/<book>/<name>.png makes a picture entry.

## Settings blocks
Entries, regexes, scripts and preset prompts are a settings block between two --- lines, then the body. Only the first block counts, so a body may start with ---. The block is required, empty or not.
The settings are YAML shaped like Tavern Helper's objects (Extensions/Tavern Helper/Worldbooks.md, Regexes.md, Presets.md). Only values that differ from the defaults are written, and reading shows only those. An unknown key or a wrong value is refused with the valid choices. Saving may normalize the block; the result then shows it as saved.

## Worldbook entry
The body is the content.
| Key | Values | Default |
|---|---|---|
| enabled | true, false | true |
| strategy.type | constant, selective, vectorized | always shown |
| strategy.keys | list of text or /regex/flags | none |
| strategy.keys_secondary | { logic: and_any \| and_all \| not_any \| not_all, keys: [...] } | and_any, none |
| strategy.scan_depth | a number, or same_as_global | same_as_global |
| position.type | before_character_definition, after_character_definition, at_depth, before_example_messages, after_example_messages, before_author_note, after_author_note, outlet | before_character_definition |
| position.role | system, user, assistant (at_depth) | system |
| position.depth | a number (at_depth) | 4 |
| position.order | a number | 100 |
| probability | 0–100 | 100 |
| recursion | { prevent_incoming, prevent_outgoing: true/false, delay_until: a number } | off |
| effect | { sticky, cooldown, delay: numbers of messages } | none |
| lifecycle | single_turn, persistent | single_turn |
| group, groupWeight, groupOverride | inclusion group, weight, prioritize | '', 100, false |
| caseSensitive, matchWholeWords, useGroupScoring | true, false, or left out for the global setting | global |
| ignoreBudget, outletName | true/false; the outlet's name | false, '' |
| other | { <ST field>: value }: raw ST fields none of the above covers | |
Selective entries go at depth 0 in myTavern whatever position says, except outlet (Usage/Prompts/How the prompt is assembled.md).

## Regex
The body is the replacement.
| Key | Values | Default |
|---|---|---|
| find_regex | '/expression/flags' (single-quoted) | required |
| source | { user_input, ai_output, slash_command, world_info, reasoning: true } | required |
| destination | { display: bool, prompt: bool }: display only, prompt only, both, or neither (rewrites the message) | required |
| trim_strings | list | none |
| min_depth, max_depth | numbers (0 is the latest message; min_depth may be -1) | none |
| run_on_edit | true, false | true |
| substitute_regex | none, raw, escaped | none |
| enabled | true, false | true |
| other | raw ST fields | |

## Script
The body is the code.
| Key | Values | Default |
|---|---|---|
| enabled | true, false | true |
| info | text shown in the script library | '' |
| button | { enabled: false (hides the bar), buttons: [name, or { name, visible: false }] } | enabled, none |
A rewritten script keeps its id and data.

## Preset prompt
The body is the prompt.
| Key | Values | Default |
|---|---|---|
| role | system, user, assistant | system |
| position | { type: relative \| in_chat, depth, order } | relative; depth 4, order 100 |
| enabled | true, false | true |
| lifecycle | single_turn, persistent (in_chat) | single_turn |
| other | raw ST fields (system_prompt, forbid_overrides, injection_trigger…) | |
Markers (chatHistory, worldInfoBefore, worldInfoAfter, charDescription, charPersonality, scenario, personaDescription, dialogueExamples) show as marker: <id>, have no body, and can only be moved, enabled or disabled.

## parameters.yaml
Plain YAML, no settings block. Keys: temperature, top_p, top_k, frequency_penalty, presence_penalty, openai_max_context, openai_max_tokens, stream_openai, reasoning_effort (auto, min, low, medium, high, max), show_thoughts, squash_system_messages, names_behavior, seed; copy_from only when creating. What each does: Usage/Prompts/Preset parameters.md.

## character.yaml and variables.yaml
Plain YAML, no settings block. character.yaml: name, creator, version, worldbook. variables.yaml: Tavern Helper's character variables as key: value pairs.
