/**
 * Storage quotas (with user accounts on): a user's usage is the size of its folder `data/<handle>`, everything in
 * it, and a user at or over its quota is refused the requests that add data (413), while reading, deleting,
 * settings, signing out, passwords and the backup download stay open.
 *
 * Usage is measured by walking the folder, which costs time for a big folder, so it is not walked per request.
 * A gauge per user keeps the last measurement and the bytes of the requests let through since (their declared
 * Content-Length, which overstates a chat save that rewrites a whole file, so it errs on the side of measuring):
 *
 * - the first request of a user with a quota measures it;
 * - far from the quota a measurement lasts 5 minutes (then one runs in the background, nobody waits for it);
 * - once the measurement and the bytes since come within 10% of the quota, a request that adds data waits for
 *   a new measurement at most every 15 seconds, and when they reach the quota, every second;
 * - a refusal measures again first when its measurement is older than 3 seconds (the user may have deleted).
 *
 * So the worst case past the quota is what the requests let through in the last moment below it add (each at
 * most the server's body limits; several only when they run at the same time or within a second), and what the
 * server writes for the user without a request body (background replies, an extension's Git checkout) until the
 * next measurement: at most 5 minutes far from the quota, 15 seconds near it. An extension install is measured
 * after the clone and removed when it goes over.
 */
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { MiddlewareHandler } from 'hono';
import type { User, UserStore } from './users';

export const MB = 1024 * 1024;
const FAR_MAX_AGE = 5 * 60_000;
const NEAR_MAX_AGE = 15_000;
const OVER_MAX_AGE = 1_000;
const REFUSAL_MAX_AGE = 3_000;
const NEAR = 0.9;

/** The size of everything in `dir`, its subfolders included (links are not followed): 0 when it is missing. */
export async function folderSize(dir: string): Promise<number> {
  let total = 0;
  const pending = [dir];
  while (pending.length) {
    const folder = pending.pop()!;
    let entries: import('node:fs').Dirent[];
    try {
      entries = await fsp.readdir(folder, { withFileTypes: true });
    } catch {
      continue;
    }
    const sizes = await Promise.all(entries.map(async entry => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) pending.push(full);
      return entry.isFile() ? fsp.lstat(full).then(s => s.size, () => 0) : 0;
    }));
    for (const size of sizes) total += size;
  }
  return total;
}

/**
 * A user's quota in bytes, 0 for none: its own when it has one (0 is none), else the default for users who are
 * not admins. An admin has none unless one is set on it.
 */
export function quotaBytes(user: Pick<User, 'admin' | 'quotaMb'> | undefined, defaultQuotaMb: number): number {
  if (!user) return 0;
  const mb = typeof user.quotaMb === 'number' && Number.isFinite(user.quotaMb) ? user.quotaMb : user.admin ? 0 : defaultQuotaMb;
  return mb > 0 ? Math.round(mb * MB) : 0;
}

const mb = (bytes: number) => Number((bytes / MB).toFixed(1));
/** The refusal's text (the page shows it as is). */
export const quotaMessage = (used: number, quota: number): string => `Storage quota exceeded: ${mb(used)} of ${mb(quota)} MB used`;

interface Gauge {
  bytes: number;
  /** when it was measured; 0 never */
  at: number;
  /** bytes the requests let through since declared */
  pending: number;
  running?: Promise<number>;
}

/** Each user's measured usage (by handle, whether or not its context is open). */
export class StorageMeter {
  private gauges = new Map<string, Gauge>();

  constructor(private dataDir: string) {}

  private gauge(handle: string): Gauge {
    let g = this.gauges.get(handle);
    if (!g) this.gauges.set(handle, (g = { bytes: 0, at: 0, pending: 0 }));
    return g;
  }

  /** Walk the user's folder now (a walk already running is shared). */
  measure(handle: string): Promise<number> {
    const g = this.gauge(handle);
    if (!g.running) {
      const before = g.pending;
      g.running = folderSize(path.join(this.dataDir, handle)).then(bytes => {
        g.bytes = bytes;
        g.at = Date.now();
        g.pending = Math.max(0, g.pending - before);
        return bytes;
      }).finally(() => { g.running = undefined; });
    }
    return g.running;
  }

  /** The usage to show: the last measurement when it is younger than `maxAge`, else a new one. */
  async usage(handle: string, maxAge = FAR_MAX_AGE): Promise<number> {
    const g = this.gauge(handle);
    return g.at && Date.now() - g.at <= maxAge ? g.bytes : this.measure(handle);
  }

  /** The last measurement, without measuring (null: never measured). */
  known(handle: string): number | null {
    const g = this.gauges.get(handle);
    return g?.at ? g.bytes : null;
  }

  /** Forget the user's measurement (its folder was wiped or removed). */
  forget(handle: string): void {
    this.gauges.delete(handle);
  }

  /**
   * Before a request that adds `incoming` bytes, for a user with a quota of `quota` bytes: the usage when the
   * user is at or over it (the request is refused), else null, the bytes counted.
   */
  async check(handle: string, quota: number, incoming: number): Promise<number | null> {
    const g = this.gauge(handle);
    if (!g.at) await this.measure(handle);
    else {
      const age = Date.now() - g.at;
      const estimate = g.bytes + g.pending + incoming;
      if (estimate >= quota && age > OVER_MAX_AGE) await this.measure(handle);
      else if (estimate >= quota * NEAR && age > NEAR_MAX_AGE) await this.measure(handle);
      else if (age > FAR_MAX_AGE) void this.measure(handle).catch(() => {});
    }
    if (g.bytes >= quota && Date.now() - g.at > REFUSAL_MAX_AGE) await this.measure(handle);
    if (g.bytes >= quota) return g.bytes;
    g.pending += incoming;
    return null;
  }
}

/**
 * The requests that add data, by method and path: cards, world books, presets, chats and the rest of the
 * library written or imported, uploads, an extension install, vector inserts, the file tools' writes, and every
 * generation (refused before the model is called: a reply that cannot be saved is not paid for). Renames,
 * deletes, reads, settings and the account routes are not among them.
 */
const ADDING: Array<[string, RegExp]> = [
  // character cards
  ['POST', /^\/api\/characters$/],
  ['POST', /^\/api\/characters\/(create|edit|import|edit-avatar|edit-attribute|merge-attributes|duplicate)$/],
  ['POST', /^\/api\/characters\/[^/]+\/(import|duplicate)$/],
  ['PUT', /^\/api\/characters\/[^/]+(\/image)?$/],
  ['PATCH', /^\/api\/characters\/[^/]+$/],
  // chats and groups
  ['PUT PATCH', /^\/api\/chats\/[^/]+\/[^/]+$/],
  ['POST', /^\/api\/chats\/(save|import|group\/import|group\/save)$/],
  ['POST', /^\/api\/groups(\/(create|edit))?$/],
  ['PUT', /^\/api\/groups\/[^/]+$/],
  ['PUT PATCH', /^\/api\/groups\/[^/]+\/chats\/[^/]+$/],
  // world books, presets, themes, quick replies, ComfyUI workflows
  ['PUT PATCH', /^\/api\/worlds\/[^/]+$/],
  ['POST', /^\/api\/worldinfo\/(edit|import)$/],
  ['PUT PATCH', /^\/api\/presets\/[^/]+$/],
  ['POST', /^\/api\/presets\/save$/],
  ['PUT', /^\/api\/themes\/[^/]+$/],
  ['POST', /^\/api\/quick-replies$/],
  ['PUT', /^\/api\/quick-replies\/[^/]+$/],
  ['POST', /^\/api\/sd\/comfy\/save-workflow$/],
  // SillyTavern's saves of themes, Quick Reply sets and MovingUI presets, its stats and image metadata folders
  ['POST', /^\/api\/(themes|quick-replies|moving-ui)\/save$/],
  ['POST', /^\/api\/stats\/(update|recreate)$/],
  ['POST', /^\/api\/image-metadata\/folders\/(create|set-thumbnails|update|assign)$/],
  // uploads: persona pictures, backgrounds, files and images (the Data Bank's too), sprites
  ['POST', /^\/api\/(avatars\/upload|user-avatars|backgrounds\/upload|files\/upload|images\/upload)$/],
  ['POST', /^\/api\/sprites\/upload(-zip)?$/],
  // SillyTavern's asset downloads
  ['POST', /^\/api\/assets\/download$/],
  // SillyTavern's settings and persona pictures read in again (admins)
  ['POST', /^\/api\/st-import$/],
  // vector inserts, the file tools' writes
  ['POST', /^\/api\/vector\/insert$/],
  ['PUT', /^\/api\/files\/write$/],
  ['POST', /^\/api\/files\/(copy|mkdir)$/],
  // generations
  ['POST', /^\/api\/llm\/stream$/],
  ['POST', /^\/api\/backends\/chat-completions\/generate$/],
  ['POST', /^\/api\/(sd\/([\w-]+\/)?generate(-image|-video)?|openai\/generate-(image|video)|google\/generate-(image|video)|openrouter\/image\/generate)$/],
];

/**
 * Whether a request adds data (ADDING); an extension install, and ST's branch list, switch and move, are checked by
 * their routes, which know whether the extension is a user's.
 */
export const addsData = (method: string, urlPath: string): boolean => ADDING.some(([methods, pattern]) => methods.split(' ').includes(method) && pattern.test(urlPath));

export interface QuotaDeps {
  /** accounts are on: without them there are no quotas, and this asks nothing */
  accounts: boolean;
  store: UserStore;
  meter: StorageMeter;
}

/** The refusal for the request's user when it is at or over its quota, or null (also for no quota). */
export async function quotaRefusal(deps: QuotaDeps, handle: string, incoming: number): Promise<string | null> {
  if (!deps.accounts) return null;
  const record = await deps.store.get(handle);
  const quota = quotaBytes(record, (await deps.store.signInSettings()).defaultQuotaMb);
  if (!quota) return null;
  const used = await deps.meter.check(handle, quota, incoming);
  return used === null ? null : quotaMessage(used, quota);
}

/** After the login wall: a request that adds data from a user at or over its quota is answered 413. */
export function quotaMiddleware(deps: QuotaDeps): MiddlewareHandler {
  return async (c, next) => {
    if (!deps.accounts) return next();
    const user = c.get('user');
    if (!user || !addsData(c.req.method, c.req.path)) return next();
    const refusal = await quotaRefusal(deps, user.handle, Number(c.req.header('content-length')) || 0);
    if (refusal) return c.json({ error: refusal }, 413);
    return next();
  };
}
