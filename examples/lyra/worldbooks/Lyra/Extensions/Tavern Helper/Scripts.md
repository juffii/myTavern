---
strategy:
  type: selective
---
Purpose: Tavern Helper scripts: where they live, how they run, their globals, buttons, script data, the script tree functions

A Tavern Helper script is JavaScript that runs in the background while a chat is open. Scripts can listen to events, change variables, add elements to the page, register tools for the AI, and put buttons above the input box.

## Where scripts live

The script library (Extensions → Tavern Helper → scripts) has three lists. Global scripts always run. Preset scripts are stored in the preset and run while it is in use. Character scripts are stored in the character card and run while its chat is open, but only after the user allows them: Tavern Helper asks the first time the character is opened. Scripts can be grouped into folders, enabled and disabled, and imported and exported, with or without their data and buttons. The library also offers some built-in scripts.

## How a script runs

Each enabled script runs in its own hidden iframe, with its content inside a <script type="module">, so top-level await and imports from URLs work.

The script sees the Tavern Helper functions as globals, along with tavern_events, iframe_events, _ (lodash), z (zod), YAML, toastr, showdown, SillyTavern (the contents of getContext()), Vue (the runtime build) and VueRouter, and EjsTemplate when Prompt Template is installed. $ is the main page's jQuery, so $('body') is SillyTavern's page and a script can add elements to it.

A script is unloaded when the chat or character changes or it is disabled. Listeners registered with eventOn are then removed automatically; anything else should be cleaned up in $(window).on('pagehide', …). reloadIframe() restarts the script. Console output appears in the log viewer, and errorCatched(fn) wraps a function so that its errors are shown as a notification.

Scripts have the same rights as the page itself, network access included.

## Buttons

A script's buttons are shown in the script library and above the input box. A click fires an event named by getButtonEvent.

```ts
eventOn(getButtonEvent('Restart'), () => { /* … */ });

getScriptButtons(): { name: string; visible: boolean }[]
replaceScriptButtons(buttons)
updateScriptButtonsWith(buttons => buttons)
appendInexistentScriptButtons(buttons)            // adds the buttons not there yet
getAllEnabledScriptButtons(): { [script_id]: { button_id, button_name }[] }
```

## Identity and data

getScriptId(), getScriptName() and getScriptInfo() return the running script's ID, name and description, and replaceScriptInfo(text) changes the description. Each script has its own data, read with getVariables({ type: 'script' }) and replaced with replaceVariables(data, { type: 'script' }).

## Script trees

The script lists themselves can be read and changed as trees of scripts and folders:

```ts
type Script = {
  type: 'script'; enabled: boolean; name: string; id: string; content: string; info: string;
  button: { enabled: boolean; buttons: { name: string; visible: boolean }[] };
  data: Record<string, any>; export_with: { data: boolean; button: boolean };
};
type ScriptFolder = { type: 'folder'; enabled: boolean; name: string; id: string; icon: string; color: string; scripts: Script[] };

getScriptTrees({ type: 'global' | 'preset' | 'character' }): (Script | ScriptFolder)[]
replaceScriptTrees(trees, { type })
updateScriptTreesWith(trees => trees, { type })
```
