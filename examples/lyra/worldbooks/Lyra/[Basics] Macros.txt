---
strategy:
  type: selective
---
Purpose: Common ST macros and Tavern Helper's variable macros (format_message_variable and the like), and what to watch for.

[What macros are]
A macro is placeholder text of the form {{name}}, replaced with real content when shown and sent. Descriptions, greetings, worldbooks, presets and regex replacements can all use them. Macro values take part in worldbook key scanning.

[Common ST macros]
- {{user}} or <user>: the player's name. {{char}} or <char>: the character card's name.
- {{lastUserMessage}}, {{lastCharMessage}}: the last user input / AI reply.
- {{random::甲::乙::丙}}: one at random; {{pick::甲::乙}}: one, fixed within the chat.
- {{roll::1d20}}: a dice roll.
- {{time}}, {{date}}, {{weekday}}, {{idle_duration}}: real-world time.
- {{newline}}: a line break. {{trim}}: removes the empty lines around it. {{// comment}}: outputs nothing.
- {{getvar::name}}, {{setvar::name::value}}: ST's own chat variables (not the same thing as MVU's stat_data).

[Tavern Helper's variable macros]
- {{get_message_variable::path}}: the value at path in the latest message's variables; objects come out as one line of JSON.
- {{format_message_variable::path}}: the same, but objects come out as YAML, and multi-line content is indented to match the macro's line — made for variable lists:
```
世界:
  {{format_message_variable::stat_data.世界}}
```
- Replace message with chat, character, preset or global to read that kind of variable, such as {{get_chat_variable::path}}.
- Keys starting with $ in the path are left out by these two macros (for variables hidden from the AI).

[Watch for]
- Do not use macros in variable or entry names (for example a variable called {{user}}的好感度): the paths and keys would change with the player's name and be very hard to handle. Use a fixed name such as 主角, and write <user> in the content where needed.
- Macros are expanded after prompt templates (EJS); in EJS, read variables with getvar directly instead of building macro strings.
- When the AI should see a macro as written (in a card-writing tutorial, for example), prompt templates and Tavern Helper's macros replace it anyway — keep that in mind in text written for the AI.
