---
strategy:
  type: selective
---
Purpose: Constraining the AI's common losses of control: omniscience, broken power scaling, extreme emotions, NPCs turning stupid, ignored rules, dropped formats; writing plausibility reviews and hidden chains of thought.

[Common losses of control and remedies]
| Problem | How it shows | Remedy |
|---|---|---|
| Omniscience | NPCs know the protagonist's secrets, or what happened elsewhere | an anti-omniscience rule: characters know only what they experienced, were told, or can reasonably infer; information gaps are kept in the narration |
| Broken power scaling | the weak one-shotting the strong, the strong holding back | a table of rules by level difference (such as DC bands), judging before narrating |
| Extreme emotions | collapse, despair or kneeling at the smallest setback | an emotional stability rule: the strength of a reaction matches how serious the event is, and fits the character's identity and temperament |
| Sudden attitude shifts | throwing themselves at the player, or hating them, for no reason | attitude changes need a cause in events; how much affection can change is limited by rules |
| Turning stupid | characters forgetting their own abilities, doing foolish things unfit for who they are | the file states their abilities and limits; the plausibility review checks them |
| Ignored rules | rules written but not followed | the full rules before or after the character definition, a short reminder at depth 0 for the AI to recall them; fewer rules in force at once |
| Dropped formats | missing variable updates or status bars | an output format emphasis entry (depth 0, last); the protocol says "every turn, without exception" |

[A plausibility review (a hidden chain of thought)]
Have the AI check itself against a list in a tag before writing the story, then write it; a regex removes the tag from the display and from the history sent back.
```yaml
合理性审查:
  rule: 每次回复正文之前，在 <logic_check> 标签内逐条自查，然后再写正文
  checklist:
    - 01 本轮各角色知道的信息是否来自合理途径？
    - 02 战斗/冲突结果是否符合双方等级差？
    - 03 角色态度变化是否有原因、幅度是否合理？
    - 04 是否替主角说话或行动？
    - 05 当前阶段的规则是否遵守？
  format: |-
    <logic_check>
    01: ${是/否，一句话理由}
    …
    </logic_check>
```
Points:
- Keep the list to what this card actually gets wrong: with a long list the AI goes through the motions, and the more items it must output one by one, the more tokens each turn costs.
- The review comes before the story, so it can affect the story; after the story it is only a post-mortem.
- With it, a regex: find_regex '/<logic_check>[\s\S]*?<\/logic_check>/g', source { ai_output: true }, destination { display: true, prompt: true }, an empty replacement.
- If the player's preset already has a chain of thought (common), the card's review may clash with or duplicate it. It can be an optional entry, explained in the creator notes.

[Where things go]
- Long rule tables (judgment tables, combat rules, anti-omniscience details): after the character definition.
- The review list and format reminders: depth 0, late in order (after the preset's in_chat prompts, order above 100).
- Confirm each rule's place in the prompt with preview_prompt.

[Tone and character]
Rules can be spoken by an in-world "system", making the judgments themselves part of the show. But the rules must still be clear and actionable; the character is only the wrapping.
