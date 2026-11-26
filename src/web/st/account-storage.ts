/**
 * ST scripts/util/AccountStorage.js: string values kept with the account's settings (settings.json
 * `accountStorage`) rather than in the browser, so they follow the user to every device. Loaded from the
 * settings the first time it is used; on first load it takes over the keys ST moves out of localStorage,
 * and the ones myTavern used to keep there.
 */
import { st } from './state';

const MIGRATED_MARKER = '__migrated';
/** ST's MIGRATABLE_KEYS */
const MIGRATABLE_KEYS = [
  /^AlertRegex_/, /^AlertWI_/, /^Assets_SkipConfirm_/, /^Characters_PerPage$/, /^DataBank_sortField$/, /^DataBank_sortOrder$/,
  /^extension_update_nag$/, /^extensions_sortByName$/, /^FeatherlessModels_PerPage$/, /^GroupMembers_PerPage$/, /^GroupCandidates_PerPage$/,
  /^LNavLockOn$/, /^LNavOpened$/, /^mediaWarningShown:/, /^NavLockOn$/, /^NavOpened$/, /^Personas_PerPage$/, /^Personas_GridView$/,
  /^Proxy_SkipConfirm_/, /^qr--executeShortcut$/, /^qr--syntax$/, /^qr--tabSize$/, /^qr--wrap$/, /^RegenerateWithCtrlEnter$/,
  /^SelectedNavTab$/, /^sendAsNamelessWarningShown$/, /^StoryStringValidationCache$/, /^WINavOpened$/, /^WI_PerPage$/, /^world_info_sort_order$/,
];
/** what myTavern kept in localStorage before: `mytavern:account:<key>`, and the welcome assistant */
const MYTAVERN_PREFIX = 'mytavern:account:';
const MYTAVERN_KEYS: Record<string, string> = { 'mytavern:assistant': 'assistant' };

let save: () => void = () => {};
/** How a change is saved (ST: saveSettingsDebounced); set by the context once it exists. */
export function setAccountStorageSaver(fn: () => void): void { save = fn; }

class AccountStorage {
  #state: Record<string, string> = {};
  #ready = false;

  #migrateLocalStorage(): void {
    const keys: string[] = [];
    try { for (let i = 0; i < globalThis.localStorage.length; i++) keys.push(globalThis.localStorage.key(i)!); } catch { return; }
    for (const key of keys) {
      const target = MIGRATABLE_KEYS.some(k => k.test(key)) ? key : key.startsWith(MYTAVERN_PREFIX) ? key.slice(MYTAVERN_PREFIX.length) : MYTAVERN_KEYS[key];
      if (!target) continue;
      const value = globalThis.localStorage.getItem(key);
      if (value !== null && !Object.hasOwn(this.#state, target)) this.#state[target] = value;
      globalThis.localStorage.removeItem(key);
    }
  }

  /** ST init(state): the account's stored values, migrating localStorage once. */
  init(state?: Record<string, unknown> | null): void {
    if (state && typeof state === 'object') this.#state = Object.assign(this.#state, Object.fromEntries(Object.entries(state).map(([k, v]) => [k, String(v)])));
    if (!Object.hasOwn(this.#state, MIGRATED_MARKER)) {
      this.#migrateLocalStorage();
      this.#state[MIGRATED_MARKER] = '1';
      save();
    }
    this.#ready = true;
  }

  #ensure(action: string, key: string): void {
    if (this.#ready) return;
    if (st.settings) { this.init((st.settings as any).accountStorage); return; }
    console.warn(`AccountStorage not ready (trying to ${action} ${key})`);
  }

  getItem(key: string): string | null {
    this.#ensure('read from', key);
    return Object.hasOwn(this.#state, key) ? String(this.#state[key]) : null;
  }

  setItem(key: string, value: unknown): void {
    this.#ensure('write to', key);
    if (Object.hasOwn(this.#state, key) && this.#state[key] === String(value)) return;
    this.#state[key] = String(value);
    save();
  }

  removeItem(key: string): void {
    this.#ensure('remove', key);
    if (!Object.hasOwn(this.#state, key)) return;
    delete this.#state[key];
    save();
  }

  getState(): Record<string, string> {
    return structuredClone(this.#state);
  }

  /** whether it was loaded (a save before that must not overwrite what the settings hold) */
  get ready(): boolean { return this.#ready; }
}

export const accountStorage = new AccountStorage();
