/**
 * ST's world info settings and Author's Note controls (index.html #mt_st_controls), which extensions set and
 * then trigger as ST's own panels would be: Tavern Helper's setLorebookSettings sets `#world_info_depth` …
 * and triggers `input`/`change`, its generate reads the chat's note from `#extension_floating_prompt`.
 * The handlers are ST's (world-info.js, extensions/authors-note.js), onto myTavern's settings and chat.
 */
import { st, chatMetadata } from './state';
import { eventSource, event_types } from './bus';
import { WORLD_INFO_SETTINGS, worldInfoSetting, setWorldInfoSettings, type WorldInfoSettingName } from './st-compat';

const CHECKBOXES: WorldInfoSettingName[] = ['world_info_include_names', 'world_info_recursive', 'world_info_case_sensitive', 'world_info_match_whole_words', 'world_info_use_group_scoring', 'world_info_overflow_alert'];
const control = (id: string) => document.getElementById(id) as (HTMLInputElement & HTMLSelectElement) | null;

/** The controls show the settings, as ST's panel does after every change. */
function showWorldInfoSettings(): void {
  for (const name of Object.keys(WORLD_INFO_SETTINGS) as WorldInfoSettingName[]) {
    const el = control(name);
    const value = worldInfoSetting(name);
    if (!el || value === undefined) continue;
    if (CHECKBOXES.includes(name)) el.checked = !!value;
    else el.value = String(Number(value));
  }
}

/** What extensions change in one go (Tavern Helper triggers every control it set), saved once. */
let changes: Record<string, unknown> | null = null;
function change(name: WorldInfoSettingName, value: unknown): void {
  if (!changes) {
    changes = {};
    queueMicrotask(() => {
      const batch = changes!;
      changes = null;
      void setWorldInfoSettings(batch).catch(err => console.error('[myTavern] Could not save the world info settings', err));
    });
  }
  changes[name] = value;
}

/**
 * The chat's note as `#extension_floating_prompt` holds it: read from the open chat, and what an extension
 * puts in it waits for an `input` (ST saves the note on input) unless the chat changes first.
 */
let noteValue: string | null = null;
function installNote(el: HTMLTextAreaElement): void {
  const native = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!;
  Object.defineProperty(el, 'value', {
    configurable: true,
    get: () => noteValue ?? String(chatMetadata().note_prompt ?? ''),
    set: (v: unknown) => { noteValue = String(v ?? ''); native.set!.call(el, noteValue); },
  });
  eventSource.on(event_types.CHAT_CHANGED, () => { noteValue = null; });
}

export function installSTControls(): void {
  const $ = (window as any).jQuery;
  if (!$ || !control('world_info_depth')) return;
  // ST world-info.js: sliders on input, the strategy and the last two checkboxes on change
  for (const name of Object.keys(WORLD_INFO_SETTINGS) as WorldInfoSettingName[]) {
    const checkbox = CHECKBOXES.includes(name);
    const type = name === 'world_info_character_strategy' || name === 'world_info_use_group_scoring' || name === 'world_info_overflow_alert' ? 'change' : 'input';
    $(control(name)).on(type, function (this: HTMLInputElement) {
      change(name, checkbox ? !!this.checked : Number(this.value));
    });
  }
  showWorldInfoSettings();
  eventSource.on(event_types.WORLDINFO_SETTINGS_UPDATED, showWorldInfoSettings);
  eventSource.on(event_types.APP_READY, showWorldInfoSettings);

  // ST authors-note.js onExtensionFloatingPromptInput
  const note = control('extension_floating_prompt') as unknown as HTMLTextAreaElement;
  installNote(note);
  $(note).on('input', function (this: HTMLTextAreaElement) {
    if (!st.session) return;
    chatMetadata().note_prompt = this.value;
    noteValue = null;
    st.session.touch();
  });
}
