---
strategy:
  type: selective
---
Purpose: When a card asks the AI to output several structured parts every turn (chain of thought, story, judgments, state, choices, variable updates): designing one output protocol, where it goes, and how to keep parts from being dropped.

[Why one protocol]
When every system adds its own "output X at the end of your reply", after a few of them the AI gets the order wrong and drops one. Put every output part into one protocol that fixes the order and each part's format, and let other entries only refer to it.

[What it looks like]
```yaml
输出协议:
  rule:
    - 每次回复按下面的顺序输出，各部分用对应的标签包住，不能遗漏、不能调换
    - 标签外不输出任何解释
  order:
    1. <logic_check>：按合理性审查逐条自查（玩家看不到）
    2. 正文：剧情，遵守文风要求
    3. <battle_judge>：仅在发生交锋时输出，格式见 `战斗判定`
    4. <selection>：4 个行动选项，格式见 `行动选项`
    5. <UpdateVariable>：变量更新，格式见 `变量输出格式`，必须是最后一部分
```
- Each part's detailed format is in its own entry (rule + format); the protocol lists only the order and the names to refer to.
- State when optional parts appear ("only when…").
- The variable update comes last: MVU parses from the end of the reply, and at the end it is also least likely to be crowded out by the story.

[A protocol that changes with the stage, with EJS]
Different stages need different parts (character creation needs no choices; a fight must have a judgment):
```
<%_ const phase = getvar('stat_data.进程.阶段', { defaults: '日常' }); _%>
输出协议:
  order:
    - 正文
<%_ if (phase === '战斗回合') { _%>
    - <battle_judge>：本轮必须输出
<%_ } _%>
<%_ if (phase !== '创角阶段') { _%>
    - <selection>：4 个行动选项
<%_ } _%>
    - <UpdateVariable>：必须是最后一部分
```

[Where it goes]
- The full protocol: depth 0, late in order (such as 1400, after the preset's in_chat prompts). Decide deliberately whether its name has [mvu_update]: when the protocol includes story parts, it must not.
- Long format descriptions of each part: after the character definition, recalled from the protocol.
- When the model tends to drop parts, add one line of emphasis at the very end: "本轮回复必须以 </UpdateVariable> 结束" (this reply must end with </UpdateVariable>).

[Clashes with the player's preset]
The player's preset may have its own chain-of-thought format, length requirements and output structure. Let the card's protocol take as little of the format as possible: every part besides the story has its own tag, hidden or rendered by regexes, and the story itself is given no required structure. Write the settings it needs in the creator notes (such as "turn off the preset's status bar").

[Checking]
playtest two or three turns: are all parts there, in the right order? preview_prompt: where does the protocol entry sit at the end of the prompt? The saved turn files show full replies, for checking what the result clips.
