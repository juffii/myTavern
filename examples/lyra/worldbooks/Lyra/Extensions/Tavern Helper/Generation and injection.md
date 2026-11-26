---
strategy:
  type: selective
---
Purpose: generate and generateRaw with all options, tools and structured output, stopping, injectPrompts, custom macros

Scripts and interfaces can ask the AI for text without it becoming a chat message, add their own text to the prompts of normal generations, and define macros of their own.

## generate and generateRaw
```ts
generate(config): Promise<string | GenerateDetailedResult>      // with the preset in use (worldbooks, character card, chat history…)
generateRaw(config): Promise<string | GenerateDetailedResult>   // without the preset: ordered_prompts gives the order
```
Config:
| Field | Meaning |
|---|---|
| user_input | the user input of this request |
| image | File, base64 or URL, or an array of them |
| should_stream | stream (default false); fires iframe_events.STREAM_TOKEN_RECEIVED_FULLY / _INCREMENTALLY |
| should_silence | default false: the request takes SillyTavern's stop button; true: it does not |
| should_return_reasoning | return { content, reasoning } instead of a string |
| generation_id | an id for stopGenerationById and for telling events apart; random by default |
| preset_name | 'in_use' or a preset's name (generate) |
| max_chat_history | 'all' (default) or a number of messages |
| overrides | replace parts: world_info_before, persona_description, char_description, char_personality, scenario, world_info_after, dialogue_examples, chat_history: { with_depth_entries (default true), author_note, prompts: RolePrompt[] } |
| injects | extra prompts, shaped like injectPrompts' without id |
| custom_api | another API: { proxy_preset } or { apiurl, key, model, source (default 'openai') }, plus max_tokens, temperature, frequency_penalty, presence_penalty, top_p, top_k ('same_as_preset', 'unset' or a number), and for source 'custom' custom_include_body, custom_exclude_body, custom_include_headers |
| tools, tool_choice | OpenAI-format tool definitions; the model may return tool_calls instead of text. tool_choice: 'auto', 'required', 'none', or a named function |
| json_schema | { name, value, description?, strict? }: force JSON output (a string to JSON.parse). Not together with tools |
| ordered_prompts (generateRaw) | an array of placeholders — 'world_info_before', 'persona_description', 'char_description', 'char_personality', 'scenario', 'world_info_after', 'dialogue_examples', 'chat_history', 'user_input' — and { role, content, image? } prompts; placeholder_prompt_default_order is ST's default order |
GenerateDetailedResult: { content, reasoning?, reasoning_signature?, tool_calls?: { id, type: 'function', function: { name, arguments (JSON string) }, thought_signature? }[] }. Check with typeof result === 'string'.
The result does not become a chat message; createChatMessages adds one.
Events in order: iframe_events.GENERATION_REQUESTED (its listeners may change the config), GENERATION_STARTED, the stream events, GENERATION_ENDED (text, generation_id).

## Stopping and models
stopGenerationById(id): boolean; stopAllGeneration(): boolean; getModelList({ apiurl, key? }): Promise<string[]>; getProxyPresetNames(): string[].

## injectPrompts
```ts
type InjectionPrompt = { id: string; position: 'in_chat' | 'none'; depth: number; role: 'system' | 'assistant' | 'user';
                         content: string; filter?: () => boolean | Promise<boolean>; should_scan?: boolean };
injectPrompts(prompts, { once?: boolean }): { uninject: () => void }
uninjectPrompts(ids: string[])
```
An injection with the same id as an earlier one replaces it. An injection lasts until it is uninjected or the iframe that made it unloads; with once, it applies only to the next generation and is removed when that generation ends or is stopped. filter is checked at each generation to decide whether the injection applies.

An injection with position 'none' is not sent. With should_scan: true it is still scanned by the worldbooks, so it can activate entries without adding text to the prompt.

## Custom macros
registerMacroLike(regex, (context, substring, ...groups) => string): { unregister }. Text matching the regex is replaced when prompts are built and messages shown; context has message_id and role. Registered from an iframe, it is unregistered when that iframe unloads. unregisterMacroLike(regex).
