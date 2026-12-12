/**
 * Apps: who is doing something (st/permissions.ts). A tool belongs to the app that registered it, known by
 * where its `action` function was made:
 *
 * - a Tavern Helper script's frame (`TH-script--<name>--<id>`): a character card's script makes the card
 *   the app (`character:<avatar>`), a preset's the preset (`preset:<name>`), a global one the script itself
 *   (`script:<id>`); a message's frame (`TH-message--…`) is the open chat's card;
 * - the page itself: an extension, by the folder its code was loaded from (`extension:<folder>`); STscript's
 *   /tools-register (`stscript`); anything else, such as code typed into the console (`page`).
 */
import { st } from './state';
import { t } from '../i18n';

export interface App {
  id: string;
  /** what the user knows it by */
  name: string;
}

/** The page's own realm, when nothing else is known. */
export const PAGE_APP: App = { id: 'page', name: 'This page' };
export const STSCRIPT_APP: App = { id: 'stscript', name: 'STscript' };

interface ScriptItem { type?: string; id?: string; name?: string; scripts?: ScriptItem[] }

/** The ids of the scripts in Tavern Helper's tree (folders hold scripts). */
function scriptIds(tree: unknown): Set<string> {
  const ids = new Set<string>();
  const walk = (items: unknown) => {
    if (!Array.isArray(items)) return;
    for (const item of items as ScriptItem[]) {
      if (item?.id) ids.add(item.id);
      if (Array.isArray(item?.scripts)) walk(item.scripts);
    }
  };
  walk(tree);
  return ids;
}

const th = (extensions: unknown) => (extensions as { tavern_helper?: { scripts?: unknown } } | undefined)?.tavern_helper?.scripts;

/** The app of a Tavern Helper script, by its id: the card or preset it is kept in, or the script. */
function appOfScript(id: string, name: string): App {
  const open = st.session?.character;
  const cards = [...(open ? [open] : []), ...st.characters.filter(c => c !== open)];
  for (const c of cards) {
    if (scriptIds(th(c.data?.extensions)).has(id)) return { id: `character:${c.avatar}`, name: c.name };
  }
  const preset = st.preset as { extensions?: unknown } | null;
  if (preset && scriptIds(th(preset.extensions)).has(id)) return { id: `preset:${st.presetName}`, name: st.presetName };
  return { id: `script:${id}`, name: name || t('Untitled script') };
}

/** The app a frame of Tavern Helper's runs, by the frame's id; null for another frame. */
export function appOfFrame(frameId: string): App | null {
  if (frameId.startsWith('TH-script--')) {
    const rest = frameId.slice('TH-script--'.length);
    const cut = rest.lastIndexOf('--');
    return cut < 0 ? null : appOfScript(rest.slice(cut + 2), rest.slice(0, cut));
  }
  if (frameId.startsWith('TH-message--')) {
    const c = st.session?.character;
    return c ? { id: `character:${c.avatar}`, name: c.name } : null;
  }
  return null;
}

/** The extension whose code is in `stack` (a stack trace), by its folder. */
function extensionOf(stack: string | undefined): App | null {
  const m = /\/scripts\/extensions\/(?:third-party\/)?([^/?#:]+)\//.exec(stack ?? '');
  return m ? { id: `extension:${decodeURIComponent(m[1])}`, name: decodeURIComponent(m[1]) } : null;
}

/** The frame on the page `fn` was made in, if any. */
export function frameOfFunction(fn: unknown): HTMLIFrameElement | null {
  if (typeof fn !== 'function') return null;
  for (const frame of document.querySelectorAll('iframe')) {
    try {
      const w = frame.contentWindow as (Window & { Function: FunctionConstructor }) | null;
      if (w && fn instanceof w.Function) return frame;
    } catch { /* another origin */ }
  }
  return null;
}

/**
 * The app `fn` belongs to: the frame it was made in, else the extension calling now (registration runs in
 * its code), else the page.
 */
export function appOfFunction(fn: unknown): App {
  const frame = frameOfFunction(fn);
  if (frame) return appOfFrame(frame.id || frame.name) ?? { id: `frame:${frame.id || frame.name || '?'}`, name: frame.id || frame.name || t('A frame') };
  return extensionOf(new Error().stack) ?? PAGE_APP;
}

/** What the user knows `app` by. */
export const appName = (app: App): string => (app.id === PAGE_APP.id ? t(PAGE_APP.name) : app.name);
