---
strategy:
  type: selective
---
Purpose: Writing settings and rules in YAML/XML, recall, writing rule/format output formats, entry design for multi-character cards, general principles.

What follows is a style common in the community (mostly from 青空莉's way of writing prompts), as the default; when the author has a style of their own, theirs comes first. The examples are in Chinese, the language of the cards they are written for.

[Settings and rules in YAML]
YAML shows belonging with colons and levels with indentation: clearly structured, fewer tokens than prose, and easy for the AI to understand and recall by structure.

```yaml
---
角色详情:
  络络:
    身份: 高二学生，摄影社成员
    性格: ...
rule: 你必须在之后理解`角色关键信息`时 recall 角色对应的`角色详情`
```

- --- starts a document, and its top-level key names this block of prompt. It can then be referred to exactly: `角色详情`document, `络络`mapping inside `角色详情`document.
- When YAML is mixed with plain text, end the document with ..., or put the YAML in a code block.
- An XML tag around a block of prompt (such as <世界观>…</世界观>) is just as easy to refer to.
- Anchors save tokens: &name defines, *name refers, <<: *name merges. The AI understands them even when the YAML is not strictly valid.

[recall: making the AI remember earlier content]
Put the full rule somewhere unobtrusive (before or after the character definition), and where it is needed (depth 0, the analysis steps of an output format) write only "recall `<document>`", or have the AI list the relevant rules in its thinking steps. This is steadier and costs less attention than putting the whole rule at depth 0.

[Extra output formats]
When the AI must output a status bar, choices, variable updates or another format:

```yaml
---
状态栏:
  rule: 你必须在回复末尾插入<status_block>块来显示状态栏
  format: |-
    <status_block>
    ■ ${角色名称，仅显示当前剧情中占比最多的一名角色}:
       心情: ${用↑↓→表示好感变化}(${变化原因})
       衣着: ${具体描述当前衣着，最多20字}
       行动: ...
    </status_block>
```

- rule is a rule the AI follows without outputting it; format is what to output.
- ${description}: what the AI fills in by the description. $(requirement): a requirement to follow, not output, such as $(以下按英文输出). ...: continue in the same pattern. All other text is output as written.
- Wrap the whole output in one XML tag, so regexes can handle it (hiding it in old messages, replacing it with a UI).
- Put the full format after the character definition, and a short emphasis at depth 0:

```yaml
---
状态栏强调:
  rule: The following must be inserted to the end of reply, and cannot be omitted
  format: |-
    <status_block>
    ...
    </status_block>
```

- A format can refer to other parts: write ${special status} under basic, and give each character their own content under special status at the same level.
- For JSON output, define the structure with a TypeScript type or zod in a type field, and write ${以JSON格式输出Chat[]，不少于10个} in format.

[Entries for multi-character cards]
- Character activation: a selective entry whose keys are words that mention the character, with the content 【【角色名】】; the other entries' only key is 【【角色名】】.
- Character details: after the character definition, a complete setting written like a life history (see Basics/Character definition and greetings.md).
- Character key points: after the character definition, a few points, asking the AI to recall the character details; can be left out with few characters.
- Character stages: only the current stage is sent, by affection or another variable (with EJS); since it changes only when a stage is crossed, it can go after the character definition.
- The cast list: after the character definition, a line or two per character and where they may appear, so characters not activated can still come in naturally. Content that changes every turn, such as current locations or who is present, goes at depth 0.
- An entrance reminder: a constant entry at depth 0, one sentence asking the AI to bring in characters from the cast list at good moments and balance their parts.

[General principles]
- One entry covers one thing, and its name says what.
- Write rules as requirements that can be carried out (when, what, how much), not vague adjectives.
- Do not pile up prohibitions; say clearly what should be done.
- For writing whose effect is uncertain, let the author play a few turns and adjust, rather than writing everything out at once.
