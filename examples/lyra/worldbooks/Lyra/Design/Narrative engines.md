---
strategy:
  type: selective
---
Purpose: Controlling the story's direction and pacing with a stage state machine, an event queue, a global broadcast and director's instructions, so complex gameplay runs steadily in the AI's hands.

[Why a narrative engine]
Given only the world and the rules, the AI jumps stages at will (romance in the middle of a fight), forgets agreements (a countdown), and leaves what must happen unhappened. A narrative engine tells the AI plainly "what state we are in, what this turn should do, what must be handled".

[1. A stage state machine]
- One variable records the stage, such as 进程.阶段: '创角阶段' | '日常' | '战斗准备' | '战斗回合' | '战斗结算' …, in the schema as z.enum or a string with a default.
- One set of rules per stage, with EJS sending only the current one (narrative demands, the variable operations allowed, the conditions to leave).
- State who changes the stage: the AI outputs replace /进程/阶段 when the conditions are met; or a script detects the conditions after the variables update and changes it (more reliable). Not both.
- The turn a new stage begins often needs special narration (the opening shot of a fight): compare this turn's stage with the last in EJS and send a one-time instruction.
```
<%_
const stat = getvar('stat_data') ?? {};
const phase = _.get(stat, '进程.阶段', '日常');
_%>
当前阶段: <%= phase %>
<%_ if (phase === '战斗回合') { _%>
战斗规则: recall `战斗规则`。本轮只描写一个回合的攻防，回合结束时停下，等待玩家的下一个行动。
禁止: 跳过战斗、在战斗中开始日常或亲密剧情。
<%_ } else if (phase === '日常') { _%>
日常规则: 推进日常互动和小事件；每 5~8 轮安排一次与主线相关的线索。
<%_ } _%>
```

[2. An event queue]
For "something happened that the AI must handle in the narration", keep pending events in an object variable; an event entry appears only while there is an event, and the AI removes it once handled:
- Who puts events in: scripts (a threshold detected, a counter full, a stage over), the AI (by the rules), UIs (the player clicked a button).
- The event entry (EJS) outputs, while the event exists: the event's name, background, narrative instructions, and the variable operations to output exactly (removing this event, setting its consequences).
- After narrating, the AI outputs those operations and the event leaves the queue. Without that it reappears every turn, so the mandatory operations always include a remove.
The full pattern: MVU/Event queue pattern.md.

[3. A global broadcast]
A short entry at depth 0 tells the AI each turn: the current stage, mode, goal, events in progress, states needing special attention (near death, captured, how many turns the countdown has left). It is like a game's HUD: where the AI "glances and knows what is going on". Put only conclusions in it, not full rules; point to the rules with recall.

[4. Director's instructions and pacing]
- Counters control frequency: encounter cooldowns, event cooldowns, interlude turn counts. The update rules say "-1 each turn, reset to N when it fires", and EJS sends the trigger instruction only at 0.
- Setup, development, turn, resolution: long events advance in stages, turn by turn, with a limit on how many run at once.
- Foreshadowing and payoff: a list of foreshadowing in variables, with rules asking the AI to pay it off at the right time and remove it.
- Main plot points: a fan card breaks the original's plot into points; variables record the current and next point, and the points' outlines are activated on demand.

[5. Generators]
For content that is "different each time but under control" (enemies, NPCs, quests, treasures), draw the elements in EJS (theme, strength, type), hand them to the AI to develop, and have it write the result into variables:
```
<%_ if (getvar('stat_data.进程.阶段') === '战斗准备' && !getvar('stat_data.世界.当前敌人.名字')) {
  const theme = _.sample(getvar('stat_data.系统.主题池') ?? []);
  const power = 45 + (getvar('stat_data.记录.击败数') ?? 0) * 6 + _.random(-5, 10); _%>
生成任务: 设计一个新的敌人。主题: <%= theme %>；强度: <%= power %>。名字、外观、能力要围绕主题，并写入 /世界/当前敌人。
<%_ } _%>
```
The randomness is in EJS and evaluated once a turn (a depth entry), so regeneration keeps the result.

[Where it goes]
- Stage rules, events, the broadcast: constant entries at depth 0, ordered after the variable list and before the output format (adjacent order values, such as a range of 1000–1400).
- Full system rules (the whole combat rules): after the character definition, referred to with recall.
- Check with preview_prompt what is actually sent in different stages (variables can set the stage directly).
