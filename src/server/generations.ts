/**
 * Chat replies the server receives to the end (core/generation-job.ts). The request of a chat reply's step
 * comes with `mytavern.job`: its answer is kept as it comes, in memory and in data/default-user/generations (the chunks
 * the page is sent, one per line, and the job's record beside them), and it goes on when the page that
 * asked goes. Only that page's stop, or the job's removal, ends it early. The page that applied the step to
 * the chat removes the job; a page that opens the chat while a job waits there claims it and reads the
 * answer from the start (follow). While a chat has a job, only the job's page may save the chat.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Context, Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { CHAT_BUSY, jobKey, type JobInfo, type JobSpec, type ReplyStep } from '../core/generation-job';

/** an unclaimed job is kept this long after its answer ended */
const KEPT_MS = 7 * 86400_000;
const KEEPALIVE_MS = 20_000;
/** the end of a job the server stopped in the middle of: the page reports it as the reply's error */
const INTERRUPTED = JSON.stringify({ error: { message: 'The server stopped while this reply was being received' } });

/** what the pages hear of jobs (src/web/st/generations.ts) */
export type JobEvent = 'started' | 'ended' | 'waiting' | 'removed';

export interface Job {
  id: string;
  chat: string;
  /** the page that asked, or that claimed it since */
  owner: string;
  resume: ReplyStep;
  created: number;
  chunks: string[];
  done: boolean;
  outcome?: JobInfo['outcome'];
  ended?: number;
  /** connections receiving the answer now: the request that asked, a page following it */
  followers: number;
  wake: Set<() => void>;
  controller: AbortController | null;
  out: fs.WriteStream | null;
  saving: Promise<void>;
}

type Record_ = Pick<Job, 'id' | 'chat' | 'owner' | 'resume' | 'created' | 'done' | 'outcome' | 'ended'>;

export class Generations {
  private jobs = new Map<string, Job>();

  constructor(private dir: string, private opts: {
    /** tell the pages */
    publish(event: JobEvent, job: { id: string; chat: string }): void;
    /** whether a page is open (it has the live stream: live.ts) */
    live(page: string): boolean;
  }) {}

  // ---- files ------------------------------------------------------------------------------------

  private file(id: string, ext: 'json' | 'jsonl'): string { return path.join(this.dir, `${id}.${ext}`); }

  private record(job: Job): void {
    const rec: Record_ = { id: job.id, chat: job.chat, owner: job.owner, resume: job.resume, created: job.created, done: job.done, outcome: job.outcome, ended: job.ended };
    job.saving = job.saving.then(() => fsp.writeFile(this.file(job.id, 'json'), JSON.stringify(rec))).catch(err => console.warn(`[generations] ${job.id}: ${(err as Error).message}`));
  }

  /**
   * The jobs the server had when it stopped: one whose answer was still coming is closed as interrupted,
   * with what it has; those kept past their time go.
   */
  load(): void {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      let rec: Record_;
      try { rec = JSON.parse(fs.readFileSync(this.file(id, 'json'), 'utf8')); } catch { continue; }
      if (rec?.id !== id || typeof rec.chat !== 'string') continue;
      if (Date.now() - (rec.ended ?? rec.created) > KEPT_MS) {
        for (const ext of ['json', 'jsonl'] as const) fs.rmSync(this.file(id, ext), { force: true });
        continue;
      }
      let text = '';
      try { text = fs.readFileSync(this.file(id, 'jsonl'), 'utf8'); } catch { /* no chunk came */ }
      // a line cut off when the server stopped is dropped
      const chunks = text.split('\n').filter(line => { try { JSON.parse(line); return true; } catch { return false; } });
      const job: Job = { ...rec, chunks, followers: 0, wake: new Set(), controller: null, out: null, saving: Promise.resolve() };
      if (!job.done) {
        job.chunks.push(INTERRUPTED);
        fs.writeFileSync(this.file(id, 'jsonl'), job.chunks.map(c => `${c}\n`).join(''));
        Object.assign(job, { done: true, outcome: 'interrupted', ended: Date.now() });
        this.record(job);
      }
      this.jobs.set(id, job);
    }
    this.expiry = setInterval(() => this.expire(), 3600_000);
    this.expiry.unref?.();
  }

  private expiry: NodeJS.Timeout | null = null;

  /**
   * The user is closed (deleted, reset, disabled): the replies still coming are stopped, their followers let go,
   * and the files finished; the jobs are forgotten, not removed (the user's folder decides what stays).
   */
  async close(): Promise<void> {
    if (this.expiry) clearInterval(this.expiry);
    this.expiry = null;
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    for (const job of jobs) {
      job.controller?.abort();
      this.wakeAll(job);
    }
    await Promise.all(jobs.map(async job => {
      const out = job.out;
      if (out && !out.closed) await new Promise<void>(resolve => { out.once('close', () => resolve()); if (!out.writableEnded) out.end(); });
      await job.saving;
    }));
  }

  private expire(): void {
    for (const job of [...this.jobs.values()]) if (job.done && Date.now() - (job.ended ?? job.created) > KEPT_MS) void this.remove(job.id);
  }

  // ---- jobs ---------------------------------------------------------------------------------------

  get(id: string): Job | undefined { return this.jobs.get(id); }

  /** The job of a chat (jobKey), if any. */
  of(chat: string): Job | undefined {
    for (const job of this.jobs.values()) if (job.chat === chat) return job;
    return undefined;
  }

  /** The jobs whose answer is still coming (a sync leaves their chats alone: sync/manager.ts). */
  active(): Job[] {
    return [...this.jobs.values()].filter(job => !job.done);
  }

  /** Whether the job is another page's than `page`: that page receives its answer, or is open and applies it. */
  held(job: Job, page: string): boolean {
    return job.owner !== page && (job.followers > 0 || this.opts.live(job.owner));
  }

  info(job: Job, page: string): JobInfo {
    return { id: job.id, chat: job.chat, done: job.done, outcome: job.outcome, chunks: job.chunks.length, resume: job.resume, page: job.owner, held: this.held(job, page) };
  }

  /**
   * A step's request starts a job. One job per chat: the page's own job of the chat goes (its step is applied
   * or stopped); another page's refuses the request (the message), as that page's reply is being written.
   */
  start(spec: JobSpec, controller: AbortController): Job | string {
    const existing = this.of(spec.chat);
    if (existing && existing.owner !== spec.page) return 'A reply to this chat is being written in another page';
    if (existing) void this.remove(existing.id);
    if (this.jobs.has(spec.id)) return 'a job with this id exists';
    fs.mkdirSync(this.dir, { recursive: true });
    const out = fs.createWriteStream(this.file(spec.id, 'jsonl'), { flags: 'a' });
    out.on('error', err => console.warn(`[generations] ${spec.id}: ${err.message}`));
    const job: Job = {
      id: spec.id, chat: spec.chat, owner: spec.page, resume: spec.resume, created: Date.now(), chunks: [], done: false,
      followers: 0, wake: new Set(), controller, out, saving: Promise.resolve(),
    };
    this.jobs.set(job.id, job);
    this.record(job);
    this.opts.publish('started', job);
    return job;
  }

  /** A chunk of the answer, as the page is sent it. */
  push(job: Job, chunk: string): void {
    if (job.done || !this.jobs.has(job.id)) return;
    job.chunks.push(chunk);
    job.out?.write(`${chunk}\n`);
    this.wakeAll(job);
  }

  end(job: Job, outcome: 'done' | 'stopped'): void {
    if (job.done) return;
    Object.assign(job, { done: true, outcome, ended: Date.now(), controller: null });
    job.out?.end();
    this.wakeAll(job);
    if (!this.jobs.has(job.id)) return;
    this.record(job);
    this.opts.publish('ended', job);
  }

  private wakeAll(job: Job): void {
    const waiting = [...job.wake];
    job.wake.clear();
    for (const wake of waiting) wake();
  }

  /** The page stopped the reply: the request to the model is aborted, and the job ends with what came. */
  stop(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job) return false;
    job.controller?.abort();
    return true;
  }

  /** A page takes up a job no other page has (`held`). */
  claim(id: string, page: string): boolean {
    const job = this.jobs.get(id);
    if (!job || this.held(job, page)) return false;
    if (job.owner !== page) {
      job.owner = page;
      this.record(job);
    }
    return true;
  }

  /** The step is in the chat on disk (or the job is not wanted): the job and its files go. */
  async remove(id: string): Promise<boolean> {
    const job = this.jobs.get(id);
    if (!job) return false;
    this.jobs.delete(id);
    job.controller?.abort();
    this.wakeAll(job);
    this.opts.publish('removed', job);
    const out = job.out;
    if (out && !out.closed) await new Promise<void>(resolve => { out.once('close', () => resolve()); if (!out.writableEnded) out.end(); });
    await job.saving;
    for (const ext of ['json', 'jsonl'] as const) await fsp.rm(this.file(id, ext), { force: true }).catch(() => {});
    return true;
  }

  /** The job that keeps `page` from saving the chat: another page's. */
  blocks(chat: string, page: string): Job | undefined {
    const job = this.of(chat);
    return job && job.owner !== page ? job : undefined;
  }

  /** A page closed: a job of its whose answer is complete now waits for another page. */
  pageLeft(page: string): void {
    if (this.opts.live(page)) return;
    for (const job of this.jobs.values()) if (job.owner === page && job.done && !job.followers) this.opts.publish('waiting', job);
  }

  /**
   * Writes the answer from chunk `from` on, as it comes, until it is complete, the job goes, or `gone`
   * resolves (the connection closed).
   */
  async follow(job: Job, from: number, write: (chunk: string) => Promise<unknown>, gone: Promise<void>): Promise<void> {
    job.followers++;
    let left = false;
    let wake = () => {};
    void gone.then(() => { left = true; wake(); });
    try {
      for (let i = Math.max(0, from); ;) {
        while (!left && i < job.chunks.length) await write(job.chunks[i++]);
        if (left || !this.jobs.has(job.id) || (job.done && i >= job.chunks.length)) return;
        await new Promise<void>(resolve => { wake = resolve; job.wake.add(resolve); });
      }
    } finally {
      job.followers--;
    }
  }
}

/**
 * The routes of the jobs, and the chat saves they refuse: a chat with another page's job is not saved over
 * (409, `reason`: CHAT_BUSY), the page reads it again when the job ends. Before the chat routes.
 */
export function registerGenerationRoutes(app: Hono, generations: Generations, pageHeader: string): void {
  const pageOf = (c: Context) => c.req.header(pageHeader) ?? '';
  const refuse = (key: (c: Context) => string) => async (c: Context, next: () => Promise<void>) => {
    const job = generations.blocks(key(c), pageOf(c));
    if (job) return c.json({ error: 'A reply to this chat is being written in another page', reason: CHAT_BUSY, job: job.id }, 409);
    await next();
  };
  app.on(['PUT', 'PATCH'], '/api/chats/:avatar/:file', refuse(c => jobKey({ avatar: c.req.param('avatar') ?? '', file: c.req.param('file') ?? '' })));
  app.on(['PUT', 'PATCH'], '/api/groups/:id/chats/:file', refuse(c => jobKey({ group: c.req.param('id') ?? '', file: c.req.param('file') ?? '' })));
  // a deleted chat's job goes with it
  const dropWith = (key: (c: Context) => string) => async (c: Context, next: () => Promise<void>) => {
    await next();
    const job = c.res.ok ? generations.of(key(c)) : undefined;
    if (job) await generations.remove(job.id);
  };
  app.delete('/api/chats/:avatar/:file', dropWith(c => jobKey({ avatar: c.req.param('avatar') ?? '', file: c.req.param('file') ?? '' })));
  app.delete('/api/groups/:id/chats/:file', dropWith(c => jobKey({ group: c.req.param('id') ?? '', file: c.req.param('file') ?? '' })));

  // the job waiting in a chat (jobKey), or null
  app.get('/api/generations', c => {
    const job = generations.of(c.req.query('chat') ?? '');
    return c.json(job ? generations.info(job, pageOf(c)) : null);
  });
  app.post('/api/generations/:id/claim', c => {
    const ok = generations.claim(c.req.param('id'), pageOf(c));
    return c.json({ ok }, ok ? 200 : 409);
  });
  // the answer from chunk `from` on, as the generate request streams it, for the job's page
  app.get('/api/generations/:id/stream', c => {
    const job = generations.get(c.req.param('id'));
    if (!job) return c.json({ error: 'no such reply' }, 404);
    if (job.owner !== pageOf(c)) return c.json({ error: 'another page has this reply' }, 409);
    const from = Math.max(0, Math.floor(Number(c.req.query('from')) || 0));
    return streamSSE(c, async stream => {
      const gone = stream.aborted ? Promise.resolve() : new Promise<void>(resolve => stream.onAbort(resolve));
      const keepalive = setInterval(() => void stream.write(': keepalive\n\n').catch(() => {}), KEEPALIVE_MS);
      try {
        await generations.follow(job, from, chunk => stream.writeSSE({ data: chunk }), gone);
      } finally {
        clearInterval(keepalive);
      }
      if (!stream.aborted) await stream.writeSSE({ data: '[DONE]' });
    });
  });
  app.post('/api/generations/:id/stop', c => c.json({ ok: generations.stop(c.req.param('id')) }));
  app.delete('/api/generations/:id', async c => c.json({ ok: await generations.remove(c.req.param('id')) }));
}
