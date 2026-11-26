/**
 * Token usage records (the server's ledger of every proxied request) and their aggregation.
 * `input` is the whole prompt as the provider counts it, cached tokens included; `cacheRead` and
 * `cacheWrite` are parts of it. Costs come from the pricing file (pricing.ts).
 */
import { cacheSavings, costOf, type PricingFile } from './pricing';

export type UsageStatus = 'ok' | 'error' | 'aborted';

export interface UsageRecord {
  id: string;
  /** request start (ms) */
  t: number;
  /** chat, impersonate, quiet, script, extension, compress, test, st-api */
  source: string;
  profileId?: string;
  profile?: string;
  /** the profile's API source (ST chat_completion_source) or protocol */
  provider?: string;
  /** connection service (core/llm/connection-id.ts) and endpoint host, which pick the price list */
  service?: string;
  host?: string;
  /** model requested */
  model: string;
  /** model the provider says answered */
  responseModel?: string;
  chat?: string;
  character?: string;
  input: number;
  output: number;
  /** reasoning tokens, part of `output` where the provider reports them */
  reasoning?: number;
  cacheRead: number;
  cacheWrite: number;
  /** the part of `cacheWrite` written at Anthropic's 1h lifetime (priced by the cache rule tables) */
  cacheWriteLong?: number;
  /** cost the provider reported, in USD (OpenRouter) */
  cost?: number;
  /** ms to the first streamed token */
  ttft?: number;
  /** ms */
  duration: number;
  status: UsageStatus;
  error?: string;
  finish?: string;
}

export const SOURCE_LABELS: Record<string, string> = {
  chat: 'Chat generation',
  impersonate: 'Impersonation',
  quiet: 'Quiet generation',
  script: 'Script request',
  extension: 'Extension request',
  compress: 'Context compression',
  vectors: 'Vector Storage summary',
  keepalive: 'Cache renewal',
  test: 'Connection test',
  tab: 'Tool tab',
  // older records
  play: 'Tool tab',
  playtest: 'Tool tab',
  'st-api': 'ST API',
};

export const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s;
/** The model a record is shown under: the one that answered. */
export const shownModel = (r: Pick<UsageRecord, 'model' | 'responseModel'>) => r.responseModel || r.model || '(unknown)';

export interface UsageTotals {
  requests: number;
  errors: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  /** requests with tokens but no price */
  unpriced: number;
  savings: number;
  /** cache read / input */
  hitRate: number | null;
  ttft: number | null;
  duration: number | null;
  /** output tokens per second of generation time (after the first token) */
  speed: number | null;
}

export const emptyTotals = (): UsageTotals => ({ requests: 0, errors: 0, input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, cost: 0, unpriced: 0, savings: 0, hitRate: null, ttft: null, duration: null, speed: null });

/** Output tokens per second after the first token; null without timing. */
export function speedOf(r: Pick<UsageRecord, 'ttft' | 'output' | 'duration'>): number | null {
  return r.ttft !== undefined && r.output > 0 && r.duration > r.ttft ? (r.output / (r.duration - r.ttft)) * 1000 : null;
}

export function totals(records: UsageRecord[], pricing: PricingFile): UsageTotals {
  const t = emptyTotals();
  let ttftSum = 0, ttftN = 0, durSum = 0, genMs = 0, genTokens = 0;
  for (const r of records) {
    t.requests++;
    if (r.status === 'error') t.errors++;
    t.input += r.input; t.output += r.output; t.reasoning += r.reasoning ?? 0; t.cacheRead += r.cacheRead; t.cacheWrite += r.cacheWrite;
    const c = costOf(r, pricing);
    if (c) t.cost += c.value;
    else if (r.input || r.output) t.unpriced++;
    t.savings += cacheSavings(r, pricing);
    if (r.ttft !== undefined) { ttftSum += r.ttft; ttftN++; }
    durSum += r.duration;
    if (speedOf(r) !== null) { genMs += r.duration - r.ttft!; genTokens += r.output; }
  }
  t.hitRate = t.input ? t.cacheRead / t.input : null;
  t.ttft = ttftN ? ttftSum / ttftN : null;
  t.duration = t.requests ? durSum / t.requests : null;
  t.speed = genMs ? (genTokens / genMs) * 1000 : null;
  return t;
}

export function groupUsage(records: UsageRecord[], key: (r: UsageRecord) => string, pricing: PricingFile): Array<{ key: string; totals: UsageTotals; records: UsageRecord[] }> {
  const groups = new Map<string, UsageRecord[]>();
  for (const r of records) {
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  return [...groups].map(([k, list]) => ({ key: k, totals: totals(list, pricing), records: list }));
}

export function dayKey(t: number): string {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export type BucketUnit = 'hour' | 'day' | 'week' | 'month';

export interface Bucket {
  start: number;
  end: number;
  label: string;
  records: UsageRecord[];
}

/** The unit that gives a readable number of columns for a span. */
export function bucketUnit(span: number): BucketUnit {
  const day = 86400000;
  return span <= 2 * day ? 'hour' : span <= 100 * day ? 'day' : span <= 400 * day ? 'week' : 'month';
}

function floor(t: number, unit: BucketUnit): Date {
  const d = new Date(t);
  d.setMinutes(0, 0, 0);
  if (unit !== 'hour') d.setHours(0);
  if (unit === 'week') d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  if (unit === 'month') d.setDate(1);
  return d;
}

function advance(d: Date, unit: BucketUnit): void {
  if (unit === 'hour') d.setHours(d.getHours() + 1);
  else if (unit === 'day') d.setDate(d.getDate() + 1);
  else if (unit === 'week') d.setDate(d.getDate() + 7);
  else d.setMonth(d.getMonth() + 1);
}

const pad = (n: number) => String(n).padStart(2, '0');
const labelOf = (d: Date, unit: BucketUnit) => unit === 'hour' ? `${pad(d.getHours())}:00` : unit === 'month' ? `${d.getFullYear()}-${pad(d.getMonth() + 1)}` : `${d.getMonth() + 1}/${d.getDate()}`;

/** Consecutive buckets from `from` to `to`, empty ones included; records outside are dropped. */
export function bucketize(records: UsageRecord[], from: number, to: number, unit: BucketUnit): Bucket[] {
  const out: Bucket[] = [];
  const d = floor(from, unit);
  for (let guard = 0; d.getTime() <= to && guard < 2000; guard++) {
    const start = d.getTime();
    advance(d, unit);
    out.push({ start, end: d.getTime(), label: labelOf(new Date(start), unit), records: [] });
  }
  let i = 0;
  for (const r of [...records].sort((a, b) => a.t - b.t)) {
    while (i < out.length && r.t >= out[i].end) i++;
    if (i >= out.length) break;
    if (r.t >= out[i].start) out[i].records.push(r);
  }
  return out;
}

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? '' : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCSV(records: UsageRecord[], pricing: PricingFile): string {
  const head = ['time', 'source', 'profile', 'provider', 'model', 'response_model', 'character', 'chat', 'input', 'cache_read', 'cache_write', 'output', 'reasoning', 'cost', 'cost_reported', 'ttft_ms', 'duration_ms', 'status', 'finish', 'error'];
  const rows = records.map(r => {
    const c = costOf(r, pricing);
    return [new Date(r.t).toISOString(), r.source, r.profile, r.provider, r.model, r.responseModel, r.character, r.chat, r.input, r.cacheRead, r.cacheWrite, r.output, r.reasoning, c ? c.value.toFixed(6) : '', c?.reported ? 1 : 0, r.ttft, r.duration, r.status, r.finish, r.error].map(csvCell).join(',');
  });
  return [head.join(','), ...rows].join('\n');
}

/** Folds a request's stream events into its usage (the last value of each field wins). */
export class UsageCollector {
  input?: number;
  output?: number;
  reasoning?: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWriteLong?: number;
  cost?: number;
  model?: string;
  firstAt?: number;
  finish?: string;
  error?: string;
  constructor(readonly startedAt = Date.now()) {}
  event(ev: { type: string; [k: string]: any }, now = Date.now()): void {
    if ((ev.type === 'text' || ev.type === 'reasoning' || ev.type === 'tool_call') && this.firstAt === undefined) this.firstAt = now;
    if (ev.type === 'usage') {
      if (typeof ev.input === 'number' && ev.input > 0) this.input = ev.input;
      if (typeof ev.output === 'number' && ev.output > 0) this.output = ev.output;
      if (typeof ev.reasoning === 'number' && ev.reasoning > 0) this.reasoning = ev.reasoning;
      if (typeof ev.cached === 'number' && ev.cached > 0) this.cacheRead = ev.cached;
      if (typeof ev.cacheWrite === 'number' && ev.cacheWrite > 0) this.cacheWrite = ev.cacheWrite;
      if (typeof ev.cacheWriteLong === 'number' && ev.cacheWriteLong > 0) this.cacheWriteLong = ev.cacheWriteLong;
      if (typeof ev.cost === 'number' && ev.cost > 0) this.cost = ev.cost;
      if (typeof ev.model === 'string' && ev.model) this.model = ev.model;
    } else if (ev.type === 'done') this.finish = ev.finishReason;
    else if (ev.type === 'error') this.error = String(ev.message ?? 'error');
  }
  record(base: Omit<UsageRecord, 'id' | 't' | 'input' | 'output' | 'cacheRead' | 'cacheWrite' | 'duration' | 'status'>, aborted: boolean, now = Date.now()): UsageRecord {
    return {
      id: `${this.startedAt.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      t: this.startedAt,
      ...base,
      ...(this.model && this.model !== base.model ? { responseModel: this.model } : {}),
      input: this.input ?? 0,
      output: this.output ?? 0,
      ...(this.reasoning !== undefined ? { reasoning: this.reasoning } : {}),
      cacheRead: this.cacheRead ?? 0,
      cacheWrite: this.cacheWrite ?? 0,
      ...(this.cacheWriteLong !== undefined ? { cacheWriteLong: this.cacheWriteLong } : {}),
      ...(this.cost !== undefined ? { cost: this.cost } : {}),
      ...(this.firstAt !== undefined ? { ttft: this.firstAt - this.startedAt } : {}),
      duration: now - this.startedAt,
      status: this.error ? 'error' : aborted ? 'aborted' : 'ok',
      ...(this.error ? { error: this.error.slice(0, 300) } : {}),
      ...(this.finish ? { finish: this.finish } : {}),
    };
  }
}
