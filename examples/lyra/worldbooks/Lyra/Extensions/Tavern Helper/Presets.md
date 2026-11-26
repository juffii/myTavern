---
strategy:
  type: selective
---
Purpose: the Preset and PresetPrompt shapes and the preset functions

These functions read and change AI Response Configuration presets: their parameters and their prompt lists.

## Preset
```ts
type Preset = {
  settings: { max_context; max_completion_tokens; reply_count; should_stream; temperature; frequency_penalty; presence_penalty;
              top_p; repetition_penalty; min_p; top_k; top_a; seed; squash_system_messages;
              reasoning_effort: 'auto' | 'min' | 'low' | 'medium' | 'high' | 'max'; request_thoughts; request_images;
              enable_function_calling; enable_web_search; allow_sending_images: 'disabled' | 'auto' | 'low' | 'high';
              allow_sending_videos; character_name_prefix: 'none' | 'default' | 'content' | 'completion'; wrap_user_messages_in_quotes };
  prompts: PresetPrompt[];          // in order, enabled or not
  prompts_unused: PresetPrompt[];   // defined but not in the order
  extensions: { regex_scripts?: TavernRegex[]; tavern_helper?: { scripts; variables }; [other: string]: any };
};
type PresetPrompt = {
  id: string;   // 'main' | 'nsfw' | 'jailbreak' | 'enhanceDefinitions' (system prompts), placeholders below, or any other id
  name: string; enabled: boolean;
  position?: { type: 'relative' } | { type: 'in_chat'; depth: number; order: number };
  role: 'system' | 'user' | 'assistant';
  content?: string;     // placeholders have none
  extra?: Record<string, any>;
};
```
Placeholder ids: worldInfoBefore, personaDescription, charDescription, charPersonality, scenario, worldInfoAfter, dialogueExamples, chatHistory. isPresetNormalPrompt, isPresetSystemPrompt and isPresetPlaceholderPrompt tell them apart; default_preset is ST's default.

## Functions
'in_use' names the preset in use.
```ts
getPresetNames(): string[];  getLoadedPresetName(): string;  loadPreset(name): boolean   // switch
getPreset(name | 'in_use'): Preset
createPreset(name, preset?): Promise<boolean>;  createOrReplacePreset(name, preset?, { render? }): Promise<boolean>
replacePreset(name, preset, { render?: 'debounced' | 'immediate' | 'none' }): Promise<void>
updatePresetWith(name, p => p, { render? }): Promise<Preset>
setPreset(name, partialPreset, { render? }): Promise<Preset>       // changes only the given fields
deletePreset(name): Promise<boolean>;  renamePreset(name, newName): Promise<boolean>
```
Writing a preset changes it for every chat that uses it. myTavern keeps a prompt's own settings (lifecycle) when a script writes the prompt back.
