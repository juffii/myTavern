import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normalizeCard } from '../src/core/st/card';
import { compileCacheRules, recognizeCacheRule, useUserCacheRules } from '../src/core/context/cache-rules';
import { blankUserRule } from '../src/core/context/cache-user-rules';
import type { ServerConfig } from '../src/server/config';
import { HeadlessBrowser } from '../src/server/browser';
import { closeUser, currentUser, forward, initUsers, openUser, openedUser, openedUsers, runAs, userByToken, type UserContext } from '../src/server/user-context';

let data: string;
let a: UserContext, b: UserContext;

beforeAll(async () => {
  data = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-users-'));
  // a built-in bundle, as npm run build writes Lyra's
  const bundles = path.join(data, '_bundles');
  fs.mkdirSync(bundles);
  fs.writeFileSync(path.join(bundles, 'Guide.json'), JSON.stringify({
    name: 'Guide', card: { spec: 'chara_card_v2', data: { name: 'Guide', first_mes: 'Hi', extensions: { world: 'Guide' } } },
    world: [{ uid: 0, key: ['x'], content: 'GUIDE_ENTRY', comment: 'entry' }], preset: null,
  }));
  const config = { dataDir: data, stDataDir: '', logGenerations: 'summary', allowShell: false, port: 0, host: '127.0.0.1' } as unknown as ServerConfig;
  initUsers({ config, browser: new HeadlessBrowser({ dataDir: data }), builtins: bundles });
  [a, b] = await Promise.all([openUser('default-user'), openUser('second')]);
  useUserCacheRules(() => currentUser().cacheRules);
});
afterAll(() => {
  const none = compileCacheRules([]);
  useUserCacheRules(() => none);
  fs.rmSync(data, { recursive: true, force: true });
});

describe('two users side by side', () => {
  it('opens each user once, in its own folder', async () => {
    expect(await openUser('second')).toBe(b);
    expect(a.root).toBe(path.join(data, 'default-user'));
    expect(b.root).toBe(path.join(data, 'second'));
    expect(b.directories.characters).toBe(path.join(data, 'second', 'characters'));
    expect(b.directories.extensions).toBe(path.join(data, 'second', 'extensions'));
    expect(openedUsers()).toEqual(expect.arrayContaining([a, b]));
    await expect(openUser('../escape')).rejects.toThrow(/handle/);
  });

  it('installs the built-ins in both, with ST\'s default preset', async () => {
    for (const user of [a, b]) {
      expect((await user.library.listCharacters()).map(c => c.avatar)).toContain('Guide.png');
      expect(Object.values((await user.library.getWorld('Guide'))!.entries).map(e => e.content)).toEqual(['GUIDE_ENTRY']);
      expect(await user.library.listPresets()).toContain('Default');
      expect(fs.existsSync(path.join(user.root, 'builtin.json'))).toBe(true);
    }
  });

  it('each sees only its own cards, through the request\'s user', async () => {
    await a.library.createCharacter(normalizeCard({ name: 'OnlyA', first_mes: 'a' }, 'OnlyA.png'));
    const library = forward(u => u.library);
    const names = (user: UserContext) => runAs(user, async () => (await library.listCharacters()).map(c => c.avatar));
    expect(await names(a)).toContain('OnlyA.png');
    expect(await names(b)).not.toContain('OnlyA.png');
    // what a request starts goes on as its user after a timer
    const later = await runAs(b, () => new Promise<string>(resolve => setTimeout(() => resolve(currentUser().handle), 5)));
    expect(later).toBe('second');
  });

  it('keeps settings and secrets apart', async () => {
    a.settings.update({ presetName: 'A preset' });
    expect(b.settings.data.presetName).not.toBe('A preset');
    expect(JSON.parse(fs.readFileSync(path.join(a.root, 'settings.json'), 'utf8')).presetName).toBe('A preset');
    await a.settings.manageScriptSecret('api_key_stability', 'write', 'secret-of-a', '', '', true);
    expect(a.stSecrets.readSecret('api_key_stability')).toBe('secret-of-a');
    expect(b.stSecrets.readSecret('api_key_stability')).toBe('');
    expect(fs.existsSync(path.join(b.root, 'script-secrets.json')) && fs.readFileSync(path.join(b.root, 'script-secrets.json'), 'utf8').includes('secret-of-a')).toBe(false);
  });

  it('sends each user\'s sync events and generation jobs to that user only', async () => {
    const heard: Record<string, string[]> = { a: [], b: [] };
    a.live.publish = event => void heard.a.push(event);
    b.live.publish = event => void heard.b.push(event);
    const job = a.generations.start({ id: 'job-of-a-0001', chat: 'chat-1', page: 'page-a', resume: {} as never }, new AbortController());
    expect(typeof job).toBe('object');
    expect(heard).toEqual({ a: ['generation'], b: [] });
    expect(a.generations.of('chat-1')?.id).toBe('job-of-a-0001');
    expect(b.generations.of('chat-1')).toBeUndefined();
    await a.generations.remove('job-of-a-0001');
  });

  it('applies each user\'s own prompt-cache rules', () => {
    a.settings.update({ cacheRules: [{ ...blankUserRule(), id: 'mine', endpoint: 'proxy.test', mode: 'explicit', maxBreakpoints: 2 }] });
    a.updateCacheRules();
    const profile = { provider: 'openai' as const, baseUrl: 'https://proxy.test/v1', model: 'some-model' };
    expect(runAs(a, () => recognizeCacheRule(profile).rule.id)).toBe('mine');
    expect(runAs(b, () => recognizeCacheRule(profile).rule.id)).not.toBe('mine');
  });
});

describe('closing a user', () => {
  it('gives each context its own token, found only while it is open', async () => {
    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThan(30);
    expect(userByToken(a.token)).toBe(a);
    expect(userByToken(b.token)).toBe(b);
    expect(userByToken('nope')).toBeUndefined();
    expect(userByToken(undefined)).toBeUndefined();
  });

  it('stops what runs for the user and forgets it; the next opening is a new context', async () => {
    const third = await openUser('third');
    const job = third.generations.start({ id: 'job-of-third-1', chat: 'chat-3', page: 'page-3', resume: {} as never }, new AbortController());
    if (typeof job === 'string') throw new Error(job);
    let aborted = false;
    job.controller!.signal.addEventListener('abort', () => { aborted = true; });
    const ended: string[] = [];
    third.live.end = (keep?: string) => void ended.push(keep ?? 'all');
    await closeUser('third');
    expect(aborted).toBe(true);
    expect(ended).toEqual(['all']);
    expect(openedUser('third')).toBeUndefined();
    expect(userByToken(third.token)).toBeUndefined();
    const again = await openUser('third');
    expect(again).not.toBe(third);
    expect(again.token).not.toBe(third.token);
  });

  it('shows the machine owner\'s SillyTavern folder to the default user only', () => {
    expect(b.library.source.available).toBe(false);
  });
});
