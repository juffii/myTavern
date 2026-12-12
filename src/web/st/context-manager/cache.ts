/**
 * Request tracking and cache prediction: the last request of each chat (kept across reloads), what
 * the next one is expected to read from cache (same API, still in time, same context), renewal of a
 * chat's cache about to expire, and the cache monitor.
 */
import { api, type StreamStart } from '../../api';
import { st } from '../state';
import type { ChatSession, PromptSnapshot } from '@core/session';
import type { LLMMessage, LLMRequest, LLMStreamEvent } from '@core/llm/types';
import { countMessagesTokens, countTokens, getTokenizerModel } from '@core/tokens';
import { stepRequest, TOOL_GUIDE_ID } from '@core/agent/loop';
import { postProcess } from '@core/prompt/postprocess';
import { analyzePrefix, hashString, renewalMessages, type PrefixKind, type TextDiff } from '@core/context/cache';
import { cacheablePrefixTokens, nativeCacheBreakpoints, recognizeCacheRule, resolveCachePolicy, routerAutoCache, routerCacheBreakpoints, type CachePolicy } from '@core/context/cache-rules';
import { changed, cmSettings, live, toast } from './core';
import { schedulePreview } from './preview';
import { t } from '../../i18n';

/** The last request of a chat: the prefix the provider may have cached for it. */
interface SentRequest {
  messages: LLMMessage[];
  /**
   * The same request as built, before request hooks edited it (a variable framework stripping its
   * placeholders, a preset's final processing), as a preview is: what the next preview is compared with.
   * Absent when no hook changed anything.
   */
  built?: LLMMessage[];
  tools?: LLMRequest['tools'];
  /** everything else the request carried (what a renewal sends again) */
  request?: Omit<LLMRequest, 'messages' | 'tools'>;
  profileId: string;
  model: string;
  /** the connection and model it went to (`requestKey`); a renewal needs the same one */
  connKey: string;
  chat?: string;
  character?: string;
  preset?: string;
  /** when the chat request was read */
  sentAt: number;
  /** when the provider last read it: the chat request, or the latest renewal */
  at: number;
  /** Fixed-TTL caches keep their creation time across reads. */
  createdAt?: number;
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  /** renewals since the chat request */
  renewals?: number;
  /** a renewal failed or found the cache gone: no more for this request */
  renewOff?: boolean;
  /** why */
  renewError?: string;
}

/** Expected cache use of the next request, from comparing it with the chat's last request. */
export interface CachePrediction {
  /** prompt tokens of the next request (without the input still being typed) */
  totalTokens: number;
  /** tokens of the prefix shared with the last request */
  sharedTokens: number;
  /** tokens expected to be read from cache while it is warm */
  hitTokens: number;
  kind: PrefixKind;
  /** first message that differs (index into the request); -1 when none does */
  divergeAt: number;
  /** what that message is (preset entry, lore, chat message) */
  label?: string;
  role?: string;
  diff?: TextDiff;
  /** Anthropic-style explicit breakpoints (otherwise automatic prefix caching) */
  explicit: boolean;
  available?: boolean;
  /** when the chat's last request was last read (or its last reply, without a record); 0 = none yet */
  lastAt: number;
  expiresAt: number;
  /** cache hit rate the provider reported for the last request */
  lastHitRate: number | null;
  /** times the cache was renewed since the last request */
  renewals: number;
  /** tokens the last request left in the cache (what a changed prefix can lose) */
  cachedBefore: number;
  /** the chat's last request went through another API (connection or model): this one, which caches separately */
  previousApi?: string;
}

/** A chat: its last request is what the provider may have cached, whatever API and preset it used. */
const itemKey = (character: string | undefined, chat: string | undefined) => `${character ?? ''}/${chat ?? ''}`;

/** The last request of each chat, by `itemKey`. */
const requests = new Map<string, SentRequest>();

/** A chat whose cache is kept warm by renewal (its last request is sent again). */
interface RenewalItem {
  addedAt: number;
  /** seconds kept after being added */
  retention: number;
  /** added by itself after a request */
  auto: boolean;
  character: string;
  chat: string;
}
const renewalList = new Map<string, RenewalItem>();

/**
 * The requests and the renewal list survive a reload in IndexedDB (prompts can be megabytes, too
 * big for localStorage): the cache prediction after a refresh compares against what was sent, and
 * renewal goes on. Best effort: without storage both start over.
 */
const SENT_DB = 'mytavern-context', SENT_STORE = 'sent';
const LIST_KEY = 'renewals';
/** older than any provider keeps a cache */
const SENT_MAX_AGE = 24 * 3600 * 1000;
/** requests kept besides those in the renewal list */
const SENT_MAX_REQUESTS = 20;
let sentDb: Promise<IDBDatabase | null> | null = null;

function openSentDb(): Promise<IDBDatabase | null> {
  return (sentDb ??= new Promise(resolve => {
    try {
      const req = indexedDB.open(SENT_DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(SENT_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  }));
}

function storeSent(op: (store: IDBObjectStore) => void): void {
  void openSentDb().then(db => {
    try { if (db) op(db.transaction(SENT_STORE, 'readwrite').objectStore(SENT_STORE)); } catch (err) { console.warn('[context-manager] could not store the last request', err); }
  });
}
const persistSent = (key: string, entry: SentRequest) => storeSent(store => store.put(entry, `req:${key}`));
const persistList = () => storeSent(store => store.put(Object.fromEntries(renewalList), LIST_KEY));

const isItem = (m: any): m is RenewalItem => typeof m?.addedAt === 'number' && typeof m.retention === 'number' && typeof m.chat === 'string';

function restoreSent(): void {
  void openSentDb().then(db => {
    if (!db) return;
    try {
      const store = db.transaction(SENT_STORE, 'readwrite').objectStore(SENT_STORE);
      const req = store.openCursor();
      let restored = false;
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          if (restored) { changed(); schedulePreview(0); }
          return;
        }
        const key = String(cursor.key);
        if (key === LIST_KEY) {
          for (const [k, m] of Object.entries(cursor.value ?? {})) if (!renewalList.has(k) && isItem(m) && k === itemKey(m.character, m.chat)) { renewalList.set(k, m); restored = true; }
        } else if (key.startsWith('req:')) {
          const entry = cursor.value as SentRequest;
          if (!entry?.at || !entry.connKey || key !== `req:${itemKey(entry.character, entry.chat)}` || Date.now() - entry.at > SENT_MAX_AGE) cursor.delete();
          // a request sent since the page loaded is newer
          else if (!requests.has(key.slice(4))) { requests.set(key.slice(4), entry); restored = true; }
        } else cursor.delete(); // earlier layouts (per connection, per chat)
        cursor.continue();
      };
    } catch (err) { console.warn('[context-manager] could not restore the last request', err); }
  });
}

if (typeof indexedDB !== 'undefined') restoreSent();

/** Forget the oldest requests outside the renewal list beyond `SENT_MAX_REQUESTS`. */
function trimRequests(): void {
  const loose = [...requests].filter(([key]) => !renewalList.has(key)).sort((a, b) => b[1].sentAt - a[1].sentAt);
  for (const [key] of loose.slice(SENT_MAX_REQUESTS)) {
    requests.delete(key);
    storeSent(store => store.delete(`req:${key}`));
  }
}

const profileOf = (id: string) => st.settings?.profiles.find(p => p.id === id);
const requestKey = (profileId: string, model: string) => {
  const p = profileOf(profileId);
  return `${profileId}|${model}|${hashString(JSON.stringify([p?.provider, p?.source, p?.baseUrl, p?.keyId, p?.extraBody, p?.excludeBody, p?.extraHeaders, p?.postProcessing, p?.cacheMode]))}`;
};

/** The open chat. */
const currentKey = () => (st.session ? itemKey(st.session.charName, st.session.file) : '');

/** The text tool protocol's instructions a request starts with. */
const guideOf = (session: ChatSession, messages: LLMMessage[]) =>
  session.config.toolMode === 'text' && messages[0]?.sourceId === TOOL_GUIDE_ID ? [messages[0]] : [];

/**
 * A built prompt as the request it makes: post-processed as sent; the text protocol writes tool traffic
 * into the messages, after its instructions, as the agent loop sends them.
 */
function comparable(session: ChatSession, messages: LLMMessage[], guide: LLMMessage[]): LLMMessage[] {
  const out = postProcess(messages, session.config.postProcessing, { charName: session.charName, userName: session.config.userName }, true);
  return session.config.toolMode === 'text' ? [...guide, ...stepRequest({}, out, [], 'text').messages] : out;
}

export function observe(start: StreamStart) {
  const source = start.meta.source ?? 'chat';
  const profile = profileOf(start.profileId);
  const model = start.request.model || profile?.model || '';
  const connKey = requestKey(start.profileId, model);
  const preset = st.session?.config.presetName;
  const key = itemKey(start.meta.character, start.meta.chat);
  const { messages, tools, ...request } = start.request;
  // a copy: the caller may go on to extend its array (the agent loop's next step)
  const entry: SentRequest = { messages: [...messages], tools, request, profileId: start.profileId, model, connKey, chat: start.meta.chat, character: start.meta.character, preset, sentAt: 0, at: 0 };
  // the chat's request was built just before it is sent (the session's latest prompt)
  const session = st.session;
  if (source === 'chat' && session?.lastPrompt && start.meta.chat === session.file) {
    const built = comparable(session, session.lastPrompt.built, guideOf(session, messages));
    if (JSON.stringify(built) !== JSON.stringify(entry.messages)) entry.built = built;
  }
  const beganAt = Date.now();
  let started = false;
  return {
    event(ev: LLMStreamEvent) {
      if (ev.type === 'usage') {
        if (ev.input) entry.input = ev.input;
        if (ev.cached !== undefined) entry.cacheRead = ev.cached;
        if (ev.cacheWrite !== undefined) entry.cacheWrite = ev.cacheWrite;
      }
      if (ev.type !== 'error' && ev.type !== 'done') started = true;
    },
    end(outcome: 'done' | 'error' | 'aborted') {
      live.finished++;
      // a request the provider started answering has been read (and cached)
      if (source === 'chat' && (outcome === 'done' || started)) {
        entry.at = entry.sentAt = beganAt;
        const previous = requests.get(key);
        const policy = resolveCachePolicy(profile ?? {}, start.request);
        entry.createdAt = policy.refreshOnRead === false && entry.cacheRead && !entry.cacheWrite && previous?.connKey === connKey && previous.createdAt
          ? previous.createdAt : beganAt;
        requests.set(key, entry);
        persistSent(key, entry);
        autoAdd(key, entry);
        trimRequests();
        if (!st.session?.generating) schedulePreview(600);
      }
      changed();
    },
  };
}

/** Anthropic (directly or through OpenRouter), and Gemini and Qwen through OpenRouter, cache at explicit breakpoints; others cache prefixes automatically. */
function explicitCaching(profileId: string, model: string): boolean {
  return recognizeCacheRule(profileOf(profileId) ?? {}, model).rule.mode === 'explicit';
}

export type CacheTtl = CachePolicy;

/**
 * How long the provider keeps a request's cache: what the request asked for where it can ask,
 * otherwise what was entered for the connection, otherwise the built-in value.
 */
export function cacheTtl(profileId: string, model: string, retention: LLMRequest['cache_retention']): CacheTtl {
  const p = profileOf(profileId);
  const manual = cmSettings().cache.ttl[profileId];
  return resolveCachePolicy(p ?? {}, { model, cache_retention: retention }, manual);
}

/** The provider's own cache lifetime on this connection as known here, in seconds. */
export const cacheTtlBuiltin = (profileId: string, model: string) => resolveCachePolicy(profileOf(profileId) ?? {}, { model }).seconds;

/** Lifetime of the last request's cache (what it asked for), or of the next request's. */
function cacheLifetime(profileId: string, model: string, last?: SentRequest): number {
  return cacheTtl(profileId, model, last?.request ? last.request.cache_retention : st.session?.config.request.cache_retention).seconds * 1000;
}

/** The chat's last model reply: when it finished and which model wrote it. */
function lastReply(session: ChatSession): { at: number; model: string } | null {
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const m = session.messages[i];
    if (m.is_user || !m.extra?.model) continue;
    const at = Date.parse(String(m.gen_finished ?? m.gen_started ?? ''));
    if (Number.isFinite(at)) return { at, model: String(m.extra.model) };
  }
  return null;
}

/** A request's API for the tooltip: its model, and its connection when that is not the active one. */
const apiName = (e: SentRequest) => (e.profileId === st.settings?.activeProfile ? e.model : `${profileOf(e.profileId)?.name || t('deleted connection')} · ${e.model}`);

export function predictCache(session: ChatSession, snap: PromptSnapshot): CachePrediction {
  const profileId = st.settings?.activeProfile ?? '';
  const model = session.config.request.model || session.config.model;
  const tokenizer = session.config.tokenizerModel ?? getTokenizerModel(model, session.config.api);
  const count = (messages: LLMMessage[]) => countMessagesTokens(messages, tokenizer);
  // the chat's last request; through another API (connection or model) it cached separately and nothing of it is read
  const connKey = requestKey(profileId, model);
  const recorded = requests.get(itemKey(session.charName, session.file));
  const last = recorded?.connKey === connKey ? recorded : undefined;
  const explicit = explicitCaching(profileId, model);
  const policy = cacheTtl(profileId, model, session.config.request.cache_retention);
  // Tools are not part of a preview: the next request is expected to offer the last one's.
  const guide = last ? guideOf(session, last.messages) : [];
  // Built prompts compare, before request hooks: a preview runs none, and what they change in a real
  // request (the same each time) changes the last one alike.
  const next = comparable(session, snap.built ?? snap.messages, guide);
  const before = last ? last.built ?? last.messages : [];
  const p = analyzePrefix(last ? { messages: before, tools: last.tools } : null, { messages: next, tools: last?.tools }, count);
  // native tool definitions come before the messages, in the cached prefix
  const toolTokens = last?.tools?.length ? countTokens(JSON.stringify(last.tools), tokenizer) : 0;
  let hit = p.sharedTokens;
  if (last && explicit) {
    // cached prefixes end at the last request's breakpoints
    const router = ['openrouter', 'alibaba'].includes(policy.service);
    const indices = router ? routerCacheBreakpoints(policy.rule, before) : nativeCacheBreakpoints(policy.rule, before);
    if (router && routerAutoCache(policy.rule)) indices.push(before.length - 1);
    const breakpoint = indices.filter(i => i < p.sharedMessages).at(-1);
    hit = breakpoint === undefined ? 0 : breakpoint + 1 === p.sharedMessages ? p.sharedTokens : count(next.slice(0, breakpoint + 1));
  }
  if (hit) hit += toolTokens;
  const reported = !!(last?.cacheRead || last?.cacheWrite);
  // Kimi's 5m and 1h tiers are independent caches.
  if (last && policy.rule.long === 'moonshot' && policy.seconds !== cacheTtl(profileId, model, last.request?.cache_retention).seconds) hit = 0;
  hit = policy.rule.mode === 'unknown' && policy.from === 'manual' && reported ? hit : cacheablePrefixTokens(hit, policy.rule);
  const available = policy.predictable && policy.rule.mode !== 'none' && (policy.rule.mode !== 'unknown' || (policy.from === 'manual' && reported)) && policy.seconds > 0;
  // name the changed message when the preview maps one to one onto the request
  const block = p.divergeAt >= guide.length && next.length - guide.length === snap.result.messages.length ? snap.result.blocks.find(b => b.message === p.divergeAt - guide.length) : undefined;
  // no record (older than the records kept, cleared, or sent from another browser): the chat's last reply
  const reply = recorded ? null : lastReply(session);
  const replyApi = reply && reply.model !== model ? reply.model : undefined;
  const replied = reply && !replyApi && available ? reply.at : 0;
  const repliedExpiry = replied ? replied + cacheLifetime(profileId, model) : 0;
  const fromChat = !!replied;
  return {
    totalTokens: p.totalTokens + toolTokens, sharedTokens: p.sharedTokens + (p.sharedMessages ? toolTokens : 0), hitTokens: last ? hit : 0, kind: p.kind, divergeAt: p.divergeAt, label: block?.label, role: p.role, diff: p.diff,
    explicit, available,
    lastAt: last?.at ?? (fromChat ? replied : 0),
    expiresAt: last && available ? (policy.refreshOnRead === false ? last.createdAt ?? last.at : last.at) + cacheLifetime(profileId, model, last) : fromChat ? repliedExpiry : 0,
    renewals: last?.renewals ?? 0,
    // explicit caches report what they wrote; automatic ones keep the whole prompt
    cachedBefore: !last ? 0 : last.cacheWrite !== undefined ? (last.cacheRead ?? 0) + last.cacheWrite : last.input ?? 0,
    previousApi: recorded && !last ? apiName(recorded) : replyApi,
    lastHitRate: last?.input ? (last.cacheRead ?? 0) / last.input : null,
  };
}

// ---- cache renewal -------------------------------------------------------------------------------------

export const RENEW_TICK = 5_000;
export let renewing: { key: string; controller: AbortController } | null = null;

/**
 * Where renewal stands for an item. idle: no request of it recorded yet; changed: its connection was
 * edited or removed since; unsupported: the cache lifetime is unknown or reads do not refresh it;
 * stopped: a renewal failed or found the cache gone; unconfirmed: the provider has not reported a
 * cache for it (and that is required); expired; waiting: renews at `at`; renewing.
 */
export type RenewalState = 'idle' | 'changed' | 'unconfirmed' | 'unsupported' | 'stopped' | 'expired' | 'waiting' | 'renewing';
export interface RenewalStatus { state: RenewalState; renewals: number; at?: number; error?: string }

function renewalPlan(key: string, now = Date.now()): RenewalStatus & { entry?: SentRequest } {
  const k = cmSettings().cache.renewal;
  const entry = requests.get(key);
  if (!entry?.request) return { state: 'idle', renewals: 0 };
  const renewals = entry.renewals ?? 0;
  if (renewing?.key === key) return { state: 'renewing', renewals };
  if (requestKey(entry.profileId, entry.model) !== entry.connKey) return { state: 'changed', renewals };
  const policy = cacheTtl(entry.profileId, entry.model, entry.request.cache_retention);
  const unsupported = policy.rule.mode === 'none' ? t('This connection does not use prompt caching')
    : !policy.renewable ? t('This API does not take cache parameters yet')
    : !policy.predictable ? t('The connection\'s extra parameters rewrite messages or tools, so the request cannot be resent as is')
    : policy.refreshOnRead === false ? t('Reads don\'t refresh the cache lifetime, so renewal does nothing')
    : !policy.seconds || (policy.rule.mode === 'unknown' && policy.from !== 'manual') ? t('The cache lifetime is unknown; fill it in for this connection in the cache monitor')
    : '';
  if (unsupported) return { state: 'unsupported', renewals, error: unsupported };
  if (entry.renewOff) return { state: 'stopped', renewals, error: entry.renewError };
  // a renewal of a prompt the provider does not cache pays for all of it
  if (k.requireReported && !(entry.cacheRead || entry.cacheWrite)) return { state: 'unconfirmed', renewals };
  const lifetime = policy.seconds * 1000;
  const expiresAt = entry.at + lifetime;
  if (now >= expiresAt) return { state: 'expired', renewals };
  return { state: 'waiting', renewals, at: expiresAt - Math.min(k.before * 1000, lifetime / 2), entry };
}

/** When an item leaves the list: its retention after it was added. */
const keptUntil = (item: RenewalItem) => item.addedAt + item.retention * 1000;

export interface RenewalEntry {
  key: string;
  auto: boolean;
  character: string;
  chat: string;
  /** of the chat's last request (what a renewal sends again); empty without one */
  connection: string;
  model: string;
  preset: string;
  /** the open chat */
  current: boolean;
  retention: number;
  keptUntil: number;
  status: RenewalStatus;
}

const connectionName = (profileId: string) => profileOf(profileId)?.name ?? profileId;
/** The open chat (what the renewal list and the monitor are keyed by). */
export const currentItemKey = () => currentKey();
/** The open chat with the API and preset it is set to now: a new cache prediction is due when this changes. */
export const currentPredictionKey = () => (st.session ? `${currentKey()}|${requestKey(st.settings?.activeProfile ?? '', st.session.config.request.model || st.session.config.model)}|${st.session.config.presetName}` : '');

/** Connection, model and preset of a chat's last request, for lists. */
const sentWith = (key: string) => {
  const e = requests.get(key);
  return { connection: e ? connectionName(e.profileId) : '', model: e?.model ?? '', preset: e?.preset ?? '' };
};

/** The renewal list, the open chat first, then the most recently added. */
export function renewalEntries(): RenewalEntry[] {
  const now = Date.now(), current = currentItemKey();
  return [...renewalList].sort((a, b) => Number(b[0] === current) - Number(a[0] === current) || b[1].addedAt - a[1].addedAt).map(([key, m]) => {
    const { entry: _entry, ...status } = renewalPlan(key, now);
    return { key, auto: m.auto, character: m.character, chat: m.chat, ...sentWith(key), current: key === current, retention: m.retention, keptUntil: keptUntil(m), status };
  });
}

export interface RenewalCandidate { key: string; character: string; chat: string; connection: string; model: string; preset: string; current: boolean }

/** Chats that can be added: the open one, and those with a recorded request, most recent first. */
export function renewalCandidates(): RenewalCandidate[] {
  const out = new Map<string, RenewalCandidate>();
  const current = currentItemKey();
  if (st.session?.file && current && !renewalList.has(current)) out.set(current, { key: current, character: st.session.charName, chat: st.session.file, ...sentWith(current), current: true });
  for (const [key, e] of [...requests].sort((a, b) => b[1].sentAt - a[1].sentAt)) {
    if (renewalList.has(key) || out.has(key) || !e.chat) continue;
    out.set(key, { key, character: e.character ?? '', chat: e.chat, ...sentWith(key), current: false });
  }
  return [...out.values()];
}

const itemOf = (c: { character: string; chat: string }, auto: boolean): RenewalItem => ({
  addedAt: Date.now(), retention: cmSettings().cache.renewal.retention, auto, character: c.character, chat: c.chat,
});

export function addRenewal(key: string): void {
  const c = renewalCandidates().find(x => x.key === key);
  if (!c || renewalList.size >= cmSettings().cache.renewal.maxItems) return;
  renewalList.set(key, itemOf(c, false));
  persistList();
  changed();
}

export function removeRenewal(key: string): void {
  if (renewing?.key === key) renewing.controller.abort();
  renewalList.delete(key);
  persistList();
  changed();
}

export function setRenewalRetention(key: string, seconds: number): void {
  const item = renewalList.get(key);
  if (!item) return;
  renewalList.set(key, { ...item, retention: seconds });
  persistList();
  changed();
}

// ---- cache monitor ---------------------------------------------------------------------------------------

/**
 * A chat's last request as the cache monitor shows it. warm: within its lifetime; expired;
 * none: this connection does not cache; unknown: how long it keeps is not known.
 */
export interface CacheEntry {
  key: string;
  character: string;
  chat: string;
  preset: string;
  profileId: string;
  connection: string;
  model: string;
  /** the open chat */
  current: boolean;
  /** in the renewal list */
  listed: boolean;
  state: 'warm' | 'expired' | 'none' | 'unknown';
  /** when the chat request was read */
  sentAt: number;
  /** when the provider last read it (the request, or the latest renewal) */
  readAt: number;
  expiresAt: number;
  /** seconds */
  lifetime: number;
  lifetimeFrom: CachePolicy['from'];
  estimated: boolean;
  refreshOnRead: boolean | null;
  rule: { id: string; service: string; mode: string; minTokens: number | null; custom?: 'added' | 'override' };
  /** what the provider reported for the chat request */
  input?: number;
  cacheRead?: number;
  cacheWrite?: number;
  renewals: number;
  renewError?: string;
}

/** Every recorded chat, the open one first, then the most recent. */
export function cacheEntries(): CacheEntry[] {
  const now = Date.now(), current = currentItemKey();
  return [...requests].sort((a, b) => Number(b[0] === current) - Number(a[0] === current) || b[1].sentAt - a[1].sentAt).map(([key, e]) => {
    const policy = cacheTtl(e.profileId, e.model, e.request?.cache_retention);
    const caches = policy.rule.mode !== 'none' && policy.rule.adapterSupported !== false;
    const known = caches && policy.seconds > 0 && (policy.rule.mode !== 'unknown' || policy.from === 'manual');
    const expiresAt = known ? (policy.refreshOnRead === false ? e.createdAt ?? e.at : e.at) + policy.seconds * 1000 : 0;
    return {
      key, character: e.character ?? '', chat: e.chat ?? '', preset: e.preset ?? '', profileId: e.profileId, connection: connectionName(e.profileId), model: e.model,
      current: key === current, listed: renewalList.has(key),
      state: !caches ? 'none' : !known ? 'unknown' : now < expiresAt ? 'warm' : 'expired',
      sentAt: e.sentAt, readAt: e.at, expiresAt, lifetime: policy.seconds, lifetimeFrom: policy.from, estimated: policy.estimated, refreshOnRead: policy.refreshOnRead,
      rule: { id: policy.rule.id, service: policy.rule.service, mode: policy.rule.mode, minTokens: policy.rule.minTokens, custom: policy.rule.custom },
      input: e.input, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite, renewals: e.renewals ?? 0, renewError: e.renewOff ? e.renewError || t('renewal failed') : undefined,
    };
  });
}

/** Forget a chat's last request (and its place in the renewal list). */
export function forgetCacheEntry(key: string): void {
  if (renewing?.key === key) renewing.controller.abort();
  requests.delete(key);
  storeSent(store => store.delete(`req:${key}`));
  if (renewalList.delete(key)) persistList();
  if (!st.session?.generating) schedulePreview(0);
  changed();
}

/**
 * With automatic adding on, a request that can be renewed joins the list; when it is full, the
 * automatically added item that would leave first makes room (items added by hand stay).
 */
function autoAdd(key: string, entry: SentRequest): void {
  const r = cmSettings().cache.renewal;
  if (!r.enabled || !r.autoAdd || renewalList.has(key) || !entry.chat || renewalPlan(key).state === 'unsupported') return;
  if (renewalList.size >= r.maxItems) {
    const oldest = [...renewalList].filter(([, m]) => m.auto).sort((a, b) => keptUntil(a[1]) - keptUntil(b[1]))[0];
    if (!oldest) return;
    renewalList.delete(oldest[0]);
  }
  renewalList.set(key, itemOf({ character: entry.character ?? '', chat: entry.chat }, true));
  persistList();
}

/** Re-send each item's last request when its cache is about to expire (the set time before, at most half its lifetime). */
export async function renewTick(): Promise<void> {
  if (renewing || !cmSettings().cache.renewal.enabled) return;
  const now = Date.now(), current = currentItemKey();
  const due: Array<{ key: string; at: number; entry: SentRequest }> = [];
  let removed = false;
  for (const [key, item] of renewalList) {
    if (now >= keptUntil(item)) {
      renewalList.delete(key);
      removed = true;
      continue;
    }
    const plan = renewalPlan(key, now);
    // a reply being made or a summary being written reads the cache itself
    const busy = (key === current && st.session?.generating) || (!!plan.entry && live.job?.chat === plan.entry.chat);
    if (plan.state === 'waiting' && now >= plan.at! && !busy) due.push({ key, at: plan.at!, entry: plan.entry! });
  }
  if (removed) { persistList(); changed(); }
  for (const d of due.sort((a, b) => a.at - b.at)) {
    if (!cmSettings().cache.renewal.enabled || !renewalList.has(d.key) || requests.get(d.key) !== d.entry) continue;
    await renewCache(d.key, d.entry);
  }
}

async function renewCache(key: string, entry: SentRequest): Promise<void> {
  const beganAt = Date.now();
  const controller = new AbortController();
  renewing = { key, controller };
  changed();
  const effort = entry.request?.reasoning_effort;
  const thinking = !!effort && effort !== 'auto';
  // The same request reads the same cached prefix. One output token is enough; with reasoning the
  // output limit is part of the thinking setup, so it stays and the reply is cut off once it starts.
  // Claude's hour-long cache: only the prefix the next turn reads (its five-minute tail has expired by now)
  const kind = recognizeCacheRule(profileOf(entry.profileId) ?? {}, entry.model).rule.long;
  const long = entry.request?.cache_retention === 'long' && (kind === 'anthropic' || kind === 'openrouter-anthropic');
  const request: LLMRequest = { ...entry.request, messages: long ? renewalMessages(entry.messages) : entry.messages, tools: entry.tools, ...(thinking ? {} : { max_tokens: 1 }) };
  const label = entry.character || entry.chat;
  let read = false, cached: number | undefined;
  try {
    for await (const ev of api.stream(entry.profileId, request, controller.signal, false, { source: 'keepalive', chat: entry.chat, character: entry.character })) {
      if (ev.type === 'error') throw new Error(ev.message);
      if (ev.type === 'usage' && ev.cached !== undefined) cached = ev.cached;
      if ((ev.type === 'usage' && ev.input) || ev.type === 'text' || ev.type === 'reasoning' || ev.type === 'tool_call') read = true;
      if (thinking && read) break;
    }
    if (!read) throw new Error(t('The provider returned nothing'));
    // nothing read from cache: it had expired already and this request wrote a new one
    if (cached === 0) throw new Error(t('No cache was read'));
    if (requests.get(key) === entry) {
      entry.at = beganAt;
      entry.renewals = (entry.renewals ?? 0) + 1;
      persistSent(key, entry);
      if (cmSettings().cache.renewal.notify === 'every') toast('success', t`${label}: ${cached ? t`${t`renewal #${entry.renewals}`}, ${t`read ${cached} tokens`}` : t`renewal #${entry.renewals}`}`, t('Cache renewal'));
    }
  } catch (err) {
    // aborted: a request of the same chat started, which reads the cache itself, or the item was removed
    if (!controller.signal.aborted && requests.get(key) === entry) {
      entry.renewOff = true;
      entry.renewError = (err as Error).message;
      persistSent(key, entry);
      console.warn('[context-manager] cache renewal stopped:', entry.renewError);
      if (cmSettings().cache.renewal.notify !== 'off') toast('warning', t`${label}: ${t`${entry.renewError}; resumes after the next request`}`, t('Cache renewal stopped'));
    }
  } finally {
    controller.abort();
    renewing = null;
    if (!st.session?.generating) schedulePreview(0);
    changed();
  }
}
