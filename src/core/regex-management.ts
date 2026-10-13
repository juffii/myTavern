import type { RegexScript } from './st/types';
import { normalizeRegexScript } from './regex';

export type RegexScope = 'global' | 'preset' | 'character';
export const REGEX_SCOPES: RegexScope[] = ['global', 'preset', 'character'];
export type RegexLists = Record<RegexScope, RegexScript[]>;

/** SillyTavern extension_settings.regex_presets format (scoped = character). */
export interface RegexStatePreset {
  id: string;
  name: string;
  isSelected: boolean;
  global: Array<{ id: string }>;
  preset: Array<{ id: string }>;
  scoped: Array<{ id: string }>;
}

export function captureRegexPreset(lists: RegexLists, id: string, name: string): RegexStatePreset {
  const enabled = (list: RegexScript[]) => list.filter(s => !s.disabled).map(s => ({ id: s.id }));
  return { id, name, isSelected: true, global: enabled(lists.global), preset: enabled(lists.preset), scoped: enabled(lists.character) };
}

/** Presets only change switches/order; script contents and scope permissions are preserved. */
export function applyRegexPreset(lists: RegexLists, preset: RegexStatePreset): RegexLists {
  const apply = (list: RegexScript[], items: Array<{ id: string }>) => {
    const order = new Map((items ?? []).map((item, i) => [item.id, i]));
    return list.map(s => ({ ...s, disabled: !order.has(s.id) }))
      .sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  };
  return { global: apply(lists.global, preset.global), preset: apply(lists.preset, preset.preset), character: apply(lists.character, preset.scoped) };
}

export function regexPresetChanged(lists: RegexLists, preset: RegexStatePreset): boolean {
  const current = captureRegexPreset(lists, preset.id, preset.name);
  return (['global', 'preset', 'scoped'] as const).some(scope =>
    JSON.stringify(current[scope]) !== JSON.stringify(preset[scope] ?? []));
}

/** Validate the whole file before importing anything. Preserve unknown ST fields. */
export function importRegexScripts(data: unknown, existingIds: Iterable<string> = []): RegexScript[] {
  const rows = Array.isArray(data) ? data : [data];
  const used = new Set(existingIds);
  return rows.map((raw, i) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)
      || typeof raw.scriptName !== 'string' || typeof raw.findRegex !== 'string'
      || (raw.replaceString !== undefined && typeof raw.replaceString !== 'string')
      || (raw.placement !== undefined && !Array.isArray(raw.placement))) {
      throw new Error(`Item ${i + 1} is not a valid SillyTavern regex script`);
    }
    const id = typeof raw.id === 'string' && raw.id && !used.has(raw.id) ? raw.id : crypto.randomUUID();
    used.add(id);
    return normalizeRegexScript({ ...raw, id });
  });
}

export function moveRegexScripts(lists: RegexLists, selected: Record<RegexScope, string[]>, target: RegexScope): RegexLists {
  const next: RegexLists = { global: [...lists.global], preset: [...lists.preset], character: [...lists.character] };
  const moved: RegexScript[] = [];
  for (const scope of REGEX_SCOPES) {
    if (scope === target) continue;
    moved.push(...next[scope].filter(s => selected[scope].includes(s.id)));
    next[scope] = next[scope].filter(s => !selected[scope].includes(s.id));
  }
  const used = new Set(next[target].map(s => s.id));
  next[target].push(...moved.map(s => {
    const id = used.has(s.id) ? crypto.randomUUID() : s.id;
    used.add(id);
    return { ...s, id };
  }));
  return next;
}
