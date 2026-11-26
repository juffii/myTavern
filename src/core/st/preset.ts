/**
 * The shape of a chat completion preset, and the repair SillyTavern performs when it loads one.
 *
 * ST never validates a preset file: `onPresetImportFileChange` only parses the JSON and saves whatever came
 * in (`public/scripts/openai.js`), and the server's `/api/presets/save` only refuses an empty body. What
 * keeps the prompt manager working is `PromptManager.sanitizeServiceSettings`, which runs on init and after
 * every preset change: a missing or empty prompt list becomes the default one, missing default prompts are
 * appended, prompts without an identifier get a uuid, and the global prompt order is completed and cleaned.
 * This module is that repair, in one place, so the editors and the prompt assembler never meet a shape they
 * cannot read.
 */
import type { Preset, PresetPrompt, PromptOrderEntry, PromptOrderRow } from './types';

/** The character_id ST's prompt manager writes its global prompt order under. */
export const GLOBAL_ORDER_ID = 100001;

/** ST's `promptManagerDefaultPromptOrder`: the order of the default prompts, `enhanceDefinitions` off. */
export const DEFAULT_PROMPT_ORDER: PromptOrderEntry[] = [
  'main',
  'worldInfoBefore',
  'personaDescription',
  'charDescription',
  'charPersonality',
  'scenario',
  'enhanceDefinitions',
  'nsfw',
  'worldInfoAfter',
  'dialogueExamples',
  'chatHistory',
  'jailbreak',
].map(identifier => ({ identifier, enabled: identifier !== 'enhanceDefinitions' }));

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** ST's `getUuidv4` for a prompt that has no identifier of its own. */
function uuidv4(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, ch => {
    const r = (Math.random() * 16) | 0;
    return (ch === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Prompt entries with a usable identifier; anything else in the list is dropped. */
function normalizePrompts(raw: unknown): PresetPrompt[] {
  if (!Array.isArray(raw)) return [];
  const out: PresetPrompt[] = [];
  const seen = new Set<string>();
  for (const prompt of raw) {
    if (!isObject(prompt)) continue;
    const identifier = typeof prompt.identifier === 'string' && prompt.identifier ? prompt.identifier : uuidv4();
    if (seen.has(identifier)) continue;
    seen.add(identifier);
    out.push({ ...prompt, identifier } as PresetPrompt);
  }
  return out;
}

/** Order rows as ST writes them; rows of other shapes are dropped with the orders holding them.
 *  ST stores whatever else a row or an entry carried (an extension's own fields, such as LittleWhiteBox's
 *  `xiaobai_ext` task storage on the row), so unknown fields are kept, not rebuilt away. */
function normalizeOrders(raw: unknown): NonNullable<Preset['prompt_order']> {
  const orders: NonNullable<Preset['prompt_order']> = [];
  if (Array.isArray(raw)) {
    for (const order of raw) {
      if (!isObject(order) || !Array.isArray(order.order)) continue;
      const entries: PromptOrderEntry[] = order.order
        .filter((e: unknown) => isObject(e) && typeof e.identifier === 'string' && e.identifier)
        .map((e: any) => ({ ...e, identifier: e.identifier as string, enabled: e.enabled !== false }));
      orders.push({ ...order, character_id: Number(order.character_id ?? GLOBAL_ORDER_ID) || GLOBAL_ORDER_ID, order: entries } as PromptOrderRow);
    }
  }
  if (!orders.length) orders.push({ character_id: GLOBAL_ORDER_ID, order: [] });
  return orders;
}

/** ST's `checkForMissingPrompts`: the default prompts a list lacks are appended, in the default order. */
function withMissingPrompts(prompts: PresetPrompt[], defaults: PresetPrompt[]): PresetPrompt[] {
  const missing = defaults.filter(d => !prompts.some(p => p.identifier === d.identifier));
  return missing.length ? [...prompts, ...structuredClone(missing)] : prompts;
}

/** The global order ST reads (`getPromptOrderForCharacter(dummyCharacter)`), completed with the default one. */
function globalOrder(orders: NonNullable<Preset['prompt_order']>): { orders: NonNullable<Preset['prompt_order']>; global: { character_id: number; order: PromptOrderEntry[] } } {
  let global = orders.find(o => Number(o.character_id) === GLOBAL_ORDER_ID) ?? orders.find(o => Number(o.character_id) === 100000);
  if (!global) {
    global = { character_id: GLOBAL_ORDER_ID, order: [] };
    orders.push(global);
  }
  // ST: an empty order is filled with `promptManagerDefaultPromptOrder`, not with the file's own order
  if (!global.order.length) global.order = structuredClone(DEFAULT_PROMPT_ORDER);
  return { orders, global };
}

/**
 * A preset the editors can open and the assembler can read, whatever the file held. `fallback` is ST's own
 * default preset (the server passes the `Default.json` it ships), used the way ST uses
 * `chatCompletionDefaultPrompts`.
 */
export function normalizePreset(raw: unknown, fallback?: Preset | null): Preset {
  const src = isObject(raw) ? raw : {};
  const preset = { ...src } as Preset;
  const defaults = Array.isArray(fallback?.prompts) ? fallback.prompts.filter(isObject) : [];
  const own = normalizePrompts(src.prompts);
  // ST: an empty prompt list is replaced by the default one, a partial one gets the missing default prompts
  const prompts = own.length ? withMissingPrompts(own, defaults) : structuredClone(defaults);
  preset.prompts = prompts;
  const { orders, global } = globalOrder(normalizeOrders(src.prompt_order));
  // ST drops the order rows that point at a prompt the preset no longer has
  global.order = global.order.filter(entry => prompts.some(p => p.identifier === entry.identifier));
  preset.prompt_order = orders;
  if (!isObject(preset.extensions)) preset.extensions = {};
  return preset;
}
