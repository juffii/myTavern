---
strategy:
  type: selective
---
Purpose: requesting and showing reasoning, sending thinking back (Interleaved Thinking), Add to Prompts

Many models reason before they answer. myTavern can ask for that reasoning, show it above the reply, keep it with the message, and send it back to the model in later requests when the API needs it.

## Requesting and showing reasoning

The preset's "Request model reasoning" setting (show_thoughts) asks the API to return the model's reasoning, which then appears above the reply. "Reasoning Effort" (auto, minimum, low, medium, high, maximum) tells models that support it how much to think.

Some models write their reasoning into the reply text itself, between tags such as <think> and </think>. AI Response Formatting → Reasoning handles those: Auto-Parse moves the text between the configured prefix and suffix out of the reply and into the reasoning block, Auto-Expand opens reasoning blocks by default, and Show Hidden marks replies where the model reasoned but did not reveal the text. The reasoning and any signature the API attached are saved with each message.

## Sending thinking back

When a model calls tools, some APIs want its earlier thinking back in the next request. Which thinking is sent back in the API's own format is decided by the preset's Interleaved Thinking setting, available for OpenRouter, Custom and Claude:

| Option | What is sent back |
|---|---|
| Since Last User Message (default) | the thinking of this turn's tool calls; a tool step without thinking of its own borrows this turn's latest reply that has some |
| Active Tool Chain | the same, but a step without thinking borrows the reply just before the tool chain |
| Disabled | nothing; direct Claude connections still get this turn's signed tool-call thinking, which that API requires |
| All Messages | every earlier reply's thinking |

"All Messages" can fail with newer Claude models: they accept a thinking block only if everything before it is unchanged, and worldbook entries inserted at a depth change earlier parts of the prompt every turn.

Each API has its own format. Claude gets its thinking and redacted_thinking blocks exactly as they came. OpenRouter gets reasoning_details, or reasoning_content when there are none. Google's native API gets only the thought signatures, without the text, and xAI gets nothing because its Chat Completions API has no such field. DeepSeek, Moonshot, OpenCode Go, Z.AI, SiliconFlow and Custom connections use reasoning_content. DeepSeek and the Kimi K2.7 and K3 models read the thinking of all earlier turns in requests with tools, so for them every saved thinking is sent unless the setting is Disabled. A signature is only ever sent to the same model and API that produced it.

## Add to Prompts

Independent of the API's format, AI Response Formatting → Reasoning Formatting → Add to Prompts puts earlier thinking into the text of the most recent AI messages, wrapped in the configured prefix, suffix and separator. Max Additions sets how many messages get it. Thinking that was already sent back in the native format is not repeated as text.
