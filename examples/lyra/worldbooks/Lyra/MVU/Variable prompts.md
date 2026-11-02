---
strategy:
  type: selective
---
Purpose: The standard way to write the variable list, the update rules and the output format (JSONPatch), where they go, and how to keep updates from repeating.

To update variables correctly, the AI needs three things: the variable list (the current values and what they mean), the update rules (when to update, and to what), and the output format (what to output to update). They are all just worldbook prompts, and can be split into entries and controlled with selective entries or EJS like any other.

[The variable list]
The simplest form (the entry's settings are in MVU/Overview and setup.md):
```
---
<status_current_variable>
{{format_message_variable::stat_data}}
</status_current_variable>
```
- When sent, the macro is replaced with the current variables as YAML.
- It goes at depth 0 with an order below 100 (such as 10), so the AI knows it is the state after the latest story. At depth 2 or 3 it would sit between two old replies, where the AI may take it for old data, and moving every turn it would also keep the chat history after it from being cached. An order below 100 puts it before the preset's in_chat prompts (usually order 100), right after the user input; the output format likewise takes the next order (such as 20).
- It can list only some paths, with different parts in different entries sent when needed:
```
---
<status_current_variable>
世界:
  {{format_message_variable::stat_data.世界}}
白娅:
  依存度: {{format_message_variable::stat_data.白娅.依存度}}
  称号:
    {{format_message_variable::stat_data.白娅.称号}}
</status_current_variable>
```
- Variables needed only when some character appears (a quest system, say) go into a separate selective entry or behind an EJS condition.
- Do not write out every variable's meaning (what state a number stands for) in the list: send only the current stage's description with EJS; see EJS/Dynamic prompt examples.md.

[The update rules]
Follow the schema's levels, which the AI can match easily (the example is a Chinese card's):
```yaml
---
变量更新规则:
  世界:
    当前时间:
      format: YYYY年MM月DD日 星期X HH:MM
    近期事务:
      type: |-
        {
          [事务名: string]: string; // 事务描述
        }
      check:
        - 记录需要完成的任务、约定、重要事件，完成后移除
        - 最多保持5~8项
  白娅:
    依存度:
      type: number
      range: 0~100
      check:
        - 根据白娅对<user>行为的感知和反应调整 ±(3~6)
        - 仅在白娅当前察觉到<user>的行为时才更新
    着装.${上装|下装|内衣|袜子|鞋子|饰品}:
      check:
        - 换装、衣物损坏、特殊场合时更新
    称号:
      type: |-
        {
          [称号名: string]: {
            效果: string;
            自我评价?: string;  // 默认为 '待评价'
          }
        }
      check:
        - 如果自我评价为'待评价'，则应立即更新自我评价
        - 最多保持Math.ceil(依存度/10)个称号，超出时移除最早获得的
```
- type: the variable's type; left out for strings. Numbers are number, enums '未领取'|'进行中'|'已完成', objects in TypeScript notation with dynamic keys in an index signature ([物品名: string]). A zod definition works too.
- range, format: the range and format you want the AI to keep. The schema is the hard requirement; these are advice to the AI so it writes them right in the first place.
- check: when to update and by how much, in natural language, as briefly as possible.
- Variables whose names say how they update (the current place) need no rule; variables with the same rule share one (着装.${上装|下装|…}); fields of one object are nested together; read-only variables starting with _ get no rules.
- With very few variables, the rules can go straight into the analysis steps of the output format instead.

[The output format]
The standard form (in English, the steadiest):
```yaml
---
变量输出格式:
  rule:
    - you must output the update analysis and the actual update commands at once in the end of the next reply
    - the update commands works like the **JSON Patch (RFC 6902)** standard, must be a valid JSON array containing operation objects, but supports the following operations instead:
      - replace: replace the value of existing paths
      - delta: update the value of existing number paths by a delta value
      - insert: insert new items into an object or array (using `-` as array index intends appending to the end)
      - remove
      - move
    - don't update field names starts with `_` as they are readonly, such as `_变量`
  format: |-
    <UpdateVariable>
    <Analysis>$(IN ENGLISH, no more than 80 words)
    - ${calculate time passed: ...}
    - ${decide whether dramatic updates are allowed as it's in a special case or the time passed is more than usual: yes/no}
    - ${analyze every variable based on its corresponding `check`, according only to current reply instead of previous plots: ...}
    </Analysis>
    <JSONPatch>
    [
      { "op": "replace", "path": "${/path/to/variable}", "value": "${new_value}" },
      { "op": "delta", "path": "${/path/to/number/variable}", "value": "${positive_or_negative_delta}" },
      { "op": "insert", "path": "${/path/to/object/new_key}", "value": "${new_value}" },
      { "op": "insert", "path": "${/path/to/array/-}", "value": "${new_value}" },
      { "op": "remove", "path": "${/path/to/object/key}" },
      { "op": "remove", "path": "${/path/to/array/0}" },
      { "op": "move", "from": "${/path/to/variable}", "to": "${/path/to/another/path}" },
      ...
    ]
    </JSONPatch>
    </UpdateVariable>
```
- <Analysis> is a chain of thought just for the update: compute the time passed, decide whether dramatic changes are allowed, analyze each variable by its check. The third step makes the AI recall the update rules, which is why the rules can sit somewhere unobtrusive. No separate chain of thought is needed for variable updates.
- JSON Patch paths use / and start one level below stat_data, such as /白娅/依存度.
- When trimming the format, keep an insert example (with the path down to the new key's name). When only replace and delta are shown, the AI often inserts a whole record one level up (insert /主角/物品 with a whole item object as the value), which does not fit the schema, and that whole update is discarded. In the update rules, give records their full path, such as /主角/物品/${物品名}.
- The whole output is wrapped in <UpdateVariable>, so regexes can fold it and keep it from being sent.
- When the author wants a Chinese version, translate rule and the analysis steps, keeping the structure.

[Emphasizing the output format]
When under some models or presets the AI still leaves out the update block, add a short emphasis entry at depth 0 (also with [mvu_update] in its name) with an order above 100 (such as 900), after the preset's demands and at the very end of the prompt:
```yaml
---
变量输出格式强调:
  rule: The following must be inserted to the end of reply, and cannot be omitted
  format: |-
    <UpdateVariable>
    ...
    </UpdateVariable>
```

[Keeping updates from repeating]
The [不发送]去除变量更新 regex keeps every message's update block from the AI by default. If the AI repeats updates because it cannot see the one it already made (adding affection twice for the same date, say), give that regex min_depth: 2 to keep the update block of the latest AI reply. The cost: more tokens, and the AI may copy the old block; the larger the depth, the more chat history is processed again each turn.

[Log what UIs change]
When the player changes variables directly in a UI (exchanging points for an item, say), the story AI only sees the variables change for no reason, and may "correct" them. Add a 系统日志 (system log) variable to the schema: the UI records the action in it ("<user>用 100 积分兑换了大师之剑"), and clears old entries when the UI belongs to the latest message.
