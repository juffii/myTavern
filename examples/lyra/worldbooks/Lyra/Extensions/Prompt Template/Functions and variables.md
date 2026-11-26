---
strategy:
  type: selective
---
Purpose: variable scopes and functions, reading other content, activating entries, injection keys, temporary regexes, constants

Templates run with a set of functions and values provided by Prompt Template. This page lists them by purpose. The full signatures are in the extension's docs/reference.md.

## Variable scopes

Prompt Template's variables are SillyTavern's and Tavern Helper's variables, seen through five scopes.

| Scope | Where the values are |
|---|---|
| global | extension_settings.variables.global, STscript's global variables |
| local | chat_metadata.variables, the chat's variables |
| message | chat[i].variables[swipe_id], the message variables Tavern Helper also uses |
| cache | a merged view: message variables from the latest message backwards, then local, then global. This is what templates see as variables. It is not saved |
| initial | the initial variables given by [InitialVariables] entries |

Every write updates cache as well. While a message is being rendered, variables holds only the variables of the messages before it.

## Reading and writing variables

```js
getvar(key, { scope = 'cache', defaults, withMsg, noCache, clone })
setvar(key, value, { scope = 'message', flags = 'n', results = 'new', withMsg, merge, dryRun, noCache })
incvar(key, value = 1, { defaults = 0, inscope = 'cache', outscope = 'message', min, max, flags, results })
decvar(key, value = 1, { … the same options })
delvar(key, index?, options)
insvar(key, value, index?, options)
patchVariables(key, jsonPatchOps, options)
setVariableSchema(zodSchema)
```

key is a lodash path such as 'stat_data.hp'; null means the whole tree. Each function also has forms with a fixed scope, such as getLocalVar, setGlobalVar and incMessageVar. Instead of the options object, a short string can be given: getvar('a', 'global') or setvar('a', 1, 'nx').

flags decide when a write happens: n always, nx only if the variable is missing, xx only if it exists (both checked in cache), and nxs and xxs the same but checked in the target scope. results chooses what the function returns: the old value, the new value, or the full cache. Writes are skipped during the preparation phase unless dryRun is true, and noCache reads a value that was just written. After setVariableSchema, writes that do not fit the schema throw.

## Reading other content

These functions return content with its templates evaluated:

| Function | Returns |
|---|---|
| await getwi(book?, title or uid or regex, data?) | a worldbook entry's content, enabled or not. Without a book, the book of the entry being processed, or the character's primary book. Also called getWorldInfo |
| await getchar(name?, template?, data?) | a character's definition, formatted by a template. Also called getChara |
| await getpreset(name, data?) | a preset prompt's content. Also called getPresetPrompt |
| await getqr(set, label, data?) | a Quick Reply's message, from enabled sets only |
| await evalTemplate(content, data?) | any string evaluated as a template |

These return raw data, without evaluating templates: getCharData(name?) (await it) for a character card, getWorldInfoData(book), getEnabledWorldInfoEntries(chara, global, persona, charaExtra), getWorldInfoActivatedData(book, keywords, condition), selectActivatedEntries(entries, keywords, condition) and getQuickReplyData(set).

For the chat, getChatMessage(index, role?) returns one message's text, and getChatMessages returns several, called as (count), (count, role), (start, end) or (start, end, role). matchChatMessages(pattern or [patterns], { start = -2, end, role, and }) tells whether the recent messages contain a pattern.

## Activating entries

await activewi(book?, title or uid, force = false), also called activateWorldInfo, adds an entry to SillyTavern's activation. A disabled entry counts as enabled, and force skips keys, inclusion groups, cooldown and the like. It affects the current generation only when called from an @@generate_before entry; anywhere else, it takes effect in the next one. await activateWorldInfoByKeywords(keywords, condition) activates the entries those keywords would.

## Sharing between templates

define(name, value, merge = false) makes a value or function available to all other templates until the page reloads. Functions defined this way are written with function, not as arrow functions, and use this.getvar, this.setvar and this.variables. Since other templates may run first, define() calls usually go in an @@preload entry (Extensions/Prompt Template/Special entries and settings.md).

injectPrompt(key, prompt, order = 100, sticky = 0, uid = '') puts text under a key, and getPromptsInjected(key, postprocess?) outputs everything put there; hasPromptsInjected(key) checks for any. This works like an outlet without a fixed order: a getPromptsInjected placed before the injectPrompt calls still receives their text. A typical use is a worldbook entry adding questions to the thinking steps that a preset prompt outputs.

## Temporary regexes

activateRegex(pattern, replacement, options) adds a regex for the duration of the generation; the replacement is a string or a function. With basic, the default, it uses SillyTavern's regex engine and accepts strings only. generate applies it to the prompt before templates run. message applies it to messages, with html to their HTML and with before to the raw text, permanently. user, assistant, worldinfo, reasoning, minDepth, maxDepth, order, uuid and sticky narrow it further.

## Constants and helpers

| Name | Value |
|---|---|
| variables | the cache scope |
| runType | 'generate', 'preparation', 'render' or 'render_permanent' |
| SillyTavern, _, $, toastr, faker | getContext(), lodash, jQuery, notifications, fake data |
| userName, charName, charAvatar, userAvatar, chatId, characterId, groupId, groups | the chat's participants |
| charLoreBook, userLoreBook, chatLoreBook | the names of the character's, persona's and chat's books |
| lastUserMessage, lastCharMessage, lastUserMessageId, lastCharMessageId, lastMessageId | the latest messages |
| model, generateType | the model and the kind of generation |
| message_id, swipe_id, name, is_last, is_user, is_system | while a message is rendered |
| world_info, generateBuffer, generateData | in [GENERATE] entries |
| LAST_SEND_TOKENS, LAST_SEND_CHARS, LAST_RECEIVE_TOKENS, LAST_RECEIVE_CHARS | after each generation |

parseJSON reads JSON leniently, jsonPatch(dest, ops) applies a JSON Patch, and execute('/command') runs STscript.
