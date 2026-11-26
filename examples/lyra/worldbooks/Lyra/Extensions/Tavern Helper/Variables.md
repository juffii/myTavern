---
strategy:
  type: selective
---
Purpose: variable types and where they are stored, the variable functions, merged variables, the variable macros

Tavern Helper keeps variables at several levels, from the user's global settings down to a single message swipe. Each function takes an option argument that chooses the level.

## Types

| Option | Bound to | Stored in |
|---|---|---|
| { type: 'global' } | the user's settings | extension_settings.variables.global |
| { type: 'preset' } | the preset in use | the preset's extensions.tavern_helper |
| { type: 'character' } | the current character; throws when no character is open | the character card's extensions.tavern_helper.variables |
| { type: 'chat' } | the current chat file | chat_metadata.variables |
| { type: 'message', message_id?: number \| 'latest' } | one message, per swipe | chat[i].variables[swipe_id] |
| { type: 'script', script_id?: string } | one script | the script's data |
| { type: 'extension', extension_id: string } | one extension | the settings, under the extension's ID |

For message variables, message_id defaults to 'latest', and negative numbers count from the end, -1 being the latest message; an id outside [-chat.length, chat.length) throws. Inside a script, script_id can be left out (getScriptId() returns it).

SillyTavern itself has only global and chat variables: STscript's /setvar and the {{getvar}} macro use the chat variables. Prompt Template's message scope uses the same message variables as Tavern Helper.

## Functions

```ts
getVariables(option): Record<string, any>
replaceVariables(variables, option): void                 // replaces the whole table
updateVariablesWith(variables => variables, option)      // the updater may be async; returns the new table
insertOrAssignVariables(variables, option)               // merges: adds what is missing, overwrites what exists
insertVariables(variables, option)                       // adds only what is missing
deleteVariable('a.b', option): { variables, delete_occurred }
registerVariableSchema(zodSchema, { type: 'global' | 'preset' | 'character' | 'chat' | 'message' })
getAllVariables(): Record<string, any>                    // merged, see below
```

Paths are lodash paths, such as 'player.affection', and lodash is available as _ (_.get, _.set, _.update, _.unset, _.has). registerVariableSchema only lets the variable manager check and display the structure; it does not change what the functions accept.

## Merged variables

getAllVariables() merges several levels, later ones overriding earlier ones. In a message iframe the order is global, character, chat, message 0, and then each message up to the iframe's own. In a script it is global, character, script, chat, message 0, and then each message up to the latest.

## Macros

{{get_message_variable::path}} outputs the value at path, with objects as one-line JSON. {{format_message_variable::path}} outputs objects as YAML, indenting every line after the first to the column where the macro starts, so the output nests inside surrounding YAML. {{format_message_variable_quoted::path}} does the same with strings in double quotes.

In place of message, the macros can use chat, character, preset or global. The message forms read the message being processed, or otherwise the latest message that has variables. Keys starting with $ are left out of the output, which keeps those variables hidden from the AI.
