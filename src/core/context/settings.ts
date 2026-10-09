/**
 * Context manager settings (`extension_settings.context_manager`): one section per view (context
 * occupancy, usage statistics, compression), the built-in summary prompts and normalization of
 * stored values. Prices live in the server's pricing file (pricing.ts). Compression's own connection
 * is kept here like MVU keeps its extra model's: endpoint, model and key go along with each request.
 *
 * Compression works like Claude Code's compaction, split in two steps so the prompt cache survives
 * both: at the first threshold the chat's own request gets the summary prompt's messages around it
 * and goes to the same model (reading the cached prefix); the summary waits, and replaces the
 * messages it covers only once the second threshold of new messages followed it.
 */

import { COMPLETION_SOURCES, type InlineConnection } from '../llm/connections';

export type ThresholdUnit = 'percent' | 'tokens' | 'rounds';
export type InjectionMode = 'history' | 'before_main' | 'after_main' | 'macro';
export type PromptRole = 'system' | 'user' | 'assistant';

/** percent: of the context window; tokens; rounds: model replies */
export interface Threshold {
  value: number;
  unit: ThresholdUnit;
}

/** One message of the summary prompt, or the marker where the chat's request goes. */
export interface PromptEntry {
  id: string;
  name: string;
  role: PromptRole;
  content: string;
  enabled: boolean;
  /** the chat's request (everything the chat would send) */
  marker?: boolean;
}

export interface PromptPreset {
  id: string;
  name: string;
  entries: PromptEntry[];
  builtin?: boolean;
}

export interface CompressionSettings {
  /** apply summaries to prompts */
  enabled: boolean;
  /** make and apply summaries at the thresholds */
  auto: boolean;
  /** make a summary once the next prompt reaches this (percent / tokens) or this many replies followed the last one */
  prepareAt: Threshold;
  /** apply it once this much followed what it covers */
  applyAfter: Threshold;
  notify: boolean;
  /** dim compressed messages in the chat */
  markChat: boolean;
  injection: { mode: InjectionMode; role: PromptRole; template: string };
  /**
   * Anthropic-style context editing: the results of all but the newest tool records are replaced
   * with a placeholder, a batch at a time so the prompt (and its cache) changes rarely.
   */
  toolClearing: { enabled: boolean; keep: number; batch: number; minChars: number; placeholder: string };
  api: {
    /** chat: the chat's connection, model and parameters (shares its prompt cache); custom: our own */
    mode: 'chat' | 'custom';
    connection: Required<InlineConnection>;
    maxTokens: number;
    timeout: number;
    retries: number;
    stream: boolean;
    /** the custom connection's parameters; null / '' = not sent */
    temperature: number | null;
    topP: number | null;
    topK: number | null;
    frequencyPenalty: number | null;
    presencePenalty: number | null;
    reasoningEffort: string;
  };
  prompt: { id: string; entries: PromptEntry[]; instructions: string; targetLength: number };
}

export type RenewalNotify = 'off' | 'failure' | 'every';

export interface CacheRenewalSettings {
  enabled: boolean;
  /** seconds before the expiry (at most half the lifetime) */
  before: number;
  /** requests join the renewal list by themselves (otherwise only by hand) */
  autoAdd: boolean;
  /** items in the renewal list */
  maxItems: number;
  /** seconds a new item stays in the list after being added (each item can change its own) */
  retention: number;
  /** renew only once the provider reported reading or writing a cache for the request */
  requireReported: boolean;
  notify: RenewalNotify;
}

export interface ContextManagerSettings {
  version: 1;
  occupancy: {
    /** status bar above the input */
    hud: boolean;
  };
  cache: {
    /**
     * Cache lifetime in seconds per connection profile, for connections whose requests cannot set one
     * (where they can, the request's `cache_retention` decides); absent = the built-in guess.
     */
    ttl: Record<string, number>;
    /** cache renewal: re-send the chat's last request shortly before its cache expires */
    renewal: CacheRenewalSettings;
  };
  usage: {
    /** ledger retention in days; 0 = forever */
    retentionDays: number;
  };
  compression: CompressionSettings;
  /** user prompt presets (built-ins are not stored) */
  prompts: PromptPreset[];
}

const STORY_PROMPT = `[暂停角色扮演：下面的任务不属于剧情，不要续写故事，也不要以任何角色的身份回复。]

请为以上全部对话写一份记忆摘要。它将代替较早的聊天记录，供之后继续扮演时参考，所以必须完整、准确。
如果对话开头已有早期剧情的摘要，把它与之后的内容整合成一份完整的新摘要：其中仍然成立的信息必须保留，过时的状态更新为最新情况。

要求：
- 按时间顺序记录推动剧情的关键事件、决定与结果，保留因果关系。
- 记录{{char}}、{{user}}及其他角色的身份、状态、关系与情绪变化，以及重要的承诺、秘密和约定。
- 保留专有名词：人名、地名、物品、能力、数值和时间线索。
- 列出尚未解决的冲突、伏笔与目标。
- 最后一段写明当前场景：时间、地点、在场角色、正在进行的动作和最后几句对话的要点。
- 只依据对话内容，不编造、不评价；使用与对话相同的语言，第三人称，不超过 {{target_length}} 字。
{{instructions}}

只输出摘要正文，用 <summary></summary> 包裹。`;

const STRUCTURED_PROMPT = `[暂停角色扮演：下面的任务不属于剧情，不要续写故事，也不要以任何角色的身份回复。]

你的任务是为以上全部对话写一份详细的结构化摘要，用来代替较早的聊天记录，让之后的扮演能无缝衔接。如果对话开头已有早期剧情的摘要，把它整合进来。

先在 <analysis></analysis> 中按时间顺序梳理对话，确认没有遗漏；再按以下结构输出摘要（没有内容的小节写“无”）：
## 剧情进展
按时间顺序列出关键事件与转折。
## 角色状态
每个重要角色的身份、当前状态、目标，以及与他人关系的变化。
## 世界与设定
出现或被确认的地点、势力、规则、物品与数值。
## 未解线索
悬而未决的冲突、伏笔、承诺与计划。
## 当前场景
时间、地点、在场角色、最后发生的动作与对话要点。
## {{user}} 的指示与偏好
{{user}} 明确提出的写作要求、禁忌和偏好，尽量原样保留。

使用与对话相同的语言，摘要不超过 {{target_length}} 字。
{{instructions}}

摘要用 <summary></summary> 包裹。`;

const CONCISE_PROMPT = `[暂停角色扮演：下面的任务不属于剧情，不要续写。]

用不超过 {{target_length}} 字的要点列表，概括以上全部对话中对后续剧情有用的事实：关键事件、人物状态与关系、重要物品与约定、当前场景。如果开头已有早期摘要，把它合并进来。使用与对话相同的语言。
{{instructions}}

只输出要点列表，用 <summary></summary> 包裹。`;

export const CONTEXT_ENTRY: PromptEntry = { id: 'context', name: '对话上下文', role: 'system', content: '', enabled: true, marker: true };
const instruction = (content: string): PromptEntry => ({ id: 'instruction', name: '总结指令', role: 'user', content, enabled: true });
const prefill: PromptEntry = { id: 'prefill', name: '回复开头（预填充）', role: 'assistant', content: '<summary>', enabled: false };

export const BUILTIN_PROMPTS: PromptPreset[] = [
  { id: 'story', name: '剧情记忆（角色扮演）', entries: [CONTEXT_ENTRY, instruction(STORY_PROMPT), prefill], builtin: true },
  { id: 'structured', name: '结构化摘要（Claude Code 风格）', entries: [CONTEXT_ENTRY, instruction(STRUCTURED_PROMPT)], builtin: true },
  { id: 'concise', name: '精简要点', entries: [CONTEXT_ENTRY, instruction(CONCISE_PROMPT), prefill], builtin: true },
];

export const DEFAULT_INJECTION_TEMPLATE = '<story_summary>\n{{summary}}\n</story_summary>';

export const DEFAULT_SETTINGS: ContextManagerSettings = {
  version: 1,
  occupancy: { hud: true },
  cache: { ttl: {}, renewal: { enabled: false, before: 60, autoAdd: false, maxItems: 3, retention: 1800, requireReported: true, notify: 'failure' } },
  usage: { retentionDays: 0 },
  compression: {
    enabled: true,
    auto: true,
    prepareAt: { value: 60, unit: 'percent' },
    applyAfter: { value: 20, unit: 'percent' },
    notify: true,
    markChat: true,
    injection: { mode: 'history', role: 'system', template: DEFAULT_INJECTION_TEMPLATE },
    toolClearing: { enabled: false, keep: 3, batch: 3, minChars: 400, placeholder: '[较早的工具结果已清理：{{name}}]' },
    api: {
      mode: 'chat',
      connection: { name: '', source: 'custom', baseUrl: '', model: '', key: '', postProcessing: 'none', extraHeaders: {}, extraBody: {} },
      maxTokens: 4096, timeout: 300, retries: 1, stream: true, temperature: null, topP: null, topK: null, frequencyPenalty: null, presencePenalty: null, reasoningEffort: '',
    },
    prompt: { id: 'story', entries: structuredClone(BUILTIN_PROMPTS[0].entries), instructions: '', targetLength: 1200 },
  },
  prompts: [],
};

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Stored values over the defaults (one level into each section), dropping values of the wrong type. */
function merge<T>(defaults: T, stored: unknown): T {
  if (!isObject(stored)) return structuredClone(defaults);
  const out: Record<string, any> = structuredClone(defaults as any);
  for (const [key, def] of Object.entries(defaults as Record<string, unknown>)) {
    const value = stored[key];
    if (value === undefined) continue;
    if (isObject(def)) out[key] = merge(def, value);
    else if (Array.isArray(def)) { if (Array.isArray(value)) out[key] = structuredClone(value); }
    else if (def === null || typeof value === typeof def) out[key] = value;
  }
  return out as T;
}

const UNITS: ThresholdUnit[] = ['percent', 'tokens', 'rounds'];
const ROLES: PromptRole[] = ['system', 'user', 'assistant'];
const POST_PROCESSING = ['none', 'merge', 'semi', 'strict', 'single', 'merge_tools', 'semi_tools', 'strict_tools'];

function threshold(t: Threshold, fallback: Threshold): Threshold {
  const unit = UNITS.includes(t.unit) ? t.unit : fallback.unit;
  const value = Math.max(0, Number(t.value) || 0);
  return { unit, value: unit === 'percent' ? Math.min(100, value) : Math.round(value) };
}

/** Prompt messages with unique ids and exactly one context marker (first, when it was missing). */
export function normalizeEntries(list: unknown): PromptEntry[] {
  const out: PromptEntry[] = [];
  for (const e of Array.isArray(list) ? list : []) {
    if (!isObject(e)) continue;
    const marker = !!e.marker;
    if (marker && out.some(x => x.marker)) continue;
    let id = typeof e.id === 'string' && e.id ? e.id : `entry-${out.length}`;
    while (out.some(x => x.id === id)) id += '-1';
    out.push({
      id, name: typeof e.name === 'string' ? e.name : '', role: ROLES.includes(e.role) ? e.role : 'system',
      content: marker ? '' : typeof e.content === 'string' ? e.content : '', enabled: marker || e.enabled !== false, ...(marker ? { marker: true } : {}),
    });
  }
  if (!out.some(x => x.marker)) out.unshift(structuredClone(CONTEXT_ENTRY));
  return out;
}

/** The first version's single instruction: the chat's request, then the instruction. */
const fromText = (text: unknown, role: unknown): PromptEntry[] | null =>
  typeof text === 'string' && text.trim() ? [structuredClone(CONTEXT_ENTRY), { ...instruction(text), role: role === 'system' ? 'system' : 'user' }] : null;

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normalizeSettings(stored: unknown): ContextManagerSettings {
  const s = merge(DEFAULT_SETTINGS, stored);
  const c = s.compression;
  const raw = isObject(stored) ? (stored as any).compression : undefined;
  c.prepareAt = threshold(c.prepareAt, DEFAULT_SETTINGS.compression.prepareAt);
  // making a summary needs at least something to summarize
  if (c.prepareAt.value === 0) c.prepareAt.value = 1;
  c.applyAfter = threshold(c.applyAfter, DEFAULT_SETTINGS.compression.applyAfter);
  if (!['history', 'before_main', 'after_main', 'macro'].includes(c.injection.mode)) c.injection.mode = 'history';
  if (!ROLES.includes(c.injection.role)) c.injection.role = 'system';
  const t = c.toolClearing;
  t.keep = Math.max(0, Math.round(t.keep) || 0);
  t.batch = Math.max(1, Math.round(t.batch) || 1);
  t.minChars = Math.max(0, Math.round(t.minChars) || 0);
  const api = c.api;
  if (api.mode !== 'custom') api.mode = 'chat';
  const conn = api.connection;
  if (!COMPLETION_SOURCES.some(x => x.id === conn.source)) conn.source = 'custom';
  if (!POST_PROCESSING.includes(conn.postProcessing)) conn.postProcessing = 'none';
  // free-form maps (the merge keeps only keys the defaults have)
  const headers = raw?.api?.connection?.extraHeaders, body = raw?.api?.connection?.extraBody;
  conn.extraHeaders = Object.fromEntries(Object.entries(isObject(headers) ? headers : {}).filter(([, v]) => typeof v === 'string')) as Record<string, string>;
  conn.extraBody = isObject(body) ? structuredClone(body) : {};
  for (const key of ['temperature', 'topP', 'topK', 'frequencyPenalty', 'presencePenalty'] as const) api[key] = num(raw?.api?.[key]);
  api.maxTokens = Math.max(256, Math.round(api.maxTokens) || DEFAULT_SETTINGS.compression.api.maxTokens);
  api.timeout = Math.max(10, Math.round(api.timeout) || DEFAULT_SETTINGS.compression.api.timeout);
  api.retries = Math.min(5, Math.max(0, Math.round(api.retries) || 0));
  c.prompt.targetLength = Math.max(50, Math.round(c.prompt.targetLength) || DEFAULT_SETTINGS.compression.prompt.targetLength);
  c.prompt.entries = raw?.prompt?.entries ? normalizeEntries(raw.prompt.entries) : fromText(raw?.prompt?.text, raw?.prompt?.role) ?? structuredClone(BUILTIN_PROMPTS[0].entries);
  for (const key of ['profileId', 'model'] as const) delete (api as any)[key];
  delete (c.prompt as any).text;
  delete (c.prompt as any).role;
  s.prompts = s.prompts.flatMap(p => {
    if (!isObject(p) || typeof p.id !== 'string' || typeof p.name !== 'string') return [];
    const entries = Array.isArray(p.entries) ? normalizeEntries(p.entries) : fromText((p as any).text, 'user');
    return entries ? [{ id: p.id, name: p.name, entries }] : [];
  });
  const ttl = isObject(stored) ? (stored as any).cache?.ttl : undefined;
  s.cache.ttl = isObject(ttl) ? Object.fromEntries(Object.entries(ttl).flatMap(([id, v]) => (Number(v) > 0 ? [[id, Math.max(30, Math.round(Number(v)))]] : []))) : {};
  const r = s.cache.renewal;
  r.before = Math.min(3600, Math.max(5, Math.round(Number(r.before) || 60)));
  r.maxItems = Math.min(20, Math.max(1, Math.round(Number(r.maxItems) || 3)));
  r.retention = Math.min(86400, Math.max(60, Math.round(Number(r.retention) || 1800)));
  if (!['off', 'failure', 'every'].includes(r.notify)) r.notify = 'failure';
  s.usage.retentionDays = Math.max(0, Math.round(Number(s.usage.retentionDays) || 0));
  return s;
}

export function allPrompts(s: ContextManagerSettings): PromptPreset[] {
  return [...BUILTIN_PROMPTS, ...s.prompts.filter(p => !BUILTIN_PROMPTS.some(b => b.id === p.id))];
}

/** The prompt's messages as stored in a preset, for comparing with the edited ones. */
export const entriesKey = (entries: PromptEntry[]) => JSON.stringify(entries.map(({ id: _id, ...e }) => e));
