/**
 * The tab a tool (Lyra's Eval) works in: a myTavern page in a browser tab of its own (st/tab-page.ts sets
 * it up, st/tab-api.ts serves it), opened to play a character card with a chosen preset, connection and
 * global world books. The user can switch to it, watch and use it. The app's own preset, connection and
 * world books stay as they are. One tab, opened by name: asking for another card, preset, connection or
 * world books loads it anew in the same tab, and after this page reloads the name finds it again.
 * Opening it asks the user first (permission `run` for the card: its scripts run and its prompts go to the
 * AI). A browser lets a page open a tab only on a click: when it refuses, a notice asks the user to click.
 */
import { checkAccess } from '../api';
import { t } from '../i18n';
import { worldNames } from './data';
import { st } from './state';
import type { TabApi } from './tab-api';

export interface TabOptions {
  /** the card's avatar file name */
  avatar: string;
  preset: string;
  /** the connection profile's id; default the one in use */
  connection?: string;
  /** global world books to play with, besides the card's own; default none */
  worldbooks?: string[];
}

/** The browser tab's name: window.open with it reaches the same tab. */
const TAB_NAME = 'mytavern-tab';
const BOOT_TIMEOUT = 90_000;
/** how long the notice waits for the user to click when the browser refused to open the tab */
const ASK_TIMEOUT = 120_000;

interface Open { key: string; options: Required<TabOptions>; win: Window }
let current: Open | null = null;
let last: Required<TabOptions> | null = null;
let opening: Promise<Open> | null = null;
let seq = 0;

const alive = (win: Window | null | undefined): win is Window => !!win && !win.closed;

/** The connection profile `o` plays with: the one asked for, else the one in use. */
function connectionOf(o: TabOptions): string {
  const s = st.settings!;
  if (!o.connection) return s.activeProfile;
  const profile = s.profiles.find(p => !p.draft && p.id === o.connection);
  if (!profile) throw new Error(`no connection profile ${o.connection}`);
  return profile.id;
}

function optionsOf(o: TabOptions): Required<TabOptions> {
  return { avatar: o.avatar, preset: o.preset, connection: connectionOf(o), worldbooks: [...new Set(o.worldbooks ?? [])].sort() };
}

type Toastr = Record<'info', (text: string, title?: string, opts?: Record<string, unknown>) => unknown> & { clear(toast?: unknown): void };
const toastr = () => (window as any).toastr as Toastr | undefined;

/** The browser refused to open the tab: a notice the user clicks opens it (a click may open tabs). */
function askToOpen(url: string): Promise<Window | null> {
  const notice = toastr();
  if (!notice) return Promise.resolve(null);
  return new Promise(resolve => {
    let done = false;
    const finish = (win: Window | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      notice.clear(toast);
      resolve(win);
    };
    const toast = notice.info(t('Click here to open it.'), t('A tool wants to open a myTavern tab'), {
      timeOut: 0, extendedTimeOut: 0, tapToDismiss: false, closeButton: true,
      onclick: () => finish(window.open(url, TAB_NAME)),
      onCloseClick: () => finish(null),
    });
    const timer = setTimeout(() => finish(null), ASK_TIMEOUT);
  });
}

async function load(options: Required<TabOptions>): Promise<Open> {
  await checkAccess({ kind: 'character', name: options.avatar }, 'run');
  await checkAccess({ kind: 'preset', name: options.preset }, 'read');
  for (const name of options.worldbooks) {
    if (!worldNames.includes(name)) throw new Error(`no worldbook ${name}`);
    await checkAccess({ kind: 'world', name }, 'read');
  }
  // the id tells the new page from the one the tab showed before
  const id = `${Date.now().toString(36)}-${++seq}`;
  const params = new URLSearchParams({ 'mytavern-tab': id, avatar: options.avatar, preset: options.preset, connection: options.connection, safemode: '1' });
  for (const name of options.worldbooks) params.append('worldbook', name);
  const url = `${location.origin}/?${params}`;
  const win = window.open(url, TAB_NAME) ?? await askToOpen(url);
  if (!win) throw new Error('the browser did not open the tab: the user can allow pop-ups for this site, or click the notice that asks for it');
  current = null;
  last = options;
  // waited for with this page's timers: a tab in the background has its own slowed down
  await new Promise<void>((resolve, reject) => {
    const started = Date.now();
    const poll = setInterval(() => {
      let ready = false, failed: string | null | undefined;
      try {
        ready = ((win as any).__mytavernTab as TabApi | undefined)?.id === id;
        failed = win.document?.querySelector('.mt-fatal pre')?.textContent;
      } catch { /* between documents */ }
      if (ready) { clearInterval(poll); resolve(); }
      else if (win.closed) { clearInterval(poll); reject(new Error('the tab was closed before it started')); }
      else if (failed) { clearInterval(poll); reject(new Error(failed)); }
      else if (Date.now() - started > BOOT_TIMEOUT) { clearInterval(poll); reject(new Error('the tab did not start in time')); }
    }, 200);
  });
  return { key: JSON.stringify(options), options, win };
}

export const tab = {
  /**
   * The tab for `o`: the open one when it plays the same card, preset, connection and world books (and
   * `restart` is not set), else the tab loaded anew. `fresh` tells which.
   */
  async open(o: TabOptions & { restart?: boolean }): Promise<{ window: Window; fresh: boolean }> {
    if (opening) await opening.catch(() => {});
    const options = optionsOf(o);
    if (current && alive(current.win) && !o.restart && current.key === JSON.stringify(options)) return { window: current.win, fresh: false };
    opening = load(options);
    try {
      current = await opening;
      return { window: current.win, fresh: true };
    } finally {
      opening = null;
    }
  },
  /** The open tab's window, or null (never opened, or closed). */
  window: (): Window | null => (current && alive(current.win) ? current.win : null),
  /** What the tab plays, or played before it was closed; null before it was opened. */
  options: (): Required<TabOptions> | null => (last ? structuredClone(last) : null),
  close(): void {
    if (current && alive(current.win)) current.win.close();
    current = null;
  },
};
