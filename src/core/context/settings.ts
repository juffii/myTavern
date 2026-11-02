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

/**
 * Anthropic-style context editing: the results of all but the newest tool records are replaced
 * with a placeholder, a batch at a time so the prompt (and its cache) changes rarely.
 */
export interface ToolClearing {
  enabled: boolean;
  /** clearing starts once the chat history (before clearing) reaches this size */
  trigger: Threshold;
  keep: number;
  batch: number;
  minChars: number;
  placeholder: string;
  /** also long string arguments of the calls (a file written in full) */
  params: boolean;
}

/** Everything a compression preset sets: when, the summary prompt and its variables, where the summary goes, tool result clearing. */
export interface CompressionPreset {
  /** make a summary once the next prompt reaches this (percent / tokens) or this many replies followed the last one */
  prepareAt: Threshold;
  /** apply it once this much followed what it covers */
  applyAfter: Threshold;
  injection: { mode: InjectionMode; role: PromptRole; template: string };
  toolClearing: ToolClearing;
  entries: PromptEntry[];
  /** standing focus instructions ({{instructions}}) */
  instructions: string;
  /** {{target_length}} */
  targetLength: number;
}

export interface PromptPreset extends CompressionPreset {
  id: string;
  name: string;
  builtin?: boolean;
}

export interface CompressionSettings {
  /** apply summaries to prompts */
  enabled: boolean;
  /** make and apply summaries at the thresholds */
  auto: boolean;
  notify: boolean;
  /** dim compressed messages in the chat */
  markChat: boolean;
  api: {
    /** chat: the chat's connection, model and parameters (shares its prompt cache); custom: our own */
    mode: 'chat' | 'custom';
    connection: Required<Omit<InlineConnection, 'keyProfile'>>;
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
  /** the preset in use (edits apply without saving it; `id` is the preset it was loaded from) */
  preset: CompressionPreset & { id: string };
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

/*
 * The summarizing request is the chat's own next request with the instruction after it, so the model
 * sees everything the chat sends: the preset, the character card, the world info and the history.
 * Only the history is replaced by the summary; the rest goes on being sent, so the instructions keep
 * the summary to what happened in the chat. The summary replaces its messages only some time after it
 * was made: the messages that followed stay as they are.
 */

/** Story: the AI writes the novel (narration, a cast, a world); the plot so far, so it can go on. */
const STORY_PROMPT = `[暂停角色扮演：下面的任务不属于剧情，不要续写故事，也不要以任何角色的身份回复。]

你的任务是为以上聊天记录写一份详细的结构化摘要。它会代替较早的聊天记录，让之后的扮演能无缝衔接；预设、角色卡和世界书之后照常发送，不要把其中本来就有的设定抄进摘要，只记录剧情里发生的事和新出现、有变化的内容。提示词里另有变量或状态栏的当前数值时，不必逐项抄写，记下导致变化的事件即可。如果聊天记录开头已有早期剧情的摘要，把它整合进来。

先在 <analysis></analysis> 中按时间顺序简要梳理剧情，确认没有遗漏；再按以下结构输出摘要（没有内容的小节写“无”）：
## 剧情进展
按时间顺序列出关键事件与转折。
## 角色状态
每个重要角色的身份、当前状态、目标，以及与他人关系的变化。
## 世界与设定
剧情中新出现或被确认的地点、势力、规则、物品与数值。
## 未解线索
悬而未决的冲突、伏笔、承诺与计划。
## 当前场景
时间、地点、在场角色、最后发生的动作与对话要点。
## {{user}} 的指示与偏好
{{user}} 在剧情之外明确提出的写作要求、禁忌和偏好，尽量原样保留。

使用与对话相同的语言，摘要不超过 {{target_length}} 字。
{{instructions}}

摘要用 <summary></summary> 包裹。`;

/** Roleplay as a chat: the AI is one character talking with {{user}}; what that character should remember. */
const CHAT_PROMPT = `[暂停角色扮演：下面的任务不属于对话，不要以{{char}}或任何角色的身份回复。]

你的任务是为以上聊天记录写一份记忆摘要。它会代替较早的聊天记录，让{{char}}之后和{{user}}聊天时记得发生过的一切：不忘记{{user}}说过的事，不违背说过的话，关系不倒退。{{char}}的人设和世界书之后照常发送，不要抄进摘要，只记录聊天中发生的事和有变化的地方。如果聊天记录开头已有早期摘要，把它整合进来，仍然成立的保留，过时的改成最新情况。

先在 <analysis></analysis> 中按时间顺序简要梳理对话，确认没有遗漏；再按以下结构输出摘要（没有内容的小节写“无”）：
## 两人的关系
{{char}}与{{user}}现在是什么关系、彼此的称呼、信任与感情到了哪一步；关系变化的关键时刻和原因。
## {{char}}的状态
{{char}}的心情、近况和经历，对{{user}}的看法与态度，说过的心事、秘密和打算。
## {{char}}记得的{{user}}
{{user}}讲给{{char}}的自身经历、喜好、烦恼、身边的人和事，以及{{user}}在对话中做过的事；人名、日期、数字照原样保留。
## 约定与未完的事
两人的承诺和约定、说好以后要做的事、没聊完的话题。
## 最近的对话
最后在聊什么、当时的氛围，最后几句话的要点。
## {{user}} 的指示与偏好
{{user}}在角色之外提出的要求（回复长度、文风、禁忌等），尽量原样保留。

只依据聊天记录，不编造；使用与对话相同的语言，第三人称，摘要不超过 {{target_length}} 字。
{{instructions}}

摘要用 <summary></summary> 包裹。`;

/**
 * Chats where the assistant works with tools (a card writer, a coding helper). After Claude Code's
 * compaction, for myTavern: files are re-read rather than copied, what tool results taught is kept
 * (they may be cleared), and the next step is the user's.
 */
const AGENT_PROMPT = `[暂停当前任务：下面要做的是总结，不要继续执行任务，也不要调用工具。]

你的任务是为以上聊天记录写一份工作摘要。它会代替较早的聊天记录，让之后的工作能无缝接上：不重复做完的事，不推翻定下的决定，不重犯修过的错误。写的时候注意：
- 系统提示词、预设、角色卡和世界书之后照常发送，不要把其中本来就有的内容抄进摘要，只总结聊天记录。
- 文件（角色卡、世界书、预设等）随时可以重新读取：写路径和要点，不抄全文。
- 较早的工具结果之后可能被清理：从中得到、之后还用得上的结论（资料里的规则、检查和试运行的结果、接口的实际行为）写进摘要，注明出处。
- 聊天记录开头如果已有早期摘要，把它整合进来：仍然成立的决定和用户原话原样保留，过时的改成最新状态。

先在 <analysis></analysis> 中按时间顺序简要梳理每一轮（只列要点）：用户要了什么、你做了什么、改了哪些文件、遇到什么问题、怎么解决的、用户有没有纠正你。然后按以下结构输出摘要（没有内容的小节写“无”）：
## 用户的目标
用户要做成什么。
## 用户的要求与纠正
用户每条消息中的要求、纠正和偏好，尽量引用原话；用户否定过的做法写明“不要”。
## 定下的设计
定下来的结构、命名、数据格式和具体取值（变量路径、阈值、枚举值、文件组织方式等）。只写实际定下或实际写进文件的，测试时临时用的输入不算。
## 文件与改动
每个新建、修改、删除或改名的文件：完整路径、作用、改了什么、为什么这样改。
## 已确认的事实
从资料、检查、试运行或工具结果中得到的结论，注明出处（文件路径或工具名）。
## 问题与解决
遇到的错误、原因和最终的修法；试过但放弃的做法及原因。
## 当前进度
写摘要时正在做什么、做到哪一步，引用最近一两条消息的原话说明；还没做完的事，以及在等用户确认或操作的事。
## 下一步
接下来要做什么。必须是用户要求过或同意过的；没有就写“等待用户的新要求”。

只依据聊天记录，不编造；使用与对话相同的语言，摘要不超过 {{target_length}} 字。
{{instructions}}

摘要用 <summary></summary> 包裹。`;

/** The applied agent summary: newer messages follow it, and files are read again rather than trusted from it. */
const AGENT_INJECTION_TEMPLATE = `<context_summary>
本会话较早的 {{message_count}} 条消息已压缩为下面的摘要。摘要之后的消息是原文，写摘要时还没有它们：两者不一致时以后面的消息为准，摘要中的“当前进度”和“下一步”可能已经过时。摘要只记文件的要点，修改文件前重新读取，以实际内容为准。

{{summary}}
</context_summary>`;

export const CONTEXT_ENTRY: PromptEntry = { id: 'context', name: 'Chat context', role: 'system', content: '', enabled: true, marker: true };
const instruction = (content: string): PromptEntry => ({ id: 'instruction', name: 'Summary instructions', role: 'user', content, enabled: true });

export const DEFAULT_INJECTION_TEMPLATE = '<story_summary>\n{{summary}}\n</story_summary>';

const roleplay = (prompt: string): CompressionPreset => ({
  prepareAt: { value: 60, unit: 'percent' },
  applyAfter: { value: 20, unit: 'percent' },
  injection: { mode: 'history', role: 'system', template: DEFAULT_INJECTION_TEMPLATE },
  toolClearing: { enabled: false, trigger: { value: 40, unit: 'percent' }, keep: 3, batch: 3, minChars: 400, placeholder: '[较早的工具结果已清理：{{name}}]', params: false },
  entries: [CONTEXT_ENTRY, instruction(prompt)],
  instructions: '',
  targetLength: 1200,
});

/** One per kind of chat: roleplay written as a story, roleplay as a chat with one character, tool work. The first is the default. */
export const BUILTIN_PROMPTS: PromptPreset[] = [
  { id: 'story', name: 'Story', builtin: true, ...roleplay(STORY_PROMPT) },
  { id: 'chat', name: 'Chat', builtin: true, ...roleplay(CHAT_PROMPT) },
  {
    id: 'agent', name: 'Agent session', builtin: true,
    // tool results (files read, docs) fill an agent's context fastest; they can be fetched again
    prepareAt: { value: 60, unit: 'percent' },
    applyAfter: { value: 20, unit: 'percent' },
    injection: { mode: 'history', role: 'system', template: AGENT_INJECTION_TEMPLATE },
    toolClearing: { enabled: true, trigger: { value: 40, unit: 'percent' }, keep: 5, batch: 5, minChars: 800, placeholder: '[较早的工具结果已清理：{{name}}。需要时重新调用]', params: true },
    entries: [CONTEXT_ENTRY, instruction(AGENT_PROMPT)],
    instructions: '',
    targetLength: 4000,
  },
];
/** A preset's settings without its name, for loading into the settings. */
export const presetBody = ({ id: _id, name: _name, builtin: _builtin, ...body }: PromptPreset): CompressionPreset => structuredClone(body);

export const DEFAULT_SETTINGS: ContextManagerSettings = {
  version: 1,
  occupancy: { hud: true },
  cache: { ttl: {}, renewal: { enabled: false, before: 60, autoAdd: false, maxItems: 3, retention: 1800, requireReported: true, notify: 'failure' } },
  usage: { retentionDays: 0 },
  compression: {
    enabled: true,
    auto: true,
    notify: true,
    markChat: true,
    api: {
      mode: 'chat',
      connection: { name: '', source: 'custom', baseUrl: '', model: '', key: '', postProcessing: 'none', extraHeaders: {}, extraBody: {} },
      maxTokens: 8192, timeout: 300, retries: 1, stream: true, temperature: null, topP: null, topK: null, frequencyPenalty: null, presencePenalty: null, reasoningEffort: '',
    },
    preset: { id: 'story', ...presetBody(BUILTIN_PROMPTS[0]) },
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

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A stored preset over `fallback` (the values it lacks), clamped. */
function normalizePreset(raw: unknown, fallback: CompressionPreset): CompressionPreset {
  const p = merge(fallback, raw);
  p.prepareAt = threshold(p.prepareAt, fallback.prepareAt);
  // making a summary needs at least something to summarize
  if (p.prepareAt.value === 0) p.prepareAt.value = 1;
  p.applyAfter = threshold(p.applyAfter, fallback.applyAfter);
  if (!['history', 'before_main', 'after_main', 'macro'].includes(p.injection.mode)) p.injection.mode = 'history';
  if (!ROLES.includes(p.injection.role)) p.injection.role = 'system';
  const t = p.toolClearing;
  t.trigger = threshold(t.trigger, fallback.toolClearing.trigger);
  t.keep = Math.max(0, Math.round(t.keep) || 0);
  t.batch = Math.max(1, Math.round(t.batch) || 1);
  t.minChars = Math.max(0, Math.round(t.minChars) || 0);
  p.targetLength = Math.max(50, Math.round(p.targetLength) || fallback.targetLength);
  p.entries = isObject(raw) && Array.isArray(raw.entries) ? normalizeEntries(raw.entries) : structuredClone(fallback.entries);
  return p;
}

const builtinOf = (id: unknown) => BUILTIN_PROMPTS.find(b => b.id === id);

export function normalizeSettings(stored: unknown): ContextManagerSettings {
  const s = merge(DEFAULT_SETTINGS, stored);
  const c = s.compression;
  const raw = isObject(stored) ? (stored as any).compression : undefined;
  const id = typeof raw?.preset?.id === 'string' && raw.preset.id ? raw.preset.id : 'story';
  c.preset = { id, ...normalizePreset(raw?.preset, presetBody(builtinOf(id) ?? BUILTIN_PROMPTS[0])) };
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
  s.prompts = s.prompts.flatMap(p => (isObject(p) && typeof p.id === 'string' && typeof p.name === 'string'
    ? [{ id: p.id, name: p.name, ...normalizePreset(p, presetBody(BUILTIN_PROMPTS[0])) }] : []));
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

/** JSON with object keys sorted: the same settings give the same text whatever order they were set in. */
const stableJson = (v: unknown): string => Array.isArray(v) ? `[${v.map(stableJson).join(',')}]`
  : isObject(v) ? `{${Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson(v[k])}`).join(',')}}`
  : JSON.stringify(v);

/** A preset's settings, for comparing with the edited ones (message ids aside). */
export const presetKey = (p: CompressionPreset) => stableJson({
  prepareAt: p.prepareAt, applyAfter: p.applyAfter, injection: p.injection, toolClearing: p.toolClearing,
  entries: p.entries.map(({ id: _id, ...e }) => e), instructions: p.instructions, targetLength: p.targetLength,
});
