---
strategy:
  type: selective
---
Purpose: registerFunctionTool: fields, return values, read-only tools, lifetime, cost, tool commands

A script or extension gives the AI a tool by registering a function with SillyTavern's registerFunctionTool. The model then sees the tool's name, description and parameters with every request, and can call it while replying (Usage/Agent/Tools and the Agent panel.md).

## Registering a tool

```js
SillyTavern.getContext().registerFunctionTool({
  name: 'roll_dice',                 // letters, digits, _ and -
  displayName: 'Roll dice',
  description: 'Roll a die and return the result. Call it when an action needs a roll.',
  parameters: {
    type: 'object',
    properties: { sides: { type: 'integer', description: 'number of sides' } },
    required: ['sides'],
  },
  action: ({ sides }) => String(1 + Math.floor(Math.random() * sides)),
  formatMessage: ({ sides }) => `Rolling a d${sides}`,
});
```

The description is what the model reads to decide when to call the tool, and parameters is a JSON Schema for its arguments. action receives the arguments and may be async.

## What a tool returns

A string returned by action goes to the model as it is, and any other value is sent as JSON. An array of content parts, such as [{ type: 'text', text }, { type: 'image_url', image_url: { url } }], also lets the model see pictures.

## Optional fields

| Field | What it does |
|---|---|
| shouldRegister() | decides before each request whether the tool is offered |
| formatMessage(args) | the text shown while the call runs |
| stealth | the call is not shown and no reply follows it |
| readOnly | true, or a function of the arguments, for calls that write nothing |

A read-only call writes nothing: no worldbooks, presets, character cards, chat variables or messages. Several read-only calls in one step run at the same time, so readOnly should be set only for tools that really write nothing.

## Lifetime

Tools are offered again with every request, and switching a tool off in the Agent panel hides it from the model. Tools registered by a character's script are unregistered when the script unloads, for example when another chat is opened; past calls and their results stay in the chat history. For the model to see any tool, the Agent panel's tool calling must not be off, and the connection's prompt post-processing must be one that keeps tools.

## What each call costs

After a call, the model continues with the result, which adds a request to the turn and with it cost and time. Writes made during a call go through the permission checks (Usage/Agent/Permissions.md) and are recorded so that they can be undone (Usage/Agent/Undoing tool changes.md).

## Commands

/tools-list lists the registered tools, /tools-register and /tools-unregister add and remove a tool from STscript, and /tools-invoke calls one.
