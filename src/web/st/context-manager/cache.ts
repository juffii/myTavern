/**
 * Request tracking and cache prediction: the last request of each chat, connection, model and preset
 * (kept across reloads), what the next one is expected to read from cache, renewal of caches about
 * to expire, and the cache monitor.
 */
import { api, type StreamStart } from '../../api';
import { st } from '../state';
import type { ChatSession, PromptSnapshot } from '@core/session';
import type { LLMMessage, LLMRequest, LLMStreamEvent } from '@core/llm/types';
import { countMessagesTokens, getTokenizerModel } from '@core/tokens';
import { postProcess } from '@core/prompt/postprocess';
import { analyzePrefix, hashString, type PrefixKind, type TextDiff } from '@core/context/cache';
import { cacheablePrefixTokens, nativeCacheBreakpoints, recognizeCacheRule, resolveCachePolicy, routerCacheBreakpoints, type CachePolicy } from '@core/context/cache-rules';
import { changed, cmSettings, live, toast } from './core';
import { schedulePreview } from './preview';

/** The last request of a chat on a connection, model and preset: the prefix the provider may have cached for it. */
interface SentRequest {
  messages: LLMMessage[];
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

/** Expected cache use of the next request, from comparing it with the last one of the same chat, connection, model and preset. */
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
  /** last request; 0 = none of this chat on this connection, model and preset yet */
  lastAt: number;
  expiresAt: number;
  /** cache hit rate the provider reported for the last request */
  lastHitRate: number | null;
  /** times the cache was renewed since the last request */
  renewals: number;
}

/**
 * What a cache belongs to: the chat, the connection and model, and the preset. Each combination
 * sends its own prompt, so each keeps (and is renewed as) its own cache.
 */
const itemKey = (character: string | undefined, chat: string | undefined, connKey: string, preset: string | undefined) => `${character ?? ''}/${chat ?? ''}|${connKey}|${preset ?? ''}`;

/** The last request of each combination, by `itemKey`. */
const requests = new Map<string, SentRequest>();

/** A cache kept warm by renewal. */
interface RenewalItem {
  addedAt: number;
  /** seconds kept after being added */
  retention: number;
  /** added by itself after a request */
  auto: boolean;
  character: string;
  chat: string;
  profileId: string;
  model: string;
  preset: string;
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

const isItem = (m: any): m is RenewalItem => typeof m?.addedAt === 'number' && typeof m.retention === 'number' && typeof m.chat === 'string' && typeof m.profileId === 'string';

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
          for (const [k, m] of Object.entries(cursor.value ?? {})) if (!renewalList.has(k) && isItem(m)) { renewalList.set(k, m); restored = true; }
        } else if (key.startsWith('req:')) {
          const entry = cursor.value as SentRequest;
          if (!entry?.at || !entry.connKey || Date.now() - entry.at > SENT_MAX_AGE) cursor.delete();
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

/** The open chat's combination on this connection and model. */
const currentKey = (profileId: string, model: string) => (st.session ? itemKey(st.session.charName, st.session.file, requestKey(profileId, model), st.session.config.presetName) : '');

export function observe(start: StreamStart) {
  const source = start.meta.source ?? 'chat';
  const profile = profileOf(start.profileId);
  const model = start.request.model || profile?.model || '';
  const connKey = requestKey(start.profileId, model);
  const preset = st.session?.config.presetName;
  const key = itemKey(start.meta.character, start.meta.chat, connKey, preset);
  const { messages, tools, ...request } = start.request;
  const entry: SentRequest = { messages, tools, request, profileId: start.profileId, model, connKey, chat: start.meta.chat, character: start.meta.character, preset, sentAt: 0, at: 0 };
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
        entry.createdAt = policy.refreshOnRead === false && entry.cacheRead && !entry.cacheWrite && previous?.createdAt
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

export function predictCache(session: ChatSession, snap: PromptSnapshot): CachePrediction {
  const profileId = st.settings?.activeProfile ?? '';
  const model = session.config.request.model || session.config.model;
  const tokenizer = session.config.tokenizerModel ?? getTokenizerModel(model, session.config.api);
  const count = (messages: LLMMessage[]) => countMessagesTokens(messages, tokenizer);
  const next = postProcess(snap.messages, session.config.postProcessing, { charName: session.charName, userName: session.config.userName }, true);
  // only this chat's own request on this connection, model and preset: another one's cache is not counted
  const last = requests.get(currentKey(profileId, model));
  const explicit = explicitCaching(profileId, model);
  const policy = cacheTtl(profileId, model, session.config.request.cache_retention);
  // tools are not part of a preview; compare messages only
  const p = analyzePrefix(last ? { messages: last.messages, tools: last.tools } : null, { messages: next, tools: last?.tools }, count);
  let hit = p.sharedTokens;
  if (last && explicit) {
    // cached prefixes end at the last request's breakpoints
    const indices = ['openrouter', 'alibaba'].includes(policy.service) ? routerCacheBreakpoints(policy.rule, last.messages) : nativeCacheBreakpoints(policy.rule, last.messages);
    const breakpoint = indices.filter(i => i < p.sharedMessages).at(-1);
    hit = breakpoint === undefined ? 0 : breakpoint + 1 === p.sharedMessages ? p.sharedTokens : count(next.slice(0, breakpoint + 1));
  }
  const reported = !!(last?.cacheRead || last?.cacheWrite);
  // Kimi's 5m and 1h tiers are independent caches.
  if (last && policy.rule.long === 'moonshot' && policy.seconds !== cacheTtl(profileId, model, last.request?.cache_retention).seconds) hit = 0;
  hit = policy.rule.mode === 'unknown' && policy.from === 'manual' && reported ? hit : cacheablePrefixTokens(hit, policy.rule);
  const available = policy.predictable && policy.rule.mode !== 'none' && (policy.rule.mode !== 'unknown' || (policy.from === 'manual' && reported)) && policy.seconds > 0;
  // name the changed message when the preview maps one to one onto the request
  const block = p.divergeAt >= 0 && next.length === snap.result.messages.length ? snap.result.blocks.find(b => b.message === p.divergeAt) : undefined;
  return {
    totalTokens: p.totalTokens, sharedTokens: p.sharedTokens, hitTokens: last ? hit : 0, kind: p.kind, divergeAt: p.divergeAt, label: block?.label, role: p.role, diff: p.diff,
    explicit, available, lastAt: last?.at ?? 0, expiresAt: last && available ? (policy.refreshOnRead === false ? last.createdAt ?? last.at : last.at) + cacheLifetime(profileId, model, last) : 0, renewals: last?.renewals ?? 0,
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
  if (!policy.renewable || !policy.predictable || !policy.seconds || policy.rule.mode === 'none' || policy.refreshOnRead === false || (policy.rule.mode === 'unknown' && policy.from !== 'manual')) return { state: 'unsupported', renewals };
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
  connection: string;
  model: string;
  preset: string;
  /** the open chat with the current connection, model and preset */
  current: boolean;
  retention: number;
  keptUntil: number;
  status: RenewalStatus;
}

const connectionName = (profileId: string) => profileOf(profileId)?.name ?? profileId;
export const currentItemKey = () => (st.session ? currentKey(st.settings?.activeProfile ?? '', st.session.config.request.model || st.session.config.model) : '');

/** The renewal list, the current combination first, then the most recently added. */
export function renewalEntries(): RenewalEntry[] {
  const now = Date.now(), current = currentItemKey();
  return [...renewalList].sort((a, b) => Number(b[0] === current) - Number(a[0] === current) || b[1].addedAt - a[1].addedAt).map(([key, m]) => {
    const { entry: _entry, ...status } = renewalPlan(key, now);
    return {
      key, auto: m.auto, character: m.character, chat: m.chat, connection: connectionName(m.profileId), model: m.model, preset: m.preset,
      current: key === current, retention: m.retention, keptUntil: keptUntil(m), status,
    };
  });
}

export interface RenewalCandidate { key: string; character: string; chat: string; connection: string; model: string; preset: string; current: boolean }

/** What can be added: the open chat as it is set up now, and recent requests, most recent first. */
export function renewalCandidates(): RenewalCandidate[] {
  const out = new Map<string, RenewalCandidate>();
  const current = currentItemKey();
  if (st.session?.file && current && !renewalList.has(current)) {
    const profileId = st.settings?.activeProfile ?? '';
    out.set(current, { key: current, character: st.session.charName, chat: st.session.file, connection: connectionName(profileId), model: st.session.config.request.model || st.session.config.model, preset: st.session.config.presetName, current: true });
  }
  for (const [key, e] of [...requests].sort((a, b) => b[1].sentAt - a[1].sentAt)) {
    if (renewalList.has(key) || out.has(key) || !e.chat) continue;
    out.set(key, { key, character: e.character ?? '', chat: e.chat, connection: connectionName(e.profileId), model: e.model, preset: e.preset ?? '', current: false });
  }
  return [...out.values()];
}

const itemOf = (c: Omit<RenewalCandidate, 'key' | 'current' | 'connection'> & { profileId: string }, auto: boolean): RenewalItem => ({
  addedAt: Date.now(), retention: cmSettings().cache.renewal.retention, auto, character: c.character, chat: c.chat, profileId: c.profileId, model: c.model, preset: c.preset,
});

export function addRenewal(key: string): void {
  const c = renewalCandidates().find(x => x.key === key);
  if (!c || renewalList.size >= cmSettings().cache.renewal.maxItems) return;
  const profileId = requests.get(key)?.profileId ?? st.settings?.activeProfile ?? '';
  renewalList.set(key, itemOf({ ...c, profileId }, false));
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
 * One recorded combination as the cache monitor shows it. warm: within its lifetime; expired;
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
  /** the open chat with the current connection, model and preset */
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

/** Every recorded combination, the open one first, then the most recent. */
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
      input: e.input, cacheRead: e.cacheRead, cacheWrite: e.cacheWrite, renewals: e.renewals ?? 0, renewError: e.renewOff ? e.renewError || '续期失败' : undefined,
    };
  });
}

/** Forget a combination's last request (and its place in the renewal list). */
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
  renewalList.set(key, itemOf({ character: entry.character ?? '', chat: entry.chat, profileId: entry.profileId, model: entry.model, preset: entry.preset ?? '' }, true));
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
  const request: LLMRequest = { ...entry.request, messages: entry.messages, tools: entry.tools, ...(thinking ? {} : { max_tokens: 1 }) };
  const label = entry.character || entry.chat;
  let read = false, cached: number | undefined;
  try {
    for await (const ev of api.stream(entry.profileId, request, controller.signal, false, { source: 'keepalive', chat: entry.chat, character: entry.character })) {
      if (ev.type === 'error') throw new Error(ev.message);
      if (ev.type === 'usage' && ev.cached !== undefined) cached = ev.cached;
      if ((ev.type === 'usage' && ev.input) || ev.type === 'text' || ev.type === 'reasoning' || ev.type === 'tool_call') read = true;
      if (thinking && read) break;
    }
    if (!read) throw new Error('服务商没有返回内容');
    // nothing read from cache: it had expired already and this request wrote a new one
    if (cached === 0) throw new Error('未读到缓存');
    if (requests.get(key) === entry) {
      entry.at = beganAt;
      entry.renewals = (entry.renewals ?? 0) + 1;
      persistSent(key, entry);
      if (cmSettings().cache.renewal.notify === 'every') toast('success', `${label}：第 ${entry.renewals} 次${cached ? `，读取 ${cached} tokens` : ''}`, '缓存续期');
    }
  } catch (err) {
    // aborted: a request of the same chat started, which reads the cache itself, or the item was removed
    if (!controller.signal.aborted && requests.get(key) === entry) {
      entry.renewOff = true;
      entry.renewError = (err as Error).message;
      persistSent(key, entry);
      console.warn('[context-manager] cache renewal stopped:', entry.renewError);
      if (cmSettings().cache.renewal.notify !== 'off') toast('warning', `${label}：${entry.renewError}，下次请求后恢复`, '缓存续期已停止');
    }
  } finally {
    controller.abort();
    renewing = null;
    if (!st.session?.generating) schedulePreview(0);
    changed();
  }
}
