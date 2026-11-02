---
strategy:
  type: selective
---
Purpose: Sharing data and functions when a card has several scripts and UIs: initializeGlobal/waitGlobalInitialized, communicating by events, a shared data script, choosing where data is stored.

[Why several scripts]
A large card's logic is clearer maintained apart: the schema, the game engine, data (plot lists, item tables) and UI control, one script each. Each runs in its own iframe, and their JS variables do not see each other: sharing must be explicit.

[Sharing an interface: initializeGlobal]
The provider:
```js
const Database = {
  STORY: [ { 版本: '1.0', 章节: ['序章', '雨夜', '离城'] } /* … */ ],
  find(name) { return this.STORY.find(x => x.章节.includes(name)); },
};
initializeGlobal('XX数据库', Database);
```
The user (another script, or a message UI):
```js
await waitGlobalInitialized('XX数据库');
const db = XX数据库;           // available as a global after waiting
```
This is how MVU shares its Mvu object too. Give names a prefix of the card's own, so they do not clash with other cards and extensions.

[Communicating by events]
Between scripts, and between UIs and scripts, use custom events:
```js
// in a UI: the player clicked "推进章节" (next chapter)
await eventEmit('XX:推进章节', { 章节: '离城' });
// in a script:
eventOn('XX:推进章节', async ({ 章节 }) => { /* change variables, inject prompts */ });
```
The Promise eventEmit returns settles once every listener has finished (eventEmitAndWait likewise).

[Where data goes]
| Storage | Lifetime | For |
|---|---|---|
| MVU message variables (stat_data) | one copy per message; rolls back with deleted or regenerated messages | the story's state (most things) |
| chat variables { type: 'chat' } | one copy per chat; no rollback | chat-level settings, running totals, caches |
| card variables { type: 'character' } | travels with the card | the card's default configuration |
| global variables { type: 'global' } | shared by every chat | the player's UI preferences (panel position, light or dark) |
| script variables { type: 'script' } | travels with the script | the script's own settings |
| constants in a script | released with the card | static data (plot tables, item tables) |
| worldbook entries | released with the card; readable by EJS and the AI | data both the AI and UIs use |
The rule: what changes with the story and needs to roll back goes in message variables; what should not roll back (the player's preferences) does not.

[Static data: constants or the worldbook]
- Only for code (UI lists, calculation tables): constants in the shared data script.
- Also for the AI: a worldbook entry, which UIs read with getWorldbook and parse (YAML content, YAML.parse in the UI). One copy of the data, maintained in one place.

[Load order]
Scripts load in no guaranteed order. Users must await waitGlobalInitialized and not assume the provider has run; providers call initializeGlobal as early as possible (at the start of the script).
