import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pruneBackups } from '../src/server/backups';

const NOW = Date.UTC(2026, 9, 31, 12);
/** the backup name stamp `days` days before NOW */
const stamp = (days: number) => new Date(NOW - days * 86400000).toISOString().slice(0, 13).replace(/[:T]/g, '-');

let root: string;
const put = (rel: string) => {
  const full = path.join(root, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, '');
};
const left = () => fs.readdirSync(root, { recursive: true, withFileTypes: true })
  .filter(e => e.isFile()).map(e => path.relative(root, path.join(e.parentPath, e.name)).replace(/\\/g, '/')).sort();

beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'mt-backups-')); });
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('backup retention', () => {
  it('keeps a week of copies of everything, deleted items included', () => {
    for (const d of [1, 6, 8, 40]) put(`characters/Lyra.${stamp(d)}.png`);
    for (const d of [2, 9]) put(`chats/Lyra/chat 1.${stamp(d)}.jsonl`);
    for (const d of [5, 10]) put(`chats-deleted/Lyra/chat ${d}.${stamp(d)}.jsonl`);
    put(`groups-deleted/g.${stamp(45)}.json`);
    pruneBackups(root, NOW);
    expect(left()).toEqual([
      `characters/Lyra.${stamp(1)}.png`, `characters/Lyra.${stamp(6)}.png`,
      `chats-deleted/Lyra/chat 5.${stamp(5)}.jsonl`, `chats/Lyra/chat 1.${stamp(2)}.jsonl`,
    ].sort());
  });

  it('leaves unstamped files and the key migration alone', () => {
    put('presets/notes.json');
    put('before-key-migration/secrets.json');
    put(`before-key-migration/settings.${stamp(400)}.json`);
    put(`stray.${stamp(400)}.json`);
    pruneBackups(root, NOW);
    expect(left()).toEqual(['before-key-migration/secrets.json', `before-key-migration/settings.${stamp(400)}.json`, 'presets/notes.json', `stray.${stamp(400)}.json`].sort());
  });

  it('does nothing without a backup directory', () => {
    expect(pruneBackups(path.join(root, 'missing'), NOW)).toEqual([]);
  });
});
