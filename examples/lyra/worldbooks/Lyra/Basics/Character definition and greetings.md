---
strategy:
  type: selective
---
Purpose: Where settings go, character settings written like a life history (one common way), writing greetings, prose style entries, creator notes.

[Where settings go]
- In current cards the description is usually left empty or holds a sentence or two of overview; the actual settings live in the worldbook, where they can be split into entries, sent when needed, and staged with variables.
- The main characters' full settings are constant entries after the character definition; side characters, places and organizations are selective entries sent by keys; the world overview is a constant entry before the character definition.

[Character settings written like a life history]
Tying life experience to personality traits helps the AI keep the character, and lets it infer how they react in new situations. An example follows (in Chinese, like the cards it is for); add or drop fields as the character needs:

```yaml
心爱:
  gender: 女
  age: 15
  identity:
    public: 铃兰高校高二三班学生、摄影社成员
    hidden: 业余 cosplay 模特
  life_story:
    childhood(0~7岁):
      - 生于幸福的家庭，与义兄<user>一起长大
      - 5岁时偶然接触摄影，从此着迷
    adolescence(8~13岁):
      - ...
  current state:
    - 对 cos 摄影充满期待又担心被发现
  personality:
    overview: 外表倔强嘴硬，内心温柔敏感
    trait:
      core:
        嘴硬心软: 表面强硬，难以坦诚表达真实情感
      conditional:
        坦率: 只有在极度紧张时才会说出依赖
      hidden:
        占有欲强: 对哥哥有强烈的独占欲，但小心掩饰
  habit:
    - 遇到困难时会下意识咬下唇
  appearance:
    height: 158cm
    hair: 黑色中长发，发尾微翘
    attire:
      casual: 白色或粉色短袖T恤配百褶裙
  feature:
    - 始终佩戴哥哥送的海豚发卡
```

Points:
- The experiences should explain the personality; split the personality into core, conditional and hidden traits, so the character is not one-note.
- Habits, verbal tics and concrete details do more than adjectives: "温柔" (gentle) does less than "会把便当里自己喜欢的菜夹给你" (gives you the dish she likes best from her lunch box).
- Spell out the attitude toward each important character (relationship: name: attitude).
- Do not set <user>'s personality and behavior unless the card's design needs it (such as playing a fixed identity); then write a separate <user> entry.

[Greetings]
The greeting is the AI's first example of the prose style, length and format, and it sets where the story starts.
- Give the scene, the characters and a hook the player can respond to, and end where the action passes to <user>.
- Do not speak or decide for <user>.
- The length, person, style and paragraphing are what you want the AI to keep; if the card asks the AI to output a particular format every time (an update block, a status bar tag), write it in that format in the greeting too.
- Different openings go in alternate greetings; an MVU card can put each opening's initial variables at the end of its greeting (see MVU/Overview and setup.md).
- A greeting can be only a placeholder (such as <开局页/>) that a regex replaces with an opening UI; see UI/Opening page.md.

[Prose style entries]
When the style must be fixed, write a separate constant entry (at depth 0 or after the character definition) describing the narrative person, the language, the rhythm of sentences and what descriptions focus on, with reference authors or works. Written by dimension in YAML, this works far better than one line like "文笔优美" (beautiful writing).

[Creator notes]
For players: how the card plays, how to start, the recommended preset and settings, known problems. They are not sent to the AI.
