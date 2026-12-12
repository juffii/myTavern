/**
 * Chat replies the server receives to the end (server/generations.ts): the answer kept as it comes and
 * read again from any chunk, one job per chat, which page may take a job up or save the chat, jobs left
 * unfinished by a server that stopped, and jobs kept past their time.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Generations, type Job } from '../src/server/generations';
import type { JobSpec, ReplyStep } from '../src/core/generation-job';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'mt-generations-'));
const reply: ReplyStep = { type: 'normal', step: 0, message: 'm1', index: 2, swipe: 0, base: '', original: '', started: '2026-12-01T00:00:00.000Z', lore: [], usage: {}, toolMode: 'native', tools: [] };
const spec = (id: string, page = 'page-a', chat = 'char:a.png/chat 1'): JobSpec => ({ id, chat, page, resume: reply });
const tick = (ms = 30) => new Promise(resolve => setTimeout(resolve, ms));

function store(dir = tmp(), open: string[] = []) {
  const events: Array<[string, string]> = [];
  const generations = new Generations(dir, { publish: (event, job) => events.push([event, job.id]), live: page => open.includes(page) });
  generations.load();
  return { dir, generations, events, open };
}

const started = (g: Generations, s: JobSpec): Job => {
  const job = g.start(s, new AbortController());
  if (typeof job === 'string') throw new Error(job);
  return job;
};

describe('a job', () => {
  it('keeps the answer and gives it from any chunk, then as it comes, until it ends', async () => {
    const { generations, events } = store();
    const job = started(generations, spec('job-00001'));
    for (const n of [0, 1, 2]) generations.push(job, `{"n":${n}}`);
    const got: string[] = [];
    let closed!: () => void;
    const following = generations.follow(job, 1, async chunk => { got.push(chunk); }, new Promise<void>(resolve => { closed = resolve; }));
    await tick();
    expect(got).toEqual(['{"n":1}', '{"n":2}']);
    expect(job.followers).toBe(1);
    generations.push(job, '{"n":3}');
    generations.end(job, 'done');
    await following;
    expect(got).toEqual(['{"n":1}', '{"n":2}', '{"n":3}']);
    expect(job.followers).toBe(0);
    expect(events.map(e => e[0])).toEqual(['started', 'ended']);
    // a connection that closes stops following
    const again = generations.follow(job, 0, async () => {}, Promise.resolve());
    await again;
    closed();
  });

  it('is written to disk as it comes, and goes with its files when removed', async () => {
    const { dir, generations, events } = store();
    const job = started(generations, spec('job-00002'));
    generations.push(job, '{"a":1}');
    generations.end(job, 'done');
    await tick(50);
    await job.saving;
    expect(fs.readFileSync(path.join(dir, 'job-00002.jsonl'), 'utf8')).toBe('{"a":1}\n');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'job-00002.json'), 'utf8'))).toMatchObject({ id: 'job-00002', done: true, outcome: 'done', resume: reply });
    expect(await generations.remove('job-00002')).toBe(true);
    expect(fs.existsSync(path.join(dir, 'job-00002.jsonl'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'job-00002.json'))).toBe(false);
    expect(events.at(-1)).toEqual(['removed', 'job-00002']);
  });

  it('stops only when asked: its request is aborted', () => {
    const { generations } = store();
    const controller = new AbortController();
    const job = generations.start(spec('job-00003'), controller) as Job;
    expect(controller.signal.aborted).toBe(false);
    expect(generations.stop(job.id)).toBe(true);
    expect(controller.signal.aborted).toBe(true);
    expect(generations.stop('nothing')).toBe(false);
  });
});

describe('one job per chat', () => {
  it('replaces the same page\'s job and refuses another page\'s request', async () => {
    const { generations } = store();
    const first = started(generations, spec('job-00010'));
    const second = started(generations, spec('job-00011'));
    expect(generations.get(first.id)).toBeUndefined();
    expect(generations.of('char:a.png/chat 1')?.id).toBe(second.id);
    expect(generations.start(spec('job-00012', 'page-b'), new AbortController())).toMatch(/another page/);
    // other chats have their own
    expect(typeof generations.start(spec('job-00013', 'page-b', 'group:g1/chat 2'), new AbortController())).toBe('object');
  });

  it('is held by its page while that page receives it or is open; another page claims it only then', () => {
    const open = ['page-a'];
    const { generations } = store(tmp(), open);
    const job = started(generations, spec('job-00020'));
    expect(generations.held(job, 'page-b')).toBe(true);
    expect(generations.held(job, 'page-a')).toBe(false);
    expect(generations.claim(job.id, 'page-b')).toBe(false);
    // the page closed: the job waits for a page
    open.length = 0;
    expect(generations.held(job, 'page-b')).toBe(false);
    job.followers = 1;
    expect(generations.held(job, 'page-b')).toBe(true);
    job.followers = 0;
    expect(generations.claim(job.id, 'page-b')).toBe(true);
    expect(generations.info(job, 'page-a')).toMatchObject({ page: 'page-b', held: false, done: false, chunks: 0 });
  });

  it('keeps other pages from saving the chat, not its own', () => {
    const { generations } = store();
    const job = started(generations, spec('job-00030'));
    expect(generations.blocks('char:a.png/chat 1', 'page-b')?.id).toBe(job.id);
    expect(generations.blocks('char:a.png/chat 1', 'page-a')).toBeUndefined();
    expect(generations.blocks('char:a.png/other', 'page-b')).toBeUndefined();
  });

  it('tells the pages when a finished job\'s page closes', () => {
    const open = ['page-a'];
    const { generations, events } = store(tmp(), open);
    const job = started(generations, spec('job-00040'));
    generations.end(job, 'done');
    open.length = 0;
    generations.pageLeft('page-a');
    expect(events.at(-1)).toEqual(['waiting', job.id]);
  });
});

describe('a server that starts again', () => {
  it('closes a job it was receiving as interrupted, with what it had', async () => {
    const dir = tmp();
    const before = store(dir);
    const job = started(before.generations, spec('job-00050'));
    before.generations.push(job, '{"choices":[{"delta":{"content":"Hel"}}]}');
    before.generations.push(job, '{"choices":[{"delta":{"content":"lo"}}]}');
    await tick(50);
    await job.saving;
    // the server stopped here; a line cut off in the middle is dropped
    fs.appendFileSync(path.join(dir, 'job-00050.jsonl'), '{"choices":[{"del');
    const after = store(dir);
    const loaded = after.generations.get('job-00050')!;
    expect(loaded.done).toBe(true);
    expect(loaded.outcome).toBe('interrupted');
    expect(loaded.chunks.slice(0, 2)).toEqual(['{"choices":[{"delta":{"content":"Hel"}}]}', '{"choices":[{"delta":{"content":"lo"}}]}']);
    expect(JSON.parse(loaded.chunks[2]).error.message).toMatch(/server stopped/);
    expect(loaded.chunks).toHaveLength(3);
    const got: string[] = [];
    await after.generations.follow(loaded, 1, async chunk => { got.push(chunk); }, new Promise(() => {}));
    expect(got).toHaveLength(2);
  });

  it('drops jobs kept past seven days', () => {
    const dir = tmp();
    const old = Date.now() - 8 * 86400_000;
    fs.writeFileSync(path.join(dir, 'job-00060.json'), JSON.stringify({ id: 'job-00060', chat: 'char:a.png/c', owner: 'p', resume: reply, created: old, done: true, outcome: 'done', ended: old }));
    fs.writeFileSync(path.join(dir, 'job-00060.jsonl'), '{"a":1}\n');
    fs.writeFileSync(path.join(dir, 'job-00061.json'), JSON.stringify({ id: 'job-00061', chat: 'char:a.png/d', owner: 'p', resume: reply, created: Date.now(), done: true, outcome: 'done', ended: Date.now() }));
    const { generations } = store(dir);
    expect(generations.get('job-00060')).toBeUndefined();
    expect(fs.existsSync(path.join(dir, 'job-00060.json'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'job-00060.jsonl'))).toBe(false);
    expect(generations.get('job-00061')?.chunks).toEqual([]);
  });
});
