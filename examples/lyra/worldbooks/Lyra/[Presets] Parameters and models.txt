---
strategy:
  type: selective
---
Purpose: What a preset's request parameters (temperature, Top P, context, reply length, reasoning, streaming…) each control, suggested values for common models, viewing and changing them in the file tree (parameters.yaml), creating presets.

[parameters.yaml]
presets/<preset>/parameters.yaml holds the preset's main parameters, plain YAML (no --- settings block); read it with read_file and change it with edit_file:
```yaml
temperature: 1             # higher is looser. Story: 0.8–1.2; tasks that must keep a format: 0.6–0.9
top_p: 1                   # nucleus sampling: usually 0.9–1; tune only one of it and temperature
top_k: 0                   # 0 is unlimited; some APIs do not support it
frequency_penalty: 0       # fewer repeated words: 0–0.5
presence_penalty: 0        # encourages new topics: 0–0.5
openai_max_context: 200000 # the maximum context (tokens): a longer prompt has its chat history cut; never above the model's limit
openai_max_tokens: 8000    # the maximum reply length: too small cuts replies off (the update block is last, and goes first)
stream_openai: true        # streaming
reasoning_effort: auto     # auto | min | low | medium | high | max (where the model supports it)
show_thoughts: true        # request and show the model's reasoning
squash_system_messages: false   # merge adjacent system messages
names_behavior: 0          # whether messages are prefixed with names
seed: -1                   # random seed; -1 is random
```
Only these keys are accepted; a value of the wrong type is refused.

[Creating a preset]
Writing parameters.yaml for a preset that does not exist creates it:
- With copy_from: <an existing preset>, the new preset copies all of that preset's prompts, order, regexes and scripts, then applies the parameters you wrote (save a copy like this before reworking someone else's preset).
- Without copy_from, it creates an empty preset with only the basic markers (worldbooks, description, chat history…), to write prompts into.

[Fitting the model]
| Situation | Suggestion |
|---|---|
| Reasoning models (Claude, Gemini's thinking mode, DeepSeek R series) | the card's and preset's chains of thought can be shorter; leave room in the reply length for the reasoning |
| Models with a very large context | that does not mean filling it: longer prompts are costlier, slower and spread attention thinner |
| Models prone to repetition | a moderate frequency penalty, plus cliché-removal regexes |
| Models poor at keeping formats | lower temperature, a format emphasis at depth 0, a shorter and clearer protocol |
| Relay APIs | some parameters may be unsupported or ignored |

[With the card]
- The card's output (story + status bar + choices + variable update) together must be shorter than the maximum reply length, or the final variable update is cut off. Write the recommended maximum reply length in the creator notes.
- A card with a large worldbook needs a maximum context that fits the standing content plus some chat history. Look at the actual tokens with preview_prompt.
