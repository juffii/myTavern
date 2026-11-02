---
strategy:
  type: selective
---
Purpose: eventOn and the other listener functions; common tavern_events, iframe_events and MVU events.

[Listening and emitting]
```ts
eventOn(event, callback): { stop }      // listen
eventOnce(event, callback)              // fire only once
eventMakeFirst(event, callback)         // run before the others
eventMakeLast(event, callback)
eventRemoveListener(event, callback)
eventClearAll()                         // remove all of this script's / UI's listeners (done automatically on unload)
await eventEmit(event, ...data)         // emit an event; custom names work, for scripts and UIs talking to each other
getButtonEvent('button name')           // the event name for a script button being clicked
```

[Common ST events: tavern_events]
- MESSAGE_SENT (message_id): a user message was sent
- MESSAGE_RECEIVED (message_id): an AI reply arrived (after it was written into the message)
- GENERATION_STARTED / GENERATION_ENDED (message_id) / GENERATION_STOPPED: a generation started, ended, was stopped
- GENERATION_AFTER_COMMANDS: before generating, after commands are processed; good for temporary prompt injections
- MESSAGE_UPDATED (message_id), MESSAGE_EDITED, MESSAGE_SWIPED (message_id), MESSAGE_DELETED (message_id)
- CHARACTER_MESSAGE_RENDERED (message_id) / USER_MESSAGE_RENDERED: a message finished displaying
- CHAT_CHANGED (chat_file_name): the chat changed (including a new chat)
- CHAT_COMPLETION_PROMPT_READY ({ chat, dryRun }): the prompt is about to be sent; the chat array can be changed directly
- WORLDINFO_ENTRIES_LOADED: worldbook entries are loaded but not yet activated; the entries that take part in activation can be adjusted
- WORLD_INFO_ACTIVATED (entries): which entries this activation activated
- STREAM_TOKEN_RECEIVED (text): text while streaming
- WORLDINFO_UPDATED, CHARACTER_EDITED, OAI_PRESET_CHANGED_AFTER: a worldbook, card or preset was changed

[Events of frontend UIs and generate: iframe_events]
- MESSAGE_IFRAME_RENDER_STARTED / MESSAGE_IFRAME_RENDER_ENDED: a message UI starts / finishes rendering
- GENERATION_REQUESTED / GENERATION_STARTED / GENERATION_ENDED: the course of a generate or generateRaw request
- STREAM_TOKEN_RECEIVED_FULLY / STREAM_TOKEN_RECEIVED_INCREMENTALLY: generate's streaming output

[MVU events]
Mvu.events.VARIABLE_INITIALIZED, VARIABLE_UPDATE_STARTED, COMMAND_PARSED, VARIABLE_UPDATE_ENDED, BEFORE_MESSAGE_UPDATE; their arguments are in MVU/Script API and events.md.

[Example]
```js
// every 20 AI messages, generate a summary in the background and store it in a chat variable
eventOn(tavern_events.MESSAGE_RECEIVED, errorCatched(async message_id => {
  if (message_id % 20 !== 0) return;
  const summary = await generate({ user_input: '用 300 字总结目前为止的剧情', should_silence: true });
  await insertOrAssignVariables({ 剧情总结: summary }, { type: 'chat' });
}));
```
