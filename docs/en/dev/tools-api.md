# Registering AI tools

This page is for authors of scripts and extensions. It describes how to register a tool the AI can call: the registration API and its fields, return values and how results are stored, how permissions are decided when a tool reaches a resource, how changes become undoable, and the file, command, tab and preview APIs a tool can use. Every tool of the built-in assistant Lyra is written with this API; her source, in `examples/lyra/src/`, is the reference implementation.

## Registering and unregistering

A tool is registered with `registerFunctionTool` on the SillyTavern context object. The API is SillyTavern's function-tool API with one more field, `readOnly`. Tavern Helper scripts, extensions and any code in the page can call it.

```js
const ctx = SillyTavern.getContext();

ctx.registerFunctionTool({
  name: 'RollDice',
  description: 'Rolls dice and returns each result. Use it whenever the story needs a random outcome.',
  parameters: {
    type: 'object',
    properties: {
      sides: { type: 'integer', description: 'Sides of each die' },
      count: { type: 'integer', description: 'How many dice; default 1' },
    },
    required: ['sides'],
  },
  action: async ({ sides, count = 1 }) =>
    Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides)).join(', '),
});

ctx.unregisterFunctionTool('RollDice');
```

| Field | Type | Description |
|---|---|---|
| `name` | string | Required. The tool's name; registering an existing name replaces that tool |
| `description` | string | What the model reads: what the tool does and when to use it |
| `parameters` | object | The JSON Schema of the arguments, sent to the model as it is |
| `action` | `(args, host?) => unknown` | Required. Runs the call; may be async. `args` are the parsed arguments; a call made in a chat also gets `host`, whose `host.signal` aborts when the user stops the generation and `host.status(text)` shows what the call is doing on its card until it ends |
| `displayName` | string | Optional. The name shown |
| `formatMessage` | `(args) => string` | Optional. Shown as a notice when the call starts; also used for the progress of a subagent |
| `shouldRegister` | `() => boolean` | Optional, may be async. Called when a request is prepared; a falsy value leaves the tool out of that request |
| `stealth` | boolean | Optional. After the call the model is not asked to continue, and the result is not shown in the chat |
| `readOnly` | boolean or `(args) => boolean` | Optional, myTavern only. Says the call only reads; see the order of execution below |

`registerFunctionTool` throws when `name` is missing or `action` is not a function. The registry is `src/core/agent/registry.ts`.

## Which app a tool belongs to

myTavern counts every tool to the app that registered it. Permissions are given per app, and these apps are what the user sees under **App permissions** in the **Agent** panel. The app is known by where the `action` function was made (`src/web/st/apps.ts`):

| Registered from | App |
|---|---|
| A Tavern Helper script of a character card | That character card (`character:<avatar>`) |
| A Tavern Helper script of a preset | That preset (`preset:<name>`) |
| A global Tavern Helper script | The script itself (`script:<id>`) |
| An extension's code | The extension, by its folder (`extension:<folder>`) |
| STscript's `/tools-register` | `stscript` |
| Anything else, such as code typed into the console | The page (`page`) |

A tool made in a script's iframe goes when the iframe does: once the script is unloaded, for example because another chat was opened, its tools are unregistered. A tool an extension registered stays until the page reloads or `unregisterFunctionTool` is called.

## Return values

What `action` returns is the tool's result (`src/core/agent/tools.ts`):

- A string is the result as it is.
- Any other value becomes text with `JSON.stringify`; `undefined` is recorded as `null`.
- To return pictures, return content parts: `[{ type: 'text', text }, { type: 'image_url', image_url: { url } }]`. A `data:` picture is scaled down to at most 1568 pixels on its longest side and stored on the server, and the chat keeps a link.
- When `action` throws, the call is marked failed and the model gets `Error: ` followed by the error's message.

An error the model reads should say why it failed and what to do next. Lyra's tools return foreseeable failures as ordinary results starting with `Failed: `, and let only the unexpected throw.

## How results are stored

When all tool calls of a step have ended, myTavern adds a system message to the chat that holds them, in SillyTavern's format: `extra.tool_invocations` is an array whose items have `id`, `name`, `parameters` (a JSON string), `result`, optional `images` and a boolean `error`. The events `TOOL_CALLS_PERFORMED` and `TOOL_CALLS_RENDERED` are then emitted with that array.

`extra.mytavern.audit` of the same message holds myTavern's own full record of each call: arguments, result, status (`completed`, `failed` or `cancelled`), what the call changed (`changes`), and what the user was asked to allow and whether they did (`access`).

## When tools are offered and how they run

Tools are offered in ordinary generations only, not when impersonating, in quiet generations or when continuing. They are not offered either when **Tool calling** in the **Agent** panel is off, or when the connection's prompt post-processing removes tools. `ctx.isToolCallingSupported()` and `ctx.canPerformToolCalls(type)` tell whether these conditions hold. The user can also switch tools off one by one under **Available tools**; the switch is cleared when the tool is unregistered.

When the API does not support native tool calling, myTavern uses a text protocol instead: the tools are described in the prompt and the model writes `<tool_call>` blocks. For a tool's author the two are the same.

When the model makes several calls in one step, myTavern runs them in the order written. Consecutive read-only calls (`readOnly` is true, or the function returns true for these arguments) run at the same time, the others one after another, and the results go back to the model in the order the calls were written. Read-only means the call writes nothing and runs nothing the user would have to undo.

**Tool Call Recurse Limit** is the most requests to the model per generation: 6 by default, or unlimited. At the limit the last step is sent without tools. The loop is `src/core/agent/loop.ts`.

## Permissions

A tool does not declare what it will touch. Permissions are decided while a tool call runs, at the moment it actually reaches a resource: reading and writing character cards, worldbooks and presets through the functions of the context object and Tavern Helper, running slash commands, using the file, command, tab and preview APIs below, and a script's own `fetch` requests to the myTavern server are all checked and counted to the tool's app. An access the app is not allowed yet is put to the user above the message box; when the user denies it, the call that made it fails with an error whose message is written for the model and carries the reason the user gave. Code outside tool calls is not subject to these checks.

An access is a resource and a kind of access (`src/core/agent/permissions.ts`):

| Resource `kind` | `name` | Access |
|---|---|---|
| `world` | The worldbook's name | `read`, `write` |
| `preset` | The preset's name | `read`, `write` |
| `character` | The card's avatar file name; an empty string for creating a card | `read`, `write`, and `run` for playing it in a tab |
| `command` | The slash command's name | `run` |
| `messages` | Empty | `delete`, for deleting messages of the chat |
| `files` | A folder's path | `read`, `write` |
| `shell` | Empty | `run` |
| `web` | The site's host name; an empty string for searching | `read` |
| `plugin` | The server plugin's id | `run` |

`write` includes `read`. A write to a character card, worldbook or preset is shown as a change list when it is asked about, and the user may apply only some of its parts; only those are saved then, and a note at the end of the call's result tells the model what was not applied.

An `action` usually has nothing to do about permissions: call the API and let a denial throw. To know beforehand, use `ctx.permissions`:

| Method | What it does |
|---|---|
| `permissions.has(target, access)` | Whether the app of the tool call running may make this access without asking |
| `permissions.app()` | The app of the tool call running; `null` when none is running |
| `permissions.describe(target, access)` | The access in words: `model` for the model, `user` for the user |
| `permissions.setPolicy(policy)` | Sets the calling app's policy; `remove()` on the returned object takes it away |

A policy lets an app add its own rules on top of myTavern's asking. For each access of the app's tools the policy function is called first; it allows, denies, or asks the user its own choices in the same panel with `request.ask(choices)`. A policy cannot reach past the user: an access the policy allows but the user has not allowed the app is still asked about.

```js
const policy = ctx.permissions.setPolicy(async request => {
  // request: { app, tool: { name, args }, target, access, detail, changes, granted, description, ask, deny }
  if (request.access === 'read') return { allow: true };
  const answer = await request.ask([{ id: 'yes', label: 'Yes' }]);
  if (answer.choice === null) return request.deny(answer.reason);
  // with a change list, apply the parts the user left checked
  return { allow: true, ...(request.changes ? { approved: answer.approved } : {}) };
});
// policy.remove() takes it away
```

Lyra's permission modes and rules are a policy (`examples/lyra/src/permissions.ts`, `rules.ts`). The user's side is described in [Permissions](/en/agent/permissions).

## Making changes undoable

While a tool call runs, what it writes to character cards, worldbooks and presets through myTavern's own functions is recorded on the call, and so is what changes in the chat's variables. When the user regenerates, swipes, deletes messages or makes a branch, myTavern can undo these changes (`src/core/agent/changes.ts`, `src/web/st/changes.ts`). What the user sees is described in [Undoing changes](/en/agent/undo).

For a change to be undoable, write through these functions: `saveWorldInfo` of the context object, `savePreset` of the preset manager, `writeExtensionField`, or the corresponding Tavern Helper functions. What a script writes to the server with its own `fetch` is checked for permission but not recorded. Replacing a card's picture, deleting a card and renaming a card are noted but cannot be undone automatically. Files on the computer and what commands change are not recorded either; Lyra keeps checkpoints of her own for files (`examples/lyra/src/rewind.ts`).

What a script changes outside a tool call can join the same mechanism through two myTavern functions:

| Function | What it does |
|---|---|
| `ctx.recordChanges(messageId, run)` | Runs `run` and records on the given message what it changed in the chat's variables, character cards, worldbooks and presets, to be undone like the message's tool changes |
| `ctx.rollbackChanges(messageIds, { ask, swipes, action })` | Undoes the changes recorded on these messages. `ask` defaults to true and follows the user's setting; returns `false` when the user cancels |

## Files, commands, the tab and the preview

The APIs below are on the context object and are myTavern's own. Check that they exist before using them, so the code also runs in older versions and in SillyTavern.

`ctx.files` reads and writes files on this computer by absolute path (`src/web/st/files.ts`): `folders`, `storage`, `stat`, `read`, `dataUrl`, `list`, `glob`, `grep`, `git`, `write`, `writeMany`, `remove`, `move` and `copy`. `files.storage(name)` returns the tool's own folder, kept across chats; `files.folders()` returns the open chat's working directory `cwd`, extra directories `dirs` and scratch folder `scratch`. The tool's own folder and the chat's scratch folder are read and written without asking. The chat's working directory and extra directories are opened by the user, and tools need no further permission from the user to read and write there, though the app's policy may still ask. Anywhere else is asked about by folder and can be reached only from a tool call. Everything but the tools' own folders needs `allowShell` in the server's configuration.

`ctx.shell(command, { timeout })` runs a command and returns `{ shell, code, stdout, stderr, timedOut, aborted, ms, cwd }` (`src/web/st/shell.ts`). It works only from a tool call, needs `allowShell`, and every command is asked about as the `shell` resource. Commands start in the chat's working directory, or its scratch folder when it has none, and `cd` carries over to the next command. `start`, `list` and `stop` of `ctx.tasks` manage background commands; `notify` of `start` is the text the chat is sent when the command ends.

`ctx.tab.open({ avatar, preset, connection, worldbooks, restart })` opens or reuses the browser tab for playing a character and returns `{ window, fresh }` (`src/web/st/tab.ts`). It is asked about as `run` on the `character` resource. The tab's `window.__mytavernTab` has the methods `start`, `preview` and `send` (`src/web/st/tab-api.ts`); `tab.window()`, `tab.options()` and `tab.close()` query and close it.

`ctx.preview` controls the preview tab of the workbench (`src/web/st/preview.ts`). `preview.open(target, { reload })` shows a folder, an HTML file, a port of this computer or a URL of it; `preview.run(code, timeout)` runs code in the page and returns `{ printed, value, error }`; `preview.take()` returns what the page logged, threw and failed to load since the last take; `preview.screenshot(options)` has the server's headless browser take a picture, saved in the chat's scratch folder. The user's side is described in [Previews](/en/agent/previews).

`ctx.runSubagent({ system, prompt, exclude, maxSteps, onCall })` runs a subagent inside the tool call running now: a fresh conversation of `system` and `prompt` only, with the chat's tools except those in `exclude`. It returns `{ text, steps, usage, stopped }`. A subagent's calls ask the same permissions, what it changes is recorded on the outer call, and a subagent cannot start another.

## The size of results

myTavern does not cut a tool's result: what is returned is stored in the chat and sent to the model whole. Keeping it small is the tool's job. `ctx.shell` is the exception: it keeps at most 30000 characters of each of the output and error streams, the start and the end when there is more.

Lyra's way can be copied as it is (`examples/lyra/src/limits.ts`): each tool pages or caps its own output, and under them all a net saves a result over 20000 characters whole to `tool-results/` in the chat's scratch folder and returns only its start and the file's path, for the model to read in parts when it needs to.

## A complete example

This is a Tavern Helper script that can be put into a character card. It registers two tools: a read-only one that lists a worldbook's entries, and a writing one that switches an entry on or off. Both read and write through the context object's functions, so the permission request, the change list and the undo all work by themselves.

```js
$(() => {
  const ctx = SillyTavern.getContext();

  const tools = [
    {
      name: 'ListEntries',
      description: 'Lists the entries of a worldbook: uid, title, and whether each is enabled.',
      parameters: {
        type: 'object',
        properties: {
          book: { type: 'string', description: 'The name of the worldbook' },
        },
        required: ['book'],
      },
      readOnly: true,
      formatMessage: args => `ListEntries ${args.book ?? ''}`,
      action: async ({ book }) => {
        // asks the user to allow reading the book when the app may not yet; a denial throws
        const data = await ctx.loadWorldInfo(book);
        if (!data) return `Failed: there is no worldbook named ${book}`;
        const lines = Object.values(data.entries ?? {})
          .map(e => `${e.uid}: ${e.comment || '(untitled)'}${e.disable ? ' (disabled)' : ''}`);
        return lines.length ? lines.join('\n') : '(the worldbook has no entries)';
      },
    },
    {
      name: 'SetEntryEnabled',
      description: 'Switches one entry of a worldbook on or off. Get the uid from ListEntries first.',
      parameters: {
        type: 'object',
        properties: {
          book: { type: 'string', description: 'The name of the worldbook' },
          uid: { type: 'integer', description: 'The uid of the entry' },
          enabled: { type: 'boolean', description: 'true to switch it on, false to switch it off' },
        },
        required: ['book', 'uid', 'enabled'],
      },
      formatMessage: args => `SetEntryEnabled ${args.book ?? ''} #${args.uid ?? ''}`,
      action: async ({ book, uid, enabled }) => {
        const data = await ctx.loadWorldInfo(book);
        if (!data) return `Failed: there is no worldbook named ${book}`;
        // the loaded book is shared with the page: change a copy
        const next = structuredClone(data);
        const entry = next.entries?.[uid];
        if (!entry) return `Failed: ${book} has no entry with the uid ${uid}`;
        entry.disable = !enabled;
        // shown to the user as a change list when it has to be asked about, and recorded for undo
        await ctx.saveWorldInfo(book, next);
        return `Entry ${uid} of ${book} is now ${enabled ? 'enabled' : 'disabled'}`;
      },
    },
  ];

  for (const tool of tools) ctx.registerFunctionTool(tool);
  // the tools go with the script
  window.addEventListener('pagehide', () => {
    for (const tool of tools) ctx.unregisterFunctionTool(tool.name);
  });
});
```

Once registered, both tools appear under **Available tools** in the **Agent** panel, counted to this character card.

## Compatibility with SillyTavern

SillyTavern's function-tool API is all there in myTavern, and a function tool written for SillyTavern registers as it is:

- `registerFunctionTool`, `unregisterFunctionTool`, `isToolCallingSupported`, `canPerformToolCalls` and `ToolManager` on the context object.
- `ToolManager` exported by the module `scripts/tool-calling.js`, with `tools`, `invokeFunctionTool`, `formatToolCallMessage`, `isStealthTool`, `getDisplayName` and `registerFunctionToolsOpenAI`.
- The STscript commands `/tools-register`, `/tools-unregister`, `/tools-list` and `/tools-invoke`.
- The events `TOOL_CALLS_PERFORMED` and `TOOL_CALLS_RENDERED`, and `extra.tool_invocations` on messages.

The `readOnly` field, the `host` argument of `action`, content parts as a return value, and `permissions`, `files`, `shell`, `tasks`, `tab`, `preview`, `runSubagent`, `recordChanges` and `rollbackChanges` are myTavern's own and do not exist in SillyTavern. More in [Compatibility](/en/dev/compatibility).
