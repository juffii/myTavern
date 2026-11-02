---
strategy:
  type: selective
---
Purpose: What Tavern Helper scripts are, how to write them (ES modules, globals, loading and unloading), buttons, a script's own data, common uses.

[What a script is]
A Tavern Helper script is JavaScript attached to a character card (or a preset, or globally), running as an ES module in a hidden background iframe. It has no UI of its own — like a userscript on a web page — but can call the whole Tavern Helper API: listen to ST events, read and write variables and the chat, inject prompts, request generations, change worldbooks and so on. MVU itself is a script.

Players must allow a card's scripts the first time they open it; scripts run only while that card's chat is open.

[Writing one]
- The content is ES module code, with top-level await and imports from CDNs:
```js
import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js';
import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';
```
- The Tavern Helper functions and _, z, YAML, toastr, SillyTavern are globals; no import needed.
- $ (jQuery) in a script acts on the whole ST page, not the script's own iframe: $('body') selects the ST page's body.
- Run on load: $(() => { … }); clean up on unload (the chat closes, the card changes, the script is disabled): $(window).on('pagehide', () => { … }).
- Wrap the entry function in errorCatched: errors show as ST notifications; log key points with console.info, visible in Tavern Helper's log viewer.
- For a full reload, reloadIframe(). A common way to reload when the chat changes:
```js
let chat_id = SillyTavern.getCurrentChatId();
eventOn(tavern_events.CHAT_CHANGED, id => {
  if (id !== chat_id) {
    chat_id = id;
    reloadIframe();
  }
});
```

[Buttons]
A script can show buttons in Tavern Helper's script library (with these tools, in the script file's settings as button: { buttons: [<name>] }, or added in code):
```js
appendInexistentScriptButtons([{ name: '重新开始', visible: true }]);
eventOn(getButtonEvent('重新开始'), () => { … });
```

[Settings and data]
- A script's own data lives in script variables: getVariables({ type: 'script' }), replaceVariables(data, { type: 'script' }). Define the settings' types and defaults with zod:
```js
const Settings = z.object({ 开启提示: z.boolean().default(true) }).prefault({});
const settings = Settings.parse(getVariables({ type: 'script' }));
```
- Kinds of variables: global, character (the current card), chat (the current chat), message (one message; MVU uses these), script (one script), preset (the current preset).

[Common uses]
- Listening to MVU events to post-process variables and fire threshold events; see MVU/Script API and events.md.
- Injecting prompts by condition with injectPrompts, or text only for activating selective entries.
- Listening to tavern_events.MESSAGE_RECEIVED to process AI replies (statistics, triggering events, checking formats).
- Generating a summary in the background with generate every so many messages.
- Adding buttons and floating panels to the ST page: create elements with $ and insert them; put components that need their own styles in an iframe of their own, so they do not clash with ST's styles.

[Watch for]
- Scripts run in the player's browser with the same rights as the page; import code only from trusted sources.
- Do not run code with side effects directly at the top level: put it in $(() => …).
- Be careful with actions that affect the player (changing worldbooks, deleting messages), and explain them in the creator notes.
