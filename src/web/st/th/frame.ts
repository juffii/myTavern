/**
 * Tavern Helper `_bind` functions: they run with `this` = the calling iframe's window and
 * derive the caller (script id / message id) from the iframe name, exactly like
 * JS-Slash-Runner (function/util.ts, event.ts, global.ts).
 */
import { has, get as lodashGet, set as lodashSet } from 'lodash-es';
import { eventSource } from '../bus';
import { chat } from '../state';
import { getStringHash } from '../util';
import { t } from '../../i18n';

type Win = Window & { __TH_IFRAME_ID?: string; [k: string]: any };
type Fn = (...args: any[]) => any;

export function _getIframeName(this: Win): string {
  const frame = this.frameElement as Element | null;
  if (frame?.id) {
    this.__TH_IFRAME_ID = frame.id;
    if (!this.name) this.name = frame.id;
    return frame.id;
  }
  const cached = this.__TH_IFRAME_ID || this.name;
  if (cached) return cached;
  throw new TypeError('frameElement is null while resolving iframe id');
}

export function _getScriptId(this: Win): string {
  const name = _getIframeName.call(this);
  if (!name.startsWith('TH-script--')) throw new Error(t('getScriptId only works inside a script iframe!'));
  return name.replace(/TH-script--.+--/, '');
}

export function getMessageId(iframeName: string): number {
  const m = iframeName.match(/^TH-message--(\d+)--\d+(_\d+)?$/);
  if (!m) throw Error(t`Error getting the message id of ${iframeName}: don't call getMessageId in a global script iframe!`);
  return parseInt(m[1], 10);
}

export function _getCurrentMessageId(this: Win): number {
  return getMessageId(_getIframeName.call(this));
}

export function _reloadIframe(this: Win): void {
  this.location.reload();
}

function toastError(error: Error, title: string) {
  const message = error?.stack ? (error.name === 'ZodError' ? [error.message, error.stack].join('\n') : error.stack) : String(error?.message ?? error);
  (window as any).toastr?.error(`<pre style="white-space: pre-wrap">${String(message).replace(/</g, '&lt;')}</pre>`, title, { escapeHtml: false, toastClass: 'toastr w-fit min-w-[300px]' });
}

export function errorCatched<T extends any[], U>(fn: (...args: T) => U): (...args: T) => U {
  const onError = (error: Error): never => {
    toastError(error, error?.name ?? 'Error');
    throw error;
  };
  return (...args: T): U => {
    try {
      const r: any = fn(...args);
      if (r && typeof r.then === 'function') return r.then(undefined, onError) as U;
      return r;
    } catch (e) {
      return onError(e as Error);
    }
  };
}

export function _errorCatched<T extends any[], U>(this: Win, fn: (...args: T) => U): (...args: T) => U {
  const self = this;
  const onError = (error: Error): never => {
    let name = '';
    try {
      name = _getIframeName.call(self);
    } catch { /* detached */ }
    toastError(error, `[${name}] ${error?.name ?? 'Error'}`);
    throw error;
  };
  return (...args: T): U => {
    try {
      const r: any = fn(...args);
      if (r && typeof r.then === 'function') return r.then(undefined, onError) as U;
      return r;
    } catch (e) {
      return onError(e as Error);
    }
  };
}

// ---- events -------------------------------------------------------------------------

export const tavern_events_numeric_first = new Set([
  'message_swiped',
  'message_sent',
  'message_received',
  'message_edited',
  'message_updated',
  'user_message_rendered',
  'character_message_rendered',
]);

/** iframe name → event → listener → wrapper */
const wrappers = new Map<string, Map<string, Map<Fn, Fn>>>();

function frameMap(win: Win): Map<string, Map<Fn, Fn>> {
  const name = _getIframeName.call(win);
  let m = wrappers.get(name);
  if (!m) wrappers.set(name, (m = new Map()));
  return m;
}

function eventMap(win: Win, event: string): Map<Fn, Fn> {
  const fm = frameMap(win);
  let m = fm.get(event);
  if (!m) fm.set(event, (m = new Map()));
  return m;
}

function register(win: Win, event: string, listener: Fn, opts: { once?: boolean } = {}): Fn {
  const map = eventMap(win, event);
  const existing = map.get(listener);
  if (existing) return existing;
  const wrapper: Fn = (...args: any[]) => {
    if (!eventMap(win, event).has(listener)) {
      eventSource.off(event, wrapper);
      return;
    }
    if (tavern_events_numeric_first.has(event)) {
      args[0] = parseInt(args[0], 10);
      if (Number.isNaN(args[0])) return;
    }
    const result = listener(...args);
    if (opts.once) _eventRemoveListener.call(win, event, listener);
    return result;
  };
  map.set(listener, wrapper);
  return wrapper;
}

const stopper = (win: Win, event: string, listener: Fn) => ({ stop: () => _eventRemoveListener.call(win, event, listener) });

export function _eventOn(this: Win, event: string, listener: Fn) {
  eventSource.on(event, register(this, event, listener));
  return stopper(this, event, listener);
}

export function _eventMakeLast(this: Win, event: string, listener: Fn) {
  eventSource.makeLast(event, register(this, event, listener));
  return stopper(this, event, listener);
}

export function _eventMakeFirst(this: Win, event: string, listener: Fn) {
  eventSource.makeFirst(event, register(this, event, listener));
  return stopper(this, event, listener);
}

export function _eventOnce(this: Win, event: string, listener: Fn) {
  eventSource.on(event, register(this, event, listener, { once: true }));
  return stopper(this, event, listener);
}

export async function _eventEmit(this: Win, event: string, ...data: any[]): Promise<void> {
  await eventSource.emit(event, ...data);
}

export function _eventEmitAndWait(this: Win, event: string, ...data: any[]): void {
  eventSource.emitSync(event, ...data);
}

export function _eventRemoveListener(this: Win, event: string, listener: Fn): void {
  let map: Map<Fn, Fn>;
  try {
    map = eventMap(this, event);
  } catch {
    return;
  }
  const wrapper = map.get(listener);
  if (wrapper) {
    map.delete(listener);
    eventSource.off(event, wrapper);
  }
}

export function _eventClearEvent(this: Win, event: string): void {
  for (const listener of [...eventMap(this, event).keys()]) _eventRemoveListener.call(this, event, listener);
}

export function _eventClearListener(this: Win, listener: Fn): void {
  for (const event of [...frameMap(this).keys()]) _eventRemoveListener.call(this, event, listener);
}

export function _eventClearAll(this: Win): void {
  let name: string;
  try {
    name = _getIframeName.call(this);
  } catch {
    return;
  }
  const fm = wrappers.get(name);
  if (!fm) return;
  for (const [event, listeners] of fm) for (const wrapper of listeners.values()) eventSource.off(event, wrapper);
  wrappers.delete(name);
}

/** Remove every listener registered by a (now gone) iframe. */
const frameCleanups = new Map<string, Set<() => void>>();

export function registerFrameCleanup(iframeName: string, cleanup: () => void): () => void {
  const cleanups = frameCleanups.get(iframeName) ?? new Set();
  cleanups.add(cleanup);
  frameCleanups.set(iframeName, cleanups);
  return () => { cleanups.delete(cleanup); if (!cleanups.size) frameCleanups.delete(iframeName); };
}

export function clearFrameListeners(iframeName: string): void {
  const fm = wrappers.get(iframeName);
  if (fm) for (const [event, listeners] of fm) for (const wrapper of listeners.values()) eventSource.off(event, wrapper);
  wrappers.delete(iframeName);
  const cleanups = frameCleanups.get(iframeName);
  frameCleanups.delete(iframeName);
  for (const cleanup of cleanups ?? []) {
    try { cleanup(); } catch (err) { console.error('[Tavern Helper] iframe cleanup failed', err); }
  }
}

// ---- buttons ------------------------------------------------------------------------

export function getButtonId(scriptId: string, buttonName: string): string {
  return `${scriptId}_${getStringHash(buttonName)}`;
}

// ---- globals (initializeGlobal / waitGlobalInitialized) -------------------------------

export function initializeGlobal(global: string, value: unknown): void {
  lodashSet(window, global, value);
  void eventSource.emit(`global_${global}_initialized`);
}

export function _initializeGlobal(this: Win, global: string, value: unknown): void {
  lodashSet(window, global, value);
  void _eventEmit.call(this, `global_${global}_initialized`);
}

export async function waitGlobalInitialized(global: string): Promise<void> {
  if (has(window, global)) return;
  return new Promise(resolve => {
    eventSource.once(`global_${global}_initialized`, () => resolve());
  });
}

function hasMvuData(m: any): boolean {
  const v = Array.isArray(m?.variables) ? m.variables[m.swipe_id ?? 0] : m?.variables?.[m?.swipe_id ?? 0];
  return !!v && has(v, 'stat_data');
}

async function waitMvuInitialized(): Promise<void> {
  // TH waitMvu: until message 0 or one of the last 10 messages carries stat_data (5 s timeout), as a safety net
  const start = Date.now();
  while (Date.now() - start < 5000) {
    const msgs = chat();
    if (hasMvuData(msgs[0]) || msgs.slice(-10).some(hasMvuData)) return;
    await new Promise(r => setTimeout(r, 50));
  }
}

export async function _waitGlobalInitialized(this: Win, global: string): Promise<void> {
  const define = () =>
    Object.defineProperty(this, global, {
      get: () => lodashGet(window, global),
      configurable: true,
    });
  if (has(window, global)) {
    define();
    if (global === 'Mvu') await waitMvuInitialized();
    return;
  }
  return new Promise(resolve => {
    _eventOnce.call(this, `global_${global}_initialized`, async () => {
      define();
      if (global === 'Mvu') await waitMvuInitialized();
      resolve();
    });
  });
}
