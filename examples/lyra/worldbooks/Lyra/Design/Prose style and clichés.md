---
strategy:
  type: selective
---
Purpose: Setting a card's prose style (person, rhythm, what descriptions focus on, reference works), dealing with the AI's stock phrases ("八股": banning them in prompts, cleaning them with regexes), and how the card's style relates to the player's preset. The examples are Chinese, the language these cards are written in.

[The card's style and the preset's]
Players usually have presets of their own that already set style, length and person. A card's style entry should:
- describe only this card's own style (the feel of its genre, its particular way of narrating), not repeat the preset's general demands;
- state it explicitly where it clashes with the preset (such as "本卡固定第二人称" — this card always uses the second person), with a reminder to players in the creator notes;
- sit after the character definition, with a few condensed demands at depth 0 where a stronger effect is needed; its name can include [mvu_plot], so separate variable-update requests leave it out.

[Writing the style entry]
By dimension, each line something that can be done:
```yaml
文风:
  人称: 第二人称，以「你」称呼主角
  视角: 只写主角能感知的事物，不跳到别处
  节奏: 短句为主；动作场面每段不超过三句；日常场面允许慢下来写环境
  描写重点: 声音和气味；修炼时写灵力在经脉里的流动感
  对话: 对话占篇幅一半以上；每个角色的说话方式见各自档案
  用词: 古风但不晦涩；不用网络流行语
  参考: 《XX》的白描、《YY》的对话节奏
  篇幅: 每轮 600~1000 字
```
Words like "文笔优美、细腻生动" (beautiful, delicate and vivid writing) do nothing.

[What 八股 is]
The stock expressions AIs keep reusing in Chinese prose: 「一颗石子投入湖面泛起涟漪」「不是……而是……」「空气仿佛凝固了」「眼中闪过一丝……」「嘴角勾起一抹……的弧度」「指节泛白」「声音带着不容抗拒的……」, and a summing-up flourish at the end of every paragraph. A few do no harm; a flood makes all writing the same.

[Three layers against them]
1. Prompts: list banned expressions with directions to replace them ("用具体动作代替神态套话" — concrete actions instead of stock expressions of manner). Keep the list short: a long one makes the AI notice those very words. At depth 0.
2. Regex cleanup (destination display and prompt): delete or replace typical phrases, for example deleting whole stock sentences first, then cleaning up the stray particles and extra punctuation left behind. No depth: it cleans the display and also keeps these phrases out of the history sent back to the AI (so the AI stops imitating itself); with a depth, what is sent changes when a message crosses it, which breaks the cache. See Regex/Common regexes.md.
3. Example: use the expressions you want in the greeting and samples. AIs imitate samples far better than they obey bans.

[Other common problems]
- Speaking for the player (writing their lines and decisions): the rules say "不描写主角的台词和主动行为，主角的行为只写玩家输入里给出的" (do not write the protagonist's lines and actions beyond what the player's input gives); presets usually have a switch for it too.
- Summing up and elevating at the end: ask for "在动作或对话中自然停下，不做总结，不写感悟" (stop naturally in action or dialogue, no summary, no reflections).
- Repeating the last turn's structure: ask for "每轮的开头方式和句式与上一轮不同" (open each turn differently from the last, with different sentence patterns).
