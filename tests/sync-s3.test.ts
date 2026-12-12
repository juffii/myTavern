import fs from 'node:fs';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CorruptBucketError, newHeader, objectName, open, openHeader, seal, WrongPassphraseError } from '../src/server/sync/crypto';
import { HEADER_KEY, MANIFEST_KEY, prepareBucket, s3Driver } from '../src/server/sync/remote-s3';
import { S3Bucket, type S3Settings } from '../src/server/sync/s3';
import { runSync } from '../src/server/sync/engine';
import { SyncStore } from '../src/server/sync/state';
import { chatFile, contents, folder, put, read } from './sync-helpers';
import { startMockS3, type MockS3 } from './sync-s3-mock';

const FAST = { N: 1024, r: 8, p: 1 };

describe('the bucket\'s encryption', () => {
  it('opens what it sealed, under the same name only', async () => {
    const { keys } = await newHeader('correct horse', FAST);
    const data = Buffer.from('x'.repeat(5000));
    const sealed = seal(keys, 'objects/abc', data);
    expect(sealed.length).toBeLessThan(data.length);
    expect(open(keys, 'objects/abc', sealed).equals(data)).toBe(true);
    expect(() => open(keys, 'objects/other', sealed)).toThrow();
    const png = Buffer.from(Array.from({ length: 256 }, (_, i) => (i * 37) & 255));
    expect(open(keys, 'n', seal(keys, 'n', png)).equals(png)).toBe(true);
  });

  it('tells a wrong passphrase by the header\'s check', async () => {
    const { header } = await newHeader('right', FAST);
    await expect(openHeader(header, 'right')).resolves.toBeTruthy();
    await expect(openHeader(header, 'wrong')).rejects.toBeInstanceOf(WrongPassphraseError);
    await expect(openHeader({ format: 'something else' }, 'right')).rejects.toThrow(/not one myTavern wrote/);
  });

  it('refuses a tampered object', async () => {
    const { keys } = await newHeader('p', FAST);
    const sealed = seal(keys, 'objects/x', Buffer.from('secret content'));
    sealed[sealed.length - 20] ^= 1;
    expect(() => open(keys, 'objects/x', sealed)).toThrow();
  });

  it('names objects by the content\'s hash, revealing nothing', async () => {
    const a = (await newHeader('p', FAST)).keys, b = (await newHeader('p', FAST)).keys;
    expect(objectName(a, 'h1')).toBe(objectName(a, 'h1'));
    expect(objectName(a, 'h1')).not.toBe(objectName(a, 'h2'));
    expect(objectName(a, 'h1')).not.toBe(objectName(b, 'h1'));
    expect(objectName(a, 'h1')).toMatch(/^objects\/[0-9a-f]{64}$/);
  });
});

describe('syncing through a bucket', () => {
  let s3: MockS3;
  const roots: string[] = [];
  const make = (files: Record<string, string> = {}) => { const r = folder(files); roots.push(r); return r; };
  beforeAll(async () => { s3 = await startMockS3(); });
  afterAll(async () => { await s3.close(); });
  afterEach(() => {
    for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true });
    s3.objects.clear();
    s3.conditional = true;
    s3.beforePut = undefined;
    s3.skew = 0;
  });
  const settings = (): S3Settings => ({ endpoint: s3.url, region: 'us-east-1', bucket: 'test-bucket', prefix: 'mt/', pathStyle: true, accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'secret' });
  const bucket = () => new S3Bucket(settings(), true);
  const device = (root: string, name: string, passphrase = 'pass') => runSync({
    root, store: new SyncStore(root), options: { secrets: false, extensions: false }, busy: () => new Set(), room: async () => null,
    driver: s3Driver({ id: 'bucket', settings: settings(), passphrase, allowPrivate: true, store: new SyncStore(root), device: { id: `id-${name}`, name }, options: { secrets: false, extensions: false } }),
  });

  it('refuses a service without conditional writes, plainly', async () => {
    s3.conditional = false;
    await expect(prepareBucket(bucket(), 'pass', true)).rejects.toThrow(/does not support conditional writes/);
    expect([...s3.objects.keys()].filter(k => !k.startsWith('mt/mytavern-probe-'))).toEqual([]);
  });

  it('sets a bucket up once, and tells a wrong passphrase from the right one', async () => {
    expect(await prepareBucket(bucket(), 'pass', false)).toEqual({ existing: false });
    expect(s3.objects.has(`mt/${HEADER_KEY}`)).toBe(false);
    expect(await prepareBucket(bucket(), 'pass', true)).toEqual({ existing: false });
    expect(s3.objects.has(`mt/${HEADER_KEY}`)).toBe(true);
    expect(await prepareBucket(bucket(), 'pass', true)).toEqual({ existing: true });
    await expect(prepareBucket(bucket(), 'wrong', false)).rejects.toBeInstanceOf(WrongPassphraseError);
    expect(s3.unsigned).toBe(0);
  });

  it('carries files between two devices, encrypted, under names that say nothing', async () => {
    await prepareBucket(bucket(), 'pass', true);
    const laptop = make({ 'characters/Alice.png': 'alice card', 'chats/Alice/c.jsonl': chatFile('hello') });
    const desk = make({ 'worlds/World.json': '{"entries":{}}' });
    expect((await device(laptop, 'Laptop')).result).toMatchObject({ ok: true, sent: 2 });
    expect((await device(desk, 'Desk')).result).toMatchObject({ ok: true, received: 2, sent: 1 });
    expect((await device(laptop, 'Laptop')).result).toMatchObject({ ok: true, received: 1 });
    expect(contents(laptop)).toEqual(contents(desk));
    // the names and contents in the bucket give nothing away
    for (const [key, object] of s3.objects) {
      expect(key).toMatch(/^mt\/(mytavern-sync\.json|manifest|objects\/[0-9a-f]{64})$/);
      if (key !== `mt/${HEADER_KEY}`) expect(object.body.toString('latin1')).not.toMatch(/Alice|characters|hello/);
    }
    // a deletion travels, a change does
    fs.rmSync(`${desk}/worlds/World.json`);
    put(desk, 'characters/Alice.png', 'alice v2');
    expect((await device(desk, 'Desk')).result).toMatchObject({ ok: true, sent: 1, deletedThere: 1 });
    expect((await device(laptop, 'Laptop')).result).toMatchObject({ ok: true, received: 1, deletedHere: 1 });
    expect(read(laptop, 'characters/Alice.png')).toBe('alice v2');
    expect(read(laptop, 'worlds/World.json')).toBeNull();
  });

  it('keeps the losing version of a conflict here, since the bucket keeps none', async () => {
    await prepareBucket(bucket(), 'pass', true);
    const a = make({ 'worlds/W.json': 'base' });
    const b = make();
    await device(a, 'A');
    await device(b, 'B');
    put(b, 'worlds/W.json', 'b, older', Date.now() - 60_000);
    await device(b, 'B');
    put(a, 'worlds/W.json', 'a, newer', Date.now());
    const { result } = await device(a, 'A');
    expect(result).toMatchObject({ ok: true, conflicts: 1, sent: 1 });
    const kept = fs.readFileSync(`${a}/backups/sync/${result.run}/other-side/worlds/W.json`, 'utf8');
    expect(kept).toBe('b, older');
  });

  it('says a wrong passphrase or a damaged bucket, not just "error"', async () => {
    await prepareBucket(bucket(), 'pass', true);
    const a = make({ 'characters/A.png': 'card' });
    await device(a, 'A');
    const wrong = await device(make(), 'B', 'not the passphrase');
    expect(wrong.result.ok).toBe(false);
    expect(wrong.result.error).toBe(new WrongPassphraseError().message);
    // one byte of the stored card changed
    const objectKey = [...s3.objects.keys()].find(k => k.startsWith('mt/objects/'))!;
    s3.objects.get(objectKey)!.body[30] ^= 1;
    const damaged = await device(make(), 'C');
    expect(damaged.result.ok).toBe(false);
    expect(damaged.result.error).toBe(new CorruptBucketError('the stored version of characters/A.png').message);
  });

  it('two devices writing at once both keep their work: the second re-reads and merges', async () => {
    await prepareBucket(bucket(), 'pass', true);
    const x = make({ 'characters/Base.png': 'base' });
    const y = make();
    await device(x, 'X');
    await device(y, 'Y');
    put(x, 'characters/FromX.png', 'x');
    put(y, 'characters/FromY.png', 'y');
    // Y writes its manifest while X is between reading the manifest and writing its own
    let raced = false;
    s3.beforePut = async key => {
      if (key === `mt/${MANIFEST_KEY}` && !raced) {
        raced = true;
        s3.beforePut = undefined;
        expect((await device(y, 'Y')).result).toMatchObject({ ok: true, sent: 1 });
      }
    };
    const { result } = await device(x, 'X');
    expect(raced).toBe(true);
    expect(result).toMatchObject({ ok: true, sent: 1, received: 1, conflicts: 0 });
    expect(s3.log.filter(l => l.key === `mt/${MANIFEST_KEY}` && l.method === 'PUT' && l.status === 412)).toHaveLength(1);
    await device(y, 'Y');
    expect(Object.keys(contents(x)).sort()).toEqual(['characters/Base.png', 'characters/FromX.png', 'characters/FromY.png']);
    expect(contents(y)).toEqual(contents(x));
  });

  it('sweeps objects no manifest names once they are a day old', async () => {
    await prepareBucket(bucket(), 'pass', true);
    s3.pageSize = 2;
    const a = make({ 'characters/A.png': 'v1', 'characters/B.png': 'b', 'characters/C.png': 'c' });
    await device(a, 'A');
    const v1 = [...s3.objects.keys()].filter(k => k.startsWith('mt/objects/'));
    put(a, 'characters/A.png', 'v2');
    await device(a, 'A');
    // the old version of A is unnamed now, but young: it stays
    expect([...s3.objects.keys()].filter(k => k.startsWith('mt/objects/'))).toHaveLength(4);
    for (const key of v1) s3.objects.get(key)!.lastModified -= 2 * 86400000;
    const store = new SyncStore(a);
    await store.saveState('bucket', { ...store.state('bucket'), lastSweep: 0 });
    put(a, 'characters/B.png', 'b2');
    await device(a, 'A');
    const left = [...s3.objects.keys()].filter(k => k.startsWith('mt/objects/'));
    // A's first version and B's are named no more and old: gone; C's is still named, the new ones are young
    expect(left).toHaveLength(3);
    s3.pageSize = 1000;
    const fresh = make();
    expect((await device(fresh, 'Fresh')).result).toMatchObject({ ok: true, received: 3 });
    expect(read(fresh, 'characters/A.png')).toBe('v2');
  });

  it('reads times on the bucket\'s clock', async () => {
    await prepareBucket(bucket(), 'pass', true);
    s3.skew = 3_600_000;
    const a = make({ 'worlds/W.json': 'base' });
    const b = make();
    await device(a, 'A');
    await device(b, 'B');
    // A, whose edit is the earlier one, writes through a bucket an hour ahead; B's later edit still wins
    put(a, 'worlds/W.json', 'from A, earlier', Date.now() - 120_000);
    await device(a, 'A');
    put(b, 'worlds/W.json', 'from B, later', Date.now() - 60_000);
    const { result } = await device(b, 'B');
    expect(result).toMatchObject({ ok: true, conflicts: 1, sent: 1 });
    expect(read(b, 'worlds/W.json')).toBe('from B, later');
  });
});
