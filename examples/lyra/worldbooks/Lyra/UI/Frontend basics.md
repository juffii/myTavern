---
strategy:
  type: selective
---
Purpose: How Tavern Helper renders a code block as a UI, the libraries and functions available in the iframe, how to write it, reading and writing variables, letting a UI drive the story.

[How Tavern Helper renders frontend UIs]
When a code block in a message contains any of <body, <head> or html>, Tavern Helper replaces it with an iframe and runs its HTML, CSS and scripts like a web page. HTML outside a code block is treated by ST as ordinary message content: scripts are removed, and only static layout is possible.

So a UI is usually made like this: the AI or MVU leaves a placeholder in the message (such as <StatusPlaceHolderImpl/>, or <开局页/> in a greeting); a regex with destination display replaces it with a web page wrapped in ```, and a regex with destination prompt removes the placeholder from what is sent to the AI. The UI itself costs no tokens.

The replacement looks like this:
````
```
<body>
<div id="app">…</div>
<style>…</style>
<script type="module">
…
</script>
</body>
```
````

[What the iframe has]
- All Tavern Helper functions: getVariables, getChatMessages, createChatMessages, eventOn, triggerSlash, generate, getCurrentMessageId (the number of the UI's message), errorCatched, waitGlobalInitialized and more; see Tavern Helper/API - variables and messages.md and the other API entries.
- MVU's Mvu object, after waiting: await waitGlobalInitialized('Mvu').
- Loaded libraries: jQuery ($, acting on the iframe's own page), jQuery UI, Tailwind (write classes directly), Font Awesome free icons, lodash (_), zod (z), YAML, toastr.
- Vue 3 only as the runtime build (window.Vue, which cannot compile template strings). For templates, import the full build in a module script:
```js
import { createApp, ref } from 'https://testingcf.jsdelivr.net/npm/vue@3/dist/vue.esm-browser.prod.js';
```
- Third-party libraries can be imported from CDNs (testingcf.jsdelivr.net works well from mainland China).

[How to write it]
- The UI code is the regex's replacement, so it goes through regex replacement first: $1, $2, $&, $` are replaced with the matched text. Do not have such literals in the code (such as JS str.replace(re, '$1')): use the function form str.replace(re, (_, a) => a), or string concatenation; write $$ for a literal $.
- Put the logic in <script type="module"> (await and import work there).
- Run on load: $(() => { … }) or $(errorCatched(init)). Not DOMContentLoaded: it does not fire when a UI is loaded with $('body').load(url).
- Clean up on unload: $(window).on('pagehide', () => { … }).
- Throw unrecoverable errors, and wrap the entry function in errorCatched: errors show as ST notifications; console.info logs appear in Tavern Helper's log viewer.
- Size and layout (the iframe's height follows its content):
  - No units that depend on the host's height, such as vh; for a fixed ratio, width plus aspect-ratio.
  - Avoid min-height and overflow: auto that force the height up.
  - Keep the main content in the document flow, not wholly position: absolute.
  - The width follows the container with no horizontal scrollbar; it must work on a 360px-wide phone.
  - A UI embedded in a message like a card has no full-page background color unless the author asks for one.
- Styles in the UI's own <style> or as Tailwind classes do not affect the ST page.

[Reading and writing data]
- MVU variables:
```js
await waitGlobalInitialized('Mvu');
const message_id = getCurrentMessageId();
const stat = _.get(Mvu.getMvuData({ type: 'message', message_id }), 'stat_data', {});
```
  A UI shows the variables of its own message, not the latest message's.
- After changing variables, write them back: Mvu.replaceMvuData(data, { type: 'message', message_id }); for non-MVU data, getVariables / replaceVariables with the chat, message and other types.
- The variable manager or scripts may change variables; to reflect that live, read every second or two and re-render on change. After an AI reply the message re-renders and the UI reloads.
- When the player's action in the UI changes variables, also log it in a variable (such as 系统日志), or the story AI only sees the variables change for no reason.

[Letting the UI drive the story]
- Send a user message and have the AI reply:
```js
await createChatMessages([{ role: 'user', message: text }]);
await triggerSlash('/trigger');
```
- Ask the AI in the background without a new message: const reply = await generate({ user_input: '…' }); without the preset, generateRaw. See Tavern Helper/API - generation and injection.md.
- Only tell the next generation about a choice: injectPrompts([...], { once: true }).

[Inline or linked]
Large cards (such as 命定之诗) develop their UIs separately, build them and host them on GitHub, with only this in the regex:
````
```
<body>
<script>
$('body').load('https://testingcf.jsdelivr.net/gh/作者/仓库/dist/界面/index.html')
</script>
</body>
```
````
When writing cards with these tools, the UI goes directly in the regex's body (inline), with no build step; with long code, keep the structure clear and unify colors with CSS variables.

[Checking]
When done, check it (it checks the <script> syntax, the ``` wrapping, and that the regex's destination is the display), then try_run the regex on a sample message with the placeholder to see the replacement is complete. To see how it renders and lays out, render it with mt-eval at phone width, take a screenshot and look at it with read_file, and measure it (see Tools/Shell and workspace.md).
