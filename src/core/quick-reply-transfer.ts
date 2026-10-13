import { addQuickReply, type QuickReply, type QuickReplySet } from './quick-reply';
import { isEqual } from 'lodash-es';

export interface QuickReplyTransferHost {
  getSet: (name: string) => QuickReplySet | undefined;
  saveSet: (set: QuickReplySet) => Promise<unknown>;
}

/** Save the destination before removing the source; roll back only the inserted reply on failure. */
export async function transferQuickReply(host: QuickReplyTransferHost, from: string, to: string, id: number, copy = false): Promise<QuickReply> {
  const source = host.getSet(from), target = host.getSet(to);
  if (!source || !target) throw new Error('Quick reply set not found');
  const reply = source.qrList.find(qr => qr.id === id);
  if (!reply) throw new Error('Quick reply not found');
  if (from === to && !copy) return reply;
  const original = structuredClone(reply);
  const destination = structuredClone(target);
  const added = addQuickReply(destination, structuredClone(original));
  await host.saveSet(destination);
  try {
    const inserted = host.getSet(to)?.qrList.find(qr => qr.id === added.id);
    if (!inserted || !isEqual(inserted, added)) throw new Error('The target set changed during the transfer; try again');
    if (copy) return added;
    const latest = host.getSet(from);
    const current = latest?.qrList.find(qr => qr.id === id);
    if (!current || !isEqual(current, original)) throw new Error('The source reply changed during the move; try again');
    const remaining = structuredClone(latest!);
    remaining.qrList = remaining.qrList.filter(qr => qr.id !== id);
    await host.saveSet(remaining);
  } catch (error) {
    try {
      const latest = host.getSet(to);
      if (!latest) throw new Error('The target set no longer exists');
      const inserted = latest.qrList.find(qr => qr.id === added.id);
      if (inserted && !isEqual(inserted, added)) throw new Error('The target copy was modified');
      const restored = structuredClone(latest);
      restored.qrList = restored.qrList.filter(qr => qr.id !== added.id);
      await host.saveSet(restored);
    } catch {
      throw new Error(`The move did not finish and the target copy could not be removed; the source reply was kept. ${(error as Error).message}`);
    }
    throw error;
  }
  return added;
}
