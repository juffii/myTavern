/**
 * The background gallery's list, and what ST's scripts/backgrounds.js gives extensions: they refresh
 * the gallery after uploading a background (getBackgrounds) and set the global background through
 * loadBackgroundSettings. The gallery (ui/backgrounds.tsx) renders from this list.
 */
import { flushSync } from 'react-dom';
import { api } from '../api';
import { saveSettings } from '../store';
import { st, chatMetadata } from './state';
import { applyBackground, bgUrl } from './theme';

let list: string[] = [];
const listeners = new Set<() => void>();

export const backgroundList = (): string[] => list;

export function subscribeBackgrounds(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Reloads the list from the server; the gallery shows it before this returns, as ST's does. */
export async function refreshBackgrounds(): Promise<string[]> {
  list = await api.backgrounds().catch(() => list);
  // callers look for the new thumbnails (.bg_example[bgfile]) right after
  flushSync(() => listeners.forEach(fn => fn()));
  return list;
}

const FITTINGS = ['classic', 'cover', 'contain', 'stretch', 'center'];

/**
 * ST's `background_settings`, the global background whatever the chat has locked: one object, as in
 * ST, whose fields read the current settings (extensions copy it with `{ ...background_settings }`).
 */
export const backgroundSettings = {
  get name(): string { return st.settings?.background?.name ?? ''; },
  get url(): string { return this.name ? bgUrl(this.name) : ''; },
  get fitting(): string { return st.settings?.background?.fitting ?? 'classic'; },
  animation: false,
  sortOrder: 'az',
};

/**
 * ST's loadBackgroundSettings: `settings.background` (with a name and url) becomes the global
 * background, otherwise the current one is applied again. Applied before returning; saved after.
 */
export function loadBackgroundSettings(settings: { background?: { name?: unknown; url?: unknown; fitting?: unknown } } | undefined): void {
  const current = st.settings?.background;
  if (!current) return;
  const wanted = settings?.background;
  if (wanted?.name && wanted.url) {
    const fitting = FITTINGS.includes(String(wanted.fitting)) ? String(wanted.fitting) : current.fitting;
    if (wanted.name !== current.name || fitting !== current.fitting) void saveSettings({ background: { ...current, name: String(wanted.name), fitting } });
  }
  applyBackground();
}

/** ST's isCustomBackgroundUrl: one of the chat's own backgrounds (`chat_backgrounds`). */
export function isCustomBackgroundUrl(url: string): boolean {
  const own = chatMetadata().chat_backgrounds;
  return Array.isArray(own) && own.some(bg => bg === url || `url("${encodeURI(String(bg))}")` === url);
}
