---
strategy:
  type: selective
---
Purpose: the preview: opening a web page of a chat's folder or a dev server in myTavern's workbench, its console, on a phone, what AI tools do there, the risk of sharing myTavern's origin

The preview shows a web page from a folder on this computer, or from a dev server running on it, inside myTavern, as VS Code's built-in browser does. It is a tab of the workbench beside the chat (Usage/Agent/The workbench.md). When an AI writes a web game in a chat's working directory, the game opens here, and the AI tries it in the same tab.

## Opening it

- In the workbench's explorer, a folder's or an HTML file's menu (right click) has Open in the preview.
- The preview button in the Agent panel's Working directory section opens the working directory.
- The slash command /preview opens the working directory; /preview <folder or file> opens a folder (its index.html) or a file of this computer, /preview 5173 or /preview http://localhost:5173/ a dev server's page, and /preview close closes it.
- AI tools open it themselves (Lyra's Eval with a url).

The workbench opens with it. Its bar has the address (type a folder, a port or a URL and press Enter), reload, a phone-sized view, opening the page in a browser tab of its own, and the console button. Closing the tab stops the page.

## The console

The console, in the workbench's panel, lists what the page logged with console.log and the like, the errors it threw, and what failed to load (missing files, failed requests), for every load of the page. The console button shows how many problems there are. AI tools read the same list.

## How pages are served

myTavern's server serves the page under /preview/ on its own address: a folder's files with their proper types, or a dev server's pages passed through from its port, its live reloading included. So the preview works wherever myTavern does, over a remote link on a phone too. Paths in the page that start with / point to the root of the folder (or the dev server), not to myTavern.

Previews of folders other than the tools' own, and of ports, need "allowShell": true in config.json, like files and commands, and with user accounts they are for admins only (Usage/Agent/Files and commands on this computer.md).

## Screenshots

An AI can take a picture of a preview to look at it: myTavern's server opens the page in its headless browser (Chrome or Edge on the computer myTavern runs on), in a page of its own for the chat, and saves the picture in the chat's scratch folder. That page is separate from the preview tab: what the AI does there does not change what you see.

## Risks

A preview shares myTavern's origin. A previewed page can read and change what myTavern's page keeps in the browser, and call myTavern's server as the page does (during an AI tool call those calls are asked about, and it can never run commands). Only preview code you trust.
