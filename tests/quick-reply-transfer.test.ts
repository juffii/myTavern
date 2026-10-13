import { describe, expect, it } from 'vitest';
import { normalizeQuickReplySet, parseQuickReplyText } from '../src/core/quick-reply';
import { transferQuickReply } from '../src/core/quick-reply-transfer';

const fixture = () => {
  const sets = ['Source', 'Target'].map(name => normalizeQuickReplySet({ name, qrList: [
    { id: 8, label: 'Original', message: '/return {{arg::x}}', custom: { keep: true }, contextList: [{ set: 'Target', isChained: true }] },
  ] }));
  const saves: string[] = [];
  const host = { getSet: (name: string) => sets.find(set => set.name === name), saveSet: async (set: typeof sets[0]) => {
    saves.push(set.name); Object.assign(host.getSet(set.name)!, normalizeQuickReplySet(structuredClone(set)));
  } };
  return { host, sets, saves };
};

describe('Single QR import and transfer', () => {
  it('reads ST QR JSON or plaintext, preserves custom fields and discards the imported ID', () => {
    const { sets } = fixture();
    const parsed = parseQuickReplyText(JSON.stringify(sets[0].qrList[0]), false);
    expect(parsed.id).toBeUndefined();
    expect(parsed).toMatchObject({ label: 'Original', custom: { keep: true }, contextList: [{ set: 'Target', isChained: true }] });
    expect(parseQuickReplyText('/return PLAIN')).toEqual({ label: '', message: '/return PLAIN' });
    for (const bad of ['null', '[]', '{}', '{"label":"x","message":3}', '{"label":"x","message":"y","contextList":[null]}']) {
      expect(() => parseQuickReplyText(bad)).toThrow();
    }
    expect(() => parseQuickReplyText('invalid', false)).toThrow('JSON');
  });
  it('assigns a destination ID, saves the destination first and preserves source content when copying', async () => {
    const { host, sets, saves } = fixture();
    const copy = await transferQuickReply(host, 'Source', 'Target', 8, true);
    expect(copy).toMatchObject({ id: 9, custom: { keep: true } });
    expect(sets[0].qrList).toHaveLength(1); expect(sets[1].qrList).toHaveLength(2);
    expect(saves).toEqual(['Target']);
    await transferQuickReply(host, 'Source', 'Target', 8);
    expect(sets[0].qrList).toHaveLength(0); expect(saves).toEqual(['Target', 'Target', 'Source']);
  });
  it('rolls back the inserted reply if source saving fails, keeping unrelated newer target edits', async () => {
    const { host, sets } = fixture();
    const save = host.saveSet;
    host.saveSet = async set => {
      if (set.name === 'Source') { sets[1].qrList[0].title = 'newer'; throw new Error('source failed'); }
      await save(set);
    };
    await expect(transferQuickReply(host, 'Source', 'Target', 8)).rejects.toThrow('source failed');
    expect(sets[0].qrList).toHaveLength(1); expect(sets[1].qrList).toHaveLength(1);
    expect(sets[1].qrList[0].title).toBe('newer'); expect(sets[1].idIndex).toBe(9);
  });
  it('keeps the source when destination saving fails and preserves a changed source during the operation', async () => {
    const failed = fixture(); failed.host.saveSet = async () => { throw new Error('target failed'); };
    await expect(transferQuickReply(failed.host, 'Source', 'Target', 8)).rejects.toThrow('target failed');
    expect(failed.sets.map(set => set.qrList.length)).toEqual([1, 1]);
    const changed = fixture(), save = changed.host.saveSet;
    changed.host.saveSet = async set => { await save(set); if (set.qrList.length === 2) changed.sets[0].qrList[0].message = 'newer'; };
    await expect(transferQuickReply(changed.host, 'Source', 'Target', 8)).rejects.toThrow('changed during');
    expect(changed.sets[0].qrList[0].message).toBe('newer'); expect(changed.sets[1].qrList).toHaveLength(1);
  });
  it('reports rollback failure without removing the source or a newly edited destination copy', async () => {
    const { host, sets } = fixture(), save = host.saveSet;
    host.saveSet = async set => {
      if (set.name === 'Source') { sets[1].qrList[1].message = 'new copy edit'; throw new Error('failed'); }
      await save(set);
    };
    await expect(transferQuickReply(host, 'Source', 'Target', 8)).rejects.toThrow('the source reply was kept');
    expect(sets[0].qrList).toHaveLength(1); expect(sets[1].qrList[1].message).toBe('new copy edit');
  });
  it('does not remove the source when a concurrent target change supersedes the save response', async () => {
    const { host, sets } = fixture(), save = host.saveSet;
    host.saveSet = async set => {
      await save(set);
      if (set.qrList.length === 2) sets[1].qrList[1].message = 'concurrent edit';
    };
    await expect(transferQuickReply(host, 'Source', 'Target', 8)).rejects.toThrow('the source reply was kept');
    expect(sets[0].qrList).toHaveLength(1); expect(sets[1].qrList[1].message).toBe('concurrent edit');
  });
});
