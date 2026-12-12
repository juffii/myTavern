# Server plugins

Server plugins are Node.js modules that run inside the myTavern server process and give the page and extensions extra endpoints. myTavern loads SillyTavern's server plugins by SillyTavern's rules, and a plugin gets the same interface as in SillyTavern. This page covers turning server plugins on, where plugins go, how they are loaded, what a plugin receives, and how to install and update them from Git.

::: warning Security
A server plugin is arbitrary Node.js code that runs with the rights of the myTavern server: it can read and write files on this computer, reach the network and run commands. Only install plugins from sources you trust and whose purpose you understand.
:::

## Turning server plugins on

Server plugins are off by default. Set this in `config.json` in the myTavern folder:

```json
{
  "enableServerPlugins": true,
  "enableServerPluginsAutoUpdate": true
}
```

| Key | Default | Effect |
|---|---|---|
| `enableServerPlugins` | `false` | Load the plugins in `data/plugins` at startup |
| `enableServerPluginsAutoUpdate` | `true` | Update plugins cloned with Git before loading them |

Changes take effect after myTavern is restarted. Plugins are loaded before the server starts listening; when the server exits, each plugin's `exit` function is called. The other configuration keys are described in [Configuration](/en/admin/configuration).

## Where plugins go

Plugins go in the `plugins` folder of the data directory, by default `data/plugins`. When myTavern starts, it creates this folder if it does not exist and puts a `package.json` (`"type": "commonjs"`) in it, as SillyTavern's plugins folder has, so that the `.js` files of plugins load as CommonJS.

Every item in the folder is treated as a plugin:

- A single `.js`, `.cjs` or `.mjs` file.
- A folder: entered through the file its `package.json` names in `main` if it has one, otherwise through `index.js`, `index.cjs` or `index.mjs`, tried in that order.

## The plugin interface

A plugin module exports the following (they may also sit on the default export):

| Export | Requirement |
|---|---|
| `info` | An object with the string fields `id`, `name` and `description`. `id` may contain only lower-case letters, digits, `_` and `-`, and must not be used by another plugin |
| `init(router)` | Required. Receives an Express Router on which the plugin registers its routes |
| `exit()` | Optional. Called when the server exits |

The routes a plugin registers are mounted under `/api/plugins/<id>`; for example, a plugin with the `id` `office` that registers `/parse` answers at `/api/plugins/office/parse`. Requests first go through the same parsing as in SillyTavern: JSON and URL-encoded bodies, up to 500 MB. `request.user` is what SillyTavern gives when accounts are off: `profile` is the default user, and `directories` gives the folders of each kind of data, which point into `library` in myTavern's data directory, laid out like a SillyTavern user directory; the extensions, vectors and backups entries point to the `extensions`, `vectors` and `backups` folders of the data directory.

## Installing and updating from Git

Server plugins have no install screen. Clone the plugin's repository into the plugins folder:

```
cd data/plugins
git clone <the plugin's Git URL>
```

If the plugin's instructions ask for further steps (such as installing dependencies), carry them out in the plugin's own folder, then restart myTavern.

With `enableServerPluginsAutoUpdate` on, every start checks each folder in `plugins` that is the root of a Git repository: it fetches the remote and runs `git pull` when the folder is behind its upstream branch, printing the result in the server terminal. Without Git the update is skipped with a message. Plugins that are not Git repositories are not touched.

## Seeing what loaded

Open the **Extensions** drawer and click **Manage extensions**; the **Server plugins** group at the bottom of the list shows every plugin in `data/plugins` and how its loading went. A loaded plugin shows **Loaded**, or **Loaded, routes at /api/plugins/…** when it registered routes; a plugin that failed shows the reason, such as a missing entry file, a missing `info` field, an invalid or duplicate `id`, or no `init` function. When server plugins are off, this group explains how to turn them on. The server terminal also prints what happened with each plugin.

## Features that need server plugins

Two Data Bank features rely on SillyTavern server plugins: scraping MediaWiki and Fandom pages needs the `fandom` plugin, and converting Word, Excel, PowerPoint and OpenDocument files needs the `office` plugin. Once they are installed and server plugins are on, these features become available on their own; see [Vector storage and Data Bank](/en/extensions/vectors-data-bank).
