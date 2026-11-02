---
strategy:
  type: selective
---
Purpose: Designing attributes, resources, levels, checks and other numbers: ranges, growth curves, who computes them (the AI / EJS / scripts), fuzzy perception, DC checks and randomness, and keeping numbers from breaking.

[First the principle: who computes]
| Way | For | Drawback |
|---|---|---|
| The AI judges by rules and outputs the change | affection, mood, reputation — values that "depend" | imprecise, may run large or small; needs range and check to constrain it |
| EJS computes it in the prompt and tells the AI | derived values (levels, stage names, maximums), random results (dice, draws), cooldown checks | can read variables but not write them |
| A script computes after the variables update | settlement (damage, level-ups, resource maximums), stage changes, milestones | needs code, and must handle regeneration (swipes) |
| The schema's transform | range limits, derived fields, cleaning invalid values | must be idempotent; cannot see old values |
The rule of thumb: the AI decides "what happened, and how much"; code decides "what the number is".

[Designing attributes and resources]
- Few and meaningful: every number must matter for the narration and the play. Drop numbers the player cannot understand and the AI cannot use.
- One scale: mostly 0–100; levels as integers; what accumulates as experience + level.
- For each value, state: what it means, its range, what raises or lowers it and by how much, and what happens at a threshold (reaching zero, full).
- Split thresholds into named bands: "依存度 0–19 消极 / 20–59 靠近 / 60–100 依存". The AI understands band names more easily than numbers, and EJS can choose content by them.
- Fuzzy perception: when a character in the story should not know an exact value, state in the rules "no numbers in the story, only the matching fuzzy description", with a table from band to description (such as 80–100 充盈, 20–29 虚弱).

[Spell out how much things change]
"Adjust affection by the situation" lets the AI add 30 at once. Write bands:
```yaml
好感度:
  range: 0~100
  check:
    - 日常友好互动 +1~3；帮了大忙 +5~8；触及底线 -10~-20
    - 单次变化不超过 ±10，除非发生剧变（告白、背叛、生死）
```
When that is still not reliable enough, a script limits one change against the old value in VARIABLE_UPDATE_ENDED (see MVU/Script API and events.md).

[Growth curves]
- Fast early, slow late: quick low-level growth gives positive feedback, slow high-level growth stretches the experience. For example, experience needed per level = 100 × level^1.5.
- Enemy strength follows the player's growth: a base value + enemies defeated × a factor + a little randomness.
- Conditions at key thresholds: breaking through a realm takes not only full cultivation but one of a pill, a steady mind or an opportunity, so growth has a story.

[Checks and randomness]
- AIs are bad at fair randomness: given "a 30% chance", they decide by what the story wants. When true randomness is needed, compute it in EJS with _.random or _.sample and tell the AI the result:
```
<%_ const roll = _.random(1, 20); _%>
本轮行动检定：d20 = <%= roll %>（<%= roll >= 15 ? '成功' : roll >= 8 ? '部分成功' : '失败' %>）。按此结果叙述，不要更改。
```
  Note: such entries go at depth (evaluated once at the turn's first generation, reused on regeneration), not before or after the character definition (rolled again on every request).
- A DC system: turn both sides' strength into one score, and decide the result by bands of the difference. Write the rule as a table, and have the AI compute the difference before narrating.
- A card can also register a dice tool for the AI to call; see Tavern Helper/Registering AI tools.md.

[Keeping numbers from breaking]
- Clamp ranges with transform in the schema (_.clamp), and accept string numbers with z.coerce.number().
- Resources have maximums, and consequences at the bottom too (reaching zero triggers an event).
- When a script settles, it detects abnormal jumps (cultivation from 10 to 100 in one turn) and rolls them back or cuts them, noting it in the log.
- Do not let the AI and a script both change one value; if they must, agree on an order (the AI updates first, the script corrects in VARIABLE_UPDATE_ENDED).
