import type { Character, CharacterSummary, ChatFile, ChatHeader, ChatMessage, ChatSummary, Persona, Preset, RegexScript, UsageStats, WorldBook } from '@core/st/types';
import { PAGE_HEADER, PAGE_ID, onLiveWrite } from './st/live';
import { gatewayDown } from './startup-screen';
import { compressRequest } from './st/request-compression';
import type { RequestCompression } from '@core/st/settings-wire';
// before the first request: a session ended on the server sends the page to the login page (account.ts)
import type { Account } from './account';
import { userKey } from './account';
import type { LLMRequest, LLMStreamEvent, ConnectionProfile } from '@core/llm/types';
import type { QuickReplySet } from '@core/quick-reply';
import type { ChatGroup } from '@core/st/types';
import type { ExtensionEntry, ExtensionVersion } from '@core/st/extensions';
import type { UsageRecord } from '@core/context/usage';
import type { CatalogModel, CatalogPage, PricingFile } from '@core/context/pricing';
import { INLINE_PROFILE, type InlineConnection } from '@core/llm/connections';
import { toSTWire, fromSTWire, slimRequest, wireFingerprint } from '@core/llm/st-wire';
import { applyPatch, diff, diffList, type PatchOp } from '@core/json-patch';
import type { CacheSourceStatus } from '@core/context/cache-rule-sources';
import type { UserCacheRule } from '@core/context/cache-user-rules';
import type { AppPermissions } from '@core/agent/permissions';
import type { PermissionAccess, PermissionTarget } from '@core/st/types';
import { changeItems, mergeApproved, type ChangeItem, type ReviewKind } from '@core/agent/review';
import { t } from './i18n';
import { CHAT_BUSY, type JobInfo, type JobSpec } from '@core/generation-job';
import { dropCard, storeCard, trimCards, type KeptCard } from './card-cache';

/** Who made a request, recorded in the usage ledger (chat, quiet, script, compress …). */
export interface StreamMeta {
  source?: string;
  chat?: string;
  character?: string;
  /** ST chat_completion_source of the connection, sent on the wire for extensions that branch on it */
  stSource?: string;
  /** a chat reply's step: the server receives its answer to the end (core/generation-job.ts) */
  job?: JobSpec;
}

export interface StreamStart {
  profileId: string;
  request: LLMRequest;
  meta: StreamMeta;
  startedAt: number;
}

/** Sees every request through the proxy: called at the start, its handlers for each event and the end. */
export type StreamObserver = (start: StreamStart) => { event?: (ev: LLMStreamEvent) => void; end?: (outcome: 'done' | 'error' | 'aborted') => void } | void;
const streamObservers = new Set<StreamObserver>();
export function observeStreams(fn: StreamObserver): () => void {
  streamObservers.add(fn);
  return () => void streamObservers.delete(fn);
}

export type Profile = ConnectionProfile & { keyRef?: string; postProcessing?: string };

/** An entry of OpenRouter's public model list; prices are USD per token, as strings. */
export interface OpenRouterModel {
  id: string;
  name: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
}

export interface WorldInfoSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  recursive: boolean;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  maxRecursionSteps: number;
  minActivations: number;
  minActivationsDepthMax: number;
  includeNames: boolean;
  characterStrategy: number;
  overflowAlert?: boolean;
}

export interface AppSettings {
  /** prompt-cache rules the user added or overrode (core/context/cache-user-rules.ts) */
  cacheRules?: UserCacheRule[];
  tags?: Array<{ id: string; name: string; [key: string]: unknown }>;
  tagMap?: Record<string, string[]>;
  version: 2;
  /** ST's `currentVersion`: the SillyTavern version the page last started with (extensions auto-update when it changes) */
  currentVersion?: string;
  profiles: Profile[];
  activeProfile: string;
  autoConnect?: boolean;
  /** ST cc_sort_models / cc_group_models: order of the model lists that have prices and context sizes */
  sortModels?: string;
  groupModels?: boolean;
  /** ST bias_presets: logit bias presets by name (the preset picks one with bias_preset_selected) */
  biasPresets?: Record<string, Array<{ id?: string; text: string; value: number }>>;
  proxyPresets?: Array<{ id: string; name: string; url: string; hasPassword?: boolean }>;
  presetName: string;
  personaAvatar: string;
  maxSteps: number;
  toolMode: 'native' | 'text' | 'off';
  /** undo what tool calls changed when their messages are regenerated, swiped away, deleted or left out of a branch */
  rollback?: 'ask' | 'always' | 'never';
  /** what each app (a card's scripts, an extension) is always allowed, by app id (st/permissions.ts) */
  appPermissions?: Record<string, AppPermissions>;
  /** folders opened for chats, the latest first (ui/folders.tsx) */
  recentFolders?: string[];
  /** where AI tools search the web (server/search.ts); keys are secrets under ST's names, such as api_key_tavily */
  webSearch?: { provider?: 'duckduckgo' | 'searxng' | 'tavily' | 'serper' | 'serpapi' | 'zai'; searxngUrl?: string };
  trustedScripts: string[];
  trustedPresetScripts: string[];
  allowedRegex: string[];
  allowedPresetRegex: string[];
  characterVars: Record<string, Record<string, any>>;
  presetVars: Record<string, Record<string, any>>;
  scriptVars: Record<string, Record<string, any>>;
  extensionSettings: Record<string, any>;
  powerUser: Record<string, any>;
  personas: Persona[];
  worldInfo: WorldInfoSettings;
  globalLorebooks: string[];
  charLore: Array<{ name: string; extraBooks: string[] }>;
  regex: RegexScript[];
  background: { name: string; fitting: string };
  authorNote: { prompt: string; interval: number; position: number; depth: number; role: number };
  ui: { theme: 'st' | 'system' | 'light' | 'dark'; showReasoning: boolean; toolCallRender: 'lines' | 'block' | 'sillytavern' | 'hidden'; fontSize: number; inspector: boolean; sendOnEnter: boolean };
}

export interface ShellResult {
  shell: string; code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; ms: number;
  /** the folder the command ended in (server/shell.ts) */
  cwd?: string;
}
export interface FileStat { path: string; type: 'file' | 'dir'; size: number; mtime: number }
export interface FileEntry { name: string; type: 'file' | 'dir'; size: number; mtime: number }
export interface GlobResult { files: string[]; truncated: boolean; details?: Array<{ path: string; size: number; mtime: number }> }
/** the repository a folder is in (server/files.ts gitInfo) */
export interface GitInfo { root: string; branch: string; main?: string; status: string; commits: string }
export interface GrepOptions {
  pattern: string; path: string; glob?: string; type?: string; output?: 'files_with_matches' | 'content' | 'count';
  ignoreCase?: boolean; multiline?: boolean; before?: number; after?: number; limit?: number; offset?: number;
}
export interface GrepResult {
  mode: NonNullable<GrepOptions['output']>;
  files?: string[];
  counts?: Array<{ path: string; count: number }>;
  lines?: Array<{ path: string; line: number; text: string; match: boolean } | { gap: true }>;
  truncated: boolean;
}

export interface Bootstrap {
  st: { available: boolean; dir: string };
  settings: AppSettings;
  characters: CharacterSummary[];
  groups: ChatGroup[];
  presets: string[];
  worlds: string[];
  userAvatars: string[];
  stUserName: string;
  /** config.json performance.lazyLoadCharacters (ST's): the page reads only the cards it opens */
  lazyLoadCharacters?: boolean;
  /** config.json performance.requestCompression (ST's): whether and when the page gzips its settings saves */
  requestCompression?: RequestCompression;
  /** config.json extensions.autoUpdate (ST's enable_extensions_auto_update) */
  enableExtensionsAutoUpdate?: boolean;
  /** user accounts (config.json enableUserAccounts) and the user the page is for (account.ts) */
  account?: Account;
  /** the extensions' files the last startup loaded (first-paint.ts preloadModules) */
  startupModules?: string[];
}

const enc = encodeURIComponent;

/** Marks the app's own requests for fetch-patching extensions to see. It proves nothing: see isAppRequest. */
export const APP_REQUEST_HEADER = 'x-mytavern-app';

/** The RequestInit objects the app itself built: only code holding one can pass it off as the app's. */
const appInits = new WeakSet<object>();

/**
 * Whether a request is the app's own. The header is public, so any script could send it; the init
 * object is not, so this checks that. A fetch hook that passes the init on keeps it the app's; one that
 * rebuilds it makes it an ordinary request, which is then checked like any other.
 */
export const isAppRequest = (init?: RequestInit): boolean => !!init && appInits.has(init);

/**
 * The app's own requests go through the live `window.fetch`, so an extension that patches it (ST's
 * request-level extensions) sees them like ST's own requests. st/permissions.ts does not check them as
 * a tool's request (isAppRequest).
 */
const fetch: typeof globalThis.fetch = (input, init) => {
  const headers = new Headers(init?.headers ?? {});
  headers.set(APP_REQUEST_HEADER, '1');
  // which page asks: what it changes is told to the app's other pages, not back to it (st/live.ts)
  headers.set(PAGE_HEADER, PAGE_ID);
  const own: RequestInit = { ...init, headers };
  appInits.add(own);
  return globalThis.fetch.call(globalThis, input, own);
};

/** `granted`: the user gave it already (the chat's own folders), only the app's policy is asked */
export interface AccessOptions { granted?: boolean }
interface AccessGuard {
  check(target: PermissionTarget, access: PermissionAccess, detail?: string, opts?: AccessOptions): Promise<void>;
  /** whether a write to `target` now is a tool call's that is shown as a change list first */
  reviews?(target: PermissionTarget): boolean;
  /**
   * Shows the change list of a write when it is asked about; resolves with the parts to apply (`whole`:
   * all or none), rejects with a message for the model when it may not be made.
   */
  review?(target: PermissionTarget, items: ChangeItem[], whole: boolean, opts?: AccessOptions): Promise<string[]>;
}
let accessGuard: AccessGuard | null = null;
/** Checks what a tool call asks of the app, asking the user what its app is not allowed yet (st/permissions.ts). */
export function guardAccess(guard: AccessGuard | null): void {
  accessGuard = guard;
}
/** Resolves when allowed (at once outside tool calls); rejects with a message for the model when denied. */
export const checkAccess = (target: PermissionTarget, access: PermissionAccess, detail?: string, opts?: AccessOptions): Promise<void> =>
  accessGuard ? accessGuard.check(target, access, detail, opts) : Promise.resolve();

/**
 * Writes shown to the user as diffs, when a tool call's write to `target` is asked about (st/files.ts:
 * files on disk). `whole`: all or nothing; otherwise the user may keep some. Resolves with the ids
 * allowed, rejects with a message for the model when none are.
 */
export async function reviewChanges(target: PermissionTarget, items: ChangeItem[], whole: boolean, opts?: AccessOptions): Promise<string[]> {
  if (accessGuard?.review) return accessGuard.review(target, items, whole, opts);
  return items.map(i => i.id);
}

/** A server older than this page (started before an update and not restarted) lacks its newer endpoints. */
function staleServer(res: Response): Error {
  const where = (() => { try { return new URL(res.url).pathname; } catch { return 'API'; } })();
  return new Error(t`The server doesn't provide ${where}: the myTavern server may still be running the version from before the update. Restart it (close it and run Start.bat or npm start again), then reload the page`);
}

/** The request never reached the server: the page stays usable after the server was stopped, and its raw
 *  browser error ("Failed to fetch") says nothing. Rejection mapper for calls a user fires deliberately,
 *  such as deleting an extension. */
function unreachable(): Promise<never> {
  return Promise.reject(new Error(t`Could not reach the myTavern server: it may have been stopped. Nothing was changed on disk — start the server again (Start.bat), reload this page and retry`));
}

/** No server answered the request: it is not running, or only the tunnel in front of it is. */
export class ServerUnreachable extends Error {}

async function json<T>(res: Response): Promise<T> {
  // older servers answer unknown paths with the app page
  if (/text\/html/i.test(res.headers.get('content-type') ?? '')) throw staleServer(res);
  if (res.status === 404 && /^unknown API /.test(await res.clone().json().then(j => String(j?.error ?? '')).catch(() => ''))) throw staleServer(res);
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      if (j?.error) msg = typeof j.error === 'string' ? j.error : j.error.message ?? msg;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  return res.json() as Promise<T>;
}

const put = (url: string, body: unknown) => fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
/** a screenshot of a preview (server/preview.ts) */
export interface PreviewShot { path: string; url: string; printed: string[]; value?: string; error?: string; logs: Array<{ kind: string; text: string }> }

// ---- a chat saved as what changed (core/json-patch.ts) -------------------------------------------------

/** A chat file as the server has it, as far as this page knows: its version, and its content as JSON text. */
interface ChatBase { version: string; header: string; messages: string[] }
/** by the chat's URL; the last few chats this page read or saved */
const chatBases = new Map<string, ChatBase>();
function rememberChat(url: string, base: ChatBase | null): void {
  chatBases.delete(url);
  if (!base?.version) return;
  chatBases.set(url, base);
  for (const old of chatBases.keys()) { if (chatBases.size <= 4) break; chatBases.delete(old); }
}

async function readChatFile(url: string): Promise<ChatFile> {
  const res = await fetch(url, { cache: 'no-cache' });
  const chat = await json<ChatFile>(res);
  rememberChat(url, { version: res.headers.get('X-Chat-Version') ?? '', header: JSON.stringify(chat.header), messages: chat.messages.map(m => JSON.stringify(m)) });
  return chat;
}

/** A chat save the server refused: another page's reply is being written into the chat (server/generations.ts). */
export class ChatBusyError extends Error {
  constructor(message: string, readonly job: string) { super(message); }
}

/** Throws ChatBusyError when a refused save says another page's reply is being written into the chat. */
async function refusedForReply(res: Response): Promise<void> {
  if (res.status !== 409) return;
  const body = await res.clone().json().catch(() => null) as { error?: string; reason?: string; job?: string } | null;
  if (body?.reason === CHAT_BUSY) throw new ChatBusyError(body.error ?? 'A reply to this chat is being written in another page', String(body.job ?? ''));
}

/**
 * Saves a chat: as the change since the version the server has, when this page knows that version and the
 * change is the smaller thing to send; as the whole chat otherwise, and whenever the server has another
 * version (another page or a tool wrote it) or cannot apply the change.
 */
async function saveChatFile(url: string, header: ChatHeader, messages: ChatMessage[]): Promise<{ ok: true }> {
  const next: ChatBase = { version: '', header: JSON.stringify(header), messages: messages.map(m => JSON.stringify(m)) };
  const whole = `{"header":${next.header},"messages":[${next.messages.join(',')}]}`;
  const base = chatBases.get(url);
  if (base) {
    const ops: PatchOp[] = [...diff(JSON.parse(base.header), JSON.parse(next.header), '/header'), ...diffList(base.messages, next.messages, '/messages')];
    if (!ops.length) return { ok: true };
    const change = JSON.stringify({ base: base.version, ops });
    if (change.length < whole.length * 0.6) {
      const res = await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: change });
      if (res.ok) {
        rememberChat(url, { ...next, version: (await res.json() as { version?: string }).version ?? '' });
        return { ok: true };
      }
      await refusedForReply(res);
      // 409: the server has another version; anything else is reported by the save of the whole chat below
    }
  }
  rememberChat(url, null);
  const res = await fetch(url, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: whole });
  await refusedForReply(res);
  const saved = await json<{ ok: true; version?: string }>(res);
  rememberChat(url, { ...next, version: saved.version ?? '' });
  return { ok: true };
}

// ---- a card, book or preset saved as what changed (core/json-patch.ts, server/versioned.ts) --------------

type DocKind = 'character' | 'world' | 'preset';
/** A card, book or preset as the server has it, as far as this page knows: its version and its JSON text. */
interface DocBase { version: string; text: string }
/** By URL, the last few of one kind this page read or saved: each is kept as text beside the page's own copy. */
class DocBases {
  private readonly bases = new Map<string, DocBase>();
  constructor(private readonly limit: number) {}
  get(url: string): DocBase | undefined { return this.bases.get(url); }
  set(url: string, version: string | undefined, text: string): void {
    this.bases.delete(url);
    if (!version) return;
    this.bases.set(url, { version, text });
    for (const old of this.bases.keys()) { if (this.bases.size <= this.limit) break; this.bases.delete(old); }
  }
  drop(url: string): void { this.bases.delete(url); }
}
const docBases: Record<DocKind, DocBases> = { character: new DocBases(6), world: new DocBases(6), preset: new DocBases(4) };
const docUrl = (kind: DocKind, name: string) => `/api/${kind === 'character' ? 'characters' : kind === 'world' ? 'worlds' : 'presets'}/${enc(name)}`;
/** What this page knows of a document another page wrote, or that was renamed or deleted, is no longer the server's. */
const forgetDoc = (w: ResourceWrite) => { if (w.type !== 'create') docBases[w.kind].drop(docUrl(w.kind, w.name)); };

/** The version a read's ETag names (server/versioned.ts fileVersion). */
const etagVersion = (res: Response) => /^W\/"(.+)"$/.exec(res.headers.get('etag') ?? '')?.[1] ?? '';

/**
 * A card or book read from the server, remembered as the server has it for the next save to be a change.
 * `bulk`: one of many read together (every card at startup), which takes the place of what is known of it
 * but not of the others: the card being edited stays known.
 */
async function readDoc<T>(kind: DocKind, url: string, res: Response, bulk = false): Promise<T> {
  if (!res.ok || /text\/html/i.test(res.headers.get('content-type') ?? '')) {
    docBases[kind].drop(url);
    return json<T>(res);
  }
  const text = await res.text();
  if (!bulk || docBases[kind].get(url)) docBases[kind].set(url, etagVersion(res), text);
  return JSON.parse(text) as T;
}

/** A card asked for in a batch, with the copy this browser keeps of it (card-cache.ts). */
export interface BatchCard { avatar: string; kept?: KeptCard }
/** A line of POST /api/characters/batch (server/card-batch.ts). */
type BatchLine = { avatar: string; version?: string; unchanged?: true; card?: Character; error?: string };

/** The lines of an NDJSON body as they arrive. */
async function* ndjsonLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      // a card can be MB, arriving in many pieces: only the new text is searched for the end of the line
      let from = buffer.length;
      buffer += decoder.decode(value, { stream: true });
      for (let end = buffer.indexOf('\n', from); end !== -1; end = buffer.indexOf('\n', from)) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        from = 0;
        if (line.trim()) yield line;
      }
    }
    // every line the server writes ends: text left over is a line cut off, which fails to parse
    if (buffer.trim()) yield buffer;
  } finally {
    reader.cancel().catch(() => {});
  }
}

/**
 * Cards many at once (server/card-batch.ts), each handed to `each` as its line arrives: from this browser's
 * copy when the server says it is current, or as sent, which then becomes the copy. Each is remembered for the
 * next save as readDoc remembers one of many read together. Resolves with the avatars that did not come, for
 * the caller to read one by one: all of them when the request failed (an older server, the network), the rest
 * when it broke off, a card whose copy went missing meanwhile. A card the server can't read comes with its error.
 */
async function readCardBatch(cards: BatchCard[], each: (avatar: string, card: Character | null, error?: string) => void, priority?: 'low'): Promise<string[]> {
  const waiting = new Map(cards.map(c => [c.avatar, c.kept]));
  const body = JSON.stringify({ cards: cards.map(({ avatar, kept }) => (kept ? { avatar, version: kept.version } : { avatar })) });
  const sent = fetch('/api/characters/batch', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, ...(priority ? { priority } : {}) } as RequestInit).catch(() => null);
  // the copies are read while the request is on its way: most of them are what it answers
  for (const { kept } of cards) void kept?.text();
  const res = await sent;
  if (!res?.ok || !res.body || !/ndjson/i.test(res.headers.get('content-type') ?? '')) {
    res?.body?.cancel().catch(() => {});
    return [...waiting.keys()];
  }
  let stored: Promise<void> | null = null;
  try {
    for await (const raw of ndjsonLines(res.body)) {
      const line = JSON.parse(raw) as BatchLine;
      const { avatar, version } = line;
      if (!waiting.has(avatar)) continue;
      const kept = waiting.get(avatar);
      if (line.error !== undefined || (!line.unchanged && !line.card)) {
        waiting.delete(avatar);
        void dropCard(avatar);
        each(avatar, null, line.error ?? 'no card');
        continue;
      }
      let text: string | null, card: Character;
      if (line.unchanged) {
        text = (await kept?.text()) ?? null;
        if (text === null) continue;
        card = JSON.parse(text) as Character;
      } else {
        card = line.card!;
        text = JSON.stringify(card);
        if (version) {
          const copy = text;
          stored = (stored ?? Promise.resolve()).then(() => storeCard(avatar, version, copy));
        }
      }
      waiting.delete(avatar);
      const url = docUrl('character', avatar);
      if (docBases.character.get(url)) docBases.character.set(url, version, text);
      each(avatar, card);
    }
  } catch {
    // cut off: what did not come is read one by one
  } finally {
    if (stored) await stored.then(trimCards);
  }
  return [...waiting.keys()];
}

/**
 * Saves a card, book or preset: as the change since the version the server has, when this page knows that
 * version and the change is the smaller thing to send; as the whole document otherwise, and whenever the
 * server has another version (another page or a tool wrote it) or cannot apply the change. `put` is the
 * whole save, asked to answer with the version (`?reply=version`); `compared` picks what of the document the
 * change is worked out on, given the server's (a card: the fields its file is made of).
 * Resolves with the whole save's answer (null when there was none) and the document the server now has
 * (undefined when that is not known).
 */
async function saveDoc<A extends { version?: string; fix?: PatchOp[] }>(kind: DocKind, url: string, doc: unknown, put: (body: string) => Promise<Response>, compared?: (doc: any, server: any) => unknown): Promise<{ answer: A | null; saved: unknown }> {
  const bases = docBases[kind];
  const text = JSON.stringify(doc);
  const base = bases.get(url);
  if (base) {
    const from = JSON.parse(base.text);
    const ops = diff(from, JSON.parse(compared ? JSON.stringify(compared(doc, from)) : text));
    if (!ops.length) return { answer: null, saved: from };
    const change = JSON.stringify({ base: base.version, ops });
    if (change.length < text.length * 0.6) {
      const res = await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: change }).catch(() => null);
      if (res?.ok) {
        const answer = await res.json() as { version?: string; fix?: PatchOp[] };
        return { answer: null, saved: rememberSaved(kind, url, () => applyPatch(applyPatch(from, ops), answer.fix ?? []), answer.version) };
      }
      // 409: the server has another version; anything else is reported by the whole save below
    }
  }
  bases.drop(url);
  const answer = await json<A>(await put(text));
  return { answer, saved: rememberSaved(kind, url, () => applyPatch(JSON.parse(text), answer.fix ?? []), answer.version) };
}

/** The document the server has after a save, made from what was sent and the server's `fix`, and remembered. */
function rememberSaved(kind: DocKind, url: string, make: () => unknown, version: string | undefined): unknown {
  try {
    const saved = make();
    docBases[kind].set(url, version, JSON.stringify(saved));
    return saved;
  } catch {
    // operations that do not fit (they always should): nothing is known, and the next save is whole
    docBases[kind].drop(url);
    return undefined;
  }
}

/** What of a card its file is made of (server buildCardJson: `data`, `chat`, `create_date`), over the server's card. */
const cardFields = (card: Character, server: Character) => ({ ...server, name: card.name, chat: card.chat, create_date: card.create_date, data: card.data });

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

/** A write to a character card (by avatar file), world book or preset. */
export type ResourceWrite =
  | { type: 'save' | 'delete' | 'rename' | 'image'; kind: 'world' | 'preset' | 'character'; name: string }
  | { type: 'create'; kind: 'character' };
type WriteTracker = <T>(write: ResourceWrite, run: () => Promise<T>) => Promise<T>;
let writeTracker: WriteTracker | null = null;
/** Sees every write to cards, world books and presets (st/changes.ts records what tool calls change). */
export function trackWrites(fn: WriteTracker | null): void {
  writeTracker = fn;
}
/**
 * The app's other pages (other tabs and devices, a tool's tab)
 * hear of every write to cards, world books and presets, so they drop what they keep of the old version
 * (st/data.ts otherPageWrote). The server passes it on (st/live.ts).
 */
export function onOtherPageWrite(fn: (write: ResourceWrite) => void): void {
  onLiveWrite(w => {
    forgetDoc(w);
    if (w.type === 'image' && w.kind === 'character') void reloadImage(api.avatarUrl(w.name));
    fn(w);
  });
}

/** public/sw.js IMAGES */
const IMAGES = 'mytavern-images-v1';
/**
 * A picture replaced under its URL, shown anew (ST read_avatar_load): the worker's copies go, the browser's is
 * fetched again, and each image on the page that shows it loads it again under a new stamp.
 */
async function reloadImage(url: string): Promise<void> {
  const abs = new URL(url, location.href).href;
  // the URL itself, or with more after it (`&full=1`, a stamp), not another file's that begins the same
  const shows = (src: string) => src === abs || src.startsWith(`${abs}&`);
  const cache = typeof caches === 'undefined' ? null : await caches.open(userKey(IMAGES)).catch(() => null);
  for (const key of (await cache?.keys().catch(() => null)) ?? []) if (shows(key.url)) await cache!.delete(key).catch(() => {});
  await fetch(url, { cache: 'reload' }).catch(() => {});
  const stamp = Date.now();
  for (const img of Array.from(document.images)) {
    if (shows(img.src)) img.src = `${img.src.replace(/&t=\d+$/, '')}&t=${stamp}`;
  }
}
const tellOtherPages = (w: ResourceWrite) => void post('/api/live/write', { write: w }).catch(() => {});
const tracked = <A extends unknown[], T>(write: (first: NoInfer<A>[0]) => ResourceWrite, fn: (...args: A) => Promise<T>) =>
  async (...args: A): Promise<T> => {
    const w = write(args[0]);
    const target = { kind: w.kind, name: w.type === 'create' ? '' : w.name };
    // asked first: what tracking reads before and after the write is the app's own doing
    if (accessGuard?.reviews?.(target)) await reviewWrite(w, target, args);
    else await checkAccess(target, 'write');
    // a renamed or deleted document is not saved as a change to what this page knew of it
    if (w.type !== 'save') forgetDoc(w);
    const result = await (writeTracker ? writeTracker(w, () => fn(...args)) : fn(...args));
    tellOtherPages(w);
    return result;
  };

/** A card, book or preset as it is now, or undefined. */
async function currentDoc(kind: ResourceWrite['kind'], name: string): Promise<unknown> {
  try {
    return (kind === 'world' ? await api.world(name) : kind === 'preset' ? await api.preset(name) : await api.character(name)) ?? undefined;
  } catch {
    return undefined;
  }
}

const isDoc = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !(v instanceof Blob);

/**
 * The change list of a tool call's write, shown before it is made (st/permissions.ts): a save part by
 * part, of which the user may apply some (the saved document then has only those); a delete, rename,
 * new picture or new card as a whole.
 */
async function reviewWrite(w: ResourceWrite, target: PermissionTarget, args: unknown[]): Promise<void> {
  const whole = (label: string, change: ChangeItem['change'], before: string, after: string): ChangeItem[] =>
    [{ id: 'whole', label, group: '', change, before, after }];
  let items: ChangeItem[];
  let partial = false;
  let before: unknown;
  if (w.type === 'create') {
    const card = args[0];
    items = isDoc(card) ? changeItems('character', undefined, card)
      : whole(typeof args[1] === 'string' ? t`Import ${args[1]}` : t`Copy of ${String(args[0])}`, 'add', '', typeof args[1] === 'string' ? args[1] : String(args[0]));
  } else if (w.type === 'save' && isDoc(args[1])) {
    before = await currentDoc(w.kind, w.name);
    items = changeItems(w.kind, before, args[1]);
    partial = true;
  } else if (w.type === 'save') {
    items = whole(t('Replaced with an imported file'), 'edit', w.name, typeof args[2] === 'string' ? args[2] : '');
  } else if (w.type === 'delete') {
    const doc = await currentDoc(w.kind, w.name);
    items = doc ? changeItems(w.kind, doc, undefined) : whole(w.name, 'remove', w.name, '');
  } else if (w.type === 'rename') {
    items = whole(t('Name'), 'edit', w.name, String(args[1] ?? ''));
  } else {
    items = whole(t('Card image'), 'edit', t('(the current picture)'), t('(a new picture)'));
  }
  // a save that changes nothing
  if (!items.length) return;
  const approved = await accessGuard!.review!(target, items, !partial);
  if (partial && approved.length < items.length) args[1] = mergeApproved(w.kind as ReviewKind, before, args[1], approved);
}

/**
 * A closed chat leaves the screen at once and its last save finishes behind it (a remote link can take
 * seconds). Whatever reads, renames or deletes that owner's chats (a card's or group's) waits for that
 * save, so a reopened chat is current and a deleted one is not written back.
 */
const closingSaves = new Map<string, Set<Promise<unknown>>>();

export function trackClosingSave(owner: string, save: Promise<unknown>): void {
  const saves = closingSaves.get(owner) ?? new Set();
  closingSaves.set(owner, saves);
  const done: Promise<unknown> = save.catch(() => {}).finally(() => {
    saves.delete(done);
    if (!saves.size && closingSaves.get(owner) === saves) closingSaves.delete(owner);
  });
  saves.add(done);
}

export const hasClosingSaves = () => closingSaves.size > 0;

/** `run` once the closing saves of `owner` (of everyone without one) are done. */
async function afterSaves<T>(owner: string | null, run: () => Promise<T>): Promise<T> {
  const waiting = owner === null ? [...closingSaves.values()].flatMap(saves => [...saves]) : [...(closingSaves.get(owner) ?? [])];
  if (waiting.length) await Promise.all(waiting);
  return run();
}

export const api = {
  /** Throws ServerUnreachable when no server answered: the page then waits for one (startup-screen.ts). */
  bootstrap: async () => {
    const res = await fetch('/api/bootstrap').catch(err => { throw new ServerUnreachable(String((err as Error)?.message ?? err)); });
    if (gatewayDown(res.status)) throw new ServerUnreachable(`${res.status} ${res.statusText}`.trim());
    return json<Bootstrap>(res);
  },

  groups: () => fetch('/api/groups', { cache: 'no-cache' }).then(r => json<ChatGroup[]>(r)),
  createGroup: (group: Partial<ChatGroup>) => post('/api/groups', group).then(r => json<ChatGroup>(r)),
  saveGroup: (group: ChatGroup) => put(`/api/groups/${enc(group.id)}`, group).then(r => json<ChatGroup>(r)),
  deleteGroup: (id: string, chats = true) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}?chats=${chats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  groupChats: (id: string) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r))),
  groupChat: (id: string, file: string) => afterSaves(id, () => readChatFile(`/api/groups/${enc(id)}/chats/${enc(file)}`)),
  saveGroupChat: (id: string, file: string, header: ChatHeader, messages: ChatMessage[]) => saveChatFile(`/api/groups/${enc(id)}/chats/${enc(file)}`, header, messages),
  renameGroupChat: (id: string, file: string, name: string) => afterSaves(id, () => post(`/api/groups/${enc(id)}/chats/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r))),
  deleteGroupChat: (id: string, file: string) => afterSaves(id, () => fetch(`/api/groups/${enc(id)}/chats/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  groupChatExportUrl: (id: string, file: string, format: 'jsonl' | 'txt') => `/api/groups/${enc(id)}/chats/${enc(file)}/export?format=${format}`,

  // characters
  characters: () => fetch('/api/characters').then(r => json<CharacterSummary[]>(r)),
  /**
   * `low`: a card read in the background, behind what the page needs now (Chrome's fetch priority).
   * `bulk`: one of every card read together (readDoc).
   */
  character: (avatar: string, priority?: 'low', bulk = false) => fetch(docUrl('character', avatar), { cache: 'no-cache', ...(priority ? { priority } : {}) } as RequestInit).then(r => readDoc<Character>('character', docUrl('character', avatar), r, bulk)),
  charactersBatch: (cards: BatchCard[], each: (avatar: string, card: Character | null, error?: string) => void, priority?: 'low') => readCardBatch(cards, each, priority),
  rawCharacter: (avatar: string) => fetch(`/api/characters/${enc(avatar)}/raw`, { cache: 'no-cache' }).then(r => json<any>(r)),
  /** Resolves with the card as the server now reads it (the linked book embedded again), as its whole save answers. */
  saveCharacter: tracked(avatar => ({ type: 'save', kind: 'character', name: avatar }), async (avatar: string, character: Character): Promise<Character> => {
    const url = docUrl('character', avatar);
    const { answer, saved } = await saveDoc<{ version?: string; fix?: PatchOp[]; data?: unknown }>('character', url, character, body => fetch(`${url}?reply=version`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }), cardFields);
    // a server older than this page answers the whole save with the whole card
    if (answer && answer.version === undefined && answer.data) return answer as unknown as Character;
    return (saved as Character | undefined) ?? api.character(avatar);
  }),
  createCharacter: tracked(() => ({ type: 'create', kind: 'character' }), async (character: Character, avatarFile?: Blob) => {
    if (!avatarFile) return post('/api/characters', character).then(r => json<{ avatar: string }>(r));
    const form = new FormData();
    form.append('character', JSON.stringify(character));
    form.append('avatar', avatarFile, 'avatar.png');
    return fetch('/api/characters', { method: 'POST', body: form }).then(r => json<{ avatar: string }>(r));
  }),
  /** A card file (PNG, JSON, YAML, CHARX, BYAF); `userName` names the user in the chats a BYAF file brings. */
  importCharacter: tracked(() => ({ type: 'create', kind: 'character' }), (file: Blob, name: string, userName?: string) => {
    const form = new FormData();
    form.append('file', file, name);
    if (userName) form.append('user_name', userName);
    return fetch('/api/characters/import', { method: 'POST', body: form }).then(r => json<{ avatar: string; name: string; hasBook: boolean }>(r));
  }),
  /** Import a card file over the card `avatar`: its file name and chats stay. */
  reimportCharacter: tracked(avatar => ({ type: 'save', kind: 'character', name: avatar }), (avatar: string, file: Blob, name: string) => {
    const form = new FormData();
    form.append('file', file, name);
    return fetch(`/api/characters/${enc(avatar)}/import`, { method: 'POST', body: form }).then(r => json<{ avatar: string; name: string; hasBook: boolean }>(r));
  }),
  duplicateCharacter: tracked(() => ({ type: 'create', kind: 'character' }), (avatar: string) => fetch(`/api/characters/${enc(avatar)}/duplicate`, { method: 'POST' }).then(r => json<{ avatar: string }>(r))),
  renameCharacter: tracked(avatar => ({ type: 'rename', kind: 'character', name: avatar }), (avatar: string, name: string, chats: boolean = false) => afterSaves(avatar, () => post(`/api/characters/${enc(avatar)}/rename`, { name, chats }).then(r => json<{ avatar: string; settings: AppSettings }>(r)))),
  replaceCharacterImage: tracked(avatar => ({ type: 'image', kind: 'character', name: avatar }), async (avatar: string, file: Blob) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    const done = await fetch(`/api/characters/${enc(avatar)}/image`, { method: 'PUT', body: form }).then(r => json<{ ok: true }>(r));
    await reloadImage(api.avatarUrl(avatar));
    return done;
  }),
  deleteCharacter: tracked(avatar => ({ type: 'delete', kind: 'character', name: avatar }), (avatar: string, deleteChats: boolean) => afterSaves(avatar, () => fetch(`/api/characters/${enc(avatar)}?chats=${deleteChats ? 1 : 0}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)))),
  avatarUrl: (avatar: string, full = false) => `/thumbnail?type=avatar&file=${enc(avatar)}${full ? '&full=1' : ''}`,
  characterExportUrl: (avatar: string, format: 'png' | 'json') => `/api/characters/${enc(avatar)}/export?format=${format}`,

  // personas / backgrounds / themes
  userAvatarUrl: (file: string, full = false) => `/thumbnail?type=persona&file=${enc(file)}${full ? '&full=1' : ''}`,
  userAvatars: () => fetch('/api/user-avatars').then(r => json<string[]>(r)),
  uploadUserAvatar: (file: Blob, name?: string) => {
    const form = new FormData();
    form.append('file', file, 'avatar.png');
    if (name) form.append('name', name);
    return fetch('/api/user-avatars', { method: 'POST', body: form }).then(r => json<{ file: string }>(r));
  },
  deleteUserAvatar: (file: string) => fetch(`/api/user-avatars/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  backgrounds: () => fetch('/api/backgrounds').then(r => json<string[]>(r)),
  themes: () => fetch('/api/themes').then(r => json<Array<{ name: string; data: any }>>(r)),
  saveTheme: (name: string, data: Record<string, unknown>) => put(`/api/themes/${enc(name)}`, data).then(r => json<{ name: string }>(r)),
  deleteTheme: (name: string) => fetch(`/api/themes/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),
  extensions: () => fetch('/api/extensions').then(r => json<ExtensionEntry[]>(r), unreachable),
  // `global`: into the extensions every user has (ST's "Install for all users", for admins)
  installExtension: (url: string, branch = '', global = false) => post('/api/extensions/install', { url, branch, ...(global ? { global: true } : {}) }).then(r => json<ExtensionEntry>(r), unreachable),
  extensionVersion: (folder: string, fetchRemote = false) => fetch(`/api/extensions/${enc(folder)}/version${fetchRemote ? '?fetch=1' : ''}`).then(r => json<ExtensionVersion>(r), unreachable),
  updateExtension: (folder: string) => post(`/api/extensions/${enc(folder)}/update`, {}).then(r => json<ExtensionVersion & { isUpToDate: boolean }>(r), unreachable),
  serverPlugins: () => fetch('/api/server-plugins').then(r => json<import('@core/st/extensions').PluginsState>(r), unreachable),
  deleteExtension: (folder: string) => fetch(`/api/extensions/${enc(folder)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r), unreachable),
  quickReplies: () => fetch('/api/quick-replies').then(r => json<Array<{ name: string; data: any }>>(r)),
  saveQuickReplySet: (set: QuickReplySet, create = false) => (create ? post('/api/quick-replies', set) : put(`/api/quick-replies/${enc(set.name)}`, set)).then(r => json<QuickReplySet>(r)),
  renameQuickReplySet: (from: string, name: string) => post(`/api/quick-replies/${enc(from)}/rename`, { name }).then(r => json<QuickReplySet>(r)),
  deleteQuickReplySet: (name: string) => fetch(`/api/quick-replies/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r)),

  // chats
  chats: (avatar: string) => afterSaves(avatar, () => fetch(`/api/characters/${enc(avatar)}/chats`, { cache: 'no-cache' }).then(r => json<ChatSummary[]>(r))),
  recentChats: (limit: number) => afterSaves(null, () => fetch(`/api/recent-chats?limit=${limit}`, { cache: 'no-cache' }).then(r => json<Array<ChatSummary & { avatar: string }>>(r))),
  version: () => fetch('/version').then(r => json<{ pkgVersion: string }>(r)),
  chat: (avatar: string, file: string) => afterSaves(avatar, () => readChatFile(`/api/chats/${enc(avatar)}/${enc(file)}`)),
  saveChat: (avatar: string, file: string, header: ChatHeader, messages: ChatMessage[]) => saveChatFile(`/api/chats/${enc(avatar)}/${enc(file)}`, header, messages),
  renameChat: (avatar: string, file: string, name: string) => afterSaves(avatar, () => post(`/api/chats/${enc(avatar)}/${enc(file)}/rename`, { name }).then(r => json<{ file: string }>(r))),
  deleteChat: (avatar: string, file: string) => afterSaves(avatar, () => fetch(`/api/chats/${enc(avatar)}/${enc(file)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),
  /** ST's chat import form (file_type, avatar = the file, avatar_url, character_name, user_name): the chats it wrote */
  importChat: (form: FormData) => fetch('/api/chats/import', { method: 'POST', body: form }).then(r => json<{ res?: boolean; fileNames?: string[]; error?: boolean }>(r)),
  /** ST's group chat import (avatar = an ST .jsonl chat): the new chat's id, for the page to add to the group */
  importGroupChat: (form: FormData) => fetch('/api/chats/group/import', { method: 'POST', body: form }).then(r => json<{ res?: string; error?: boolean }>(r)),
  chatExportUrl: (avatar: string, file: string, format: 'jsonl' | 'txt') => `/api/chats/${enc(avatar)}/${enc(file)}/export?format=${format}`,

  // world info
  worlds: () => fetch('/api/worlds', { cache: 'no-cache' }).then(r => json<string[]>(r)),
  /** which books have folders (the World Info tree's arrows), without reading the books */
  worldFolders: () => fetch('/api/world-folders', { cache: 'no-cache' }).then(r => json<Record<string, boolean>>(r)),
  world: (name: string) => fetch(docUrl('world', name), { cache: 'no-cache' }).then(r => (r.status === 404 ? null : readDoc<WorldBook>('world', docUrl('world', name), r))),
  saveWorld: tracked(name => ({ type: 'save', kind: 'world', name }), async (name: string, data: WorldBook): Promise<{ ok: true }> => {
    const url = docUrl('world', name);
    await saveDoc('world', url, data, body => fetch(`${url}?reply=version`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }));
    return { ok: true };
  }),
  renameWorld: tracked(name => ({ type: 'rename', kind: 'world', name }), (name: string, to: string) => post(`/api/worlds/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r))),
  deleteWorld: tracked(name => ({ type: 'delete', kind: 'world', name }), (name: string) => fetch(`/api/worlds/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),

  // presets
  presets: () => fetch('/api/presets', { cache: 'no-cache' }).then(r => json<string[]>(r)),
  /** every chat completion preset (ST's openai_settings); index.html starts it with the bootstrap */
  presetData: () => fetch('/api/preset-data', { cache: 'no-cache' }).then(r => json<Record<string, Preset>>(r)),
  templates: (kind: 'instruct' | 'context' | 'reasoning' | 'sysprompt' | 'movingUI') => fetch(`/api/templates/${kind}`, { cache: 'no-cache' }).then(r => json<Array<{ name: string; data: Record<string, any> }>>(r)),
  preset: (name: string) => fetch(`/api/presets/${enc(name)}`, { cache: 'no-cache' }).then(r => (r.status === 404 ? null : json<Preset>(r))),
  /** The first save of a preset in a page is whole: the page learns the file's version from its saves (server presetDoc). */
  savePreset: tracked(name => ({ type: 'save', kind: 'preset', name }), async (name: string, data: Preset): Promise<{ name: string }> => {
    const url = docUrl('preset', name);
    const { answer } = await saveDoc<{ name: string; version?: string }>('preset', url, data, body => fetch(`${url}?reply=version`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body }));
    return { name: answer?.name ?? name };
  }),
  renamePreset: tracked(name => ({ type: 'rename', kind: 'preset', name }), (name: string, to: string) => post(`/api/presets/${enc(name)}/rename`, { name: to }).then(r => json<{ name: string }>(r))),
  deletePreset: tracked(name => ({ type: 'delete', kind: 'preset', name }), (name: string) => fetch(`/api/presets/${enc(name)}`, { method: 'DELETE' }).then(r => json<{ ok: true }>(r))),

  // settings
  /** All settings, or only `keys`. */
  settings: (keys?: string[]) => fetch(keys ? `/api/settings?keys=${keys.map(enc).join(',')}` : '/api/settings', { cache: 'no-cache' }).then(r => json<AppSettings>(r)),
  /** Saves the settings in `patch`; the answer holds the profiles only, as the server keeps them. */
  patchSettings: (patch: Partial<AppSettings>) => fetch('/api/settings?reply=profiles', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) }).then(r => json<Pick<AppSettings, 'profiles'>>(r)),
  /**
   * ST's settings save: `body`, ST's whole settings object as text (core/st/settings-wire.ts), posted as ST's
   * page posts it at every save, gzipped when the server's configuration says so. Extensions watch for this
   * request and its answer to know their settings are saved.
   */
  saveSTSettings: async (body: string) => {
    const request = await compressRequest({ method: 'POST', headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': 'disabled' }, body, cache: 'no-cache' });
    const res = await fetch('/api/settings/save', request);
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`.trim());
    const answer = await res.clone().json().catch(() => null) as { result?: string; error?: string } | null;
    if (answer?.result !== 'ok') throw new Error(answer?.error || 'the server did not acknowledge the save');
  },
  /**
   * Saves the settings in `set` whole and those in `changes` as changes to the values the server has
   * (server/versioned.ts applySettingChanges); null when the server applied none of it, as it has other
   * values (or is older than this page): the caller then saves them whole. `hashes`: the changed values as
   * the server now has them.
   */
  patchSettingChanges: async (set: Partial<AppSettings>, changes: Record<string, { base: string; ops: PatchOp[] }>) => {
    const res = await fetch('/api/settings/changes?reply=profiles', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ set, changes }) });
    if (res.status === 409 || res.status === 404) return null;
    return json<Pick<AppSettings, 'profiles'> & { hashes?: Record<string, string> }>(res);
  },
  setKey: (profileId: string, key: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, source }).then(r => json<AppSettings>(r)),
  keys: (profileId: string, source?: string) => fetch(`/api/profiles/${enc(profileId)}/keys${source ? `?source=${enc(source)}` : ''}`).then(r => json<Array<{ id: string; name: string; value: string; active: boolean }>>(r)),
  stats: () => fetch('/api/stats').then(r => json<UsageStats>(r)),
  /** run a command on this computer (server/shell.ts), starting in `cwd`; st/shell.ts asks the user first */
  shell: (command: string, opts: { timeout?: number; cwd?: string; scratch?: string } = {}, signal?: AbortSignal) =>
    fetch('/api/shell', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command, ...opts }), signal }).then(r => json<ShellResult>(r)),
  /** a command left running (server/shell.ts Tasks); st/shell.ts asks the user first */
  startTask: (body: Record<string, unknown>) => post('/api/shell', { ...body, background: true }).then(r => json<{ task: any }>(r)),
  tasks: (chat: string) => fetch(`/api/tasks?chat=${enc(chat)}`, { cache: 'no-cache' }).then(r => json<any[]>(r)),
  stopTask: (id: string) => post(`/api/tasks/${enc(id)}/stop`, {}).then(r => json<{ ok: boolean }>(r)),
  /** the first page to claim an ended task's notice tells the chat (st/tasks.ts) */
  claimTask: (id: string) => post(`/api/tasks/${enc(id)}/claim`, {}).then(r => json<{ claimed: boolean }>(r)),
  /** the address of a folder's preview (server/preview.ts); st/preview.ts asks the user first */
  previewFolder: (dir: string) => post('/api/preview', { dir }).then(r => json<{ id: string; dir: string; url: string }>(r)),
  /** a picture of a preview taken by the server's headless browser, after running `code` there */
  previewShot: (body: { chat: string; url: string; code?: string; width?: number; height?: number; restart?: boolean; fullPage?: boolean; timeout?: number }) =>
    post('/api/preview/shot', body).then(r => json<PreviewShot>(r)),
  previewShotClose: (chat: string) => fetch(`/api/preview/shot?chat=${enc(chat)}`, { method: 'DELETE' }).then(r => json<{ closed: boolean }>(r)),
  /** the job of a chat reply waiting in the chat `key` (core/generation-job.ts jobKey), or null */
  generationOf: (key: string) => fetch(`/api/generations?chat=${enc(key)}`, { cache: 'no-cache' }).then(r => json<JobInfo | null>(r)),
  /** take up a job no other page has: this page becomes its page */
  claimGeneration: (id: string) => post(`/api/generations/${enc(id)}/claim`, {}).then(r => r.ok),
  /** the job's step is in the chat on disk, or the job is not wanted */
  deleteGeneration: (id: string) => fetch(`/api/generations/${enc(id)}`, { method: 'DELETE' }).then(r => json<{ ok: boolean }>(r)),
  /** A claimed job's answer from its start, as the generate request streams it; aborting `signal` stops the job. */
  async *followGeneration(id: string, signal?: AbortSignal): AsyncGenerator<LLMStreamEvent> {
    const res = await fetch(`/api/generations/${enc(id)}/stream?from=0`, { signal });
    if (!res.ok || !res.body) {
      yield { type: 'error', message: `${res.status} ${await res.text().catch(() => '')}`, status: res.status };
      return;
    }
    yield* jobEvents(res, id, signal);
  },
  /** files on this computer (server/files.ts) by absolute path; st/files.ts asks the user first */
  fileFolders: (q: { chat?: string; storage?: string }) => fetch(`/api/files/folders?${new URLSearchParams(q as Record<string, string>)}`, { cache: 'no-cache' }).then(r => json<{ scratch?: string; storage?: string; roots: { scratch: string; storage: string } }>(r)),
  fileRoots: () => fetch('/api/files/roots', { cache: 'no-cache' }).then(r => json<{ roots: string[]; home: string }>(r)),
  fileStat: async (path: string) => {
    const res = await fetch(`/api/files/stat?path=${enc(path)}`, { cache: 'no-cache' });
    if (res.status === 404) return null;
    return json<FileStat>(res);
  },
  /** a text file; null when there is none */
  fileRead: async (path: string) => {
    const res = await fetch(`/api/files/read?path=${enc(path)}`, { cache: 'no-cache' });
    if (res.status === 404) return null;
    if (!res.ok) await json(res);
    return res.text();
  },
  /** a file as a data URL (pictures); null when there is none */
  fileDataUrl: async (path: string) => {
    const res = await fetch(`/api/files/read?raw=1&path=${enc(path)}`, { cache: 'no-cache' });
    if (res.status === 404) return null;
    if (!res.ok) await json(res);
    const blob = await res.blob();
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  },
  fileWrite: (path: string, text: string) => fetch(`/api/files/write?path=${enc(path)}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: text }).then(r => json<{ created: boolean }>(r)),
  fileRemove: (path: string, folder = false) => fetch(`/api/files?path=${enc(path)}${folder ? '&folder=1' : ''}`, { method: 'DELETE' }).then(r => json<{ ok: boolean }>(r)),
  fileCopy: (from: string, to: string) => post('/api/files/copy', { from, to }).then(r => json<{ ok: true }>(r)),
  fileMkdir: (path: string) => post('/api/files/mkdir', { path }).then(r => json<{ created: boolean }>(r)),
  fileMove: (from: string, to: string) => post('/api/files/move', { from, to }).then(r => json<{ ok: true }>(r)),
  fileList: (path: string) => fetch(`/api/files/list?path=${enc(path)}`, { cache: 'no-cache' }).then(r => json<{ path: string; entries: FileEntry[] }>(r)),
  fileGlob: (body: { path: string; pattern: string; limit?: number; details?: boolean }) => post('/api/files/glob', body).then(r => json<GlobResult>(r)),
  fileGit: (path: string) => fetch(`/api/files/git?path=${enc(path)}`, { cache: 'no-cache' }).then(r => json<GitInfo | null>(r)),
  /** each changed, untracked and ignored path's git state in the repository `path` is in (server/files.ts gitMarks) */
  fileGitMarks: (path: string) => fetch(`/api/files/git-marks?path=${enc(path)}`, { cache: 'no-cache' }).then(r => json<{ root: string; marks: Record<string, 'M' | 'A' | 'D' | 'R' | 'U' | 'C' | 'I'> } | null>(r)),
  fileGrep: (body: GrepOptions, signal?: AbortSignal) => fetch('/api/files/grep', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal }).then(r => json<GrepResult>(r)),
  keyValue: (profileId: string, keyId: string) => fetch(`/api/profiles/${enc(profileId)}/keys/${enc(keyId)}/value`).then(r => json<{ value: string }>(r)),
  scriptSecret: (body: { key?: string; action: string; value?: string; id?: string; label?: string; empty?: boolean }) => post('/api/secrets/stscript', body).then(r => json<{ value: string; settings?: AppSettings }>(r)),
  addKey: (profileId: string, key: string, name: string, source?: string) => post(`/api/profiles/${enc(profileId)}/key`, { key, name, source }).then(r => json<AppSettings>(r)),
  manageKey: (profileId: string, keyId: string, action: 'select' | 'delete' | 'rename', name?: string, source?: string) => post(`/api/profiles/${enc(profileId)}/keys/${enc(keyId)}`, { action, name, source }).then(r => json<AppSettings>(r)),
  copyKeys: (profileId: string, from: string) => post(`/api/profiles/${enc(profileId)}/copy-keys`, { from }).then(r => json<AppSettings>(r)),
  proxyPassword: (profileId: string, password: string, source?: string) => post(`/api/profiles/${enc(profileId)}/proxy-password`, { password, source }).then(r => json<AppSettings>(r)),
  saveProxy: (profileId: string, name: string, source?: string) => post('/api/proxy-presets', { profileId, name, source }).then(r => json<AppSettings>(r)),
  deleteProxy: (id: string) => fetch(`/api/proxy-presets/${enc(id)}`, { method: 'DELETE' }).then(r => json<AppSettings>(r)),
  modelCatalog: () => fetch('/api/llm/catalog').then(r => json<Record<string, Array<{ id: string; name: string }>>>(r)),
  models: (profileId: string, signal?: AbortSignal) => fetch(`/api/llm/models?profileId=${enc(profileId)}`, { signal }).then(r => json<string[]>(r)),
  openRouterModels: () => fetch('/api/llm/openrouter/models').then(r => json<OpenRouterModel[]>(r)),
  openRouterProviders: (model: string) => fetch(`/api/llm/openrouter/providers?model=${enc(model)}`).then(r => json<Array<{ name: string; tag: string }>>(r)),
  openRouterCredits: (profileId: string) => fetch(`/api/llm/openrouter/credits?profileId=${enc(profileId)}`).then(r => json<{ remaining: number; total_credits: number; total_usage: number }>(r)),

  usage: (from?: number, to?: number) => fetch(`/api/usage?${new URLSearchParams({ ...(from ? { from: String(from) } : {}), ...(to ? { to: String(to) } : {}) })}`, { cache: 'no-cache' }).then(r => json<UsageRecord[]>(r)),
  pricing: () => fetch('/api/pricing', { cache: 'no-cache' }).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  cacheRuleStatus: () => fetch('/api/cache-rules/status', { cache: 'no-cache' }).then(r => json<CacheSourceStatus>(r)),
  checkCacheRules: () => post('/api/cache-rules/check', {}).then(r => json<CacheSourceStatus>(r)),
  autoCheckCacheRules: (auto: boolean) => fetch('/api/cache-rules/status', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ auto }) }).then(r => json<CacheSourceStatus>(r)),
  savePricing: (pricing: PricingFile) => put('/api/pricing', pricing).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  reloadPricing: () => post('/api/pricing/reload', {}).then(r => json<{ pricing: PricingFile; path: string }>(r)),
  syncPricing: () => post('/api/pricing/sync', {}).then(r => json<{ pricing: PricingFile; path: string; updated: number; added: number }>(r)),
  openPricingFolder: () => post('/api/pricing/open', {}).then(r => json<{ ok: true }>(r)),
  pricingCatalog: (q: string, limit = 100) => fetch(`/api/pricing/catalog?${new URLSearchParams({ q, limit: String(limit) })}`).then(r => json<CatalogModel[]>(r)),
  searchPricingCatalog: (q: string, provider = '', offset = 0, limit = 50) => fetch(`/api/pricing/catalog/search?${new URLSearchParams({ q, provider, offset: String(offset), limit: String(limit) })}`).then(r => json<CatalogPage>(r)),
  /** Models of an inline connection. */
  inlineModels: (connection: InlineConnection, signal?: AbortSignal) => fetch('/api/llm/models', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ connection }), signal }).then(r => json<string[]>(r)),
  clearUsage: (before?: number) => fetch(`/api/usage${before ? `?before=${before}` : ''}`, { method: 'DELETE' }).then(r => json<{ removed: number }>(r)),

  /** Stream an LLM completion through the server proxy, on a connection profile or an inline connection. */
  async *stream(target: string | InlineConnection, request: LLMRequest, signal?: AbortSignal, useSaved = false, meta: StreamMeta = {}): AsyncGenerator<LLMStreamEvent> {
    const profileId = typeof target === 'string' ? target : INLINE_PROFILE;
    const watchers = [...streamObservers].flatMap(fn => {
      try { return [fn({ profileId, request, meta, startedAt: Date.now() }) ?? {}]; } catch (err) { console.error('[api] stream observer failed', err); return []; }
    });
    const tell = (ev: LLMStreamEvent) => { for (const w of watchers) try { w.event?.(ev); } catch (err) { console.error('[api] stream observer failed', err); } };
    let outcome: 'done' | 'error' | 'aborted' = 'done';
    try {
      for await (const ev of api.rawStream(target, request, signal, useSaved, meta)) {
        if (ev.type === 'error') outcome = 'error';
        tell(ev);
        yield ev;
      }
    } catch (err) {
      outcome = signal?.aborted ? 'aborted' : 'error';
      if (!signal?.aborted) tell({ type: 'error', message: (err as Error).message });
      throw err;
    } finally {
      if (signal?.aborted && outcome === 'done') outcome = 'aborted';
      for (const w of watchers) try { w.end?.(outcome); } catch (err) { console.error('[api] stream observer failed', err); }
    }
  },

  async *rawStream(target: string | InlineConnection, request: LLMRequest, signal?: AbortSignal, useSaved = false, meta: StreamMeta = {}): AsyncGenerator<LLMStreamEvent> {
    // An inline connection has no ST source of its own: the provider-neutral endpoint takes it.
    if (typeof target !== 'string') {
      yield* providerStream(target, request, signal, useSaved, meta);
      return;
    }
    // The ST wire form, so a SillyTavern extension that rewrites generations by patching window.fetch
    // (防截断, prompt injectors, tool shims …) sees this request exactly like ST's own. `mytavern`
    // carries the untouched request: a fingerprint match lets the server keep every myTavern extra.
    const wire = toSTWire(request);
    const streamed = wire.stream !== false;
    const { job, ...rest } = meta;
    const payload = {
      ...wire,
      chat_completion_source: meta.stSource ?? 'custom',
      mytavern: { profileId: target, useSaved, meta: rest, ...slimRequest(request, wire), fingerprint: wireFingerprint(wire), ...(job ? { job } : {}) },
    };
    // a stop stops the server's request too, also before the answer starts (one not streamed comes whole)
    if (job) stopJobOnAbort(job.id, signal);
    // globalThis.fetch on purpose: the app's own `fetch` keeps the pre-hook copy so hooks cannot see it.
    const res = await globalThis.fetch('/api/backends/chat-completions/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal,
    });
    if (!res.ok) {
      // the server reports a provider error as 502 with the provider's own status in the body
      const text = await res.text().catch(() => '');
      let error: any;
      try { error = JSON.parse(text)?.error; } catch { /* not JSON */ }
      if (error && typeof error === 'object' && error.message) yield { type: 'error', message: String(error.message), status: Number(error.status) || res.status };
      else yield { type: 'error', message: `${res.status} ${text}`, status: res.status };
      return;
    }
    if (!streamed) {
      let json: any;
      try { json = await res.json(); } catch (err) { yield { type: 'error', message: `Bad response: ${(err as Error).message}` }; return; }
      if (json?.error) { yield wireError(json.error); return; }
      for (const ev of wireEvents(json)) yield ev;
      yield { type: 'done', finishReason: json?.choices?.[0]?.finish_reason ?? 'stop' };
      return;
    }
    if (!res.body) { yield { type: 'error', message: 'Missing response stream' }; return; }
    if (job) { yield* jobEvents(res, job.id, signal); return; }
    for await (const data of sseData(res)) {
      if (data === '[DONE]') continue;
      try {
        for (const ev of wireEvents(JSON.parse(data))) yield ev;
      } catch { /* skip malformed */ }
    }
  },
};

/** The `data` of each event of an SSE response (comment lines skipped). */
async function* sseData(res: Response): AsyncGenerator<string> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = chunk
          .split('\n')
          .filter(l => l.startsWith('data:'))
          .map(l => l.slice(5).replace(/^ /, ''))
          .join('\n');
        if (data) yield data;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** how often, and after how long, a page that lost a reply's stream asks the server for the rest */
const REATTACH_DELAYS = [1000, 2000, 4000, 8000, 15000];

/**
 * A chat reply step's answer (a job of the server, core/generation-job.ts), from `res` on. When the
 * connection drops, the server has gone on receiving it: the rest is asked for from where this page got to.
 * Aborting `signal` (the stop button, a finished text tool call) stops the job; a page that closes does not.
 */
async function* jobEvents(res: Response, id: string, signal?: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const stopping = stopJobOnAbort(id, signal);
  let received = 0;
  let attempt = 0;
  const wait = (ms: number) => new Promise<void>(resolve => {
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
  try {
    for (;;) {
      try {
        for await (const data of sseData(res)) {
          if (data === '[DONE]') return;
          received++;
          attempt = 0;
          try {
            for (const ev of wireEvents(JSON.parse(data))) yield ev;
          } catch { /* skip malformed */ }
        }
        return;
      } catch (err) {
        let again: Response | null = null;
        while (!again) {
          if (signal?.aborted || attempt >= REATTACH_DELAYS.length) throw err;
          await wait(REATTACH_DELAYS[attempt++]);
          if (signal?.aborted) throw err;
          const next = await fetch(`/api/generations/${enc(id)}/stream?from=${received}`, { signal }).catch(() => null);
          // the job is gone, or another page has it now
          if (next && (!next.ok || !next.body)) throw err;
          again = next;
        }
        res = again;
      }
    }
  } finally {
    stopping();
  }
}

/** the jobs this page stopped: each is asked once */
const stoppedJobs = new Set<string>();

/** Until the returned function is called, aborting `signal` stops the job `id` on the server. */
function stopJobOnAbort(id: string, signal?: AbortSignal): () => void {
  const stop = () => {
    if (stoppedJobs.has(id)) return;
    stoppedJobs.add(id);
    void fetch(`/api/generations/${enc(id)}/stop`, { method: 'POST' }).catch(() => {});
  };
  if (signal?.aborted) stop();
  else signal?.addEventListener('abort', stop, { once: true });
  return () => signal?.removeEventListener('abort', stop);
}

/** The provider-neutral endpoint: used for inline connections (Tavern Helper custom_api, vectors). */
async function* providerStream(target: InlineConnection, request: LLMRequest, signal: AbortSignal | undefined, useSaved: boolean, meta: StreamMeta): AsyncGenerator<LLMStreamEvent> {
  const res = await fetch('/api/llm/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connection: target, request, useSaved, meta }),
    signal,
  });
  if (!res.ok || !res.body) {
    yield { type: 'error', message: `${res.status} ${await res.text().catch(() => '')}`, status: res.status };
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) !== -1) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const data = chunk.split('\n').filter(l => l.startsWith('data:')).map(l => l.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        try { yield JSON.parse(data) as LLMStreamEvent; } catch { /* skip malformed */ }
      }
    }
  } finally {
    reader.releaseLock();
  }
}

/** A wire error, keeping the provider's status (the agent loop falls back to text tools on a 400/422). */
function wireError(error: any): LLMStreamEvent {
  const status = Number(error?.status);
  return { type: 'error', message: String(error?.message ?? error), ...(status ? { status } : {}) };
}

/** One OpenAI-style chunk (or a whole non-stream answer) as the session's events. */
function* wireEvents(json: any): Generator<LLMStreamEvent> {
  if (json?.error) { yield wireError(json.error); return; }
  const extra = json?.mytavern;
  if (extra?.type === 'usage') {
    const { type: _t, ...usage } = extra;
    yield { type: 'usage', ...usage };
  } else if (extra?.type === 'image') {
    yield { type: 'image', url: String(extra.url ?? '') };
  } else if (extra?.type === 'done') {
    yield { type: 'done', finishReason: extra.finishReason };
  } else if (extra) {
    if (extra.usage) yield { type: 'usage', ...extra.usage };
    for (const url of extra.images ?? []) yield { type: 'image', url: String(url) };
  }
  // a non-stream answer carries both: the server's own usage (above) wins over the OpenAI copy
  if (json?.usage && extra?.type !== 'usage' && !extra?.usage) {
    yield {
      type: 'usage',
      input: Number(json.usage.prompt_tokens ?? 0) || undefined,
      output: Number(json.usage.completion_tokens ?? 0) || undefined,
      cached: Number(json.usage.prompt_tokens_details?.cached_tokens ?? 0) || undefined,
    };
  }
  for (const choice of json?.choices ?? []) {
    const delta = choice?.delta ?? choice?.message ?? {};
    if (typeof delta.content === 'string' && delta.content) yield { type: 'text', delta: delta.content };
    const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof reasoning === 'string' && reasoning) yield { type: 'reasoning', delta: reasoning };
    if (typeof delta.signature === 'string' && delta.signature) yield { type: 'signature', delta: delta.signature };
    for (const call of delta.tool_calls ?? []) {
      yield {
        type: 'tool_call',
        index: Number(call?.index ?? 0),
        ...(call?.id ? { id: String(call.id) } : {}),
        ...(call?.function?.name ? { name: String(call.function.name) } : {}),
        ...(typeof call?.function?.arguments === 'string' ? { argsDelta: call.function.arguments } : {}),
      };
    }
  }
}
