/**
 * This page's stream of what the app's other pages change (src/server/live.ts): writes to character
 * cards, world books and presets, settings changes, background tasks and chat replies' jobs. The page's own requests name it (PAGE_ID in
 * `x-mytavern-page`, api.ts), so its own changes do not come back.
 */
import type { ResourceWrite } from '../api';
import { accountsOn, checkSession } from '../account';

export const PAGE_HEADER = 'x-mytavern-page';
export const PAGE_ID = typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

type TaskEnd = { id: string; chat: string; status: string; notice?: string };
/** a chat reply's job (src/server/generations.ts): started, its answer complete, waiting for a page (its page closed), removed */
export type GenerationNews = { id: string; chat: string; state: 'started' | 'ended' | 'waiting' | 'removed' };
type Handlers = { write: Array<(w: ResourceWrite) => void>; settings: Array<(keys: string[]) => void>; task: Array<(task: TaskEnd) => void>; generation: Array<(g: GenerationNews) => void> };
const handlers: Handlers = { write: [], settings: [], task: [], generation: [] };
/** listeners of the other events (onLiveEvent), by event */
const others = new Map<string, Array<(data: any) => void>>();
let source: EventSource | null = null;

export function onLiveWrite(fn: (w: ResourceWrite) => void): void { handlers.write.push(fn); connect(); }
export function onLiveSettings(fn: (keys: string[]) => void): void { handlers.settings.push(fn); connect(); }
/** A background task ended (src/server/shell.ts Tasks). */
export function onLiveTask(fn: (task: TaskEnd) => void): void { handlers.task.push(fn); connect(); }
/** A chat reply's job changed, in any page (st/generations.ts). */
export function onLiveGeneration(fn: (g: GenerationNews) => void): void { handlers.generation.push(fn); connect(); }
/**
 * Any other event the server sends (a sync's `sync` and `reload`: st/sync-live.ts), and `hello`, which the stream
 * sends each time it (re)connects.
 */
export function onLiveEvent(event: string, fn: (data: any) => void): void {
  let list = others.get(event);
  if (!list) {
    others.set(event, (list = []));
    if (source) listen(source, event);
  }
  list.push(fn);
  connect();
}
function listen(s: EventSource, event: string): void {
  s.addEventListener(event, e => {
    let data: unknown = null;
    try { data = JSON.parse((e as MessageEvent).data); } catch { /* no data */ }
    for (const fn of others.get(event) ?? []) fn(data);
  });
}

function connect(): void {
  if (source || typeof EventSource !== 'function') return;
  source = new EventSource(`/api/live?page=${encodeURIComponent(PAGE_ID)}`);
  const data = (e: Event) => { try { return JSON.parse((e as MessageEvent).data); } catch { return null; } };
  source.addEventListener('write', e => { const w = data(e); if (w) for (const fn of handlers.write) fn(w as ResourceWrite); });
  source.addEventListener('task', e => { const task = data(e); if (task?.id) for (const fn of handlers.task) fn(task as TaskEnd); });
  source.addEventListener('generation', e => { const g = data(e); if (g?.id && g.chat) for (const fn of handlers.generation) fn(g as GenerationNews); });
  source.addEventListener('settings', e => { const keys = data(e)?.keys; if (Array.isArray(keys)) for (const fn of handlers.settings) fn(keys); });
  for (const event of others.keys()) listen(source, event);
  // a stream the browser gives up on was refused when it reconnected: with accounts, the session may be over (a
  // new password elsewhere ends the others' streams first), and the page then goes to the login page
  source.addEventListener('error', () => { if (source?.readyState === EventSource.CLOSED && accountsOn()) void checkSession(); });
}
