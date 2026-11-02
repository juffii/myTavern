---
strategy:
  type: selective
---
Purpose: Functions for reading and writing variables (global, chat, message, script and other types), reading, creating, changing and deleting chat messages, and the identity functions of UIs and scripts.

All of these can be called directly in Tavern Helper scripts and frontend UIs.

[Variables]
The variable type argument, option:
- { type: 'global' }; { type: 'character' } the current card; { type: 'chat' } the current chat; { type: 'preset' } the current preset
- { type: 'message', message_id?: number | 'latest' } one message; negative counts from the end (-1 is the latest); the latest by default
- { type: 'script', script_id?: string } script variables; inside a script, script_id can be left out

```ts
getVariables(option): Record<string, any>
replaceVariables(variables, option): void                 // replace them all
updateVariablesWith(vars => { …; return vars }, option)   // read, change, write back; the callback may be async
insertOrAssignVariables(variables, option)                // merge: add what is missing, change what exists
insertVariables(variables, option)                        // only add what is missing
deleteVariable('path', option): { variables, delete_occurred }
getAllVariables(): Record<string, any>   // merged: in a UI, global → card → chat → each message → its own message; in a script, up to the latest message
registerVariableSchema(zodSchema, { type })  // only affects validation shown in the variable manager
```
Paths are dotted, used with lodash: _.get(vars, '神乐光.好感度'), _.set, _.update, _.has. MVU's data is under stat_data in message variables; read and write it through the Mvu functions where possible; see MVU/Script API and events.md.

[Chat messages]
```ts
type ChatMessage = { message_id: number; name: string; role: 'system'|'assistant'|'user'; is_hidden: boolean; message: string; data: Record<string, any>; extra: Record<string, any> };

getChatMessages(range, { role?, hide_state?, include_swipes? }): ChatMessage[]
// range: 0, -1 (the latest), '0-{{lastMessageId}}'; data is that message's variables
setChatMessages([{ message_id, message?, data?, is_hidden?, swipe_id?, swipes? }], { refresh?: 'none'|'affected'|'all' })
createChatMessages([{ role, message, name?, is_hidden?, data? }], { insert_before?: number|'end', refresh? })
deleteChatMessages([message_id, …], { refresh? })
rotateChatMessages(begin, middle, end)   // moves [middle, end) before begin
getLastMessageId(): number
```
- To have the AI reply after creating a user message: await createChatMessages([{ role: 'user', message: '你好' }]); await triggerSlash('/trigger');
- To hide old messages: setChatMessages(_.range(n).map(id => ({ message_id: id, is_hidden: true }))).

[UI and script identity]
```ts
getCurrentMessageId(): number   // the message a frontend UI is in; UIs only
getIframeName(): string         // UIs: TH-message--<message>--<index>; scripts: TH-script--<name>--<id>
getScriptId(): string           // scripts only
reloadIframe(): void
```

[Other]
```ts
substitudeMacros('{{char}} …'): string        // replaces ST macros
errorCatched(fn)                               // wraps a function so errors show as ST notifications
triggerSlash('/command'): Promise<string>      // runs STscript and returns the pipe; throws on error
initializeGlobal('name', value)                // shares an interface with other scripts and UIs
await waitGlobalInitialized('name')            // waits for a shared interface, such as 'Mvu'
```
What Tavern Helper functions can do, do not do with STscript or the low-level SillyTavern.getContext() interfaces.
