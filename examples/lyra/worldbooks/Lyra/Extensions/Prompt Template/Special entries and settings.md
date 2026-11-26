---
strategy:
  type: selective
---
Purpose: [GENERATE], [RENDER], [InitialVariables] and @INJECT entries, @@ decorators, preloading, the settings, /ejs

Besides running templates, Prompt Template gives some worldbook entries special jobs: adding text at exact places in the prompt or in displayed messages, providing initial variables, or running before the worldbook scan. An entry gets such a job through its title or through decorator lines at the start of its content. Special entries are handled by Prompt Template itself and are not sent by SillyTavern as ordinary entries.

## Enabled or disabled

An entry is special when its title starts with [GENERATE…], [RENDER…], [InitialVariables] or @INJECT, or its content starts with @@generate_…, @@render_… or @@initial_variables. With the setting "Treat disabled GENERATE/RENDER/INJECT entries as enabled", which is on by default, these entries work only while they are disabled in the worldbook, so that SillyTavern does not also send them. With the setting off, they work only while enabled. @@always_enabled makes one entry work either way.

## Entries by title

| Title | Where the content goes |
|---|---|
| [GENERATE:BEFORE], [GENERATE:AFTER] | at the start or the end of the whole prompt. BEFORE works only for constant entries; AFTER for constant and keyword entries |
| [GENERATE:n:BEFORE], [GENERATE:n:AFTER] | at the start or the end of the nth message sent, counting from 0 |
| [GENERATE:REGEX:pattern] | before each message that matches the pattern (ignoring case); the template sees matched_message, matched_message_index and matched_message_role |
| [RENDER:BEFORE], [RENDER:AFTER] | at the start or the end of AI messages as displayed; never sent |
| [InitialVariables] | not output: the content, a JSON or YAML object, becomes the initial message variables of new chats. Processed when worldbooks load |
| [Preprocessing] | the same as @@preprocessing |

These entries still follow their strategy, order, inclusion group, probability and keys, but sticky, cooldown and delay do not apply.

## @INJECT entries

An entry titled @INJECT followed by parameters becomes a separate message in the prompt. This is off by default and is turned on with "Inject @INJECT entries during generation". The parameters choose the place:

```
@INJECT pos=3,role=system                              the 3rd message of the list (1 is the first, negative counts from the end)
@INJECT target=user,index=-1,at=after,role=system      next to the last user message
@INJECT regex=Status,at=before,role=user               next to every message matching the pattern
```

They are inserted from the back of the list, by order with smaller values first, and pos entries before target entries before regex entries. Keys are ignored, so @INJECT entries always trigger, subject to their probability.

## Decorators

Decorators are lines at the very start of an entry's content, one per line with no blank lines between them. An argument follows the first space. A misspelled decorator is dropped without a warning, and a line starting with @@@ is kept as ordinary text.

| Decorator | Effect |
|---|---|
| @@activate | the entry is treated as constant |
| @@dont_activate | the entry never activates, not even through activewi |
| @@if condition | one line of JavaScript; when false, the entry is left out of worldbook processing |
| @@preprocessing | the entry is evaluated before SillyTavern scans the worldbooks, so its output can activate entries and its keys can contain templates |
| @@generate_before, @@generate_after, @@render_before, @@render_after | the same as the [GENERATE:…] and [RENDER:…] titles; an index argument targets one message |
| @@iframe [title] | render content is wrapped in an iframe, collapsed under the title when one is given |
| @@message_formatting | render content goes through the message formatter, so that Tavern Helper can show a code block as an interface |
| @@private | the content is wrapped in a block, so separate entries can reuse const names |
| @@initial_variables | the same as [InitialVariables] |
| @@preload, @@only_preload, @@dont_preload | also, only, or never evaluated when the chat opens |
| @@always_enabled | works whether the entry is enabled or not |

## Preloading

With "Immediately load world books" on, the worldbooks are evaluated once when a character or chat opens. With "Preload only PRELOAD entries" also on, only entries marked @@preload or @@only_preload are evaluated at that point, together with [InitialVariables]. Both are on by default, so define() calls that other templates depend on need @@preload.

## Settings

The settings are under Extensions → Prompt Template.

| Setting | Default |
|---|---|
| Enable extension; process generated content; inject [GENERATE] entries; process message content; inject [RENDER] entries | on |
| Inject @INJECT entries | off |
| Process code blocks | off |
| Process raw message content (rewrites messages permanently) | on |
| Ignore message processing during generation | on |
| Maximum chat depth | -1, all messages |
| Auto-save variable updates | off |
| Immediately load world books; preload only PRELOAD entries | on |
| Treat disabled special entries as enabled | on |
| Disable with statement blocks; console details; background compilation; environment isolation; code editor | off |
| Cache | off; can cache everything or only worldbooks |

## Commands and the API

/ejs runs a template and returns its output, for example /ejs <%= 6 * 7 %>; ctx={…} passes extra data and block=true treats the input as a code block. /ejs-refresh reloads and evaluates all worldbooks again.

Other extensions and scripts can use globalThis.EjsTemplate, which provides evalTemplate, prepareContext, getSyntaxErrorInfo, compileTemplate, allVariables, saveVariables, refreshWorldInfo, getFeatures, setFeatures, resetFeatures, defines, initialVariables, parseJSON and jsonPatch.
