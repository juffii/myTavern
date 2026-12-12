---
strategy:
  type: selective
---
Purpose: every macro: names, chat, time, randomness, variables, formatting, conditionals

Macros are placeholders in double braces, such as {{user}} or {{random::a::b}}, that are replaced with their value when a prompt is built and when a message is displayed. They work in character card fields, greetings, worldbook entries, preset prompts, the author's note, regex replacements, Quick Replies and STscript. Macro names are not case-sensitive.

Arguments follow the name after a double colon: {{name::argument::argument}}. The older forms SillyTavern accepts work too, such as {{random:a,b}} and {{roll 1d20}}. Macros can be nested, as in {{setvar::a::{{getvar::b}}}}, and are evaluated from left to right, so a {{setvar}} affects every macro after it in the same text. A macro myTavern does not know is left in place, so that Tavern Helper's macros can still replace it.

When Prompt Template is installed, its templates run after macros have been expanded: a template can read a macro's result, but text a template outputs is not expanded as a macro (Extensions/Prompt Template/Templates.md).

## Names and character card fields

{{user}} is the persona's name and {{char}} the character's; the old forms <USER> and <BOT> work too. In group chats, {{group}} lists the members, {{groupNotMuted}} the unmuted ones, {{charIfNotGroup}} is the character's name outside groups, and {{notChar}} everyone except the current speaker. The character card's fields are available as {{description}}, {{personality}}, {{scenario}}, {{persona}} (the persona description), {{mesExamples}} and {{mesExamplesRaw}}, {{charPrompt}}, {{charInstruction}}, {{charDepthPrompt}}, {{creatorNotes}}, {{charFirstMessage}} and {{charVersion}}. Inside a character's prompt override, {{original}} is the preset's own text.

## Chat and model

{{lastMessage}}, {{lastUserMessage}} and {{lastCharMessage}} are the texts of the latest messages; {{lastMessageId}}, {{lastSwipeId}}, {{currentSwipeId}} and {{firstIncludedMessageId}} are numbers. {{input}} is what is in the input box, {{idle_duration}} how long since the user's last message, and {{lastGenerationType}} the kind of the last generation. {{model}}, {{systemPrompt}}, {{maxPrompt}}, {{maxContext}} and {{maxResponse}} describe the connection and preset, {{isMobile}} the device, and {{hasExtension::name}} whether an extension is active.

## Time

{{time}}, {{date}}, {{weekday}}, {{isotime}} and {{isodate}} give the current time and date. {{time_UTC::+8}} is the time at a UTC offset, {{datetimeformat::YYYY-MM-DD HH:mm}} formats the current time, and {{timeDiff::a::b}} describes the difference between two times.

## Randomness

{{random::a::b::c}} picks one of the choices each time it is evaluated. With the comma form, {{random:a,b,c}}, a literal comma is written \,; when :: is used, commas belong to the choices. A single argument such as {{random:A|B|C}} is one choice, the text "A|B|C". {{pick::a::b}} also picks one, but the same one every time for that place in the chat. {{roll::1d20}} or {{roll::2d6+3}} rolls dice.

## Variables

Macros read and write SillyTavern's chat variables, saved in the chat, and global variables, shared by all chats. These are the same variables STscript's /setvar and /getvar use.

| Chat variables | Global variables |
|---|---|
| {{getvar::name}}, {{setvar::name::value}} | {{getglobalvar::name}}, {{setglobalvar::name::value}} |
| {{addvar::name::value}}, {{incvar::name}}, {{decvar::name}} | {{addglobalvar::…}}, {{incglobalvar::…}}, {{decglobalvar::…}} |
| {{hasvar::name}}, {{deletevar::name}} | {{hasglobalvar::…}}, {{deleteglobalvar::…}} |
| shorthand {{.name}}, {{.name += 1}}, {{.name = value}} | shorthand {{$name}} and the same operators |

Tavern Helper adds macros for its own variables, such as {{get_message_variable::path}} and {{format_message_variable::path}} (Extensions/Tavern Helper/Variables.md). It evaluates them in the prompt's messages when a request is made; in tool calls and tool results they stay as written.

## Formatting and conditionals

{{newline}} and {{space}} insert a line break and a space, {{trim}} removes the blank lines around it, {{noop}} and {{// comment}} produce nothing, {{reverse::text}} reverses text, and {{outlet::name}} inserts an outlet entry's content.

{{if condition}}…{{else}}…{{/if}} keeps one of two parts. The condition is a macro's value or a variable shorthand; it counts as false when it is empty or is false, off, 0, no, null or undefined.
