---
strategy:
  type: selective
---
Purpose: enabling, installing and loading SillyTavern server plugins; their routes; updates; status

Server plugins are Node.js modules that run inside myTavern's server and add routes to it. They follow SillyTavern's plugin format, so SillyTavern's plugins work without changes.

## Turning them on

Set "enableServerPlugins": true in config.json and restart myTavern (Administration/Configuration.md). Plugins are off by default because a plugin is any Node code, running with the same rights as myTavern itself. Only install plugins you trust.

## Installing

A plugin goes in data/plugins/, either as a folder, usually a Git clone, or as a single .js, .cjs or .mjs file. This folder is separate from SillyTavern's plugins folder. Plugins with dependencies need npm install run inside their folder. data/plugins/package.json sets "type": "commonjs", so .js files load as CommonJS, as in SillyTavern.

## How a plugin loads

A plugin folder loads the main file named in its package.json, or else index.js, index.cjs or index.mjs. The module exports info, init(router), and optionally exit(), either directly or under default:

```js
module.exports = {
  info: { id: 'my-plugin', name: 'My Plugin', description: '…' },  // id: unique, lowercase letters, digits, _ and -
  init: async router => { router.get('/hello', (req, res) => res.json({ ok: true })); },
  exit: async () => {},
};
```

## Routes

init receives an Express 4 Router whose routes are served at /api/plugins/<id>/…, so the route above is /api/plugins/my-plugin/hello. Request bodies are parsed as JSON or URL-encoded forms, up to 500 MB. request.user is { profile: 'default-user', directories }, with SillyTavern's directory keys pointing into myTavern's data folder. Plugins can import Node's built-in modules, their own dependencies and myTavern's, but not SillyTavern's source files.

## Updates and shutdown

With enableServerPluginsAutoUpdate, which is on by default, plugin folders cloned with Git are updated before loading when they are behind. When the server is stopped with Ctrl+C, every plugin's exit() finishes first.

## Status

Manage extensions → Server plugins lists each plugin's status, its route and any load error, and the terminal also logs plugin loading. AI tool calls to a plugin's routes ask for permission per plugin (Usage/Agent/Permissions.md).
