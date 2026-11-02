---
strategy:
  type: selective
---
Purpose: Prompt template (EJS) tags; getvar/setvar, getwi/activewi, matchChatMessages and other functions; @@ decorators.

[What it is and where it runs]
The Prompt Template extension (ST-Prompt-Template) lets prompts contain JavaScript in EJS syntax. It runs in worldbook entries, preset prompts, character fields and messages:
- When generating: after the prompt is assembled and the worldbook activated, it processes the <% %> in it, then sends it to the AI. Entries at depth and selective entries run only at the turn's first generation, and regeneration reuses the result; entries before or after the character definition and preset prompts run for every request.
- When displaying: <% %> in messages runs when they are rendered (changing only what is shown, not the message text).
myTavern has this extension built in and on by default; if the player turns it off, the code is sent to the AI as it is.

[Tags]
- <% code %>: runs code, outputs nothing.
- <%= expression %>, <%- expression %>: outputs the value. When generating prompts they are the same; when rendering messages, <%= escapes HTML and processes macros and Markdown, while <%- outputs HTML as it is.
- <%_ and _%>: remove the spaces and tabs before the tag on its line, and the spaces and one line break after it. Put control statements on lines of their own wrapped in <%_ … _%>, and the whole line disappears with no empty line left:
```
<%_ if (getvar('stat_data.角色.络络.好感度') < 30) { _%>
【络络对你态度平淡】
<%_ } else { _%>
【络络很信任你】
<%_ } _%>
```
- -%>: removes only the one line break after the tag.
- For a literal <%, write <%%; or wrap a part in <#escape-ejs>…<#/escape-ejs>.

[Variables]
- getvar('path', options): reads a variable. Paths are dotted (based on lodash _.get); MVU variables are under stat_data: getvar('stat_data.白娅.依存度').
  - option defaults: the value when the variable does not exist: getvar('stat_data.物品栏.口香糖', { defaults: null }).
  - option scope: cache (default: the merged variables — the latest message's first, then the chat's, then global), message, local (chat variables), global, initial.
  - getMessageVar / getLocalVar / getGlobalVar are shorthands with the scope set.
- variables: the whole merged variable object; variables.stat_data.白娅.依存度 is the same as the getvar above.
- Whether a variable exists: getvar('path') !== undefined. In an MVU card the variables may not exist before the first message initializes them: check, or give defaults, before reading deep paths.
- setvar('path', value, options), incvar, decvar, delvar, insvar: write variables. scope chooses where; flags: 'nx' writes only when it does not exist. A setvar in a prompt runs on every generation; in the preparation phase it does not by default (dryRun: false). In an MVU card, stat_data is MVU's to manage: do not setvar it in prompts.

[Common functions]
- print(...): outputs text from inside <% %> code, sparing a screen full of tags:
```
<%_
if (getvar('stat_data.事件.天气') === '晴天') {
  print('【今天阳光明媚】');
} else {
  print('【今天天气一般】');
}
_%>
```
- await getwi('entry name') or await getwi('worldbook', 'entry name'): another entry's content (with its EJS processed), whether that entry is enabled or not. Within the same book, the book name can be left out.
- await activewi('entry name', force): hands the entry to ST to activate by its own logic (keys, probability…; with force true, unconditionally). It affects this generation only when called in an @@generate_before entry.
- matchChatMessages(key or regex or array, { start: -4, role: 'user' }): whether a key appears in the last few messages (the last 2 by default). Mimics a selective entry inside EJS.
- getChatMessages(count, or start, end, role): chat messages.
- define('name', value): defines a global value or function usable in other entries; define functions with function, and use this.getvar inside.
- injectPrompt('key', content) and getPromptsInjected('key'): one entry puts content under a key, and another place (such as the preset's chain of thought) takes it out.
- await execute('/command'): runs STscript.
- Globals available: _ (lodash), $ (jQuery), toastr, YAML, SillyTavern (the result of getContext()), TavernHelper, userName, charName, lastUserMessage, lastCharMessage, lastMessageId, runType (generate / preparation / render).

[Decorators]
At the very start of an entry's content, one per line, with no empty lines between:
- @@if condition: when false, this entry takes no part in worldbook processing (one line of JavaScript). The simplest way to switch an entry by variable:
```
@@if getvar('stat_data.哈基米.好感度', { defaults: 0 }) >= 90
哈基米很喜欢{{user}}
```
- @@preprocessing: processes this entry before ST activates the worldbook, so the result takes part in key activation and recursion (ordinary EJS is processed after activation, and its output cannot trigger selective entries).
- @@activate: treated as constant. @@dont_activate: never activated (not even by activewi).
- @@generate_before / @@generate_after: inject the content at the start / end of the prompt sent to the AI.
- @@render_before / @@render_after: add the content to the start / end of the message as shown, with @@iframe (wrapped in an iframe to keep styles apart, optionally with a folding title) or @@message_formatting.
- @@private: wraps the content in a block scope, so a const with the same name in several entries does not fail.
- @@preload / @@only_preload: run once when the chat opens (to define shared functions, for example).
- An @@ line with a misspelled name is simply dropped; @@@ at the start escapes it.
- Special entries (@@generate_before, @@generate_after, @@render_before, @@render_after, @@only_preload, @@initial_variables) are "enabled by being disabled": set enabled: false in the worldbook, so ST does not send it as an ordinary entry while Prompt Template still runs it. Ordinary entries (including @@if, @@preprocessing, @@private) work as usual: disabled means no effect.

[Debugging and common mistakes]
- When EJS fails to compile, the whole content (code included) is sent to the AI as it is, so always check. check compiles every entry containing <%, and try_run renders an entry with sample variables to show the result.
- The prompt viewer in the Tavern Helper settings shows what is actually sent; or show intermediate values for a moment with toastr.info(value). preview_prompt shows it too, and mt-eval can run EJS in the page.
- Do not rely on EJS in content the AI may output: <% %> appearing in an AI reply runs when displayed. When it should not run, remove /<%.*?%>/g from the prompt with a regex.
- EJS runs on every generation: avoid heavy loops.
