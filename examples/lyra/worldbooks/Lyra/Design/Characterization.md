---
strategy:
  type: selective
---
Purpose: Writing characters who hold up: the fields of a character file, personality in layers, the way they talk, behavior samples, relationships and stages of growth, and the common ways characters are written badly. Writing a character like a life history: Basics/Character definition and greetings.md.

[What makes a good character]
- Desires and fears: what the character wants and fears decides what they do in a new situation.
- Contradictions: when outward behavior and the inner self differ (a sharp tongue and a soft heart, cheerfulness over a wound), the character has depth.
- Concrete details: habitual gestures, catchphrases, likes and dislikes, things they carry. "温柔" (gentle) does less than "会把便当里自己喜欢的菜夹给你" (gives you the dish she likes best from her lunch box).
- Limits: what they would never do, what they would never say.

[The fields of a file (take what fits)]
```yaml
角色名:
  基本: 年龄、身份（公开/隐藏）、所属
  外貌: 发型、面容、体型、常穿的衣服、标志物
  性格:
    概述: 一句话
    核心: 稳定表现的几个特质，每个配一句表现
    条件: 在什么情况下会出现的另一面
    隐藏: 不轻易表露的部分，什么时候会被看到
  动机: 想要什么、怕什么
  经历: 按人生阶段，经历要能解释性格
  说话方式: 语气、句式、口头禅、称呼别人的方式
  行为样本: 几条具体的行为（遇到某事时会怎样）
  关系: 对每个重要角色的态度
  台词: 几句最能代表他的话
  禁止: 不会做的事、容易被写错的地方
```
- Wrap the file in YAML or an XML tag (<Character_name>…</Character_name>), easy to refer to, and it keeps characters from bleeding into each other.
- The length follows the character's weight and the author's token budget. More important than length is that every line is useful.

[Spell out the way they talk]
AIs most easily write every character in the same voice. For each character, write:
- sentence length, whether they use honorifics, whether they like rhetorical questions, their particles (呢/啦/哦/嘛), dialect or verbal tics;
- how they address different people;
- how their speech changes when angry, shy, sad;
- a few sample lines (only a few: the AI imitates them).

[Growth and stages]
A character whose relationship develops should not be written in one state only: write behavior guidance and transition tendencies for each relationship stage (stranger → familiar → trusting → attached……), and send only the current stage with variables + EJS (see EJS/Dynamic prompt examples.md, on personas in stages). The transition tendencies between stages keep the personality from jumping.

[Common ways to write them badly]
- Piled-up adjectives: "温柔、善良、可爱、坚强" (gentle, kind, cute, strong) — the AI gets nothing it can act on.
- Over-full settings: when every detail must show, the AI crams settings into every line of dialogue.
- Only their attitude to the player: besides revolving around the player, a character should have a life and goals of their own.
- Setting the player: do not write how the player thinks or acts, unless the card's design needs a fixed protagonist.
- Hard-coding the protagonist: when the player decides the protagonist's name and gender (on an opening page, in a persona), do not hard-code the name and gender from a playtest or a default into files and lines. Write 主角 (the protagonist), make forms of address a rule (how they call them at first, how once close), and where a line needs the name, use <user> or EJS reading the protagonist's name variable.
- A persona and greeting that do not match: the greeting is the AI's first sample of the character's voice and must fit the file.
