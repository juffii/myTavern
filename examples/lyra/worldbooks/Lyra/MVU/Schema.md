---
strategy:
  type: selective
---
Purpose: Writing the schema script in zod 4: the script's shape, the rules (idempotence, coerce, prefault, record) and common mistakes.

[The script]
The schema is a Tavern Helper script (such as characters/<card>/scripts/变量结构.js): an import line at the top, the registration at the end, and only export const Schema in between:

```js
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';

export const Schema = z.object({
  世界: z.object({
    当前时间: z.string(),
    近期事务: z.record(z.string().describe('事务名'), z.string().describe('事务描述')),
  }),
  白娅: z
    .object({
      依存度: z.coerce.number().transform(v => _.clamp(v, 0, 100)),
      着装: z.record(z.enum(['上装', '下装', '内衣', '袜子', '鞋子', '饰品']), z.string().describe('服装描述')),
      称号: z.record(
        z.string().describe('称号名'),
        z.object({
          效果: z.string(),
          自我评价: z.string().prefault('待评价'),
        }),
      ),
    })
    .transform(data => {
      // the higher 依存度, the more titles she can hold; the oldest go first
      data.称号 = _(data.称号).entries().takeRight(Math.ceil(data.依存度 / 10)).fromPairs().value();
      return data;
    }),
  主角: z.object({
    物品栏: z
      .record(
        z.string().describe('物品名'),
        z.object({
          描述: z.string(),
          数量: z.coerce.number().prefault(1),
        }),
      )
      .transform(data => _.pickBy(data, ({ 数量 }) => 数量 > 0)),
  }),
});

$(() => {
  registerMvuSchema(Schema);
});
```

z (zod 4) and _ (lodash) are globals in Tavern Helper scripts: do not import them. It is zod 4, not 3. Variable names are in the card's language, as here.

[Rules]
- Idempotence: MVU parses again on every incremental update, so Schema.parse(Schema.parse(x)) must equal Schema.parse(x). Be careful with transform: it must not change the data again on every parse. check checks this.
- Numbers use z.coerce.number() (AIs often write numbers as strings); other types do not use coerce — booleans are plain z.boolean().
- Prefer objects to arrays: write an inventory as z.record(z.string().describe('物品名'), z.object({...})), not as an array of objects. Array indexes are hard for the AI to understand and keep straight.
- Kinds of objects:
  - fixed keys, all required, values of one type: z.record(z.enum(['力量', '敏捷']), valueType)
  - fixed keys, each optional: z.partialRecord(z.enum([...]), valueType)
  - free keys: z.record(z.string(), valueType)
  - fixed keys with different types: z.object({ key1: type1, key2: type2 })
  - a few required keys plus extensions: z.intersection(z.object({...}), z.record(z.string(), valueType))
- An object that can be removed as a whole (by a JSON Patch remove): z.object({ field: type.prefault(...), ... }).prefault({}), not .optional().
- Correct ranges with transform instead of rejecting: 0–100 is .transform(v => _.clamp(v, 0, 100)), not .min(0).max(100) — when the AI goes out of range, players want the update to still partly apply. The same for limits on counts (drop the oldest beyond the limit). Add limits only when the author asks for them.
- Special formats (rare) use z.templateLiteral([...]), such as z.templateLiteral([z.coerce.number(), z.literal('kg')]); a few fixed values use z.enum([...]).
- Defaults:
  - Use .prefault(), not .default().
  - For objects with many fields (NPCs added on the fly), give each field .prefault('待初始化') or .or(z.literal('待初始化')).prefault('待初始化'), so adding one succeeds even when the AI leaves fields out.
  - When a compound type has a prefault, all its fields need one too.
  - Do not add prefault anywhere else without reason.
- Use .describe() only where no field name explains the purpose (mostly record keys); skip it when the field name already says it.
- To handle keys in the order they were added (keep the last 10), use _(data).entries().takeRight(10); if a transform reorders keys, add a field $time: z.coerce.number().prefault(() => Date.now()).
- Reuse identical structures, but only inside export const Schema; do not define variables outside it.
- No macros in variable names: use fixed names such as 主角. A leading _ means the AI cannot update it, a leading $ hides it from the AI (see MVU/Overview and setup.md).

[zod 4 pitfalls]
- A z.transform callback receives only the parsed value: .transform(v => ...), with no second context argument.
- The value of .prefault(value) must be valid input for that schema: z.object({ 好感度: z.coerce.number().prefault(0) }).prefault({}) works; z.object({ 好感度: z.coerce.number() }).prefault({}) does not (the input lacks 好感度).
- Only z.object, z.looseObject and z.strictObject can .extend(); after z.object(...).prefault({}) it can no longer be extended.
- There are no .passthrough() and .strict() methods; do not use them.
- Format errors with z.prettifyError(error).

[The schema and the initial variables]
The contents of the [initvar] entry and of <initvar> blocks in greetings must be YAML the Schema can parse, with levels matching the Schema one to one. After writing the schema and the initial variables, check the whole card, or try_run the schema script on some YAML and see whether the result is as expected.
