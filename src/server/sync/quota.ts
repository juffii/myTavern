/**
 * How much a user may still store, for the sync and the backup import, which stop before writing what would take
 * a user over a storage quota. The quotas are the accounts' (src/server/quota.ts): index.ts joins them here with
 * setStorageHooks (the user's quota less its measured usage), and tells their meter when a sync or an import
 * changed the folder. Without accounts there is no quota.
 */
import type { UserContext } from '../user-context';

interface StorageHooks {
  /** bytes the user may still add, null without a quota */
  room(user: UserContext): Promise<number | null>;
  /** the user's folder changed (the usage is measured again) */
  changed(user: UserContext): void;
}

let hooks: StorageHooks = { room: async () => null, changed: () => {} };

export function setStorageHooks(h: StorageHooks): void {
  hooks = h;
}

export const roomLeft = (user: UserContext): Promise<number | null> => hooks.room(user);
export const storageChanged = (user: UserContext): void => hooks.changed(user);
