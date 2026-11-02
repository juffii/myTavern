---
strategy:
  type: selective
---
Purpose: Designing a card's chain of thought (the AI analyzes before writing the story): when it is needed, in the card or left to the preset, how to write the steps, how to hide it, and how it relates to models' own reasoning.

[When it is needed]
- Many rules and complex state, where the AI should "check the sheet" before writing (stages, events, judgments, several characters present).
- To prevent common loss of control (omniscience, broken power scaling); see the plausibility review in Design/Constraining AI behavior.md.
- Simple companion cards do not need one; many players' presets and models (reasoning models) already have a chain of thought.

[In the card or in the preset]
- A preset's chain of thought is general (moving the story, checking style), and the player chooses it.
- A card's chain of thought holds only this card's own analysis: what the current stage calls for, what events must be handled, numeric judgments, how variables must change.
- The card's analysis can be a short list inside the variable update's <Analysis> (the standard MVU form does exactly that; see MVU/Variable prompts.md), instead of a separate chain of thought that might clash with the preset's.

[Writing the steps]
```yaml
剧情分析:
  rule: 写正文之前，在 <think_card> 中按步骤简要分析，每步一两句
  steps:
    - 当前阶段和本轮目标：recall `阶段规则`，说明这一轮应推进到哪里
    - 在场人物和他们知道的信息
    - 待处理事件：逐个说明如何在本轮叙述
    - 需要判定的行动：判定结果
    - 本轮结束的位置：停在哪里把行动交还给玩家
```
- Give each step a clear output; an empty step such as "think about the story" does nothing.
- Ask for brevity (a sentence or two per step), or the tokens all go to thinking.
- Refer to rules with recall instead of repeating them in the chain of thought.

[Hiding it]
One regex: find_regex '/<think_card>[\s\S]*?<\/think_card>\s*/g', source { ai_output: true }, destination { display: true, prompt: true }, an empty replacement. For players who want to see it, fold it instead (destination display, replaced with <details>).

[Reasoning models]
When the model has its own reasoning (thinking output separately), the card's chain of thought can be shorter, or go into the reasoning: "in your thinking, confirm the following in turn". myTavern stores the model's reasoning separately, out of the story text.
