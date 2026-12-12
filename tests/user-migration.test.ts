import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MigrationError, moveToUserFolder } from '../src/server/user-migration';

let data: string;
const quiet = () => {
  const lines: string[] = [], warnings: string[] = [];
  return { lines, warnings, log: { log: (s: string) => lines.push(s), warn: (s: string) => warnings.push(s) } };
};
const write = (rel: string, text = rel) => {
  const full = path.join(data, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
};
const read = (rel: string) => fs.readFileSync(path.join(data, rel), 'utf8');
const exists = (rel: string) => fs.existsSync(path.join(data, rel));

/** An earlier version's data folder, with things that are not a user's beside it. */
function oldLayout() {
  write('library/characters/Alice.png');
  write('library/chats/Alice/first.jsonl');
  write('library/worlds/Book.json');
  write('library/OpenAI Settings/Default.json');
  write('library/hidden.json');
  write('settings.json');
  write('secrets.json');
  write('script-secrets.json');
  write('builtin.json');
  write('startup-modules.json');
  write('previews.json');
  write('extensions/Ext/manifest.json');
  write('vectors/transformers/chat/model/index.json');
  write('backups/chats/x.2026-01-01-00.jsonl');
  write('usage/usage-2026-12.jsonl');
  write('generations/job.json');
  write('logs/generations/one.txt');
  write('scratch/chat/notes.md');
  write('storage/lyra/settings.json');
  // the server's own, and things that are nobody's
  write('_cache/tokenizers/x.json');
  write('plugins/package.json');
  write('model-pricing.json');
  write('browser-smoke/app/settings.json');
  write('_quarantine/old.txt');
}

const USER_FILES = ['characters/Alice.png', 'chats/Alice/first.jsonl', 'worlds/Book.json', 'OpenAI Settings/Default.json', 'hidden.json',
  'settings.json', 'secrets.json', 'script-secrets.json', 'builtin.json', 'startup-modules.json', 'previews.json', 'extensions/Ext/manifest.json',
  'vectors/transformers/chat/model/index.json', 'backups/chats/x.2026-01-01-00.jsonl', 'usage/usage-2026-12.jsonl', 'generations/job.json',
  'logs/generations/one.txt', 'scratch/chat/notes.md', 'storage/lyra/settings.json'];
const OLD_PLACE = (rel: string) => (['settings.json', 'secrets.json', 'script-secrets.json', 'builtin.json', 'startup-modules.json', 'previews.json'].includes(rel) || /^(extensions|vectors|backups|usage|generations|logs|scratch|storage)\//.test(rel) ? rel : `library/${rel}`);
const UNRELATED = ['_cache/tokenizers/x.json', 'plugins/package.json', 'model-pricing.json', 'browser-smoke/app/settings.json', '_quarantine/old.txt'];

function expectMoved() {
  for (const rel of USER_FILES) {
    expect(read(`default-user/${rel}`), rel).toBe(OLD_PLACE(rel));
    expect(exists(OLD_PLACE(rel)), `${rel} left its old place`).toBe(false);
  }
  for (const rel of UNRELATED) expect(read(rel), rel).toBe(rel);
  expect(exists('library')).toBe(false);
}

beforeEach(() => { data = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-migrate-')); });
afterEach(() => fs.rmSync(data, { recursive: true, force: true }));

describe('moving an earlier version\'s data into data/default-user', () => {
  it('does nothing on a fresh install', () => {
    const { log, lines, warnings } = quiet();
    expect(moveToUserFolder(data, undefined, { log })).toEqual({ moved: [], clashes: [] });
    expect(fs.readdirSync(data)).toEqual([]);
    expect([lines, warnings]).toEqual([[], []]);
  });

  it('moves the library\'s children and the per-user items, and nothing else', () => {
    oldLayout();
    const { log, lines, warnings } = quiet();
    const result = moveToUserFolder(data, undefined, { log });
    expectMoved();
    expect(result.moved).toContain('library/characters');
    expect(result.moved).toContain('settings.json');
    expect(result.moved).toContain('logs');
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(path.join(data, 'default-user'));
    expect(warnings).toEqual([]);
    // the next start finds nothing to move, and says nothing
    const again = quiet();
    expect(moveToUserFolder(data, undefined, { log: again.log }).moved).toEqual([]);
    expect(again.lines).toEqual([]);
    expectMoved();
  });

  it('stops at a rename that fails, with a message, and finishes at the next start', () => {
    oldLayout();
    let calls = 0;
    const failing = (from: string, to: string) => {
      if (++calls === 4) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      fs.renameSync(from, to);
    };
    let error: unknown;
    try {
      moveToUserFolder(data, undefined, { rename: failing, log: quiet().log });
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(MigrationError);
    const message = (error as Error).message;
    expect(message).toContain('EBUSY');
    expect(message).toMatch(/another myTavern/);
    expect(message).toMatch(/start myTavern again/);
    // the failed item is still where it was; what moved before it is in the user folder
    expect(fs.readdirSync(path.join(data, 'default-user'))).toHaveLength(3);
    expect(exists('library')).toBe(true);
    const { log, lines } = quiet();
    moveToUserFolder(data, undefined, { log });
    expectMoved();
    expect(lines).toHaveLength(1);
  });

  it('merges folders, and keeps both copies of a file that is in both places', () => {
    write('library/characters/Alice.png', 'old Alice');
    write('library/characters/Bob.png', 'old Bob');
    write('default-user/characters/Bob.png', 'new Bob');
    write('settings.json', 'old settings');
    write('default-user/settings.json', 'new settings');
    write('extensions/A/manifest.json', 'A');
    write('default-user/extensions/B/manifest.json', 'B');
    const { log, warnings } = quiet();
    const result = moveToUserFolder(data, undefined, { log });
    expect(read('default-user/characters/Alice.png')).toBe('old Alice');
    expect(read('default-user/characters/Bob.png')).toBe('new Bob');
    expect(read('library/characters/Bob.png')).toBe('old Bob');
    expect(read('default-user/settings.json')).toBe('new settings');
    expect(read('settings.json')).toBe('old settings');
    expect(read('default-user/extensions/A/manifest.json')).toBe('A');
    expect(read('default-user/extensions/B/manifest.json')).toBe('B');
    expect(exists('extensions')).toBe(false);
    expect(result.clashes).toEqual([
      { kept: path.join(data, 'default-user', 'characters', 'Bob.png'), left: path.join(data, 'library', 'characters', 'Bob.png') },
      { kept: path.join(data, 'default-user', 'settings.json'), left: path.join(data, 'settings.json') },
    ]);
    expect(warnings).toHaveLength(2);
    expect(warnings[1]).toContain(path.join(data, 'settings.json'));
    // the clashing files stay; the next start warns again and touches nothing
    const again = quiet();
    moveToUserFolder(data, undefined, { log: again.log });
    expect(read('library/characters/Bob.png')).toBe('old Bob');
    expect(again.warnings).toHaveLength(2);
  });
});
