/**
 * Console output of Tavern Helper iframes (TH store/iframe_logs), for the log viewer. predefine.js
 * wraps each iframe's console and forwards here through `window.__TH_log`.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Log {
  level: LogLevel;
  message: string;
  timestamp: number;
}

const MAX_PER_FRAME = 1000;
const logs = new Map<string, Log[]>();
const listeners = new Set<() => void>();
let version = 0;
let scheduled = false;

function changed(): void {
  version++;
  if (scheduled) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    for (const fn of listeners) fn();
  });
}

function stringify(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
  if (arg && typeof arg === 'object') {
    try {
      return JSON.stringify(arg);
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

export const iframeLogs = {
  log(iframeId: string, level: LogLevel | 'log', args: unknown[]): void {
    let list = logs.get(iframeId);
    if (!list) logs.set(iframeId, (list = []));
    list.push({ level: level === 'log' ? 'info' : level, message: args.map(stringify).join(' '), timestamp: Date.now() });
    if (list.length > MAX_PER_FRAME) list.splice(0, list.length - MAX_PER_FRAME);
    changed();
  },
  clear(iframeId?: string): void {
    if (iframeId) logs.delete(iframeId);
    else logs.clear();
    changed();
  },
  ids(): string[] {
    return [...logs.keys()];
  },
  get(iframeId?: string): Array<Log & { iframe: string }> {
    const out: Array<Log & { iframe: string }> = [];
    for (const [iframe, list] of logs) if (!iframeId || iframe === iframeId) for (const l of list) out.push({ ...l, iframe });
    return iframeId ? out : out.sort((a, b) => a.timestamp - b.timestamp);
  },
  version: () => version,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

(window as any).__TH_log = (iframeId: string, level: LogLevel | 'log', args: unknown[]) => iframeLogs.log(iframeId, level, args);
