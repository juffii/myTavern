import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { Library } from '../src/server/library';
import { STData } from '../src/server/stdata';
import { normalizeCard } from '../src/core/st/card';
import { fileVersion } from '../src/server/versioned';
import { MAX_BATCH_CARDS, batchCards, cardBatchLines, ndjsonResponse } from '../src/server/card-batch';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-card-batch-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
const tempRoot = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-card-batch-')); roots.push(root); return root; };
const CODE = 'test';

/** A library over a SillyTavern folder holding the cards Ann and Bob. */
async function fixture() {
  const root = tempRoot();
  const stDir = path.join(root, 'st');
  const st = new STData(stDir);
  fs.mkdirSync(st.dir('characters'), { recursive: true });
  await st.createCharacter(normalizeCard({ name: 'Ann', description: 'Ann, at length.', first_mes: 'Hi.' }, 'Ann.png'));
  await st.createCharacter(normalizeCard({ name: 'Bob', description: 'Bob, briefly.', first_mes: 'Yo.' }, 'Bob.png'));
  const library = new Library(path.join(root, 'app', 'library'), path.join(root, 'app', 'backups'), stDir);
  return { library };
}

const collect = async (lines: AsyncIterable<string>) => { const out: any[] = []; for await (const line of lines) out.push(JSON.parse(line)); return out; };
const version = (library: Library, avatar: string) => fileVersion(library.avatarPath(avatar), CODE);

describe('the cards a batch names', () => {
  it('takes avatars with or without a version', () => {
    expect(batchCards({ cards: [{ avatar: 'A.png', version: 'v1' }, { avatar: 'B.png' }, { avatar: 'C.png', version: '' }] }))
      .toEqual([{ avatar: 'A.png', version: 'v1' }, { avatar: 'B.png' }, { avatar: 'C.png' }]);
    expect(batchCards({ cards: [] })).toEqual([]);
  });

  it(`refuses what is not a list of cards, and more than ${MAX_BATCH_CARDS}`, () => {
    for (const body of [null, {}, { cards: 'A.png' }, { cards: [{}] }, { cards: [{ avatar: 1 }] }, { cards: [{ avatar: 'A.png', version: 2 }] }]) {
      expect(batchCards(body)).toHaveProperty('error');
    }
    expect(batchCards({ cards: Array.from({ length: MAX_BATCH_CARDS }, (_, i) => ({ avatar: `${i}.png` })) })).toHaveLength(MAX_BATCH_CARDS);
    expect(batchCards({ cards: Array.from({ length: MAX_BATCH_CARDS + 1 }, (_, i) => ({ avatar: `${i}.png` })) })).toHaveProperty('error');
  });
});

describe('the answer to a batch', () => {
  it('is a line per card in the order asked: unchanged when the version is current, else the card as its GET reads it', async () => {
    const { library } = await fixture();
    const [ann, bob] = [await version(library, 'Ann.png'), await version(library, 'Bob.png')];
    expect(ann).toBeTruthy();
    const lines = await collect(cardBatchLines(library, CODE, [{ avatar: 'Bob.png', version: 'an older one' }, { avatar: 'Ann.png', version: ann }, { avatar: 'Ann.png' }]));
    expect(lines).toEqual([
      { avatar: 'Bob.png', version: bob, card: JSON.parse(JSON.stringify(await library.getCharacter('Bob.png'))) },
      { avatar: 'Ann.png', version: ann, unchanged: true },
      { avatar: 'Ann.png', version: ann, card: JSON.parse(JSON.stringify(await library.getCharacter('Ann.png'))) },
    ]);
  });

  it('sends a card in full again once its file changed', async () => {
    const { library } = await fixture();
    const before = await version(library, 'Ann.png');
    const card = await library.getCharacter('Ann.png');
    await library.saveCharacter('Ann.png', { ...card, data: { ...card.data, description: 'Ann, rewritten.' } });
    const [line] = await collect(cardBatchLines(library, CODE, [{ avatar: 'Ann.png', version: before }]));
    expect(line.version).not.toBe(before);
    expect(line.version).toBe(await version(library, 'Ann.png'));
    expect(line.card.data.description).toBe('Ann, rewritten.');
  });

  it('answers a card it cannot read with an error, and still sends the others', async () => {
    const { library } = await fixture();
    fs.writeFileSync(path.join(library.source.dir('characters'), 'Broken.png'), 'not a picture');
    const lines = await collect(cardBatchLines(library, CODE, [{ avatar: 'Missing.png' }, { avatar: '../Escape.png' }, { avatar: 'Broken.png' }, { avatar: 'Bob.png' }]));
    expect(lines.map(l => l.avatar)).toEqual(['Missing.png', '../Escape.png', 'Broken.png', 'Bob.png']);
    expect(lines[0]).toEqual({ avatar: 'Missing.png', error: 'not found' });
    expect(lines[1].error).toBeTruthy();
    expect(lines[2].error).toBeTruthy();
    expect(lines[3].card.name).toBe('Bob');
  });
});

describe('the batch response', () => {
  /** lines that wait for `release` after the first one */
  const held = () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const lines = (async function* () { yield '{"n":1}'; await gate; yield '{"n":2}'; })();
    return { lines, release };
  };

  it('sends each line as it is made, compressed and flushed when the browser takes gzip', async () => {
    const { lines, release } = held();
    const res = ndjsonResponse(lines, 'gzip, deflate, br');
    expect(res.headers.get('content-type')).toMatch(/^application\/x-ndjson/);
    expect(res.headers.get('content-encoding')).toBe('gzip');
    const reader = res.body!.getReader();
    // the first line arrives while the second is not made yet
    const first = await reader.read();
    expect(zlib.gunzipSync(first.value!, { finishFlush: zlib.constants.Z_SYNC_FLUSH }).toString()).toBe('{"n":1}\n');
    release();
    const rest: Uint8Array[] = [first.value!];
    for (let r = await reader.read(); !r.done; r = await reader.read()) rest.push(r.value);
    expect(zlib.gunzipSync(Buffer.concat(rest)).toString()).toBe('{"n":1}\n{"n":2}\n');
  });

  it('is plain text for a client without gzip', async () => {
    const { lines, release } = held();
    release();
    const res = ndjsonResponse(lines, undefined);
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(await res.text()).toBe('{"n":1}\n{"n":2}\n');
  });

  it('stops reading cards when the client goes away', async () => {
    let made = 0;
    const lines = (async function* () { for (;;) { made++; yield JSON.stringify({ n: made }); await new Promise(resolve => setTimeout(resolve, 5)); } })();
    const res = ndjsonResponse(lines, 'gzip');
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise(resolve => setTimeout(resolve, 100));
    const after = made;
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(made).toBe(after);
  });
});
