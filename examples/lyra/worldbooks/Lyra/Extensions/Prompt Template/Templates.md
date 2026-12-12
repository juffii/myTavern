---
strategy:
  type: selective
---
Purpose: what Prompt Template does, when templates run on prompts and on messages, the EJS tags, errors

Prompt Template (ST-Prompt-Template, https://github.com/zonde306/ST-Prompt-Template) is a third-party extension that runs JavaScript written as EJS templates (https://ejs.co) inside prompts and messages: worldbook entries, preset prompts, character card fields and chat messages. A template can read and write variables, pick text by conditions, or pull in other entries. Without the extension installed, the tags are sent as plain text. Its own documentation is in the docs/ folder of its repository (features.md and reference.md); this docs follows version 1.17.

## When templates run on a prompt

myTavern first assembles the prompt from the preset, worldbooks, character card and chat history, expanding macros on the way. Prompt Template then evaluates every <% … %> in the assembled messages, at the CHAT_COMPLETION_SETTINGS_READY event, and the request is sent afterwards. Tool calls and tool results are the exception: myTavern sends them as they are, so a template in a file a tool read is not run. Because macros are expanded first, a template can read a macro's result, but text a template outputs is not expanded as a macro.

Worldbook entries are activated before templates run, so text a template outputs cannot activate selective entries; the exception is an entry marked @@preprocessing (Extensions/Prompt Template/Special entries and settings.md).

In myTavern, entries at a depth, selective entries and in-chat preset prompts are kept per turn as they were sent, after their templates ran. Tool steps, continue and swipes in the same turn reuse that output instead of running the templates again (Usage/Prompts/How the prompt is assembled.md). Relative preset prompts and entries before or after the character definition are evaluated for every request.

SillyTavern also evaluates the prompt while preparing a generation, which templates see as runType 'preparation'. Variable writes are skipped in that phase unless the write sets dryRun.

## When templates run on messages

When a reply arrives, and whenever a message is drawn, the <% … %> in the message's displayed HTML is evaluated (runType 'render'). This changes only what is shown. With "Process raw message content", which is on by default, the message's raw text is evaluated as well and the result is written back into the message permanently (runType 'render_permanent').

By default, templates inside chat messages are hidden from generation ("Ignore message processing during generation"), and templates inside code blocks are not processed.

## Tags

| Tag | What it does |
|---|---|
| <% code %> | runs code and outputs nothing |
| <%= value %> | outputs a value; when rendering messages, it escapes HTML and runs macros, regexes and Markdown on the value |
| <%- value %> | outputs a value as it is; when rendering messages, as HTML. In prompts it is the same as <%= |
| <%# comment %> | a comment, removed |
| <%% | a literal <% |
| <%_ and _%> | remove the whitespace before the tag, and the whitespace and one line break after it; -%> removes one line break after it |
| <#escape-ejs> … <#/escape-ejs> | the <% and %> inside are output literally |

A control line written as <%_ … _%> leaves no blank line behind. Inside <% %>, print(...) outputs text; it cannot be used inside <%= or <%-. await can be used at the top level of a template.

```
<%_ if (getvar('stat_data.hp', { defaults: 10 }) <= 0) { _%>
The character is unconscious.
<%_ } _%>
```

## When a template fails

Templates are evaluated one message at a time. If a template in a message throws an error or does not compile, an "EJS Error" notification appears (clicking it copies the error and the source), the error is logged in the console, and that whole message is sent unprocessed, with every template in it left as it was. All the entries of one World Info marker form one message. /ejs runs a template by hand to try it (Extensions/Prompt Template/Special entries and settings.md).
