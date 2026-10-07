import { describe, expect, it, vi } from 'vitest';
import { normalizeQuickReplySet } from '../src/core/quick-reply';
import { QuickReplyApi, type QuickReplyApiHost } from '../src/core/quick-reply-api';

const fixture = () => {
  const sets = ['One', 'Two'].map(name => normalizeQuickReplySet({ name, qrList: [] }));
  const config = { setList: [] as Array<{ set: string; isVisible: boolean }> };
  let chat: typeof config | undefined;
  const written: any[] = [];
  const host: QuickReplyApiHost = { sets, globalConfig: () => config, chatConfig: () => chat,
    saveSet: vi.fn(async snapshot => { written.push(snapshot); }),
    saveConfig: vi.fn(async () => {}), changed: vi.fn(), failed: vi.fn(),
    deleteSet: vi.fn(async name => { sets.splice(sets.findIndex(set => set.name === name), 1); }),
    execute: vi.fn(async (_set, qr, args) => `${qr.message}:${args.value}`), executeIndex: vi.fn(async index => String(index)) };
  return { api: new QuickReplyApi(host), host, config, written, openChat: () => { chat = { setList: [] }; return chat; } };
};

describe('ST QuickReplyApi', () => {
  it('returns live objects synchronously and serializes each snapshot without losing successive edits', async () => {
    const { api, written } = fixture();
    const qr = api.createQuickReply('One', 'A', { message: 'first', executeOnUser: true, custom: 'keep' });
    expect(qr.id).toBeGreaterThan(0);
    expect(api.getQrByLabel('One', 'A')).toBe(qr);
    expect(api.getQrByLabel('One', String(qr.id))).toBeUndefined();
    expect(api.getQrByLabel('One', qr.id)).toBe(qr);
    expect(api.updateQuickReply('One', qr.id, { newLabel: 'B', message: 'second', isHidden: true })).toBe(qr);
    api.updateQuickReply('One', 'B', { title: 'title' });
    expect(qr.executeOnUser).toBe(true);
    await api.whenIdle();
    expect(written.map(set => set.qrList[0].message)).toEqual(['first', 'second', 'second']);
    expect(written[0].qrList[0].label).toBe('A');
    expect(written[2].qrList[0]).toMatchObject({ label: 'B', title: 'title', custom: 'keep', isHidden: true });
  });
  it('keeps active sets and button visibility separate, preserves repeat add visibility and skips chat operations before opening', async () => {
    const { api, config, host, openChat } = fixture();
    api.addChatSet('Missing'); expect(host.changed).not.toHaveBeenCalled();
    api.addGlobalSet('One', false); api.addGlobalSet('One', true);
    expect(config.setList).toEqual([{ set: 'One', isVisible: false }]);
    api.toggleGlobalSet('One'); expect(api.listGlobalSets()).toEqual([]);
    const chat = openChat(); api.toggleChatSet('Two', false);
    expect(chat.setList).toEqual([{ set: 'Two', isVisible: false }]);
    api.removeChatSet('Two'); expect(api.listChatSets()).toEqual([]);
    await api.whenIdle();
  });
  it('manages context links and distinct automation IDs without changing reply identity', async () => {
    const { api } = fixture();
    const qr = api.createQuickReply('One', 'A', { automationId: 'trigger' });
    api.createQuickReply('Two', 'B', { automationId: 'trigger' });
    api.createContextItem('One', qr.id, 'Two', true);
    expect(qr.contextList).toEqual([{ set: 'Two', isChained: true }]);
    api.createContextItem('One', qr.id, 'Two', false); api.deleteContextItem('One', qr.id, 'Two');
    expect(qr.contextList).toEqual([{ set: 'Two', isChained: false }]);
    api.clearContextMenu('One', qr.id); expect(qr.contextList).toEqual([]);
    expect(api.listAutomationIds()).toEqual(['trigger']);
    await api.whenIdle();
  });
  it('matches ST overwrite and omitted set flags, rejects missing targets and routes execution', async () => {
    const { api } = fixture();
    api.createQuickReply('One', 'Old'); await api.createSet('One', { disableSend: true, injectInput: true });
    expect(api.listQuickReplies('One')).toEqual([]);
    await api.updateSet('One', { injectInput: true });
    expect(api.getSetByName('One')).toMatchObject({ disableSend: false, placeBeforeInput: false, injectInput: true });
    const qr = api.createQuickReply('One', 'A', { message: 'message' });
    expect(await api.executeQuickReply('One', qr.id, { value: 'args' })).toBe('message:args');
    expect(await api.executeQuickReplyByIndex(0)).toBe('0');
    expect(() => api.updateQuickReply('One', 'missing')).toThrow();
    expect(() => api.listQuickReplies('missing')).toThrow();
    await api.deleteSet('One'); expect(api.listSets()).toEqual(['Two']);
  });
  it('reports failed writes, rejects explicit flush and permits a later retry', async () => {
    const { api, host } = fixture();
    vi.mocked(host.saveSet).mockRejectedValueOnce(new Error('disk failure'));
    const qr = api.createQuickReply('One', 'A');
    await expect(api.whenIdle()).rejects.toThrow('disk failure');
    expect(host.failed).toHaveBeenCalledOnce();
    expect(api.getQrByLabel('One', 'A')).toBe(qr);
    api.save(api.requireSet('One')); await expect(api.whenIdle()).resolves.toBeUndefined();
  });
});
