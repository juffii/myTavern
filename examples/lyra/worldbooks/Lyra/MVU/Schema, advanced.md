---
strategy:
  type: selective
---
Purpose: Schemas for complex cards: reusable pieces, derived fields, current values with maximums, entities the AI adds, forgiving input, event queues and logs, migrating old fields, and the idempotence of each. Basics: MVU/Schema.md.

[Reusable pieces]
When one structure appears several times, define it as a constant before the Schema (in the same script):
```js
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';

// a number from 0 to max: string numbers accepted, out-of-range values corrected rather than rejected
const Clamped = (max, def = 0) => z.coerce.number().prefault(def).transform(v => _.clamp(v, 0, max));

// current / maximum: the current value never exceeds the maximum
const Bar = z
  .object({ 当前: z.coerce.number().prefault(100), 上限: z.coerce.number().prefault(100) })
  .prefault({})
  .transform(b => ({ ...b, 当前: _.clamp(b.当前, 0, b.上限) }));

export const Schema = z.object({
  主角: z.object({
    生命: Bar,
    灵力: Bar,
    道心: Clamped(100, 50),
  }),
});

$(() => registerMvuSchema(Schema));
```

[Derived fields]
A level decided by experience, a stage name decided by a number: transform the parent object, recomputing from the source field every time, which keeps it idempotent:
```js
主角: z
  .object({
    经验: z.coerce.number().prefault(0),
    等级: z.coerce.number().prefault(1),
  })
  .transform(p => ({ ...p, 等级: Math.floor(Math.sqrt(p.经验 / 100)) + 1 })),
```
If the AI changes 等级 it is computed back anyway, so tell the AI in the rules to change only the experience (or name the field _等级 to make it read-only).

[Entities the AI adds (characters, items, quests)]
Give every field of the record's value object a default, so an addition succeeds even when the AI writes only some fields:
```js
人物: z
  .record(
    z.string().describe('人物名'),
    z.object({
      身份: z.string().prefault('待补充'),
      好感: z.coerce.number().prefault(0).transform(v => _.clamp(v, -100, 100)),
      关系: z.string().prefault('初识'),
      所在: z.string().prefault('未知'),
    }).prefault({}),
  )
  .prefault({}),
```
To keep a maximum count (dropping the earliest added): .transform(r => _(r).entries().takeRight(20).fromPairs().value()).

[Enums and fallbacks]
Fields that take only a few values, such as a stage, sometimes get written wrong by the AI (an extra space, a synonym). catch provides a safe value when it is wrong:
```js
阶段: z.enum(['日常', '探索', '战斗', '结算']).catch('日常'),
```
Note that catch's value replaces the wrong input: if a wrong value should keep the old one instead, do not use catch; check it in a script on VARIABLE_UPDATE_ENDED and roll it back to the old value.

[Forgiving input]
The AI sometimes gives the wrong type (an array or a string where an object belongs). z.preprocess first shapes the input into what is expected:
```js
备注: z.preprocess(
  v => (Array.isArray(v) ? Object.fromEntries(v.map((x, i) => [`第${i + 1}条`, String(x)])) : typeof v === 'string' ? { 备注: v } : v),
  z.record(z.string(), z.string()),
).prefault({}),
```
The preprocess function must return an already well-shaped value unchanged (idempotence).

[An event queue]
```js
系统: z.object({
  待处理事件: z.record(z.string().describe('事件名'), z.union([z.boolean(), z.string()])).prefault({}),
  回合计数: z.coerce.number().prefault(0),
}).prefault({}),
```
How it is used: MVU/Event queue pattern.md.

[A log (a short ordered list)]
```js
日志: z.array(z.string()).prefault([]).transform(list => list.slice(-10)),
```

[Hidden and read-only]
- Fields starting with $ (such as $已触发) are invisible to the AI: for event flags, opening branches, scripts' internal state.
- Fields starting with _ cannot be changed by the AI: for identity, race and similar settings fixed after the opening, and for derived values.

[Migrating old fields]
When a field is renamed but old saves must still work: preprocess the parent object and move the old name to the new one:
```js
主角: z.preprocess(
  v => (v && typeof v === 'object' && '好感度' in v && !('好感' in v) ? { ..._.omit(v, '好感度'), 好感: v.好感度 } : v),
  z.object({ 好感: z.coerce.number().prefault(0) }),
),
```

[Do not]
- Use random numbers or the current time in a transform: every parse gives a different result, which is not idempotent (prefault's factory functions are the exception, such as $time: z.coerce.number().prefault(() => Date.now())).
- Accumulate in a transform (v => v + 1): every incremental update adds again.
- Reject out-of-range values with .min()/.max(): the whole update fails. Correct with clamp.
- Nest too deeply or have too many optional fields: the AI gets paths wrong more easily, and the variable list is hard to read.

When done, try_run the initial variables and a few "wrong values an AI may write"; checking the whole card checks idempotence.
