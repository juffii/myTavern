---
strategy:
  type: selective
---
Purpose: Script functions for reading and writing worldbook entries (the WorldbookEntry structure), character cards, regexes and script buttons.

When writing cards, you change worldbooks and cards with your file tools; the functions below are for the card's scripts and UIs during play. The settings blocks of your files use these same objects (without uid, name and content, and with only the values that differ from the defaults), so what you read in a file is what a script gets from getWorldbook.

[Worldbooks]
```ts
getWorldbookNames(): string[]
getCharWorldbookNames('current'): { primary: string | null; additional: string[] }   // the books bound to the card
getChatWorldbookName('current'): string | null
getWorldbook(name): Promise<WorldbookEntry[]>
replaceWorldbook(name, entries)
updateWorldbookWith(name, entries => { …; return entries })
createWorldbookEntries(name, [partial entries]): { worldbook, new_entries }
deleteWorldbookEntries(name, entry => whether to delete): { worldbook, deleted_entries }
createWorldbook(name, entries?) / deleteWorldbook(name)
```
The WorldbookEntry structure:
```ts
{
  uid: number; name: string; enabled: boolean;
  strategy: { type: 'constant'|'selective'|'vectorized'; keys: (string|RegExp)[]; keys_secondary: { logic: 'and_any'|'and_all'|'not_all'|'not_any'; keys: [] }; scan_depth: 'same_as_global'|number };
  position: { type: 'before_character_definition'|'after_character_definition'|'before_example_messages'|'after_example_messages'|'before_author_note'|'after_author_note'|'at_depth'|'outlet'; role: 'system'|'assistant'|'user'; depth: number; order: number };
  content: string; probability: number;
  recursion: { prevent_incoming: boolean; prevent_outgoing: boolean; delay_until: null|number };
  effect: { sticky: null|number; cooldown: null|number; delay: null|number };
  extra?: Record<string, any>;
}
```
Fields ST has beyond these (group, groupWeight, caseSensitive, matchWholeWords, ignoreBudget, outletName…) come along under their raw names.
Example: switching an entry on during play
```js
const book = getCharWorldbookNames('current').primary;
await updateWorldbookWith(book, entries => {
  const e = entries.find(x => x.name === '隐藏剧情');
  if (e) e.enabled = true;
  return entries;
});
```
Changing a worldbook changes the player's file and every later chat; do it only when truly needed. For content that varies by chat, prefer variables with EJS, or injectPrompts.

[Character cards]
```ts
getCharacter('current' or name): Promise<{ version, creator, creator_notes, description, first_messages: string[], worldbook, extensions }>
replaceCharacter(name, card)
updateCharacterWith(name, c => { …; return c })
getCurrentCharacterName()
```

[Regexes]
```ts
formatAsTavernRegexedString(text, 'ai_output' | 'user_input' | …, 'display' | 'prompt')  // runs the current regexes over some text
getTavernRegexes({ type: 'character' }) / replaceTavernRegexes(regexes, { type: 'character' })
```
TavernRegex objects have the shape of your regex files' settings: script_name, enabled, find_regex, replace_string, trim_strings, source { user_input, ai_output, slash_command, world_info, reasoning }, destination { display, prompt }, run_on_edit, min_depth, max_depth.

[Script buttons and script info]
```ts
appendInexistentScriptButtons([{ name, visible }])
replaceScriptButtons([{ name, visible }])
getScriptButtons()
getScriptName() / getScriptInfo() / replaceScriptInfo(text)
```
