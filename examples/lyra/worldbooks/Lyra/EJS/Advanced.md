---
strategy:
  type: selective
---
Purpose: EJS techniques for complex cards: entry templates with parameters, combining entries, shared functions (define + @@preload), reading older messages' variables, shaping state into YAML for the AI, passing values between entries, performance and the cache.

[Entry templates with parameters]
getwi's second argument can be an object, whose fields become variables in the entry fetched:
```
<%# the entry "[模板]人物卡片" (disabled, only read through getwi): %>
【<%= name %>】好感 <%= 好感 %>（<%= 好感 >= 60 ? '亲近' : 好感 >= 20 ? '熟悉' : '陌生' %>）

<%# called in a loop from another entry: %>
<%_ for (const [name, p] of Object.entries(getvar('stat_data.同伴', { defaults: {} }))) { _%>
<%- await getwi('[模板]人物卡片', { name, 好感: p.好感 }) %>
<%_ } _%>
```
getwi('worldbook', 'entry name', data) fetches an entry of another worldbook; disabled entries can be fetched too.

[Combining entries: content switches]
A set of long settings sent by situation: write each as a disabled entry, and combine them with getwi in a "switch" entry by variable (choosing between two worlds, for example):
```
<%_ const world = getvar('stat_data.世界.$版本', { defaults: '人界' }); _%>
<%- await getwi(world === '仙界' ? '仙界总纲' : '人界总纲') %>
<%- await getwi(world === '仙界' ? '仙界势力' : '人界势力') %>
```

[Shared functions]
A judgment several entries need (such as "the current relationship stage") is defined once with define:
```
@@only_preload
<%_
define('关系阶段', function (好感) {
  return 好感 >= 80 ? '依恋' : 好感 >= 50 ? '信任' : 好感 >= 20 ? '熟悉' : '陌生';
});
_%>
```
@@only_preload runs this entry only once when the chat opens, outside generation. After that any entry can use 关系阶段(getvar('stat_data.同伴.甲.好感')). Inside the function, read variables with this.getvar.
Note: special entries such as @@only_preload, @@generate_before and @@generate_after need enabled: false. Prompt Template treats "disabled" as "enabled" for special entries (inverted), so ST does not send them to the AI as ordinary entries while Prompt Template still runs them.

[Reading older messages' variables]
getvar reads the latest variables by default. To read an earlier message's (to tell "combat started this very turn", say), use scope: 'message' and withMsg:
```
<%_
const now = getvar('stat_data.世界.阶段');
const before = getvar('stat_data.世界.阶段', { scope: 'message', withMsg: { id: -3 } }); // the nearest variables at or before the third message from the end
_%>
```
Locating older messages goes wrong easily (whether user messages and greetings carry variables shifts the positions). More reliable: let the game engine script queue an event or set a flag when the stage changes (see MVU/Game engine scripts.md), and let EJS read only the latest variables.

[Shaping state into YAML for the AI]
Variables output as they are are often messy: internal fields, empty objects, details the AI does not need. Shape them in EJS first:
```
<%_
const s = _.cloneDeep(getvar('stat_data') ?? {});
delete s.系统;                                          // what the AI need not see
s.主角.状态 = s.主角.生命.当前 <= 20 ? '重伤' : '正常';  // a derived conclusion the AI understands easily
_%>
<status_current_variable>
<%= YAML.stringify(s) %>
</status_current_variable>
```
Note: the paths shown in the variable list must correspond one to one to the JSONPatch paths the AI writes to update them. Do not rename or move fields, or the AI will write paths that do not exist. Only remove fields, or add derived conclusions.

[Passing values between entries]
- injectPrompt('key', content) puts content in from one entry, and getPromptsInjected('key') takes it out somewhere else (such as the preset's chain of thought).
- Within one generation, all entries share the values defined with define.

[@@generate_before / @@generate_after]
The entry's content does not go to a worldbook position but straight to the start or end of the whole prompt (or before or after message N). For instructions that must come first or last; usually an ordinary depth entry is enough.

[Performance and the cache]
- Entries before or after the character definition run their EJS for every request; depth entries run once at the turn's first generation. Heavy computation (looping over hundreds of entries, walking the whole chat) belongs in depth entries, or in a script that stores the result in variables.
- Keep the output of entries before or after the character definition as stable as possible (changing only with the stage, not with each turn's numbers), or the prompt cache breaks; see Basics/Prompt order and insertion positions.md, on the cache.
- Randomness (_.random, _.sample) in a depth entry happens once per turn and stays the same on regeneration; before or after the character definition it changes with every request.

[Debugging]
- try_run with a YAML of variables shows what the entry renders; with branches, try each one.
- preview_prompt match on a sentence of the entry confirms it appears in the expected place with the right content.
- An entry that fails at runtime sends its source to the AI as it is: <% in preview_prompt means some entry failed.
