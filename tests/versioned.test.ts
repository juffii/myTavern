import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Library } from '../src/server/library';
import { STData } from '../src/server/stdata';
import { readCardFromPng } from '../src/server/png';
import { normalizeCard, normalizeWorldEntry } from '../src/core/st/card';
import { diff, textHash } from '../src/core/json-patch';
import { applySettingChanges, cardFile, patchDoc, presetFile, savedVersion, settingHashes, worldFile } from '../src/server/versioned';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) {
    const resolved = path.resolve(root);
    if (path.dirname(resolved) !== path.resolve(os.tmpdir()) || !path.basename(resolved).startsWith('mytavern-versioned-')) throw new Error('Unsafe fixture cleanup');
    fs.rmSync(resolved, { recursive: true, force: true });
  }
});
const tempRoot = () => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-versioned-')); roots.push(root); return root; };
const CODE = 'test';
const plain = <T>(v: T): T => JSON.parse(JSON.stringify(v));

/** A library over a SillyTavern folder holding a book `Lore` of three entries and a card linked to it. */
async function fixture() {
  const root = tempRoot();
  const stDir = path.join(root, 'st');
  const st = new STData(stDir);
  fs.mkdirSync(st.dir('characters'), { recursive: true });
  await st.saveWorld('Lore', { entries: Object.fromEntries([0, 1, 2].map(uid => [uid, normalizeWorldEntry({ uid, key: [`k${uid}`], content: `entry ${uid}` }, uid)])) } as any);
  const avatar = await st.createCharacter(normalizeCard({ name: 'Ann', description: 'A long description.', first_mes: 'Hi.', extensions: { world: 'Lore' } }, 'Ann.png'));
  const library = new Library(path.join(root, 'app', 'library'), path.join(root, 'app', 'backups'), stDir);
  return { root, st, library, avatar };
}

describe('saving a change to a world book', () => {
  it('applies a change made against the version on disk, and says the version it made', async () => {
    const { library } = await fixture();
    const doc = worldFile(library, CODE, 'Lore');
    const base = await doc.version();
    const book = plain(await library.getWorld('Lore'))!;
    const edited = plain(book);
    edited.entries['1'].content = 'entry 1, edited';
    const answer = await patchDoc(doc, { base, ops: diff(book, edited) });
    expect(answer.status).toBe(200);
    if (answer.status !== 200) return;
    expect(answer.body.version).toBe(await doc.version());
    expect(answer.body.version).not.toBe(base);
    expect(answer.body.fix).toBeUndefined();
    expect((await library.getWorld('Lore'))!.entries['1'].content).toBe('entry 1, edited');
  });

  it('refuses a change against another version, and changes nothing', async () => {
    const { library } = await fixture();
    const doc = worldFile(library, CODE, 'Lore');
    const base = await doc.version();
    const book = plain(await library.getWorld('Lore'))!;
    // another page saves the book whole
    await library.saveWorld('Lore', { ...book, entries: { ...book.entries, '0': { ...book.entries['0'], content: 'theirs' } } });
    const edited = plain(book);
    edited.entries['2'].content = 'mine';
    const answer = await patchDoc(doc, { base, ops: diff(book, edited) });
    expect(answer.status).toBe(409);
    const now = (await library.getWorld('Lore'))!;
    expect([now.entries['0'].content, now.entries['2'].content]).toEqual(['theirs', 'entry 2']);
  });

  it('refuses operations that do not fit, a missing base and a missing book', async () => {
    const { library } = await fixture();
    const doc = worldFile(library, CODE, 'Lore');
    const base = await doc.version();
    expect((await patchDoc(doc, { base, ops: [{ op: 'replace', path: '/entries/99/content', value: 'x' }] })).status).toBe(409);
    expect((await patchDoc(doc, { ops: [] })).status).toBe(409);
    expect((await patchDoc(doc, null)).status).toBe(409);
    expect((await patchDoc(worldFile(library, CODE, 'Missing'), { base: '', ops: [] })).status).toBe(409);
    expect(await doc.version()).toBe(base);
  });

  it('writes a book from the SillyTavern folder into the library, as the whole save does', async () => {
    const { library, st } = await fixture();
    const doc = worldFile(library, CODE, 'Lore');
    const book = plain(await library.getWorld('Lore'))!;
    const edited = plain(book);
    edited.entries['0'].comment = 'Renamed';
    expect((await patchDoc(doc, { base: await doc.version(), ops: diff(book, edited) })).status).toBe(200);
    expect(library.worldFile('Lore')).toBe(path.join(library.dir('worlds'), 'Lore.json'));
    expect((await st.getWorld('Lore'))!.entries['0'].comment).toBe('');
    // the same bytes the whole save writes
    const patched = fs.readFileSync(library.worldFile('Lore')!, 'utf8');
    await library.saveWorld('Lore', edited);
    expect(fs.readFileSync(library.worldFile('Lore')!, 'utf8')).toBe(patched);
  });

  it('after a whole save, says what reading the book back changed', async () => {
    const { library } = await fixture();
    const doc = worldFile(library, CODE, 'Lore');
    // sent without its name and with an entry lacking most fields: the read completes both
    const sent = { entries: { '5': { uid: 5, content: 'new' } } };
    await library.saveWorld('Lore', sent as any);
    const { version, fix } = await savedVersion(doc, sent);
    expect(version).toBe(await doc.version());
    const known = (await import('../src/core/json-patch')).applyPatch(plain(sent), fix ?? []);
    expect(known).toEqual(plain(await library.getWorld('Lore')));
  });
});

describe('saving a change to a card', () => {
  it('writes the card as the whole save does, the linked book embedded again', async () => {
    const { library, avatar } = await fixture();
    const doc = cardFile(library, CODE, avatar);
    const card = plain(await library.getCharacter(avatar));
    const edited = plain(card);
    edited.data.personality = 'Curious.';
    const answer = await patchDoc(doc, { base: await doc.version(), ops: diff(card, edited) });
    expect(answer.status).toBe(200);
    const patched = readCardFromPng(fs.readFileSync(library.avatarPath(avatar)));
    expect(patched.data.personality).toBe('Curious.');
    expect(patched.data.character_book.entries).toHaveLength(3);
    // the card was in the SillyTavern folder: now in the library, as a whole save puts it
    expect(library.avatarPath(avatar)).toBe(path.join(library.dir('characters'), avatar));
    await library.saveCharacter(avatar, edited, { backup: false });
    const whole = readCardFromPng(fs.readFileSync(library.avatarPath(avatar)));
    expect({ ...patched, create_date: 0 }).toEqual({ ...whole, create_date: 0 });
  });

  it('refuses a card without a name, which the whole save would refuse too', async () => {
    const { library, avatar } = await fixture();
    const doc = cardFile(library, CODE, avatar);
    const answer = await patchDoc(doc, { base: await doc.version(), ops: [{ op: 'replace', path: '/data/name', value: '' }] });
    expect(answer.status).toBe(409);
    expect((await library.getCharacter(avatar)).data.name).toBe('Ann');
  });
});

describe('saving a change to a preset', () => {
  it('changes the file as it was saved', async () => {
    const { library } = await fixture();
    const sent = { temperature: 1, prompts: [{ identifier: 'a', content: 'one' }, { content: 'no identifier' }] };
    await library.savePreset('Mine', sent as any);
    const doc = presetFile(library, CODE, 'Mine');
    // what the page sent is what the file holds: nothing to fix
    const { version, fix } = await savedVersion(doc, sent);
    expect(fix).toBeUndefined();
    const edited = plain(sent);
    edited.prompts[0].content = 'two';
    expect((await patchDoc(doc, { base: version, ops: diff(sent, edited) })).status).toBe(200);
    expect(JSON.parse(fs.readFileSync(library.presetFile('Mine')!, 'utf8'))).toEqual(edited);
  });
});

describe('saving a change to the settings', () => {
  const data = () => ({ extensionSettings: { big: 'x'.repeat(5000), small: { on: false } }, regex: [{ id: 'a' }], profiles: [{ id: 'p' }] } as Record<string, unknown>);

  it('applies a change made against the value the server has', () => {
    const settings = data();
    const base = textHash(JSON.stringify(settings.extensionSettings));
    const result = applySettingChanges(settings, { extensionSettings: { base, ops: [{ op: 'replace', path: '/small/on', value: true }] } });
    expect('values' in result && (result.values.extensionSettings as any).small.on).toBe(true);
    // worked on a copy: the store saves what it is given
    expect((settings.extensionSettings as any).small.on).toBe(false);
    if ('values' in result) expect(settingHashes(result.values, ['extensionSettings']).extensionSettings).toBe(textHash(JSON.stringify(result.values.extensionSettings)));
  });

  it('refuses all when any value is another than the change was made against', () => {
    const settings = data();
    const result = applySettingChanges(settings, {
      extensionSettings: { base: textHash(JSON.stringify(settings.extensionSettings)), ops: [{ op: 'replace', path: '/small/on', value: true }] },
      regex: { base: textHash('[]'), ops: [] },
    });
    expect(result).toEqual({ conflict: ['regex'] });
  });

  it('refuses the settings the server takes only whole, and changes that do not fit', () => {
    const settings = data();
    expect(applySettingChanges(settings, { profiles: { base: textHash(JSON.stringify(settings.profiles)), ops: [] } })).toEqual({ conflict: ['profiles'] });
    expect(applySettingChanges(settings, { extensionSettings: { base: textHash(JSON.stringify(settings.extensionSettings)), ops: [{ op: 'remove', path: '/none' }] } })).toEqual({ conflict: ['extensionSettings'] });
    expect(applySettingChanges(settings, { missing: { base: '', ops: [] } })).toEqual({ conflict: ['missing'] });
  });
});

describe('textHash', () => {
  it('is the same for the same text and differs for another', () => {
    const text = JSON.stringify({ a: 'b'.repeat(1000), c: [1, 2, 3] });
    expect(textHash(text)).toBe(textHash(String(text)));
    expect(textHash(text)).not.toBe(textHash(text.replace('1', '4')));
    expect(textHash('ab')).not.toBe(textHash('ba'));
  });
});
