/** Tavern Helper preset APIs (function/preset.ts). 'in_use' is the preset of the open chat. */
import { cloneDeep, defaultsDeep, partition, snakeCase } from 'lodash-es';
import type { Preset } from '@core/st/types';
import { st } from '../state';
import { presetNames, loadPresetData, savePresetData, deletePresetData } from '../data';
import { api, checkAccess, checkAccessSync } from '../../api';
import { toTavernRegex, fromTavernRegex } from './character';
import { uuidv4 } from '../util';
import { t } from '../../i18n';

const SYSTEM_IDS = ['main', 'nsfw', 'jailbreak', 'enhanceDefinitions'];
const PLACEHOLDER_IDS = ['worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'worldInfoAfter', 'dialogueExamples', 'chatHistory'];

export const isPresetSystemPrompt = (p: any) => SYSTEM_IDS.includes(p.id);
export const isPresetPlaceholderPrompt = (p: any) => PLACEHOLDER_IDS.includes(p.id);
export const isPresetNormalPrompt = (p: any) => !isPresetSystemPrompt(p) && !isPresetPlaceholderPrompt(p);

export const default_preset = {
  settings: {
    max_context: 2000000,
    max_completion_tokens: 300,
    reply_count: 1,
    should_stream: false,
    temperature: 1,
    frequency_penalty: 0,
    presence_penalty: 0,
    repetition_penalty: 1,
    top_p: 1,
    min_p: 0,
    top_k: 0,
    top_a: 0,
    seed: -1,
    squash_system_messages: false,
    reasoning_effort: 'auto',
    request_thoughts: false,
    request_images: false,
    enable_function_calling: false,
    enable_web_search: false,
    allow_sending_images: 'disabled',
    allow_sending_videos: false,
    character_name_prefix: 'none',
    wrap_user_messages_in_quotes: false,
  },
  prompts: PLACEHOLDER_IDS.map(id => ({ id, name: id, enabled: true, position: { type: 'relative' }, role: 'system' })),
  prompts_unused: [],
  extensions: { tavern_helper: { scripts: [], variables: {} } },
};

function promptOrder(p: any): Array<{ identifier: string; enabled: boolean }> {
  const orders = Array.isArray(p.prompt_order) ? p.prompt_order : [];
  return (orders.find((o: any) => Number(o.character_id) === 100001) ?? orders.find((o: any) => Number(o.character_id) === 100000) ?? orders[0])?.order ?? [];
}

function toPresetPrompt(prompt: any, order: Array<{ identifier: string; enabled: boolean }>): any {
  const isNormal = prompt.system_prompt === false && !prompt.marker;
  const isSystem = prompt.system_prompt === true && !prompt.marker;
  const isPlaceholder = prompt.marker === true || PLACEHOLDER_IDS.includes(prompt.identifier);
  const out: any = {
    id: prompt.identifier ?? uuidv4(),
    name: prompt.name ?? 'unnamed',
    enabled: order.find(o => o.identifier === prompt.identifier)?.enabled ?? prompt.enabled ?? true,
  };
  if (isNormal || isPlaceholder || (!isSystem && !SYSTEM_IDS.includes(prompt.identifier))) {
    out.position = { type: Number(prompt.injection_position ?? 0) === 1 ? 'in_chat' : 'relative' };
    if (Number(prompt.injection_position) === 1) {
      out.position.depth = prompt.injection_depth ?? 4;
      out.position.order = prompt.injection_order ?? 100;
    }
  }
  out.role = prompt.role ?? 'system';
  if (!isPlaceholder) out.content = prompt.content ?? '';
  if (prompt.extra) out.extra = prompt.extra;
  // myTavern's own settings (lifecycle) survive a script's read-modify-write
  if (prompt.mytavern) out.mytavern = cloneDeep(prompt.mytavern);
  return out;
}

function fromPresetPrompt(p: any): any {
  const normal = isPresetNormalPrompt(p);
  const system = isPresetSystemPrompt(p);
  const placeholder = isPresetPlaceholderPrompt(p);
  const out: any = { identifier: p.id, name: p.name, enabled: p.enabled };
  if ((normal || placeholder) && !['dialogueExamples', 'chatHistory'].includes(p.id)) {
    out.injection_position = (p.position?.type ?? 'relative') === 'relative' ? 0 : 1;
    out.injection_depth = p.position?.depth ?? 4;
    out.injection_order = p.position?.order ?? 100;
  }
  out.role = p.role;
  if (normal || system) out.content = p.content;
  out.system_prompt = system || placeholder;
  out.marker = placeholder;
  if (p.extra) out.extra = p.extra;
  if (p.mytavern) out.mytavern = cloneDeep(p.mytavern);
  out.forbid_overrides = false;
  return out;
}

export function toPreset(preset: any): any {
  const order = promptOrder(preset);
  const all = (preset.prompts ?? []).map((p: any) => toPresetPrompt(p, order));
  const ids = order.map(o => o.identifier);
  const [used, unused] = partition(all, (p: any) => ids.includes(p.id));
  const prompts = ids.map(id => used.find((p: any) => p.id === id)).filter(Boolean);
  const extensions = cloneDeep(preset.extensions ?? {});
  extensions.regex_scripts = (extensions.regex_scripts ?? []).map(toTavernRegex);
  extensions.tavern_helper ??= { scripts: [], variables: {} };
  return {
    settings: {
      max_context: Number(preset.openai_max_context),
      max_completion_tokens: Number(preset.openai_max_tokens),
      reply_count: Number(preset.n ?? 1),
      should_stream: Boolean(preset.stream_openai),
      temperature: Number(preset.temperature ?? 1),
      frequency_penalty: Number(preset.frequency_penalty ?? 0),
      presence_penalty: Number(preset.presence_penalty ?? 0),
      top_p: Number(preset.top_p ?? 1),
      repetition_penalty: Number(preset.repetition_penalty ?? 1),
      min_p: Number(preset.min_p ?? 0),
      top_k: Number(preset.top_k ?? 0),
      top_a: Number(preset.top_a ?? 0),
      seed: Number(preset.seed ?? -1),
      squash_system_messages: Boolean(preset.squash_system_messages),
      reasoning_effort: String(preset.reasoning_effort ?? 'auto'),
      request_thoughts: Boolean(preset.show_thoughts),
      request_images: Boolean(preset.request_images),
      enable_function_calling: Boolean(preset.function_calling),
      enable_web_search: Boolean(preset.enable_web_search),
      allow_sending_images: (preset.media_inlining ?? preset.image_inlining ?? true) !== false ? String(preset.inline_image_quality ?? 'auto') : 'disabled',
      allow_sending_videos: Boolean(preset.video_inlining),
      character_name_prefix: ({ [-1]: 'none', 0: 'default', 2: 'content', 1: 'completion' } as Record<number, string>)[Number(preset.names_behavior ?? 0)] ?? 'default',
      wrap_user_messages_in_quotes: Boolean(preset.wrap_in_quotes),
    },
    prompts,
    prompts_unused: unused,
    extensions,
  };
}

export function fromPreset(preset: any, base: any = {}): Preset {
  const used = new Set<string>();
  const dedupe = (list: any[]) =>
    list.map(p => {
      if (!used.has(p.id)) {
        used.add(p.id);
        return p;
      }
      if (!isPresetNormalPrompt(p)) throw Error(t`The changed preset has a duplicate system/placeholder prompt '${p.id}'`);
      const id = uuidv4();
      used.add(id);
      return { ...p, id };
    });
  const prompts = dedupe(preset.prompts ?? []).map(fromPresetPrompt);
  const unused = dedupe(preset.prompts_unused ?? []).map(fromPresetPrompt);
  const extensions = cloneDeep(preset.extensions ?? {});
  if (Array.isArray(extensions.regex_scripts) && extensions.regex_scripts[0]?.source) extensions.regex_scripts = extensions.regex_scripts.map(fromTavernRegex);
  const s = preset.settings ?? {};
  return {
    ...base,
    max_context_unlocked: true,
    openai_max_context: s.max_context,
    openai_max_tokens: s.max_completion_tokens,
    n: s.reply_count,
    stream_openai: s.should_stream,
    temperature: s.temperature,
    frequency_penalty: s.frequency_penalty,
    presence_penalty: s.presence_penalty,
    top_p: s.top_p,
    repetition_penalty: s.repetition_penalty,
    min_p: s.min_p,
    top_k: s.top_k,
    top_a: s.top_a,
    seed: s.seed,
    squash_system_messages: s.squash_system_messages,
    reasoning_effort: s.reasoning_effort,
    show_thoughts: s.request_thoughts,
    request_images: s.request_images,
    function_calling: s.enable_function_calling,
    enable_web_search: s.enable_web_search,
    // ST 1.19 media_inlining, and the image_inlining older presets read
    media_inlining: s.allow_sending_images !== 'disabled',
    image_inlining: s.allow_sending_images !== 'disabled',
    inline_image_quality: s.allow_sending_images === 'disabled' ? 'auto' : s.allow_sending_images,
    video_inlining: s.allow_sending_videos,
    names_behavior: ({ none: -1, default: 0, content: 2, completion: 1 } as Record<string, number>)[s.character_name_prefix] ?? 0,
    wrap_in_quotes: s.wrap_user_messages_in_quotes,
    prompts: [...prompts, ...unused],
    prompt_order: [
      ...((base.prompt_order ?? []) as any[]).filter((o: any) => Number(o.character_id) !== 100001),
      { character_id: 100001, order: prompts.map((p: any) => ({ identifier: p.identifier, enabled: p.enabled ?? true })) },
    ],
    extensions,
  } as Preset;
}

export function getPresetNames(): string[] {
  return ['in_use', ...presetNames];
}

export function getLoadedPresetName(): string {
  return st.presetName;
}

export function loadPreset(name: string): boolean {
  if (!presetNames.includes(name)) return false;
  void st.saveSettings({ presetName: name }, { reload: true });
  return true;
}

async function rawPreset(name: string): Promise<any | null> {
  if (name === 'in_use') {
    await checkAccess({ kind: 'preset', name: st.presetName }, 'read');
    return st.preset;
  }
  return loadPresetData(name);
}

/** Synchronous for 'in_use' (as in TH); other presets must have been loaded once. */
export function getPreset(name = 'in_use'): any {
  checkAccessSync({ kind: 'preset', name: name === 'in_use' ? st.presetName : name }, 'read');
  if (name === 'in_use') {
    if (!st.preset) throw Error(t('The preset \'in_use\' doesn\'t exist'));
    return cloneDeep(toPreset(st.preset));
  }
  const cached = presetSync.get(name);
  if (!cached) throw Error(t`The preset '${name}' doesn't exist or isn't loaded yet`);
  return cloneDeep(toPreset(cached));
}

/** Loaded presets for the synchronous getPreset(name) */
const presetSync = new Map<string, any>();
export async function preloadPresets(): Promise<void> {
  await Promise.all(
    presetNames.map(async n => {
      const p = await loadPresetData(n);
      if (p) presetSync.set(n, p);
    }),
  );
}

export async function createOrReplacePreset(name: string, preset: any = default_preset, _opts: { render?: string } = {}): Promise<boolean> {
  const existing = getPresetNames().includes(name);
  const base = existing ? (await rawPreset(name)) ?? {} : {};
  const raw = fromPreset(cloneDeep(preset), base);
  if (name === 'in_use') {
    if (st.preset) {
      for (const k of Object.keys(st.preset)) delete (st.preset as any)[k];
      Object.assign(st.preset, raw);
      await savePresetData(st.presetName, st.preset);
      await st.refreshSession();
    }
    return false;
  }
  await savePresetData(name, raw);
  presetSync.set(name, raw);
  if (name === st.presetName) await st.refreshSession();
  return !existing;
}

export async function createPreset(name: string, preset: any = default_preset): Promise<boolean> {
  if (getPresetNames().includes(name)) return false;
  await createOrReplacePreset(name, preset);
  return true;
}

export async function deletePreset(name: string): Promise<boolean> {
  if (!presetNames.includes(name)) return false;
  await deletePresetData(name);
  presetSync.delete(name);
  return true;
}

export async function renamePreset(name: string, newName: string): Promise<boolean> {
  if (!presetNames.includes(name)) return false;
  const res = await api.renamePreset(name, newName);
  const { setPresetNames } = await import('../data');
  setPresetNames(presetNames.map(n => (n === name ? res.name : n)));
  if (st.presetName === name) await st.saveSettings({ presetName: res.name }, { reload: true });
  return true;
}

export async function replacePreset(name: string, preset: any, options: { render?: string } = {}): Promise<void> {
  if (!getPresetNames().includes(name)) throw Error(t`The preset '${name}' doesn't exist`);
  await createOrReplacePreset(name, preset, options);
}

export async function updatePresetWith(name: string, updater: (p: any) => any, options: { render?: string } = {}): Promise<any> {
  if (!getPresetNames().includes(name)) throw Error(t`The preset '${name}' doesn't exist`);
  if (name !== 'in_use' && !presetSync.has(name)) {
    const p = await loadPresetData(name);
    if (p) presetSync.set(name, p);
  }
  const preset = await updater(getPreset(name));
  await replacePreset(name, preset, options);
  return preset;
}

export async function setPreset(name: string, preset: any, options: { render?: string } = {}): Promise<any> {
  return updatePresetWith(
    name,
    old => ({
      settings: defaultsDeep(preset.settings, old.settings),
      prompts: preset.prompts ?? old.prompts,
      prompts_unused: preset.prompts_unused ?? old.prompts_unused,
      extensions: defaultsDeep(preset.extensions, old.extensions),
    }),
    options,
  );
}

export { snakeCase };
