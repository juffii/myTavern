# FAQ

This page collects the problems people run into when they start using myTavern, each with its cause and fix. When something fails, look in two places first: the notice the page pops up, and the output in the window the server runs in. Most problems are explained plainly in one of the two.

## Starting

### Start.bat stops at Failed

When the last line of the window is `Failed. See the messages above.`, the cause is above it. If the `node` command is not found, Node.js is not installed, or the window was not reopened after installing it; install Node.js 20.11 or newer and double-click `Start.bat` again. If the error comes from `npm install`, downloading the dependencies most likely failed; check the network and try again. The requirements are in [Installation and updating](/en/guide/installation).

### The port is already in use

The startup window shows this line and the server exits:

```text
Port 8100 is already in use - is myTavern already running? Close it or change "port" in config.json.
```

The usual cause is that myTavern is already running in another window; use that one, or close it before starting again. If another program uses port 8100, change `port` in `config.json` to another number and restart, see [Configuration (config.json)](/en/admin/configuration).

### The browser cannot connect

The server the page connects to is not running. After the server's window is closed the page cannot connect; double-click `Start.bat` again and wait for `myTavern server on http://127.0.0.1:8100` in the startup window. A page that was open before shows **Waiting for the myTavern server…** meanwhile and continues by itself once the server answers. If you changed the port, the port in the address changes with it; `Start.bat` opens the address the server really uses.

### The page only shows 404 Not Found

This happens when the server was started from a terminal with `npm start` before the page was built: the server runs but has no page to serve. Stop the server, run `npm run build`, then `npm start`. `Start.bat` builds by itself, so it does not happen there.

### A change to config.json has no effect

`config.json` is read only when the server starts, so restart after a change. If it still has no effect, look for this line in the startup window:

```text
[config] config.json is not valid JSON, using defaults
```

If it is there, the file's JSON is broken and the server fell back to every default. The usual mistakes are a missing or extra comma, unpaired quotes, or single backslashes in a path.

### The server does not start after host was set to 0.0.0.0

When `host` is not a local address a password is required; without one the server refuses to start and tells you in the window to add `auth` to `config.json`. Set a user name and password as described in [Remote access](/en/admin/remote-access) and start again.

## After updating

### The page says the server doesn't provide /api/…

The full message reads "The server doesn't provide (an endpoint): the myTavern server may still be running the version from before the update. Restart it (close it and run Start.bat or npm start again), then reload the page". The code and the page were updated, but the server is still the one started before the update and lacks the endpoints the new page uses. Close the server's window, start it again, then reload the page.

### The page says Could not reach the myTavern server, or shows Startup failed

In both cases the page cannot reach the server: it was stopped, or its window was closed. Nothing was changed on disk, and nothing already saved is lost. Start the server again, then reload the page or click **Retry** under **Startup failed**.

### The page still looks old after an update

The browser keeps the page on the device and shows the kept copy first. Reload the page once to move to the new version.

## Connections and generation

### The reply is a text starting with "（模拟回复）"

The **Mock (offline test)** connection is in use, which calls no model. In the **API Connections** panel, pick your provider under **Chat Completion Source**, enter the key and click **Connect**; see [Your first chat](/en/guide/first-chat).

### After clicking Connect the status stays at No connection...

The notice that pops up gives the reason. **Missing key** means no key is saved for this source yet; paste one into the key field and click **Connect** again. A request for a valid API URL means **Custom Endpoint (Base URL)** is empty or is not an address starting with `http://` or `https://`. When **Custom (OpenAI-compatible)** does not connect, try adding `/v1` to the end of the address.

Also note that requests to the model are sent by myTavern's server, not by the browser. The computer that has to reach the API is therefore the one running myTavern; when you use myTavern remotely from a phone, whether the phone can reach the API does not matter.

### Generation failed

When a generation fails, the page pops up a notice titled **Generation failed** with the error the model service returned, such as an invalid key, no credit left, a wrong model name or a context that is too long; act on what it says. The matching line in the startup window shows the error too, with the path of a log file holding the full prompt of that request, see [Data and backups](/en/admin/data-and-backups). To check the connection on its own, click **Test Message** in the **API Connections** panel.

### The model does not call tools

Look at the **Agent** panel first. With **Tool calling** set to **Off**, no tools are offered to the model. If the panel shows a warning that the current **Prompt Post-Processing** removes tools, go to the **API Connections** panel and change **Prompt Post-Processing** to **None** or one of the "with tools" options. If the tool list at the bottom of the panel is empty, no tool has been registered: tools are registered by character card scripts and by extensions, and character card scripts only run once Tavern Helper is installed. More in [Agent overview](/en/agent/overview).

## SillyTavern data

### SillyTavern's characters do not show

When myTavern finds SillyTavern's folder, the startup window has a line starting with `SillyTavern characters, world books and presets (read-only):`. Without that line it was not found. Set `stDataDir` in `config.json` to SillyTavern's user data folder, the level that has the `characters` subfolder, usually `SillyTavern/data/default-user` and not SillyTavern's root; use forward slashes, and restart.

If the line is there but single characters are missing, they may have been deleted or renamed in myTavern earlier; see [Using SillyTavern data](/en/guide/sillytavern-data).

### Chats, settings and keys from SillyTavern do not show

This is expected. myTavern reads only SillyTavern's character cards, worldbooks and presets; chats, settings and API keys are separate on each side. How to bring chats and other data over is described in [Using SillyTavern data](/en/guide/sillytavern-data).

## Extensions and character card scripts

### Installing an extension says git was not found

The message is "git not found: installing extensions from Git needs Git installed and on the PATH". Third-party extensions are cloned with Git, so Git has to be installed on this computer. After installing Git, close myTavern and start it again so the server can find it, then install the extension again.

### Installing an extension says a folder of that name exists, or that it is not a SillyTavern extension

A folder of that name exists when the extension was installed before, or an earlier install left the folder behind; delete it under **Manage extensions** first, then install. A repository root without a valid `manifest.json` means the address is not that of an extension repository; check the address.

### A character card's scripts or interface do not run

The scripts, frontends and templates in character cards depend on two third-party extensions, Tavern Helper and Prompt Template. myTavern does not ship them; install them from their Git addresses as you would in SillyTavern, see [Installing extensions](/en/extensions/installing) and [Tavern Helper](/en/extensions/tavern-helper).

### The page misbehaves after an extension was installed

Open the page with `?safemode` added to the address, for example `http://127.0.0.1:8100/?safemode`, and it skips all third-party extensions. Then disable or delete the extension at fault under **Manage extensions** in the **Extensions** panel, and open the page again without `?safemode`.

## Agent and tools

### A tool says running commands is off

When an AI tool wants to run a command or read and write files anywhere on the computer, it is told `Running commands is off. To allow it, set "allowShell": true in config.json and restart myTavern.`, or the interface says that folders on this computer are off. The feature is off by default. Once you are sure you need it, set `"allowShell": true` in `config.json` and restart myTavern. Read what it implies before turning it on: [Files and commands](/en/agent/files-and-commands) and [Permissions](/en/agent/permissions).

## Remote access

### Through a reverse proxy the page opens but every action fails

When the API answers 403 with `forbidden origin`, the reverse proxy does not pass the original host name on to myTavern. Have the proxy forward the `Host` request header unchanged, or set `X-Forwarded-Host`; see [Remote access](/en/admin/remote-access).

### On a phone a generation stops halfway

When the connection drops, the server goes on receiving a chat reply: open the chat again and the reply carries on from where it has got to. When the reply calls tools, they run only after a page has opened the chat again. Other requests, such as quiet generations and context compression, are still aborted when the connection drops. See [Background generation](/en/agent/background-generation).
