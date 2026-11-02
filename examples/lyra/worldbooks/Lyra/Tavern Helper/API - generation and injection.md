---
strategy:
  type: selective
---
Purpose: generate/generateRaw and their arguments, injecting prompts with injectPrompts (including injections only for scanning), custom macros with registerMacroLike.

[Requesting a generation]
```ts
generate(config): Promise<string>      // with the current preset (and worldbooks, the card and so on)
generateRaw(config): Promise<string>   // without the preset, ordered yourself with ordered_prompts (worldbooks and the like can still be added as built-in parts)
```
Common config fields:
- user_input: the user input
- should_stream: whether to stream; while streaming, listen to iframe_events.STREAM_TOKEN_RECEIVED_FULLY (the whole text so far) or STREAM_TOKEN_RECEIVED_INCREMENTALLY (the increments)
- should_silence: a silent generation that does not take ST's stop button
- injects: extra prompts to inject, in injectPrompts' format but without id
- overrides: replaces built-in parts, such as { char_description: '…', world_info_before: '', chat_history: { prompts: [] } }
- max_chat_history: 'all' or a number of messages
- preset_name: uses a given preset's prompts and parameters
- custom_api: { apiurl, key, model, source } or { proxy_preset, model }, for another API
- generation_id: a custom request id, for stopGenerationById(id); stopAllGeneration() stops all
- json_schema: { name, value: a JSON Schema } for structured output
- ordered_prompts (generateRaw only): an array of built-in part names or { role, content }; the built-in parts are 'world_info_before', 'persona_description', 'char_description', 'char_personality', 'scenario', 'world_info_after', 'dialogue_examples', 'chat_history', 'user_input'
```js
const reply = await generateRaw({
  user_input: '总结目前的剧情',
  ordered_prompts: ['char_description', { role: 'system', content: '你是剧情总结助手，用 200 字以内总结。' }, 'chat_history', 'user_input'],
});
```
The result does not become a chat message by itself; create one with createChatMessages where needed, and parse MVU variables with Mvu.parseMessage.

[Injecting prompts]
```ts
type InjectionPrompt = {
  id: string;                       // injecting the same id again replaces it
  position: 'in_chat' | 'none';     // none: not sent to the AI, only for worldbook scanning
  depth: number;
  role: 'system' | 'assistant' | 'user';
  content: string;
  filter?: () => boolean | Promise<boolean>;   // when it applies; always by default
  should_scan?: boolean;            // whether it is added to the worldbook's scan text
};
injectPrompts(prompts, { once?: boolean }): { uninject }   // once: only for the next generation
uninjectPrompts(ids)
```
- Injections apply only to the current chat. For every chat, inject when the script loads, and inject again on tavern_events.CHAT_CHANGED.
- Uses: dynamic prompts by variable, markers only for activating selective entries, telling the next generation about a player's choice in a UI (once).
- An injection in_chat at depth 1 or more moves every turn like a single-turn depth entry and costs cache the same way (see Basics/Prompt order and insertion positions.md, on the cache).

[Custom macros]
```ts
registerMacroLike(/<count_lines>(.*?)<\/count_lines>/gi, (context, substring, content) => String(content.split('\n').length));
unregisterMacroLike(regex)
```
Once registered, text matching this regex is replaced when sent and shown. context has message_id and role.
