/**
 * Log of LLM generations, like SillyTavern's server terminal. The terminal gets one line per request
 * and one per result; the full prompt and response go to a file per request (or to the terminal too
 * in `full` mode).
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { LLMStreamEvent } from '../core/llm/types';

export type LogMode = 'summary' | 'full' | 'off';

const useColor = !!process.stdout.isTTY && !process.env.NO_COLOR;
type Style = 'dim' | 'cyan' | 'green' | 'yellow' | 'red' | 'magenta' | 'bold';
const CODES: Record<Style, number> = { dim: 90, cyan: 36, green: 32, yellow: 33, red: 31, magenta: 35, bold: 1 };
type Paint = (style: Style, s: string) => string;
const color: Paint = (style, s) => (useColor ? `\x1b[${CODES[style]}m${s}\x1b[0m` : s);
const plain: Paint = (_, s) => s;
const c = (style: Style) => (s: string) => color(style, s);

const time = () => new Date().toTimeString().slice(0, 8);
const rule = (p: Paint, label = '') => p('dim', (label ? `──── ${label} ` : '').padEnd(60, '─'));
/** Detail files kept; older ones are deleted. */
const KEEP_FILES = 200;

/** Text of a message's content: a plain string, or OpenAI/Anthropic content parts with images reduced to a marker. */
function contentText(p: Paint, content: unknown, blocks?: unknown): string {
  const parts = Array.isArray(content) ? content : Array.isArray(blocks) && !content ? blocks : null;
  if (!parts) return typeof content === 'string' ? content : content == null ? '' : JSON.stringify(content);
  return parts.map((part: any) => {
    if (typeof part === 'string') return part;
    if (part?.type === 'text') return part.text ?? '';
    if (part?.type === 'image_url' || part?.type === 'image') return p('magenta', '[image]');
    return p('dim', `[${part?.type ?? 'part'}]`);
  }).join('\n');
}

export interface GenerationInfo {
  source: string;
  provider: string;
  model: string;
  profile?: string;
  messages: any[];
  tools?: unknown[];
}

interface Result {
  text: string;
  reasoning: string;
  calls: { name: string; args: string }[];
}

function promptBlock(p: Paint, messages: any[]): string {
  const out = [rule(p, 'prompt')];
  for (const m of messages) {
    out.push(p('yellow', `[${m.role}${m.name ? `:${m.name}` : ''}]`));
    const text = contentText(p, m.content, m.blocks);
    if (text) out.push(text);
    for (const t of m.tool_calls ?? []) out.push(p('magenta', `→ ${t.function?.name ?? t.name}(${t.function?.arguments ?? t.arguments ?? ''})`));
  }
  out.push(rule(p));
  return out.join('\n');
}

function responseBlock(p: Paint, r: Result): string {
  if (!r.reasoning && !r.text && !r.calls.length) return '';
  const out = [rule(p, 'response')];
  if (r.reasoning) out.push(p('dim', r.reasoning));
  if (r.text) out.push(r.text);
  for (const t of r.calls) if (t) out.push(p('magenta', `→ ${t.name}(${t.args})`));
  out.push(rule(p));
  return out.join('\n');
}

export class GenerationLog {
  private seq = 0;
  /**
   * The detail files' writes and prunes, one after another: off the request's way (a full prompt is often
   * hundreds of KB), yet in order, so a prune never runs between a file's name and its write.
   */
  private writes: Promise<void> = Promise.resolve();

  /** `dir` receives one text file per request; null = no files. */
  constructor(private mode: Exclude<LogMode, 'off'>, private dir: string | null) {
    if (dir) fs.mkdirSync(dir, { recursive: true });
  }

  /** Logs the outgoing request; feed the result through `event` and close it with `end`. */
  start(info: GenerationInfo) {
    const started = new Date();
    const full = this.mode === 'full';
    const head = `${c('cyan')(info.source)} · ${info.provider}/${c('bold')(info.model || '?')}${info.profile ? c('dim')(` (${info.profile})`) : ''}`;
    const tools = info.tools?.length ? `, ${info.tools.length} tools` : '';
    console.log(`${c('dim')(`[${time()}]`)} ${c('green')('→')} ${head} · ${info.messages.length} messages${tools}`);
    if (full) console.log(promptBlock(color, info.messages));
    const file = this.detailFile(started, info.source);

    let finish = '', error = '', model = '';
    let usage: Extract<LLMStreamEvent, { type: 'usage' }> | undefined;
    const result: Result = { text: '', reasoning: '', calls: [] };
    let ended = false;
    return {
      event(ev: LLMStreamEvent) {
        if (ev.type === 'text') result.text += ev.delta;
        else if (ev.type === 'reasoning') result.reasoning += ev.delta;
        else if (ev.type === 'tool_call') { const t = result.calls[ev.index] ??= { name: '', args: '' }; t.name += ev.name ?? ''; t.args += ev.argsDelta ?? ''; }
        else if (ev.type === 'usage') { usage = { ...usage, ...ev }; model = ev.model ?? model; }
        else if (ev.type === 'done') finish = ev.finishReason ?? 'stop';
        else if (ev.type === 'error') error = ev.message;
      },
      /** `streamed` = the body went straight to the client, so there is no response to show. */
      end: (aborted: boolean, streamed = false) => {
        if (ended) return;
        ended = true;
        const secs = `${((Date.now() - started.getTime()) / 1000).toFixed(1)}s`;
        const tokens = usage ? ` · in ${usage.input ?? '?'}${usage.cached ? ` (cached ${usage.cached})` : ''} / out ${usage.output ?? '?'}` : '';
        const status = (p: Paint) => (error ? p('red', `error: ${error}`) : aborted ? p('yellow', 'aborted') : streamed ? 'streamed to client' : finish || 'end');
        const summary = (p: Paint) => `${p('cyan', info.source)} · ${model || info.model || '?'} · ${secs}${tokens} · ${status(p)}`;
        if (full) { const r = responseBlock(color, result); if (r) console.log(r); }
        if (file) {
          const text = [
            `${started.toLocaleString()} ${info.source} · ${info.provider}/${info.model || '?'}${info.profile ? ` (${info.profile})` : ''}`,
            promptBlock(plain, info.messages),
            responseBlock(plain, result),
            summary(plain),
            '',
          ].filter(Boolean).join('\n');
          this.queue(() => fsp.writeFile(file, text).catch(err => console.error(`[log] ${(err as Error).message}`)));
        }
        const where = file && !full ? ` ${c('dim')(`→ ${path.relative(process.cwd(), file)}`)}` : '';
        console.log(`${c('dim')(`[${time()}]`)} ${error ? c('red')('✗') : c('green')('←')} ${summary(color)}${where}`);
      },
    };
  }

  private detailFile(at: Date, source: string): string | null {
    if (!this.dir) return null;
    const pad = (n: number, w = 2) => String(n).padStart(w, '0');
    const stamp = `${at.getFullYear()}${pad(at.getMonth() + 1)}${pad(at.getDate())}-${pad(at.getHours())}${pad(at.getMinutes())}${pad(at.getSeconds())}`;
    const name = `${stamp}-${pad(++this.seq % 1000, 3)}-${source.replace(/[^\w-]+/g, '_').slice(0, 30)}.txt`;
    if (this.seq % 20 === 1) this.queue(() => this.prune());
    return path.join(this.dir, name);
  }

  private queue(task: () => Promise<void>): void {
    this.writes = this.writes.then(task, task);
  }

  /** Resolves once every detail file queued so far is written. */
  flush(): Promise<void> {
    return this.writes;
  }

  /** Keeps the newest KEEP_FILES detail files (names sort by time). */
  private async prune() {
    try {
      const files = (await fsp.readdir(this.dir!)).filter(f => f.endsWith('.txt')).sort();
      // unlink, not rm: see backups.ts
      for (const f of files.slice(0, Math.max(0, files.length - KEEP_FILES))) try { await fsp.unlink(path.join(this.dir!, f)); } catch { /* best effort */ }
    } catch { /* best effort */ }
  }
}
