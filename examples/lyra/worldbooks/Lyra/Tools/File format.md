---
strategy:
  type: selective
---
Purpose: Read before writing files: the file tree, the settings of each kind of file (worldbook entries, regexes, scripts, preset prompts), their defaults, and the tool rules.

[The file tree]
```
characters/<card>/
  character.yaml        name (read-only), creator, version, worldbook (the bound book; a name that does not exist creates an empty book)
  description.txt
  creator_notes.txt     notes for players; not sent to the AI
  greetings/0.txt …     0 is the first message; 1, 2… are alternate greetings
  regex/<name>.txt
  scripts/<name>.js     Tavern Helper scripts; also scripts/<folder>/<name>.js
  variables.yaml        the card's variables (only when not empty)
  legacy/…              personality, scenario, example dialogue and other old fields; read-only
worldbooks/<book>/<entry>.<type>
  <folder>/…/<entry>.<type>   folders nest; they only organize the book (activation and insertion order ignore them)
presets/<preset>/
  parameters.yaml       temperature, context, reply length and other parameters (see Presets/Parameters and models.md)
  <prompt>.txt
workspace/…             your own plain files (scripts, notes); see Tools/Shell and workspace.md
```
A new card: write characters/<card>/character.yaml. A new worldbook: write an entry into worldbooks/<book>/ for a book that does not exist. A new preset: write presets/<new preset>/parameters.yaml (copy_from: <an existing preset> copies one). Whole cards, books and presets cannot be deleted with tools. An entry's extension is its type, part of its name as in a file manager: .txt (plain text, left out of the name), .md, .json, .yaml, .html, .xml. The type tells what the content is; activation and the prompt send it as text all the same. Renaming the file changes the type, and check reports .json and .yaml content that does not parse. .png, .jpg, .webp, .gif are image entries: the picture is kept in mytavern.image (not in the file) and the body is its caption; they activate like any entry, and the picture goes with the user message where the entry is placed (with no position or role of its own), the caption as that message's text. read_file shows the picture; writing the file changes the caption and settings and keeps the picture; a picture the author put in workspace/ becomes an image entry with move_file to worldbooks/<book>/<name>.png. A worldbook folder exists while it has entries: writing an entry into a new folder creates it, and move_file moves an entry to another folder or moves (renames) a whole folder with its entries.

[The file format]
Worldbook entries, regexes, scripts and preset prompts are a settings block between two --- lines, followed by the body. Only the first --- … --- block is settings, so a body may itself start with ---. These kinds of files must have the settings block; with no settings, write the two --- lines anyway.
The settings are YAML in Tavern Helper's object shapes — the same objects getWorldbook, getTavernRegexes and the preset functions give scripts (see Tavern Helper/API - worldbooks and characters.md). Write only values that differ from the defaults; reading shows only those too. Nested objects can be written in block style or as { a: 1, b: 2 }. Quote values with special characters, such as regular expressions, in single quotes (a single quote inside is written twice).

[Worldbook entries] The body is the entry's content.
```
enabled: false                 default true
strategy:
  type: selective              constant | selective | vectorized; always shown. A selective entry is activated only by its keys
  keys: [甲, /regex/i]
  keys_secondary: { logic: and_any, keys: [乙] }     logic: and_any (default) | and_all | not_any | not_all
  scan_depth: 2                default: the global setting
position:
  type: before_character_definition    default; or after_character_definition | at_depth | before_example_messages |
                                         after_example_messages | before_author_note | after_author_note | outlet
  role: system                 system (default) | user | assistant; only for at_depth
  depth: 4                     only for at_depth; default 4
  order: 100                   within one position, larger comes later
probability: 100
recursion: { prevent_incoming: true, prevent_outgoing: true, delay_until: 1 }
effect: { sticky: 0, cooldown: 0, delay: 0 }
group: <name>   groupWeight: 100   groupOverride: true
caseSensitive / matchWholeWords / useGroupScoring: true or false (left out: the global setting)
ignoreBudget: true   outletName: <name> (for position.type: outlet)
lifecycle: persistent          single_turn (default) | persistent; for constant entries at depth and for selective entries
other: { <raw field>: <value> }   raw ST fields none of the above covers
```
- recursion.prevent_incoming: other entries' text cannot activate this one (ST's excludeRecursion); prevent_outgoing: this entry's text activates no other (preventRecursion).
- In myTavern a selective entry is always inserted at depth 0 (after this turn's user input): only position.role and lifecycle matter for it; position.type and depth do not (except outlet).
- A constant entry whose text changes every turn (EJS reading variables, random or time macros) goes at depth 0: position: { type: at_depth, depth: 0 }. See Basics/Prompt order and insertion positions.md, on the cache.
Example:
```
---
strategy:
  type: constant
position:
  type: at_depth
  depth: 0
  order: 10
recursion:
  prevent_incoming: true
  prevent_outgoing: true
---
<status_current_variable>
…
</status_current_variable>
```

[Regexes] The body is the replacement (it may use $1, {{match}} and macros).
```
find_regex: '/expression/flags'          required
source: { ai_output: true }              required; keys: ai_output | user_input | slash_command | world_info | reasoning
destination: { display: true, prompt: false }    required:
    display only = what is shown; prompt only = what is sent to the AI; both = both;
    neither = the saved message text itself is rewritten, for good
min_depth: 0   max_depth: 2                0 is the last message
trim_strings: [text]   run_on_edit: false (default true)   substitute_regex: raw | escaped (default none)   enabled: false
```

[Scripts] The body is the code. Settings: enabled: false; info: <text>; button: { enabled: false (hides the button bar), buttons: [a name, { name: <name>, visible: false }] }.

[Preset prompts] The body is the prompt.
Settings: role: system | user | assistant (default system); position: { type: relative | in_chat, depth, order } (default relative; depth and order apply to in_chat); enabled: false; lifecycle: persistent.
Markers — chatHistory, worldInfoBefore, worldInfoAfter, charDescription, charPersonality, scenario, personaDescription, dialogueExamples — show as marker: <id>. They hold a place, have no body, cannot be created, and can only be reordered and switched on or off.

[character.yaml, variables.yaml] Plain YAML with no --- block. Greetings, description.txt and creator_notes.txt are plain text.

[Tool rules]
- Replacing or editing an existing file requires reading it with read_file first, unchanged since; otherwise it is refused, and you read it again. An empty file can be written directly.
- Saving runs quick checks and returns what they find; when the settings were normalized, the result shows the settings block as saved, and later edit_file calls go by that.
- A wrong setting (an unknown key, a bad value) is refused with the valid choices.
- In a book with many entries, filter with list_files match and look inside with search.
- Regexes, scripts and preset prompts run in list order: move them with move_file before. A worldbook entry's insertion order is position.order, not its place in the list.
- Changes to the scripts running in this chat (Lyra's own) take effect after the current reply; with a syntax error they are not saved.
