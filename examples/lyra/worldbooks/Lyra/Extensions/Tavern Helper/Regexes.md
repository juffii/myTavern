---
strategy:
  type: selective
---
Purpose: the TavernRegex shape, reading and writing global, preset and character regexes, applying them to text

These functions read and change SillyTavern's regexes (Extensions/Regex.md) in all three scopes, and apply them to text.

## TavernRegex
```ts
type TavernRegex = {
  id: string; script_name: string; enabled: boolean; scope?: 'global' | 'character';
  find_regex: string; replace_string: string; trim_strings: string[];
  source: { user_input: boolean; ai_output: boolean; slash_command: boolean; world_info: boolean; reasoning: boolean };
  destination: { display: boolean; prompt: boolean };    // display only / prompt only; both false: rewrites the message
  run_on_edit: boolean; min_depth: number | null; max_depth: number | null;
};
```

## Functions
```ts
// option: { type: 'global' } | { type: 'character', name?: 'current' | name } | { type: 'preset', name?: 'in_use' | name }
getTavernRegexes(option): TavernRegex[]
replaceTavernRegexes(regexes, option): Promise<void>
updateTavernRegexesWith(r => r, option): Promise<TavernRegex[]>
isCharacterTavernRegexesEnabled(): boolean       // whether the user allowed the current character's scoped regexes
formatAsTavernRegexedString(text, source: 'user_input' | 'ai_output' | 'slash_command' | 'world_info' | 'reasoning',
                            destination: 'display' | 'prompt', { depth?, character_name? }): string
```
formatAsTavernRegexedString runs the active regexes over text as if it were that kind of text at that depth, for a UI that shows message text itself.
