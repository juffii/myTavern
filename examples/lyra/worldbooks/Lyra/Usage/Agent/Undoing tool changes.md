---
strategy:
  type: selective
---
Purpose: undoing tools' changes on regenerate, swipe, delete and branch; recordChanges and rollbackChanges for scripts

When a tool changes a character card, a worldbook, a preset or the chat's variables, myTavern records the change on the message that made the call. If that message is later discarded, the change can be undone with it.

## What is recorded

For each value a tool call changes, the record keeps the value before the change and a hash of the value after it. The record is saved with the message, on its current swipe.

## When changes are undone

Regenerating, swiping, deleting messages or swipes, and branching all discard messages, and the tool changes recorded on those messages can be undone at that point. The Agent panel's "Undo tool changes" setting chooses what happens: Always ask (the default), Always undo, or Never undo.

Changes are undone newest first. If a value has changed again since, by hand or from another chat, it is a conflict and is skipped unless the user chooses otherwise. Deleting or renaming a character card cannot be undone, because its picture and chats cannot follow. Actions done through slash commands are not undone, and a script's own actions only when the script recorded them, as described below.

## For scripts

SillyTavern.getContext() provides two functions for this.

```js
const { recordChanges, rollbackChanges } = SillyTavern.getContext();

// runs run(), records what it changed on the current swipe of message 12, returns run's result
await recordChanges(12, async () => { /* change variables, character cards, worldbooks or presets */ });

// undoes the recorded changes on messages 12 and 13, as myTavern does before regenerating
const done = await rollbackChanges([12, 13], { ask: true, swipes: false, action: 'Reroll' });
```

recordChanges records the chat variables, character cards, worldbooks and presets that run changed. Chat variables are recorded as the difference between before and after, so run should contain only the write being recorded.

rollbackChanges undoes both tool and script changes; negative ids count from the end of the chat. With ask (true by default) it follows the Agent panel's setting, and with ask false it undoes at once. swipes includes every swipe of the messages, not only the one shown, and action names what the user is about to do in the prompt ("continue" by default). It returns false when the user cancels.
