import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { addQuickReply, collectQuickReplyLinks, normalizeQuickReplySet, rewriteQuickReplyLinks, type QuickReplySettings } from '../src/core/quick-reply';
import { STData } from '../src/server/stdata';

describe('SillyTavern Quick Reply format and configuration', () => {
  it('migrates v1 slots without losing automation and context links', () => {
    const set = normalizeQuickReplySet({ name: 'Legacy', quickActionEnabled: true, AutoInputInject: true, quickReplySlots: [
      { label: 'A', mes: '/echo hello', hidden: true, autoExecute_appStartup: true, autoExecute_beforeGeneration: true,
        contextMenu: [{ preset: 'Other', chain: true }] },
    ] });
    expect(set).toMatchObject({ version: 2, disableSend: true, injectInput: true, qrList: [
      { id: 1, label: 'A', message: '/echo hello', isHidden: true, preventAutoExecute: true,
        executeOnStartup: true, executeBeforeGeneration: true, contextList: [{ set: 'Other', isChained: true }] },
    ] });
    expect(set.quickReplySlots).toBeUndefined();
  });
  it('preserves custom fields and stable IDs across edits, duplication and round trips', () => {
    const set = normalizeQuickReplySet({ name: 'Test', idIndex: 40, custom: { extension: true }, qrList: [
      { id: 5, label: 'A', message: 'a', customField: { value: 1 } }, { id: 5, label: 'B', message: 'b' },
    ] });
    expect(set.qrList.map(qr => qr.id)).toEqual([5, 41]);
    const copy = addQuickReply(set, set.qrList[0]);
    expect(copy.id).toBe(42);
    set.qrList.splice(2, 1);
    expect(addQuickReply(set).id).toBe(43);
    expect(normalizeQuickReplySet(JSON.parse(JSON.stringify(set)))).toEqual(set);
    expect(set.custom).toEqual({ extension: true });
    expect(copy.customField).toEqual({ value: 1 });
  });
  it.each([null, [], {}, { name: 'Bad', qrList: [null] }, { name: 'Bad', qrList: [{ label: 'x', message: 5 }] },
    { name: 'Bad', version: 3, qrList: [] }, { name: 'Bad', qrList: [{ label: 'x', message: 'a', contextList: [null] }] }])('rejects invalid data %j', value => {
    expect(() => normalizeQuickReplySet(value)).toThrow();
  });
  it('keeps hidden and repeated scope links active and only rewrites the selected name', () => {
    const settings: QuickReplySettings = { isEnabled: true, isCombined: false, isPopout: false, showPopoutButton: true,
      config: { setList: [{ set: 'A', isVisible: false }] }, characterConfigs: { 'test.png': { setList: [{ set: 'A', isVisible: true }] } } };
    const chat = { setList: [{ set: 'B', isVisible: true }, { set: 'A', isVisible: true }] };
    expect(collectQuickReplyLinks(settings, chat, 'test.png').map(l => l.set)).toEqual(['A', 'B', 'A', 'A']);
    rewriteQuickReplyLinks(chat, 'A', 'Renamed');
    expect(chat.setList).toEqual([{ set: 'B', isVisible: true }, { set: 'Renamed', isVisible: true }]);
    rewriteQuickReplyLinks(chat, 'Renamed');
    expect(chat.setList).toEqual([{ set: 'B', isVisible: true }]);
  });
});

describe('QuickReplies disk persistence', () => {
  const roots: string[] = [];
  afterEach(async () => { for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true }); });
  const fixture = async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mytavern-qr-')); roots.push(root);
    return { root, data: new STData(path.join(root, 'st'), path.join(root, 'backups')) };
  };
  it('uses ST JSON format and backs up overwrite, rename and delete', async () => {
    const { root, data } = await fixture();
    const set = normalizeQuickReplySet({ name: 'Example', qrList: [{ id: 7, label: 'A', message: 'first' }] });
    await data.saveQuickReplySet(set, true);
    set.qrList[0].message = 'updated';
    await data.saveQuickReplySet(set);
    const files = await data.listJsonDir('QuickReplies');
    expect(files[0].data).toEqual(set);
    const backups = await fs.readdir(path.join(root, 'backups', 'quick-replies'));
    expect(JSON.parse(await fs.readFile(path.join(root, 'backups', 'quick-replies', backups[0]), 'utf8')).qrList[0].message).toBe('first');
    const renamed = await data.renameQuickReplySet('Example', '中文回复集');
    expect(renamed.name).toBe('中文回复集');
    expect((await data.listJsonDir('QuickReplies')).map(s => s.name)).toEqual(['中文回复集']);
    await data.deleteQuickReplySet('中文回复集');
    expect(await data.listJsonDir('QuickReplies')).toEqual([]);
    expect((await fs.readdir(path.join(root, 'backups', 'quick-replies'))).length).toBe(2);
  });
  it('refuses name collisions, traversal and invalid payloads without touching existing files', async () => {
    const { data } = await fixture();
    const set = normalizeQuickReplySet({ name: 'Existing', qrList: [] });
    await data.saveQuickReplySet(set, true);
    await expect(data.saveQuickReplySet(set, true)).rejects.toThrow('already exists');
    await data.saveQuickReplySet({ ...set, name: 'Other' }, true);
    await expect(data.renameQuickReplySet('Other', 'Existing')).rejects.toThrow('already exists');
    await expect(data.saveQuickReplySet({ ...set, name: '../escape' })).rejects.toThrow();
    await expect(data.deleteQuickReplySet('../escape')).rejects.toThrow();
    await expect(data.saveQuickReplySet({ name: 'Existing', qrList: [null] })).rejects.toThrow();
    expect((await data.listJsonDir('QuickReplies')).map(s => s.name)).toEqual(['Existing', 'Other']);
  });
});
