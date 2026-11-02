---
strategy:
  type: selective
---
Purpose: Reading and writing variables with the Mvu object in scripts and UIs, listening to update events, threshold events, activating selective entries by variables, and requesting a generation yourself and updating variables from it.

The schema can only validate and correct the updated values: it cannot see the old values or interact with ST. More complex logic is a Tavern Helper script or a frontend UI working on variables through the global Mvu object.

[Before using it]
Wait once at the very start of the code (not again after):
```js
await waitGlobalInitialized('Mvu');
```
In a frontend UI, also wait until its message's variables are ready:
```js
await waitUntil(() => _.has(getVariables({ type: 'message' }), 'stat_data'));
```
(waitUntil needs a small polling helper of your own, or a check with setInterval.)

[Reading and writing variables]
```js
// a message's MVU data; a negative message_id counts from the end; -1 or 'latest' is the latest message
const data = Mvu.getMvuData({ type: 'message', message_id: -1 });
const stat = _.get(data, 'stat_data');

// in a frontend UI, its own message
const mine = Mvu.getMvuData({ type: 'message', message_id: getCurrentMessageId() });

// change it and write it back
_.update(mine, 'stat_data.白娅.依存度', v => v + 5);
await Mvu.replaceMvuData(mine, { type: 'message', message_id: getCurrentMessageId() });

// parse text with update commands (<JSONPatch> or _.set); returns the updated data without writing it back
const next = await Mvu.parseMessage('<JSONPatch>[...]</JSONPatch>', data);

// whether separate model parsing is running
Mvu.isDuringExtraAnalysis();
```
The data looks like { stat_data: the actual variables, initialized_lorebooks: …, ... }.

[Events]
Listen with eventOn(Mvu.events.XXX, callback):
- VARIABLE_INITIALIZED (variables, swipe_id): when a new chat initializes its variables.
- VARIABLE_UPDATE_STARTED (variables): an update round starts.
- COMMAND_PARSED (variables, commands, message_content): all update commands were parsed; the commands can be changed. A command looks like { type: 'set'|'insert'|'delete'|'add'|'move', args: [path, ...], reason, full_match }.
- VARIABLE_UPDATE_ENDED (variables, variables_before_update): an update round ended; change variables (the new values) directly and compare with the old ones.
- BEFORE_MESSAGE_UPDATE ({ variables, message_content }): the result is about to be written back to the message.

```js
await waitGlobalInitialized('Mvu');

// fix the '-' Gemini adds to Chinese paths
eventOn(Mvu.events.COMMAND_PARSED, (_variables, commands) => {
  commands.forEach(command => {
    command.args[0] = command.args[0].replaceAll('-', '');
  });
});

// limit one change to at most 3 (the schema cannot: it does not see the old value)
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, old_variables) => {
  const old_value = _.get(old_variables, 'stat_data.白娅.依存度');
  _.update(variables, 'stat_data.白娅.依存度', v => _.clamp(v, old_value - 3, old_value + 3));
});

// detect a threshold crossed, and set a flag hidden from the AI
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, old_variables) => {
  const before = _.get(old_variables, 'stat_data.白娅.依存度');
  const after = _.get(variables, 'stat_data.白娅.依存度');
  if (before < 30 && after >= 30) _.set(variables, 'stat_data.$flag.依存度突破30', true);
});

// keep the AI from changing a variable
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, old_variables) => {
  _.set(variables, 'stat_data.白娅.依存度', _.get(old_variables, 'stat_data.白娅.依存度'));
});
```

[Activating selective entries by variables]
Inject text that is only scanned, never sent to the AI, and use it as the selective entries' keys:
```js
await waitGlobalInitialized('Mvu');
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, variables => {
  const v = _.get(variables, 'stat_data.白娅.依存度');
  const stage = v < 20 ? '一' : v < 40 ? '二' : v < 60 ? '三' : v < 80 ? '四' : '五';
  injectPrompts([{ id: '激活-白娅阶段', position: 'none', depth: 0, role: 'user', content: `白娅阶段${stage}`, should_scan: true }]);
});
```
Or use filter so it applies only when a condition holds (good for one-time event entries, with the entry's sticky and cooldown):
```js
$(() => {
  injectPrompts([{
    id: '依存度归零事件', position: 'none', depth: 0, role: 'system', should_scan: true,
    content: '【【依存度归零事件】】',
    filter: () => _.get(getAllVariables(), 'stat_data.白娅.依存度') === 0,
  }]);
});
```
Most of the time an EJS condition on the variables is simpler; see EJS/Dynamic prompt examples.md.

[Requesting a generation and updating variables yourself]
```js
await waitGlobalInitialized('Mvu');
const old_data = Mvu.getMvuData({ type: 'message', message_id: getCurrentMessageId() });
const message = await generate({ user_input: '你好' });
const data = await Mvu.parseMessage(message, old_data);
// only to update variables: write back to the current message
await Mvu.replaceMvuData(data, { type: 'message', message_id: getCurrentMessageId() });
// or create a new message with the reply and its variables
await createChatMessages([{ role: 'assistant', message, data }]);
```
