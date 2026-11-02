---
strategy:
  type: selective
---
Purpose: The common forms of cards (companion, ensemble, world simulation, system game, fan encyclopedia), which architecture suits each, and choosing components by what is needed.

[First, the form]
| Form | The player's experience | The core difficulty | A typical architecture |
|---|---|---|---|
| A single companion | a long time with one character | a stable persona that can still grow | a detailed persona (constant) + the relationship in stages (MVU + EJS) + prose style; a status bar optional |
| An ensemble | moving among a group of people | balancing appearances, keeping characters apart | character activators + character details (selective) + a cast list / entrance rules + affection variables per character |
| A world simulation / adventure | moving freely in a world | a consistent world, loading many settings on demand | a world overview (constant) + an encyclopedia of places, factions, characters (selective) + time and place variables + random encounters |
| A system game (RPG, combat, raising, management) | rules, numbers, goals | rules carried out reliably, no AI miscounting | a stage state machine + numeric variables + rule entries + an event queue + script calculation + an output protocol + UIs |
| A fan encyclopedia | entering a work's world | a huge amount of setting, faithful to the original | the original's world overview + character files (possibly lean/full versions) + plot outlines + activation by variable or location |
Large works are often combinations of these; the architectures in the table are only common setups, to take from as this card needs.

[The components: what problem each solves]
- The world overview (constant, before the character definition): the premises the AI needs at all times.
- Encyclopedia entries (selective): places, factions, characters, items and terms needed only when mentioned.
- Rule entries (constant, before or after the character definition): narrative rules, combat judgments, plausibility reviews and other things to follow every turn; where emphasis is needed, a short reminder at depth 0.
- MVU variables: state that must be remembered and changes (time, place, affection, attributes, items, stage, an event queue).
- EJS conditional content: prompts that change with the state (staged personas, the current stage's rules, triggered events). What may change every turn goes at depth 0; what changes only at a stage change can sit before or after the character definition (see Basics/Prompt order and insertion positions.md, on the cache).
- Scripts: logic that needs exact calculation, memory across turns, or work on worldbooks or UIs (numeric settlement, advancing a state machine, floating panels).
- The output protocol: the structure the AI must output every turn (variable updates, state blocks, choices, judgment blocks).
- Regexes: hiding, folding, styling, replacing placeholders with UIs, cleaning up prose problems.
- UIs: status bars, opening and character creation pages, choice buttons, combat panels, floating consoles, phones, galleries.

[Principles of choosing]
- Work back from the player's experience: first ask "what does the player do each turn, what do they care about", then decide which components are needed. Do not add something because you can: every component costs tokens, upkeep and chances to go wrong.
- What prompts can solve needs no variables; what variables + EJS can solve needs no script; what can be inline needs no external link. Add complexity only where the experience truly needs it.
- But do not skimp on what is needed: numbers that must be remembered exactly are not left to the AI's memory; calculations that must come out right (damage, dice, cooldowns) are not left to the AI's mental arithmetic, but to EJS or scripts.
- A card that sends every setting to the AI starts to interfere with itself and exhaust attention after a few dozen: with a lot of setting, it must be layered; see Design/Scale and layering.md.

[What an architecture description looks like (in the plan, for the author)]
```
《XX》架构
状态（MVU）：世界{时间, 地点, 阶段, 遭遇冷却}、主角{属性, 资源, 物品, 技能}、角色{名字: {好感, 关系阶段, 状态}}、系统{待处理事件, 回合计数}
常驻：世界观总纲、叙事规则、输出协议、变量列表
按需：地点、势力、人物、物品（绿灯）
动态：阶段规则（EJS 按 阶段 选择）、关系阶段人设、事件条目（EJS 读取待处理事件）
脚本：变量结构、阶段推进与结算、悬浮控制台
界面：创角页、状态栏、选项按钮
正则：隐藏变量更新、隐藏选项、界面占位符、去八股
```
(Write it in the author's language; this one is for a Chinese card.)
