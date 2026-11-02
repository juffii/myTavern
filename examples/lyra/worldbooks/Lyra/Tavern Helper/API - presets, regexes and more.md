---
strategy:
  type: selective
---
Purpose: Other functions scripts and UIs use during play: presets, ST regexes, worldbook binding, the user's persona, audio, slash commands, version and helper functions.

[Presets]
```ts
getPresetNames(): string[]
getLoadedPresetName(): string                     // the preset in use
loadPreset(name): boolean                         // switch presets
getPreset('in_use' | name): { settings, prompts, prompts_unused, extensions }
replacePreset(name, preset) / updatePresetWith(name, p => { …; return p })
createOrReplacePreset(name, preset?) / deletePreset(name) / renamePreset(old, new)
```
settings has max_context, max_completion_tokens, temperature, top_p, should_stream and more; prompts are the prompts in order (id, name, enabled, role, content, position — the shape of your preset prompt files' settings). A card generally should not change the player's preset; read it when needed (to check the context length, for example).

[ST regexes]
```ts
getTavernRegexes({ type: 'character' | 'global' | 'preset' }): TavernRegex[]
replaceTavernRegexes(regexes, { type })
updateTavernRegexesWith(r => { …; return r }, { type })
formatAsTavernRegexedString(text, 'ai_output' | 'user_input' | 'slash_command' | 'world_info' | 'reasoning', 'display' | 'prompt', { depth? })
isCharacterTavernRegexesEnabled(): boolean        // whether the player allowed this card's local regexes
```
TavernRegex: { id, script_name, enabled, find_regex, replace_string, source: { user_input, ai_output, slash_command, world_info }, destination: { display, prompt }, min_depth, max_depth, run_on_edit, trim_strings } — the shape of your regex files' settings.
Uses: when a UI shows message text itself, apply the card's regexes with formatAsTavernRegexedString (matching what the chat shows); a script switching a regex on or off by the player's setting (turning off cliché removal, say).

[Worldbook binding]
```ts
getGlobalWorldbookNames(): string[] / rebindGlobalWorldbooks(names)
getCharWorldbookNames('current'): { primary, additional } / rebindCharWorldbooks('current', { primary, additional })
getChatWorldbookName('current') / rebindChatWorldbook('current', name) / getOrCreateChatWorldbook('current', name?)
```
A chat worldbook (chat lorebook) belongs only to the current chat: good for content generated during play (story summaries the AI wrote, newly found places) without affecting other chats. Reading and writing entries: Tavern Helper/API - worldbooks and characters.md.

[The user's persona]
```ts
getCurrentPersonaName(): string
getPersona(name) / getPersonaNames()
```
A card's UI can read the player's persona name and description to show them; do not change them casually.

[Audio]
```ts
playAudio('bgm' | 'ambient', { title, url } | url?)   // without the second argument, resumes
pauseAudio('bgm' | 'ambient')
replaceAudioList(type, [{ title, url }]) / appendAudioList(type, [...])
getAudioSettings(type) / setAudioSettings(type, { enabled?, mode?, volume? … })
```
For example, switching background music by the scene in the variables: check for a change of place in VARIABLE_UPDATE_ENDED and playAudio('bgm', the matching track). Audio addresses must be publicly reachable; leave players a switch.

[Slash commands]
```ts
await triggerSlash('/command')               // returns the pipe as a string; throws on error
await triggerSlashWithResult('/command')     // the same
```
Common: '/trigger' (make the AI reply), '/send text', '/echo text' (a notification), '/setvar key=name value'. STscript: STscript/Basics.md. What a Tavern Helper function can do, do with the function.

[Helpers]
```ts
getLastMessageId(): number
getCurrentMessageId(): number            // the message a UI is in
substitudeMacros(text): string           // replaces macros
errorCatched(fn)                         // wraps it: errors pop up as notifications
uuidv4(): string
getTavernHelperVersion(): string
await waitGlobalInitialized('name') / initializeGlobal('name', value)
```
