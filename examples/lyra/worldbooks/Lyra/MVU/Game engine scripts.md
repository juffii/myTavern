---
strategy:
  type: selective
---
Purpose: A Tavern Helper script as the card's "game engine": deterministic calculations after every variable update (settlement, maximums, stage changes, milestones, queuing events), safe under regeneration; with a complete skeleton.

[Principles]
- The AI decides what happened; the engine decides the numbers and states. The AI outputs "a heavy blow, -25 health"; the engine takes care of maximums, reaching zero, stage changes, derived values and queuing events.
- Work only in MVU's VARIABLE_UPDATE_ENDED: it gives the variables after this update (variables) and before it (variables_before_update); change variables directly, and MVU writes the result back to the message.
- Depend only on these two arguments, and keep no "previous turn" in the script's memory: on regenerate, message deletion or swipes, MVU calls it again with the right old values, and the result is right by itself. (State kept in the script's memory means handling swipes yourself, which goes wrong easily.)
- What must be remembered across turns goes into variables ($ in front hides it from the AI).

[The skeleton]
```js
// Game engine: settles after every variable update. Reads and writes only variables (after) and old (before).
const PHASES = ['日常', '探索', '战斗', '结算'];

function clampResources(s) {
  for (const key of ['生命', '灵力']) {
    const bar = _.get(s, `主角.${key}`);
    if (bar) bar.当前 = _.clamp(Number(bar.当前) || 0, 0, Number(bar.上限) || 100);
  }
}

function settleLevel(s, o) {
  const level = exp => Math.floor(Math.sqrt((Number(exp) || 0) / 100)) + 1;
  const now = level(_.get(s, '主角.经验')), before = level(_.get(o, '主角.经验'));
  if (now > before) {
    _.update(s, '主角.生命.上限', v => (Number(v) || 100) + 10 * (now - before));
    _.set(s, `系统.待处理事件.升级`, `升到了 ${now} 级`);
  }
}

function advancePhase(s, o) {
  const phase = _.get(s, '世界.阶段');
  if (!PHASES.includes(phase)) _.set(s, '世界.阶段', _.get(o, '世界.阶段', '日常')); // the AI wrote a wrong stage: roll back
  if (_.get(s, '世界.阶段') === '战斗' && _.get(s, '世界.敌人.生命', 1) <= 0) {
    _.set(s, '世界.阶段', '结算');
    _.set(s, '系统.待处理事件.战斗胜利', _.get(s, '世界.敌人.名字', '敌人'));
  }
}

function countTurns(s, o) {
  // count only after AI replies (update commands in user messages trigger updates too)
  _.update(s, '系统.回合计数', v => (Number(v) || 0) + 1);
  _.update(s, '世界.遭遇冷却', v => Math.max(0, (Number(v) || 0) - 1));
}

async function init() {
  await waitGlobalInitialized('Mvu');
  eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, old) => {
    const s = variables?.stat_data, o = old?.stat_data;
    if (!s || !o) return;
    const lastId = getLastMessageId();
    const fromAI = getChatMessages(lastId)[0]?.role === 'assistant';
    try {
      clampResources(s);
      settleLevel(s, o);
      advancePhase(s, o);
      if (fromAI) countTurns(s, o);
    } catch (err) {
      console.error('[game engine] settlement failed', err);
    }
  });
  console.info('[game engine] started');
}

$(() => errorCatched(init)());
```
Points:
- One function per rule, taking s (after) and o (before), changing only s.
- To tell that a threshold was just crossed, compare o and s (not reached in o, reached in s), not s alone — otherwise it triggers every turn.
- Update commands in user messages and greetings trigger VARIABLE_UPDATE_ENDED too; for what belongs only after an AI reply (counting turns), first check who sent the latest message.
- What the schema can do (clamping ranges, derived values) belongs in the schema; the engine does what the schema cannot: comparing old and new values, logic across fields, queuing events.

[Who does what]
- The schema: types, ranges, defaults, derivations within one field.
- The engine: logic across fields and turns, threshold events, stage changes.
- EJS entries: turning state and events into instructions for the AI.
- The AI: the narration, and the variables the rules let it change.

[Who moves the stage on]
- A clear-cut outcome (the enemy's health at zero, a counter full): the engine moves it on, and the AI only narrates it (told through an event entry).
- One that takes narrative judgment (the player decides to leave, negotiations fail): the AI moves it on by the rules, and the engine only validates it.

[Debugging]
- console.info at key points; playtest results list scripts' errors and warnings, and when the author plays, they are in Tavern Helper's log viewer.
- try_run cannot run engine scripts; playtest with variables set to edge states (health 1, a little short of a level-up), one turn each. The saved turn files show the variables before and after.
