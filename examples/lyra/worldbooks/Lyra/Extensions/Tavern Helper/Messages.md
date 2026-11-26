---
strategy:
  type: selective
---
Purpose: reading, changing, creating, deleting and moving chat messages; the displayed message

These functions work on the messages of the open chat. Messages are numbered by message_id from 0, and every function that changes messages saves the chat.

## Shapes
```ts
type ChatMessage = { message_id: number; name: string; role: 'system' | 'assistant' | 'user'; is_hidden: boolean;
                     message: string; data: Record<string, any>; extra: Record<string, any> };   // data: the message variables
type ChatMessageSwiped = { message_id; name; role; is_hidden; swipe_id: number; swipes: string[];
                           swipes_data: Record<string, any>[]; swipes_info: Record<string, any>[] };
```

## Functions
```ts
getChatMessages(range: string | number, { role?: 'all'|'system'|'assistant'|'user', hide_state?: 'all'|'hidden'|'unhidden', include_swipes?: boolean })
// range: 0, -1 (the latest), '0-10', '0-{{lastMessageId}}'; include_swipes: true returns ChatMessageSwiped[]
setChatMessages([{ message_id, ...fields of ChatMessage or ChatMessageSwiped }], { refresh?: 'none' | 'affected' | 'all' }): Promise<void>
createChatMessages([{ role, message, name?, is_hidden?, data?, extra? }], { insert_before?: number | 'end', refresh? }): Promise<void>
deleteChatMessages(message_ids: number[], { refresh? }): Promise<void>
rotateChatMessages(begin, middle, end, { refresh? }): Promise<void>   // moves [middle, end) to before begin
getLastMessageId(): number
```
getChatMessages returns the messages that exist in the range, in ascending order of message_id.

setChatMessages changes only the fields it is given. message is the text of the current swipe, swipes replaces all the swipes, swipe_id switches to another swipe, data sets the message variables, and is_hidden hides the message from the AI.

The refresh option decides how the chat is redrawn after a change. 'affected', the default, renders the changed messages again, which fires USER_MESSAGE_RENDERED or CHARACTER_MESSAGE_RENDERED. 'all' reloads the whole chat and fires CHAT_CHANGED, and 'none' does not redraw anything.

Creating a message does not make the AI reply. To send a message and get a reply, create it and then trigger a generation:

```js
await createChatMessages([{ role: 'user', message: text }]);
await triggerSlash('/trigger');
```

## The displayed message
```ts
formatAsDisplayedMessage(text, { message_id?: 'last' | 'last_user' | 'last_char' | number }): string  // text as the chat would show it (regexes, macros, markdown)
retrieveDisplayedMessage(message_id): JQuery<HTMLDivElement>   // the .mes_text element
refreshOneMessage(message_id, $mes?): Promise<void>
```
