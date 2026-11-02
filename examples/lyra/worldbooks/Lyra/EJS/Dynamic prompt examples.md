---
strategy:
  type: selective
---
Purpose: Examples of EJS for personas in stages, choosing entries by situation, story events, different settings for different openings, mimicking selective entries, and more.

The core idea: the AI should not see settings that do not matter in the current situation. A constant entry decides with EJS and sends only the part that fits the current state; the tokens stay in check and the AI is not confused. (The examples are from Chinese cards.)

[A persona in stages]
A constant entry after the character definition. The variable's value picks the current stage, and the transitions between stages are spelled out so the personality does not jump:
```yaml
---
<%_ const v = getvar('stat_data.白娅.依存度', { defaults: 0 }); _%>
白娅当前行为: # 倾向于进行与以下示例类似的行为
<%_ if (v < 20) { _%>
  消极自毁:
    行为指导:
      - 故意站在<user>能看到的地方，但不与<user>交流或对视
    变化倾向:
      - 在<user>注视时会不自觉地整理仪容
<%_ } else if (v < 60) { _%>
  暗中靠近:
    行为指导:
      - 在<user>主动搭话时表现出慌乱，但实际很开心
    变化倾向:
      - 开始主动关心<user>的身体状况
<%_ } else { _%>
  柔软依存:
    行为指导:
      - ...
<%_ } _%>
```
If the status bar or something else shows the stage's name, list all stage names and their ranges separately too, so the AI knows what the next stage is called.
Output only what changes with the stage, not values that may change every turn such as 依存度 or mood (those are already in the variable list): then the entry changes only when a stage is crossed, the content after the character definition stays the same otherwise, and the chat history can be cached. Do not put it at depth 2 or 3 either: a single-turn entry at depth moves to a new place each turn, and the chat history after where last turn's copy was is processed again.

[Long content in separate entries]
When each case's content is long, give each its own entry (they can be disabled — getwi does not need them enabled) and pick one with a control entry:
```
<%_
const 天气 = getvar('stat_data.世界.天气');
if (天气 === '晴天') print(await getwi('天气-晴天'));
else if (天气 === '雨天') print(await getwi('天气-雨天'));
else print(await getwi('天气-一般'));
_%>
```

[Story events]
- A one-time event uses a variable as its flag: a script or the output format sets $事件.告白 to true after it happens, and the entry checks it:
```
<%_ if (getvar('stat_data.白娅.依存度') >= 100 && !getvar('stat_data.$事件.告白')) { _%>
【事件：白娅决定今天向<user>告白。在合适的时机自然地展开这段剧情。】
<%_ } _%>
```
- A one-time event can also be an entry with cooldown 9999 and a few turns of sticky, with @@if or @@preprocessing so it is activated only when the condition holds.

[Different settings for different openings]
The opening's initial variables set $开局 or _开局 (with $ the AI cannot see it; with _ it can see but not change it), and the related entries check it:
```
@@if getvar('stat_data.世界.$开局') === '魔法世界'
（魔法世界的设定……）
```

[Mimicking selective entries, limiting by message, randomness]
```
<%_ if (matchChatMessages(['络络', '笨蛋'])) { _%>sent only when the last two messages mention 络络<%_ } _%>
<%_ if (matchChatMessages(['络络'], { start: -4 })) { _%>when the last four messages mention it<%_ } _%>
<%_ if (TavernHelper.getLastMessageId() > 5) { _%>sent only after message 5<%_ } _%>
<%_ if (_.random(0, 1, true) < 0.2) { _%>sent with 20% probability<%_ } _%>
<%_ if (new Date().getHours() >= 22) { _%>after 10 pm, real time<%_ } _%>
```
Randomness and real time change every turn: such entries go at depth 0 (see Basics/Prompt order and insertion positions.md, on the cache).

[Shaping variables before sending]
```
当前好感度低于 30 的人物：
<%= _(getvar('stat_data.角色', { defaults: {} })).pickBy(角色 => 角色.好感度 < 30).keys().join('、') %>

全部变量（YAML）：
<%= YAML.stringify(getvar('stat_data'), { blockQuote: 'literal' }) %>
```

[Activating selective entries by variable]
By default, text EJS outputs cannot trigger selective entries (the worldbook is activated first, EJS processed after). When needed:
- @@preprocessing on the entry's first line processes it before activation, and its output takes part in key matching and recursion;
- or await activewi('entry name') in an @@generate_before entry;
- or a Tavern Helper script injecting text only for scanning with injectPrompts; see MVU/Script API and events.md.

[Watch for]
- Before reading MVU variables, allow for them not being initialized yet (a new chat, before the first message): use defaults or check first.
- Put control tags on lines of their own with <%_ _%>, or extra empty lines are left behind.
- When done, check the compilation, and try_run with several sets of variables to confirm each branch.
