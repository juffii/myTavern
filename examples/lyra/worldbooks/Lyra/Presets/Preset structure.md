---
strategy:
  type: selective
---
Purpose: What a preset is made of: the prompt list and its order, markers, relative and in_chat positions, switches, parameters, the regexes and scripts a preset carries; how a preset and a card combine into the final prompt.

[What a preset is]
A preset decides "how the prompt sent to the AI is organized" and "the request parameters". The card provides content (characters, worldbook, greetings); the preset provides the frame (identity, style, length, chain of thought, output format, the order of the parts). The same card under another preset may behave entirely differently.

[The prompt list]
In the file tree: presets/<preset>/<prompt>.txt, in list order (move_file before changes it). Each prompt:
- An ordinary prompt: role (system/user/assistant), content, a switch.
- A marker: holds the place for a part of the character card; it has no body and can only be reordered and switched on or off:
  chatHistory, worldInfoBefore, worldInfoAfter, charDescription, charPersonality, scenario, personaDescription, dialogueExamples.
  Switching a marker off stops that content from being sent (switch off worldInfoBefore, and no constant entry before the character definition is sent).
- position: relative (appearing before or after the chat history, by list order) or in_chat (inserted into the chat history by depth, sorted with worldbook depth entries, order 100 by default).

A typical preset's order:
```
the start: identity / jailbreak / world rules…… (ordinary prompts)
worldInfoBefore
charDescription / charPersonality / scenario
worldInfoAfter
personaDescription
dialogueExamples
chatHistory
the end: style, length, person, chain of thought, output demands (ordinary prompts, or in_chat at depth 0–1)
```

[Switch groups]
Community presets often turn several options of one kind into a "switch group": a separator entry (such as "—— 人称（选一个开启）——", "person: enable one") followed by mutually exclusive options the player switches by taste. When writing presets, keep this structure, with names saying "pick one" or "any number".

[Parameters]
Temperature, Top P, maximum context, maximum reply length, streaming, reasoning effort and so on; see Presets/Parameters and models.md. In the file tree: presets/<preset>/parameters.yaml.

[Regexes and scripts a preset carries]
A preset can carry regexes and Tavern Helper scripts too (active while the preset is): regexes hiding the chain of thought, the preset's own status bar. When the card and the preset both handle the same tag, they may clash (hidden twice, rendered twice): look at both when troubleshooting.

[Presets and cards together]
- What the card depends on (the worldbook markers switched on, the chat history present, no output format clashing with the card's) goes in the creator notes.
- Macros such as {{char}} and {{user}}, and EJS, run in presets too.
- Get agreement before changing the player's preset; better still, save a copy and change that.
