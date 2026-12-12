---
strategy:
  type: selective
---
Purpose: requesting and showing reasoning, sending thinking back, stale Claude thinking, Add to Prompts

Many models reason before they answer. myTavern can ask for that reasoning, show it above the reply, keep it with the message, and send it back to the model in later requests when the API needs it.

## Requesting and showing reasoning

The preset's "Request model reasoning" setting (show_thoughts) asks the API to return the model's reasoning, which then appears above the reply. "Reasoning Effort" (auto, minimum, low, medium, high, maximum) tells models that support it how much to think.

Some models write their reasoning into the reply text itself, between tags such as <think> and </think>. AI Response Formatting → Reasoning handles those: Auto-Parse moves the text between the configured prefix and suffix out of the reply and into the reasoning block, Auto-Expand opens reasoning blocks by default, and Show Hidden marks replies where the model reasoned but did not reveal the text. The reasoning and any signature the API attached are saved with each message.

## Sending thinking back

Some APIs want the model's earlier thinking back in later requests. myTavern sends it in each API's own format, as much as that API reads; there is no setting for it:

| Thinking | What is sent back |
|---|---|
| Signed (Claude's thinking blocks, OpenRouter's reasoning_details) | every reply's, exactly as it came; the API drops what the model cannot read |
| DeepSeek, Kimi K2.7 and K3, in requests with tools | every saved thinking |
| Other APIs | the thinking of this turn's tool calls; a tool step without thinking of its own borrows this turn's latest reply that has some |

Each API has its own format. Claude gets its thinking and redacted_thinking blocks exactly as they came. OpenRouter gets reasoning_details, or reasoning_content when there are none. Google's native API gets only the thought signatures, without the text, and xAI gets nothing because its Chat Completions API has no such field. DeepSeek, Moonshot, OpenCode Go, Z.AI, SiliconFlow and Custom connections use reasoning_content. A signature is only ever sent to the same model and API that produced it.

Newer Claude models (Fable 5.1 and later, Opus, Sonnet and Haiku 5.5) bind each thinking block to everything before it, so a worldbook entry or note inserted at a depth that changes an earlier part of the prompt makes the block stale. On Anthropic's own API, myTavern asks the API to drop stale blocks. When an API still refuses a request over a thinking signature (a proxy, OpenRouter), myTavern sends it once more without any thinking; that reply is written without the earlier reasoning.

## Add to Prompts

Independent of the API's format, AI Response Formatting → Reasoning Formatting → Add to Prompts puts earlier thinking into the text of the most recent AI messages, wrapped in the configured prefix, suffix and separator. Max Additions sets how many messages get it. Thinking that was already sent back in the native format is not repeated as text.
