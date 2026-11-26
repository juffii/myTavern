---
strategy:
  type: selective
---
Purpose: the Character and Persona shapes and their functions; raw character card data

These functions read and change character cards and personas.

## Character
```ts
type Character = {
  avatar: `${string}.png` | Blob; version: string; creator: string; creator_notes: string;
  worldbook: string | null; description: string; first_messages: string[];   // [first message, ...alternate greetings]
  extensions: { regex_scripts: TavernRegex[]; tavern_helper: { scripts: ScriptTree[]; variables: Record<string, any> }; [other: string]: any };
};
```
A character card is named by its name, its avatar file name ('x.png'), or 'current'.
```ts
getCharacterNames(): string[];  getCharacterIds(): string[]          // ids are avatar file names
getCurrentCharacterName(): string | null;  getCurrentCharacterId(): string | null
getCharacter(name): Promise<Character>
createCharacter(name, character?): Promise<boolean>                 // false if it exists
createOrReplaceCharacter(name, character?, { render? }): Promise<boolean>
replaceCharacter(name, partialCharacter, { render?: 'debounced' | 'immediate' | 'none' }): Promise<void>
updateCharacterWith(name, c => c): Promise<Character>
deleteCharacter(name, { delete_chats?: boolean }): Promise<boolean>
```

## Raw character card data
getCharData(name | 'current') returns ST's v1CharData; getCharAvatarPath(name); getChatHistoryBrief(name) and getChatHistoryDetail(data) list and read a character's chats; the class RawCharacter wraps raw data (getRegexScripts, getCharacterBook, getWorldName…).

## Persona
```ts
type Persona = {
  avatar_id: string; avatar: `${string}.png` | Blob; name: string; title: string; description: string;
  position: number; depth: number; role: number;          // where the description is sent
  lorebook: string; connections: { type: 'character' | 'group'; id: string }[]; is_default: boolean;
};
getPersonaNames(); getPersonaIds(); getCurrentPersonaName(); getCurrentPersonaId()
getPersonaAvatarPath(id?): string | null
getPersona(id | 'current'): Persona                               // by avatar id, not by name
createPersona(name, persona?, opts?); createOrReplacePersona(name, persona?, opts?)
replacePersona(id, partialPersona, opts?); updatePersonaWith(id, p => p, opts?); deletePersona(id)
```
