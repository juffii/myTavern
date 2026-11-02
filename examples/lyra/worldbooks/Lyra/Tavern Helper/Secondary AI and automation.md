---
strategy:
  type: selective
---
Purpose: Extra background requests to the AI for side tasks (summaries, NPC messages, phone chats, correcting variables, image prompts): writing them with generate/generateRaw, structured output, cost and concurrency control.

[When a secondary AI is needed]
The main reply already writes the story, updates variables and outputs the state; adding more tasks lowers its quality. Good to split off:
- A story summary every N messages, stored in chat variables or the chat worldbook (long-term memory).
- A phone: messages NPCs send, social posts, forum threads.
- Generated content: random events, quests, shop stock, enemies.
- Correction: checking whether the main reply missed a variable update, and making it up.
Every secondary request costs money: give players a switch, and say how often it runs.

[generate and generateRaw]
- generate: with the current preset, worldbooks, card and chat history, like a normal reply, except the result does not become a message. For "write something in the character's voice".
- generateRaw: without the preset, prompts ordered yourself with ordered_prompts, carrying only the parts needed. For tool-like tasks (summarizing, extracting, generating JSON): fewer tokens, more control.
- custom_api lets a side task use another, cheaper model (the player has to configure it).

[How to write it]
```js
async function summarize() {
  const text = await generateRaw({
    user_input: '用 300 字以内总结目前为止的剧情要点：人物关系变化、未解决的线索、重要承诺。',
    ordered_prompts: [
      { role: 'system', content: '你是剧情记录员，只输出总结，不写别的。' },
      'chat_history',
      'user_input',
    ],
    max_chat_history: 30,
    should_silence: true,
  });
  await insertOrAssignVariables({ 剧情总结: text.trim() }, { type: 'chat' });
}
eventOn(tavern_events.MESSAGE_RECEIVED, errorCatched(async id => {
  if (id > 0 && id % 20 === 0) await summarize();
}));
```

[Structured output]
For results code will parse, ask for JSON and validate it:
```js
const raw = await generateRaw({
  user_input: '生成一个路过的 NPC',
  ordered_prompts: [
    { role: 'system', content: '只输出一个 JSON 对象：{"名字": string, "身份": string, "性格": string, "第一句话": string}，不要代码块。' },
    'user_input',
  ],
  json_schema: { name: 'npc', value: { type: 'object', properties: { 名字: { type: 'string' }, 身份: { type: 'string' }, 性格: { type: 'string' }, 第一句话: { type: 'string' } }, required: ['名字', '身份', '性格', '第一句话'] } },
});
const Npc = z.object({ 名字: z.string(), 身份: z.string(), 性格: z.string(), 第一句话: z.string() });
const npc = Npc.parse(JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '')));
```
Not every API supports json_schema; have a fallback when parsing fails (retry once, or give up), and never let the error interrupt play.

[Control]
- No concurrency: do not start a task again while it is running (a boolean flag).
- No blocking: run in the background after MESSAGE_RECEIVED, never awaited on the player's path.
- Fail quietly: log in the catch, with at most one toastr notice.
- Switchable: settings (script variables) control whether it runs and how often.
- When a result becomes a message, use createChatMessages; with a variable update, parse it with Mvu.parseMessage (see MVU/Script API and events.md).
