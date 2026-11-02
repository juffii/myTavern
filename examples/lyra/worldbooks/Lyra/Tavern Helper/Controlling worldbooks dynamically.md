---
strategy:
  type: selective
---
Purpose: Ways to control which worldbook entries take effect by game state (injecting scan text, EJS, scripts changing entries, chat worldbooks), their costs and where each fits.

[Four ways, lightest first]
1. Injecting text only for scanning (recommended): a script writes the state (the current place, chapter, who is present) as text and injects it with position: 'none', should_scan: true. It is not sent to the AI, only scanned for keys, and the matching selective entries are activated.
```js
await waitGlobalInitialized('Mvu');
function sync() {
  const stat = _.get(Mvu.getMvuData({ type: 'message', message_id: 'latest' }), 'stat_data', {});
  injectPrompts([
    { id: 'scan-地点', position: 'none', depth: 0, role: 'system', should_scan: true, content: String(_.get(stat, '世界.地点', '')) },
    { id: 'scan-章节', position: 'none', depth: 0, role: 'system', should_scan: true, content: `当前章节：${_.get(stat, '剧情.当前章节', '')}` },
  ]);
}
eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, () => setTimeout(sync, 0));
eventOn(tavern_events.CHAT_CHANGED, sync);
$(() => sync());
```
   The selective entries' keys are words matching the injected text (the place name, "当前章节：雨夜"). Injections apply only to the current chat; inject again when the chat changes.
2. EJS conditions: wrap the entry's content in @@if or if, so it is not sent when the condition is false (see EJS/Dynamic prompt examples.md). The worldbook is not changed, and rollback by message works by itself. For "one entry whose content changes by state".
3. A script changing entries (switching them, changing their strategy): updateWorldbookWith changes an entry's enabled and strategy.type (constant/selective). This changes the worldbook file itself: it affects all the player's chats and does not roll back with deleted messages. Only for the player's long-term preferences (switching Pro/Lite personas in a panel, say), never for story state.
```js
const book = getCharWorldbookNames('current').primary;
await updateWorldbookWith(book, entries => entries.map(e => {
  if (e.name.endsWith('[Pro]')) e.enabled = 设置.详细人设;
  if (e.name.endsWith('[Lite]')) e.enabled = !设置.详细人设;
  return e;
}));
```
4. A chat worldbook: content produced during play (new places, story summaries the AI wrote) goes into the chat worldbook from getOrCreateChatWorldbook('current'). It belongs only to this chat and does not pollute the card's book.

[Choosing]
| Need | Way |
|---|---|
| Settings of the current place / chapter / present characters appearing by themselves | 1, injecting scan text |
| One entry changing content by stage or affection | 2, EJS |
| The player choosing lean or full, switching an NSFW expansion in settings | 3, changing entries (or variables + EJS for the same effect, more safely) |
| New settings made during play that must be remembered for good | 4, a chat worldbook, or MVU variables |

[Watch for]
- Is injected scan text scanned by recursion too? The injected text takes part in scanning; whether the content of the entries it activates recurses further depends on those entries' recursion settings.
- Before changing a worldbook, make sure it is the card's own (getCharWorldbookNames('current').primary); do not touch the player's other books.
- Say in the creator notes that the script changes the worldbook.
