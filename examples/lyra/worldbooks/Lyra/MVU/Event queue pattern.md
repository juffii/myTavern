---
strategy:
  type: selective
---
Purpose: Making "events that must be narrated and settled" happen reliably: a script or the AI puts the event in the pending events, an EJS event entry gives the narrative instructions and the variable operations to output exactly, and once the AI has handled it the event leaves the queue.

[Why a queue]
"When health reaches zero, describe the character falling and go to the defeat settlement" — written as an ordinary rule, the AI often forgets it, or does half of it (describes it without changing the variables). An event queue splits it up:
1. Detect: whoever sees the condition met (a script is the most reliable) puts an event into 系统.待处理事件 (system.pending events).
2. Present: the event's entry appears only while the event exists, and tells the AI what it must narrate this turn.
3. Settle: the entry carries a JSONPatch the AI must output exactly, which always includes removing the event; when the AI copies it, the event leaves the queue and its consequences take effect.

[1. The variable]
```js
待处理事件: z.record(z.string(), z.union([z.boolean(), z.string()])).prefault({}),
```
The value can be true, or extra information (such as "被偷袭" or "击败了 XX").

[2. Putting an event in]
A script detects it after the variables update (see MVU/Game engine scripts.md):
```js
await waitGlobalInitialized('Mvu');
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, old) => {
  const hp = _.get(variables, 'stat_data.主角.生命.当前');
  const oldHp = _.get(old, 'stat_data.主角.生命.当前');
  if (oldHp > 0 && hp <= 0) _.set(variables, 'stat_data.系统.待处理事件.倒下', true);
  const exp = _.get(variables, 'stat_data.主角.经验'), oldExp = _.get(old, 'stat_data.主角.经验');
  const level = e => Math.floor(Math.sqrt(e / 100)) + 1;
  if (level(exp) > level(oldExp)) _.set(variables, 'stat_data.系统.待处理事件.升级', `升到了 ${level(exp)} 级`);
});
```
The AI can put events in by rule too ("when the protagonist accepts a commission, insert /系统/待处理事件/委托开始"), and so can UI buttons.

[3. The event entry (EJS)]
One entry per event: constant, at depth 0, ordered after the variable list and before the output format (a range such as 1100–1300), named like "[事件]倒下":
```
<%_ const 事件 = getvar('stat_data.系统.待处理事件', { defaults: {} }); _%>
<%_ if (事件.倒下) { _%>
event_handler:
  event: 倒下
  context: 主角的生命归零。
  narrative_directives:
    - 描写主角力竭倒下的瞬间，以及周围人的反应
    - 本轮不进行其他行动，在主角失去意识处停下
  mandatory_patch: |
    [
      { "op": "replace", "path": "/进程/阶段", "value": "败北结算" },
      { "op": "remove", "path": "/系统/待处理事件/倒下" }
    ]
  instruction: 本轮变量更新中必须原样包含 mandatory_patch 的全部操作
<%_ } _%>
```
Its settings:
```
---
strategy: { type: constant }
position: { type: at_depth, depth: 0, order: 1100 }
recursion: { prevent_incoming: true, prevent_outgoing: true }
---
```
- Several events can share one entry, or have one each; when several can exist at once, state the order of handling in a broadcast or the protocol.
- Add a line to the output format (the variable output protocol): "when mandatory_patch appears in the context, merge its operations into <JSONPatch> exactly".

[4. Keeping events from getting stuck]
- Every event's mandatory_patch must remove the event itself.
- When the AI misses it, the event stays to the next turn and appears again, which is usually fine (it is narrated once more). If repeats are a concern, a script can detect next turn that the event was already narrated (by recording the message number it was put in at), and past one turn remove it and settle its consequences directly.
- One-time events (story that should happen only once) also get a $已触发 flag, checked before putting them in.

[Where it fits]
Thresholds crossed (level-ups, relationship stage changes, corruption full), combat starting and ending, a resource running out, a timer ending, achievements and milestones, a player's UI action that needs narrating (using an item, a purchase).

[Testing]
In playtest, build the state with the event present directly through variables (such as stat_data: { 系统: { 待处理事件: { 倒下: true } } }), and see whether the AI narrates it and outputs mandatory_patch, and whether the variable changes show the event leaving the queue. The saved turn file shows the update block in full.
