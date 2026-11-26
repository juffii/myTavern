---
strategy:
  type: selective
---
Purpose: context size, response length, samplers, streaming, reasoning, inline media, function calling, logit bias

Besides the prompt list, a preset holds the request parameters, set in AI Response Configuration. Which of them are shown depends on the connection's provider, as in SillyTavern. The table gives each setting's name in the panel and its key in the preset file.

| Setting | Key | What it does |
|---|---|---|
| Context Size (tokens) | openai_max_context | the largest a request may be; older chat history is cut to fit. Unlocked Context Size lifts the slider's limit |
| Max Response Length (tokens) | openai_max_tokens | the longest a reply may be; longer replies are cut off |
| Streaming | stream_openai | shows the reply while it is being generated |
| Temperature | temperature | how random the word choice is |
| Top P, Top K | top_p, top_k | limit which words may be chosen |
| Min P, Top A, Repetition Penalty | min_p, top_a, repetition_penalty | further samplers (OpenRouter) |
| Frequency Penalty, Presence Penalty | frequency_penalty, presence_penalty | discourage repeating words and topics |
| Seed | seed | -1 is random; a fixed seed repeats results where the API supports it |
| Request model reasoning | show_thoughts | asks for the model's reasoning and shows it |
| Reasoning Effort | reasoning_effort | auto, min, low, medium, high or max, for models that support it |
| Verbosity | verbosity | how long replies should be, for models that support it |
| Squash system messages | squash_system_messages | merges consecutive system messages |
| Character Names Behavior | names_behavior | whether messages are prefixed with the speaker's name |

## Media, tools and search

"Send inline media" sends the images in messages and picture entries to models that accept them, and "Request inline images" lets models that can return images do so. "Enable function calling" lets the model call tools. The Tool Call Recurse Limit is the most requests a single generation may make, the final answer included; it is the same setting as in the Agent panel. "Enable web search" turns on the provider's own search where one exists.

## Other settings

Interleaved Thinking decides which earlier thinking is sent back (Usage/Connections/Reasoning and thinking.md). Prompt cache lifetime applies to connections that take it in the request (Extensions/Context Manager.md). Logit Bias keeps presets of words to ban or encourage, given as text or token ids.
