---
strategy:
  type: selective
---
Purpose: Before writing the schema, deciding which state to record, how to group and name it, who maintains it, and what the AI can see; with an example variable design for a medium card.

[Four questions first]
For each candidate variable:
1. Does it change? A setting that does not change belongs in the worldbook, not in a variable.
2. Who needs it? The AI's narration, EJS choosing content, script calculations, a UI showing it — at least one, or drop it.
3. Who changes it? The AI (outputting updates by the rules), a script (calculating), a UI (the player's actions), or nobody (read-only, starting with _: the AI cannot change it).
4. Does the AI need to see it? Internal state for scripts and EJS starts with $: it is left out of the variable list, which saves tokens and keeps the AI from changing it at random.

[Groups]
Split the top level by domain, into a handful of groups:
- 世界 (world): time, place, weather, stage, global counters, world developments.
- 主角 (protagonist): attributes, resources, conditions, items, skills, relationships.
- Characters (with several, a record: name → state): affection, relationship stage, mood, current location, clothes.
- Quests / events / system: pending events, cooldown counters, flags, logs.
When the variable list is split into entries by group, the groups also decide which parts can be sent only when needed.

[Naming]
- Names in the card's language are clear, and the AI writes their paths right more easily; keep the levels shallow (within three is best).
- Do not use macros ({{user}}) in variable names; the protagonist is simply 主角.
- Use one name for one concept across the whole card (not 好感 here and 好感度 there).
- Starting with _: read-only; starting with $: hidden from the AI (see MVU/Overview and setup.md, on special variable names).

[Objects before arrays]
Items, titles and characters are all records (name → details): the AI adds one with insert /主角/物品/<new item> and removes it with remove, with no indexes to remember. Where order truly matters (logs, foreshadowing), an array is fine, but the variable list can show it as a numbered object so the AI writes paths by number (show a foreshadowing array as {0:…, 1:…}, for example).

[The fewer variables the AI maintains, the better]
Every variable the AI maintains takes some of its attention, and may go wrong:
- What can be computed from other variables (a level from experience, a stage name from a number) is not for the AI: compute it in the schema's transform or a script, or work it out when EJS shows it.
- What changes every turn without fail (time) comes first in the update rules, so it is not forgotten.
- What rarely changes (identity, origin) is read-only, or may change only in particular events.

[Example: a medium adventure card]
```yaml
世界:
  时间: "第3年 春 4月12日 上午"
  地点: "青岚城·南市"
  阶段: 日常            # 日常 | 探索 | 战斗 | 结算
  遭遇冷却: 5
主角:
  等级: 3               # computed from 经验 (transform); the AI does not change it
  经验: 240
  生命: { 当前: 80, 上限: 100 }
  灵力: { 当前: 40, 上限: 60 }
  物品: { 回春丹: { 数量: 2, 描述: 恢复少量生命 } }
  技能: { 青岚剑诀: { 层数: 2 } }
同伴:
  沈烬: { 好感: 35, 阶段: 熟悉, 状态: 同行 }
系统:
  待处理事件: {}
  $已触发: { 初遇沈烬: true }
  日志: []
```

[After the design]
1. Write the schema (MVU/Schema.md, MVU/Schema, advanced.md).
2. Write the initial variables, and confirm with check that they parse.
3. Write the variable list, the update rules and the output format (MVU/Variable prompts.md).
4. Where calculations and events are needed, write scripts (MVU/Game engine scripts.md, MVU/Event queue pattern.md).
