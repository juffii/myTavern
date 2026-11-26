---
strategy:
  type: selective
---
Purpose: slash commands, audio, files, importing raw data, extensions, versions, shared globals, helpers and built-ins

This page collects the functions that do not belong to one subject: running slash commands, playing audio, handling files, importing data, managing extensions, version checks, sharing values between iframes, and small helpers.

## Slash commands
triggerSlash('/command | /command'): Promise<string> runs STscript and returns the final pipe; it throws when a command fails, and returns undefined after /abort (Scripting/STscript.md).

## Audio
Two channels, 'bgm' and 'ambient'.
```ts
playAudio(type, { url, title? }); pauseAudio(type)
getAudioList(type); replaceAudioList(type, list); appendAudioList(type, list)
getAudioSettings(type): { enabled, mode: 'repeat_one' | 'repeat_all' | 'shuffle' | 'play_one_and_stop', muted, volume }
setAudioSettings(type, partialSettings)
getCurrentAudio(type): { src, title, playing, progress }
```

## Files and raw imports
getTavernFile(filename): Promise<Response>; uploadTavernFile(filename, base64): Promise<string> (the name it was stored under; throws on failure); deleteTavernFile(filename): Promise<boolean> (false when there was no such file).
importRawCharacter(filename, blob), importRawChat(filename, text), importRawPreset(filename, text), importRawWorldbook(filename, text), importRawTavernRegex(filename, text): import files as the SillyTavern import buttons would.

## Extensions
isAdmin(); getTavernHelperExtensionId(); getExtensionType(id): 'local' | 'global' | 'system' | null; getExtensionStatus(id) (branch, commit, up to date, remote); isInstalledExtension(id); installExtension(url, 'local' | 'global'); uninstallExtension(id); reinstallExtension(id); updateExtension(id).

## Versions
getTavernHelperVersion(); getTavernVersion().

## Sharing between scripts and UIs
initializeGlobal(name, value) publishes a value under a name; await waitGlobalInitialized(name) waits until it exists and returns it (other iframes also see it as a global). Frameworks loaded by scripts publish themselves this way (such as 'Mvu').

## Helpers
substitudeMacros(text) (expands macros); getLastMessageId(); getMessageId(iframe_name); errorCatched(fn); getIframeName(); getCurrentMessageId() (message iframes); getScriptId() (scripts); reloadIframe().

## builtin
SillyTavern internals Tavern Helper exposes: builtin.addOneMessage, copyText, duringGenerating(), getImageTokenCost, getVideoTokenCost, parseRegexFromString('/a/g'), promptManager, reloadAndRenderChatWithoutEvents, reloadChatWithoutEvents, reloadEditor, renderMarkdown, renderPromptManager, saveSettings, uuidv4.

## Libraries in iframes
_ (lodash), z (zod), YAML, toastr, showdown; message iframes also jQuery, jQuery UI, Tailwind, Font Awesome, Vue (runtime) and VueRouter; scripts also Vue and VueRouter, with $ the main page's jQuery.
