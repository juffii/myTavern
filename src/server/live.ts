/**
 * What one page of the app changed, for its other pages (other tabs, other devices, a tool's tab): each
 * page keeps an SSE stream open here (src/web/st/live.ts) and hears of every write to a character card,
 * world book or preset (the writing page reports it, api.ts) and of every settings change, so it reads
 * them again rather than keeping, and later saving back, the old version. A page's own changes are not
 * sent back to it: its requests name it (`x-mytavern-page`). A page with its stream open is open (`has`).
 */
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';

export const PAGE_HEADER = 'x-mytavern-page';
const KEEPALIVE_MS = 20_000;

type Send = (event: string, data: unknown) => void;

export class Live {
  private pages = new Map<Send, string>();
  /** what ends each open stream, with the tag it was opened with (the session's id) */
  private enders = new Map<() => void, string | undefined>();
  /** called when a page's last stream closes (the page closed, or lost its connection) */
  onLeave: ((page: string) => void) | null = null;

  /**
   * End the open streams: all of them (the user is closed: deleted, reset or disabled), or those opened with a
   * tag other than `keep` (a new password ended the other sessions). Streams opened without a tag (the server's
   * own pages, by their token) stay unless all go.
   */
  end(keep?: string): void {
    for (const [end, tag] of this.enders) if (keep === undefined || (tag !== undefined && tag !== keep)) end();
  }

  /** Whether the page is open: it has its stream. */
  has(page: string): boolean {
    for (const p of this.pages.values()) if (p === page) return true;
    return false;
  }

  /** Tell every page but `origin`. */
  publish(event: string, data: unknown, origin?: string): void {
    for (const [send, page] of this.pages) if (!origin || page !== origin) send(event, data);
  }

  /** `tag`: what `end` tells this stream by (the requesting session's id) */
  stream(c: Context, tag?: string): Response {
    const page = c.req.query('page') ?? '';
    return streamSSE(c, async stream => {
      let done!: () => void;
      const closed = new Promise<void>(resolve => { done = resolve; });
      const send: Send = (event, data) => void stream.writeSSE({ event, data: JSON.stringify(data) }).catch(() => {});
      stream.onAbort(() => done());
      this.pages.set(send, page);
      this.enders.set(done, tag);
      const keepalive = setInterval(() => void stream.writeSSE({ event: 'ping', data: '' }).catch(() => {}), KEEPALIVE_MS);
      try {
        await stream.writeSSE({ event: 'hello', data: '{}' });
        await closed;
      } finally {
        clearInterval(keepalive);
        this.pages.delete(send);
        this.enders.delete(done);
        if (page && !this.has(page)) this.onLeave?.(page);
      }
    });
  }
}

/**
 * The routes, and the settings changes seen on their way out (before the routes, to wrap them). `tagOf`: the tag
 * a request's stream is opened with (Live.stream).
 */
export function registerLiveRoutes(app: Hono, live: Live, tagOf?: (c: Context) => string | undefined): void {
  app.use('/api/settings', async (c, next) => {
    await next();
    if (c.req.method !== 'PATCH' || c.res.status >= 400) return;
    const patch = await c.req.json().catch(() => null);
    if (patch && typeof patch === 'object') live.publish('settings', { keys: Object.keys(patch) }, c.req.header(PAGE_HEADER));
  });
  // settings saved partly as changes (index.ts): `{ set, changes }`, both by key
  app.use('/api/settings/changes', async (c, next) => {
    await next();
    if (c.req.method !== 'PATCH' || c.res.status >= 400) return;
    const body = await c.req.json().catch(() => null);
    const keys = [body?.set, body?.changes].flatMap(part => (part && typeof part === 'object' ? Object.keys(part) : []));
    if (keys.length) live.publish('settings', { keys }, c.req.header(PAGE_HEADER));
  });
  app.get('/api/live', c => live.stream(c, tagOf?.(c)));
  app.post('/api/live/write', async c => {
    const body = await c.req.json<{ write?: unknown }>().catch(() => null);
    const w = body?.write as { type?: unknown; kind?: unknown; name?: unknown } | undefined;
    if (!w || typeof w.type !== 'string' || typeof w.kind !== 'string') return c.json({ error: 'write required' }, 400);
    live.publish('write', { type: w.type, kind: w.kind, ...(typeof w.name === 'string' ? { name: w.name } : {}) }, c.req.header(PAGE_HEADER));
    return c.json({ ok: true });
  });
}
