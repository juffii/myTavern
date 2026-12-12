---
strategy:
  type: selective
---
Purpose: listening to and emitting events; tavern_events and iframe_events with their arguments

Scripts and interfaces react to what happens in SillyTavern by listening to events, and can emit events of their own to talk to each other. tavern_events are SillyTavern's events; iframe_events are Tavern Helper's.

## Functions
```ts
eventOn(type, listener): { stop }          // listen
eventOnce(type, listener)                   // only the next time
eventMakeFirst(type, listener) / eventMakeLast(type, listener)   // listen, running before / after other listeners
eventEmit(type, ...data): Promise<void>     // emit; any string is a valid custom event, shared by scripts and UIs
eventEmitAndWait(type, ...data)
eventRemoveListener(type, listener); eventClearEvent(type); eventClearListener(listener); eventClearAll()
```
An iframe's listeners are cleared when it unloads. eventOnButton is deprecated: eventOn(getButtonEvent(name), …).

## iframe_events
MESSAGE_IFRAME_RENDER_STARTED / _ENDED (iframe_name); GENERATION_REQUESTED (generation_id, 'generate' | 'generateRaw', config); GENERATION_STARTED (generation_id); STREAM_TOKEN_RECEIVED_FULLY (full_text, generation_id); STREAM_TOKEN_RECEIVED_INCREMENTALLY (text, generation_id); GENERATION_ENDED (text, generation_id). These are for generate / generateRaw.

## tavern_events: messages
MESSAGE_SENT, MESSAGE_RECEIVED (message_id, type: 'normal' | 'quiet' | 'regenerate' | 'impersonate' | 'continue' | 'swipe' | 'append' | 'appendFinal' | 'first_message' | 'command' | 'extension'), MESSAGE_EDITED, MESSAGE_UPDATED, MESSAGE_DELETED, MESSAGE_SWIPED (message_id); MESSAGE_SWIPE_DELETED ({ messageId, swipeId, newSwipeId }); MESSAGE_REASONING_EDITED / _DELETED, MESSAGE_FILE_EMBEDDED (message_id); USER_MESSAGE_RENDERED (message_id), CHARACTER_MESSAGE_RENDERED (message_id, type); MORE_MESSAGES_LOADED; IMPERSONATE_READY (text).

## tavern_events: generation
GENERATION_STARTED (type, options, dry_run) → GENERATION_AFTER_COMMANDS (type, options, dry_run) → WORLDINFO_ENTRIES_LOADED ({ globalLore, characterLore, chatLore, personaLore }, editable) → WORLDINFO_SCAN_DONE (activated entries, editable) → WORLD_INFO_ACTIVATED (entries) → CHAT_COMPLETION_PROMPT_READY ({ chat, dryRun }; chat may be edited) → GENERATE_AFTER_DATA ({ prompt }, dry_run) → CHAT_COMPLETION_SETTINGS_READY (the request data, editable) → STREAM_TOKEN_RECEIVED (text) → STREAM_REASONING_DONE (reasoning, duration, message_id, state) → MESSAGE_RECEIVED → CHARACTER_MESSAGE_RENDERED → GENERATION_ENDED (message_id). GENERATION_STOPPED when stopped. TOOL_CALLS_PERFORMED / TOOL_CALLS_RENDERED (invocations). When a reply calls tools, the text it wrote before the calls gets MESSAGE_RECEIVED → CHARACTER_MESSAGE_RENDERED before the tools run, so variable updates and status bars apply while a tool waits; then the tool record is added (TOOL_CALLS_PERFORMED / RENDERED) and the next step streams into a new message, which gets its own MESSAGE_RECEIVED. A stealth tool ends the reply after its call. WORLDINFO_FORCE_ACTIVATE (entries) activates entries for the next scan.

## tavern_events: chats, character cards, presets, settings
CHAT_CHANGED (chat file name), CHAT_CREATED, CHAT_DELETED (name); CHARACTER_EDITED, CHARACTER_DELETED, CHARACTER_DUPLICATED, CHARACTER_RENAMED (old, new), CHARACTER_FIRST_MESSAGE_SELECTED, CHARACTER_PAGE_LOADED, CHARACTER_EDITOR_OPENED; WORLDINFO_UPDATED (name, data), WORLDINFO_SETTINGS_UPDATED; OAI_PRESET_CHANGED_BEFORE / _AFTER, OAI_PRESET_EXPORT_READY, OAI_PRESET_IMPORT_READY, PRESET_CHANGED / DELETED / RENAMED; CHATCOMPLETION_SOURCE_CHANGED, CHATCOMPLETION_MODEL_CHANGED, MAIN_API_CHANGED, CONNECTION_PROFILE_LOADED / CREATED / DELETED / UPDATED; SETTINGS_LOADED, SETTINGS_UPDATED, EXTENSION_SETTINGS_LOADED, APP_READY; SECRET_WRITTEN / DELETED / ROTATED / EDITED; FILE_ATTACHMENT_DELETED (url), MEDIA_ATTACHMENT_DELETED; FORCE_SET_BACKGROUND; IMAGE_SWIPED; SD_PROMPT_PROCESSING.
In myTavern the generation events fire in the order above; a whole agent turn is one generation, with CHAT_COMPLETION_SETTINGS_READY once per request. A handler of CHAT_COMPLETION_PROMPT_READY or CHAT_COMPLETION_SETTINGS_READY may rewrite the prompt's messages, except tool calls and tool results, which are sent as they are.
