---
strategy:
  type: selective
---
Purpose: previews of web pages you write or of dev servers: their addresses under /preview/, the preview tab, Eval with url, the helpers and logs, worked examples of playing a game, screenshots, dev servers and their base, mt-eval --url

A web page you write, such as a game in a folder of HTML, JavaScript and CSS, or the pages of a dev server you started, can be opened in myTavern itself. myTavern's server serves it on its own origin, so it works over the same link as myTavern, the user's phone included. You try it with Eval and a url; the user sees the same page in the preview, a tab of the workbench beside the chat (Usage/Agent/The workbench.md). Commands and files: Lyra/Files and commands.md. What the user sees: Usage/Agent/Previews.md.

## Addresses

| What | Address | Eval's url |
|---|---|---|
| a folder or a file in it | /preview/<id>/<path in the folder> | the path: absolute, or relative to the working directory; . is the working directory |
| a port of this computer | /preview/port/<port>/<path> | the port (5173) or the URL (http://localhost:5173/game) |

- A folder shows its index.html, or a list of its files when it has none. Each file gets the MIME type of its extension (html, js, mjs, css, json, svg, png, jpg, webp, gif, wasm, fonts, audio, video, glb and others).
- A folder is served from the chat's folder it is in (the working directory, an added directory, the scratch folder), so a page in a subfolder can reach up to that folder's root. The id is the same for the same folder every time, across restarts.
- A page's requests for / (a script at /src/main.js, a stylesheet at /style.css, fetch('/data.json')) go to the root of its preview: the server moves them by their Referer, and the preview agent moves fetch, XMLHttpRequest, WebSocket and EventSource. Requests for other ports of this computer (localhost:3000, or the same host on another port) go through /preview/port/<port>/ too.
- A port's preview passes requests on with Host and Origin set to localhost:<port>, and redirects it answers come back under the preview. WebSockets pass too, so a dev server's hot reload works. When nothing answers on the port yet, the page says so and tries again every two seconds.
- Previews of folders outside the tools' own and of ports need allowShell, as files and commands do, and with user accounts an admin's account.

## Eval with url

- A call with url shows the page in the preview, loading it unless it shows it already; restart: true reloads it. Later calls without url (and without character or preset) run in the same page, as the last call left it. A call with character or preset goes back to the tab.
- The code is the body of an async function, as in the tab. In scope: preview, print, and the page's window and document.
- Each result ends with what the page logged, threw and failed to load since the last call, across reloads: lines like [log] game ready, [error] …, [exception] TypeError: … at game.js:12:5, [rejection] …, [network] 404 Not Found GET /preview/…/missing.json, [network] failed to load <img> …/hero.png, and [load] loaded … for each load.
- In a tool call, a folder outside the chat's folders is asked about as reading it, a port as reading a site (localhost:<port>).

## The helpers

preview, in Eval's code and as window.__mtPreview in every page of a preview:

| Helper | What it does |
|---|---|
| click(target, { x, y }) | pointer and mouse down and up, then click, at the middle of the element (a CSS selector or the element), or at x, y inside it; click(null, { x, y }) clicks that point of the window. Focuses the element. Returns it |
| key(name, { type, hold, target, code, shift, ctrl, alt, meta }) | keydown, then keyup after hold ms (30 by default), on target or the focused element, bubbling to the window. name is KeyboardEvent.key: 'ArrowLeft', 'a', ' ', 'Enter'. type 'down' or 'up' sends only that one. keyCode and which are set for code that reads them |
| type(target, text, { append }) | sets an input's, text area's or select's value (or a contenteditable's text) and sends input and change |
| wait(ms) | waits |
| waitFor(selector or function, timeout) | the first truthy value, checked every 50 ms; throws after timeout (5000 ms by default) |
| take() | the page's log entries since the last take |
| run(code, timeout) | what Eval and screenshots use to run code |

The events are synthetic: listeners get them, but what the browser itself does on a real key or click does not happen (moving focus with Tab, typing into an input from key, opening a native select, starting audio that needs a user gesture). For a game, drive its own handlers: key('ArrowLeft', { type: 'down' }), wait, key('ArrowLeft', { type: 'up' }); or call its functions; then read its state from the page or the DOM.

A game loop on requestAnimationFrame runs while the page is shown; when the user switches away from myTavern's tab, the browser pauses it.

## Worked examples

A snake game in the working directory's snake/ folder, played for a few steps: hold a key down for a while, then read the game's state from the page.

```js
// Eval { url: "snake", code: … }
await preview.waitFor('canvas');
await preview.key('ArrowUp', { type: 'down' });
await preview.wait(600);
await preview.key('ArrowUp', { type: 'up' });
return { score: document.querySelector('#score')?.textContent, over: !!document.querySelector('.game-over') };
```

The same page as a phone shows it, after starting a game (the page of the screenshot keeps its state between calls on the same url):

```js
// Eval { url: "snake", screenshot: true, width: 390, height: 844, code: … }
preview.click('#start');
await preview.wait(300);
```

Whether anything is wider than the window:

```js
return [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1).map(e => e.tagName + (e.id ? '#' + e.id : '')).slice(0, 20);
```

## Screenshots

Eval with screenshot: true runs the code in a page of the server's headless browser (Chrome or Edge on the computer myTavern runs on), then takes a picture of it, saves it in the scratch folder's screenshots/ and attaches it to the result for you to look at.

- That page is not the user's preview. Each chat has one, kept for 15 idle minutes. It opens url (by default what the preview shows) and keeps its state between screenshot calls on the same url; restart reloads it.
- width and height set its size in CSS pixels, 1280 by 800 by default; 390 by 844 is a phone. full_page takes the whole page rather than what fits.
- It cannot call myTavern's own API.
- Each picture costs about 1-1.6k tokens. A picture shows how a page looks; to know whether something overflows or overlaps, measure in code (getBoundingClientRect, scrollWidth against clientWidth).

## Dev servers

A page of plain files needs no server. A project with a build step or a dev server (Vite, webpack, a framework's own) runs with Bash run_in_background; its output file says when it is ready and on which port. Then Eval with url set to the port.

Most dev servers work as they are: their requests for / are moved under the preview. The surest is to give the server the base /preview/port/<port>/ so that every address it writes is under the preview already: Vite takes --base /preview/port/5173/ (with --port 5173 --strictPort, so the port is the one in the base). A dev server that checks the Host header sees localhost:<port>.

## mt-eval --url

mt-eval --url <folder|file|port|URL> -e '<code>' runs code in a headless page of a preview, as Eval with screenshot does, from a command: the code has preview and print, what it returns is printed, and the page's logs go to stderr. Paths are relative to where the command runs. --shot <file.png>, --width and --height, and --session work as for a character card (Lyra/Files and commands.md).
