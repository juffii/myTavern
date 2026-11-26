---
strategy:
  type: selective
---
Purpose: interfaces inside messages: which code blocks render, the page around them, size, the regex setup, data and actions

Tavern Helper can show a web page inside a message, such as a status panel, a map or a menu. The page runs in an iframe with the same API as scripts, so it can read variables, send messages and start generations.

## Which code blocks are rendered

A fenced code block (```) in a message is replaced by an iframe running it as a web page when its text contains "<body", "<head>" or "html>". HTML outside a code block is ordinary message text, with its scripts removed. The code block can be in the message itself or come from a display regex's replacement.

## The page around the code

Tavern Helper wraps the code in a page that sets box-sizing: border-box, removes margins and scrollbars, and limits the width to 100%. Elements with the class user_avatar or user-avatar get the user's avatar as their background image, and char_avatar or char-avatar the character's. The page loads Font Awesome, Tailwind, its own jQuery, jQuery UI with touch support, Vue's runtime build and VueRouter. The code sees the same globals as scripts: the Tavern Helper functions, tavern_events, iframe_events, _ (lodash), z (zod), YAML, toastr, showdown, EjsTemplate and SillyTavern, and Mvu when a script has set it up.

getCurrentMessageId() returns the message the interface is in, and getIframeName() the iframe's name.

## Size

The iframe's height follows the height of its content. A min-height in vh units is rewritten to refer to the browser window's height, not the iframe's. Content that is entirely position: absolute has no height, so the iframe collapses.

## The usual setup

Interfaces are usually kept out of the prompt with two regexes. The message, often the greeting or the AI's reply, contains a placeholder such as <StatusBar/>. A regex with Only Format Display replaces the placeholder with a code block holding the page, and a regex with Only Format Prompt removes the placeholder from what is sent, so the interface costs no tokens (Extensions/Regex.md).

In a regex replacement, $1, $2, $& and $` refer to the match, so a literal $ in the page's code must be written $$. Instead of holding all its code, the page can load it from a URL, with $('body').load(url) or a script tag importing a module.

## Data and actions

An interface reads its message's variables with getVariables({ type: 'message', message_id: getCurrentMessageId() }), or other types (Extensions/Tavern Helper/Variables.md); getAllVariables() merges the variables up to the interface's own message.

To act, an interface can send a message and start a reply:

```js
await createChatMessages([{ role: 'user', message: text }]);
await triggerSlash('/trigger');
```

generate and generateRaw ask the AI without adding a message, and injectPrompts([...], { once: true }) adds text to the next generation only (Extensions/Tavern Helper/Generation and injection.md).

Messages are rendered again when they change and after each AI reply, which reloads their interfaces. Listeners registered with eventOn are removed when the iframe unloads.
