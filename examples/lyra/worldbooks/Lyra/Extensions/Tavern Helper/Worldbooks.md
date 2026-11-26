---
strategy:
  type: selective
---
Purpose: worldbook names and binding, the WorldbookEntry shape, reading and writing entries

These functions list worldbooks, change which books are bound globally, to a character card or to a chat, and read and write their entries.

## Names and binding
```ts
getWorldbookNames(): string[]
getGlobalWorldbookNames(): string[];          rebindGlobalWorldbooks(names): Promise<void>
getCharWorldbookNames('current' | name | 'x.png'): { primary: string | null; additional: string[] }
rebindCharWorldbooks('current' | name, { primary, additional }): Promise<void>
getChatWorldbookName('current'): string | null;   rebindChatWorldbook('current', name): Promise<void>
getOrCreateChatWorldbook('current', name?): Promise<string>
```

## WorldbookEntry
```ts
{
  uid: number; name: string; enabled: boolean;
  strategy: { type: 'constant' | 'selective' | 'vectorized'; keys: (string | RegExp)[];
              keys_secondary: { logic: 'and_any' | 'and_all' | 'not_all' | 'not_any'; keys: (string | RegExp)[] };
              scan_depth: 'same_as_global' | number };
  position: { type: 'before_character_definition' | 'after_character_definition' | 'before_example_messages' | 'after_example_messages'
                  | 'before_author_note' | 'after_author_note' | 'at_depth' | 'outlet';
              role: 'system' | 'assistant' | 'user'; depth: number; order: number };
  content: string; probability: number;
  recursion: { prevent_incoming: boolean; prevent_outgoing: boolean; delay_until: null | number };
  effect: { sticky: null | number; cooldown: null | number; delay: null | number };
  extra?: Record<string, any>;   // extra data bound to the entry
}
```
ST's other entry fields (group, groupWeight, caseSensitive, matchWholeWords, automationId…) are not in this shape. myTavern's own settings of an entry (lifecycle, folder, picture) are kept by myTavern when a script writes the entry back.

## Reading and writing
```ts
getWorldbook(name): Promise<WorldbookEntry[]>
createWorldbook(name, entries?): Promise<boolean>
createOrReplaceWorldbook(name, entries?, { render? }): Promise<boolean>    // true: created, false: replaced
deleteWorldbook(name): Promise<boolean>
replaceWorldbook(name, entries, { render?: 'debounced' | 'immediate' }): Promise<void>
updateWorldbookWith(name, entries => entries, { render? }): Promise<WorldbookEntry[]>
createWorldbookEntries(name, partialEntries, { render? }): Promise<{ worldbook, new_entries }>
deleteWorldbookEntries(name, entry => boolean, { render? }): Promise<{ worldbook, deleted_entries }>
```
getWorldbook, replaceWorldbook and updateWorldbookWith throw when the book does not exist. render (default 'debounced') is how the worldbook editor redraws. A write changes the worldbook file, for every chat that uses it.

## Deprecated
getLorebooks, createLorebook, deleteLorebook, getCharLorebooks, getCurrentCharPrimaryLorebook, setCurrentCharLorebooks, getChatLorebook, setChatLorebook, getOrCreateChatLorebook, getLorebookSettings, setLorebookSettings, getLorebookEntries, replaceLorebookEntries, updateLorebookEntriesWith, setLorebookEntries, createLorebookEntries, deleteLorebookEntries: the older API with its flat LorebookEntry shape (comment, keys, position 'at_depth_as_system'…). Use the functions above.
