/**
 * Extensions, as SillyTavern's extensions.js runs them.
 *
 * Built-in: myTavern's own ports (Tavern Helper, Prompt Template, Quick Reply, Regex, Connection
 * Manager) and its context manager. They are always present and stand in for the extensions they
 * port: an installed copy of one of those is never loaded.
 *
 * Third-party: extensions installed in myTavern's own folder (data/default-user/extensions, independent of
 * SillyTavern's), installed, updated and deleted from Git like in ST. Each loads from its
 * manifest.json at startup, in `loading_order`, unless disabled or its requirements are not met; a
 * newly installed one loads right away. Its ST imports are served by myTavern (st-modules.ts). Like
 * in ST, enabling, disabling or updating one takes effect when the page is reloaded; `?safemode`
 * skips them all.
 */
import type { Register } from './slash-app';
import { st, extensionSettings } from './state';
import { eventSource, event_types } from './bus';
import { api } from '../api';
import { addLocaleData, currentLanguage } from '../i18n';
import { extensionsToAutoUpdate, planExtensions, sameExtension, type BUILTIN_EXTENSION_NAMES, type ExtensionEntry, type ExtensionVersion, type PlanState } from '@core/st/extensions';
import { t } from '../i18n';
import { isAdminUser } from '../account';

export interface BuiltinExtension {
  /** SillyTavern's internal name of the extension this ports (`third-party/<folder>` or `<folder>`); the server lists the same names */
  name: typeof BUILTIN_EXTENSION_NAMES[number];
  displayName: string;
  description: string;
  /** folder or repository names of the installed extensions this port stands in for */
  replaces: string[];
  /** settings block to open from the manager */
  target: string;
  drawer?: string;
  homePage?: string;
}

export const BUILTIN_EXTENSIONS: BuiltinExtension[] = [
  { name: 'expressions', displayName: 'Character Expressions', description: 'Character expression images, classification with the main API, custom expressions and costume switching', replaces: ['expressions'], target: 'expression_settings', homePage: 'https://docs.sillytavern.app/extensions/expression-images/' },
  { name: 'stable-diffusion', displayName: 'Image Generation', description: 'Pictures and videos from 20+ sources: /imagine, the wand menu, message buttons, interactive mode and the GenerateImage tool', replaces: ['stable-diffusion'], target: 'sd_container', homePage: 'https://docs.sillytavern.app/extensions/stable-diffusion/' },
  { name: 'attachments', displayName: 'Data Bank (Chat Attachments)', description: 'Global, character and chat files: upload, scrape, enable, move, and /db commands', replaces: ['attachments'], target: '', homePage: 'https://docs.sillytavern.app/usage/core-concepts/data-bank/' },
  { name: 'quick-reply', displayName: 'Quick Replies', description: 'Reply sets, auto-execute, context menus, STscript editing and debugging', replaces: ['quick-reply'], target: 'qr--settings' },
  { name: 'regex', displayName: 'Regex', description: 'Global / preset / scoped scripts, presets, ordering, bulk actions and debugging', replaces: ['regex'], target: 'regex_container' },
  { name: 'connection-manager', displayName: 'Connection Profiles', description: 'Saving and restoring connection settings, and script requests', replaces: ['connection-manager'], target: 'connection_manager', drawer: 'rm_api_block' },
  { name: 'vectors', displayName: 'Vector Storage', description: 'Vector retrieval for chat messages and lorebooks', replaces: ['vectors'], target: 'mt_vectors_settings', homePage: 'https://docs.sillytavern.app/extensions/chat-vectorization/' },
  { name: 'context-manager', displayName: 'Context Manager', description: 'Context usage and cache prediction, usage stats and pricing, context compression', replaces: [], target: 'mt_context_manager' },
];

export const builtinExtension = (name: string) => BUILTIN_EXTENSIONS.find(b => sameExtension(b.name, name) || b.replaces.some(r => sameExtension(r, name)));

// ---- enabled state --------------------------------------------------------------------------------

let loadedDisabled: string[] | undefined;
/** ST applies enable/disable changes when the page is reloaded. */
export function captureLoadedExtensions(): void { loadedDisabled = [...(extensionSettings().disabledExtensions ?? [])]; }
/** Whether the extension is enabled for this page load. */
export function extensionEnabled(name: string): boolean { return !(loadedDisabled ?? extensionSettings().disabledExtensions ?? []).some((v: string) => sameExtension(v, name)); }
/** Whether the extension is enabled in the settings (applies after a reload). */
export function extensionConfigured(name: string): boolean { return !(extensionSettings().disabledExtensions ?? []).some((v: string) => sameExtension(v, name)); }
export async function setExtensionEnabled(name: string, enabled: boolean, reload = true): Promise<void> {
  const ext = extensionSettings(); ext.disabledExtensions ??= [];
  ext.disabledExtensions = ext.disabledExtensions.filter((v: string) => !sameExtension(v, name));
  if (!enabled) ext.disabledExtensions.push(name);
  await st.saveSettings({ extensionSettings: ext });
  const record = records.find(r => sameExtension(r.name, name));
  if (record) await callHook(record, enabled ? 'enable' : 'disable');
  changed();
  if (reload) { const { persistSettings } = await import('../store'); await persistSettings(); location.reload(); }
}

// ---- third-party extensions ------------------------------------------------------------------------

export type ExtensionStatus = Exclude<PlanState, 'load'> | 'loading' | 'active' | 'failed';

export interface ExtensionRecord extends ExtensionEntry {
  status: ExtensionStatus;
  /** why the extension did not load, or failed */
  error?: string;
  /** loaded, with a problem (stylesheet missing, slow to load) */
  warning?: string;
  replacedBy?: string;
  /** commit it was updated to on disk; the page still runs the previous code until reloaded */
  updatedTo?: string;
}

const LOAD_TIMEOUT = 15000;
let records: ExtensionRecord[] = [];
const modules = new Map<string, Record<string, unknown>>();
let agent = 'SillyTavern:1.18.0:myTavern';
let clientVersion = '1.18.0';
let discovered: Promise<void> | null = null;
const listeners = new Set<() => void>();

function changed(): void {
  for (const fn of listeners) fn();
}
/** Subscribe to status changes of the extension list (the manager). */
export function onExtensionsChanged(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}
export const extensionRecords = (): readonly ExtensionRecord[] => records;
export const safeMode = (): boolean => new URLSearchParams(location.search).has('safemode');
/**
 * The third-party extensions a tool's tab (a safe-mode page) still loads: card scripts, frontends and EJS
 * templates need them, and the tab exists to run cards as they play.
 */
export const TAB_EXTENSIONS = ['JS-Slash-Runner', 'ST-Prompt-Template'];
const inTab = (): boolean => new URLSearchParams(location.search).has('mytavern-tab');

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err ?? t('Unknown error')));
const timeout = (ms: number) => new Promise<'timeout'>(resolve => setTimeout(() => resolve('timeout'), ms));
const extensionUrl = (record: ExtensionEntry, file: string) => new URL(file, `${location.origin}/scripts/extensions/${record.name.split('/').map(encodeURIComponent).join('/')}/`).href;

async function addLocale(record: ExtensionRecord): Promise<void> {
  const file = record.manifest.i18n?.[currentLanguage()];
  if (!file) return;
  try {
    const response = await fetch(extensionUrl(record, file));
    if (response.ok) addLocaleData(currentLanguage(), await response.json());
  } catch (err) {
    console.warn(`[extensions] ${record.name}: locale ${file} not loaded`, err);
  }
}

function addStyle(record: ExtensionRecord): Promise<unknown> {
  const href = extensionUrl(record, String(record.manifest.css));
  const id = `${record.name}-css`.replace(/[^a-z0-9_-]/gi, '_');
  if (document.getElementById(id)) return Promise.resolve();
  const loaded = new Promise((resolve, reject) => {
    const link = Object.assign(document.createElement('link'), { id, rel: 'stylesheet', type: 'text/css', href, onload: resolve, onerror: () => reject(new Error(t`Could not load the stylesheet: ${record.manifest.css}`)) });
    document.head.appendChild(link);
  });
  return Promise.race([loaded, timeout(LOAD_TIMEOUT)]);
}

async function callHook(record: ExtensionRecord, hook: string): Promise<void> {
  const fn = record.manifest.hooks?.[hook];
  const exported = fn ? modules.get(record.name)?.[fn] : undefined;
  if (typeof exported !== 'function') return;
  try {
    await Promise.race([exported(), timeout(5000)]);
  } catch (err) {
    console.error(`[extensions] ${record.name}: hook "${hook}" failed`, err);
  }
}

async function activate(record: ExtensionRecord): Promise<void> {
  const m = record.manifest;
  await addLocale(record);
  const style = m.css ? addStyle(record).catch(err => { record.warning = describe(err); }) : undefined;
  if (m.js) {
    const loading = import(/* @vite-ignore */ extensionUrl(record, String(m.js))).then(ns => void modules.set(record.name, ns));
    const outcome = await Promise.race([loading.then(() => 'loaded' as const), timeout(LOAD_TIMEOUT)]).catch(err => {
      record.status = 'failed';
      record.error = describe(err);
      console.error(`[extensions] ${record.name} failed to load`, err);
      return 'failed' as const;
    });
    if (outcome === 'failed') return;
    if (outcome === 'timeout') {
      // ST waits indefinitely; the page does not, the extension may still finish
      record.warning = t('Loading timed out; still going in the background');
      loading.then(async () => { record.status = 'active'; record.warning = undefined; await callHook(record, 'activate'); changed(); },
        err => { record.status = 'failed'; record.error = describe(err); changed(); });
      return;
    }
  }
  await style;
  record.status = 'active';
  await callHook(record, 'activate');
}

function plan(entries: ExtensionEntry[], disabled: string[]): ExtensionRecord[] {
  return planExtensions(entries, { builtins: BUILTIN_EXTENSIONS, disabled, clientVersion, safeMode: safeMode(), safeModeKeeps: inTab() ? TAB_EXTENSIONS : [] })
    .map(({ state, reason, ...entry }) => ({ ...entry, status: state === 'load' ? 'loading' : state, ...(reason ? { error: reason } : {}) }));
}

/**
 * ST autoUpdateExtensions(false): the extensions given are pulled from Git together, a minute at most each,
 * under ST's banner. Whether any of them changed.
 */
async function autoUpdateExtensions(candidates: ExtensionRecord[]): Promise<boolean> {
  const toastr = (window as any).toastr;
  const banner = toastr?.info(t('Auto-updating extensions. This may take several minutes.'), t('Please wait...'), { timeOut: 10000, extendedTimeOut: 10000 });
  const results = await Promise.allSettled(candidates.map(r => Promise.race([
    api.updateExtension(r.folder),
    timeout(60_000).then(() => { throw new Error(`${r.folder}: the update timed out`); }),
  ])));
  for (const result of results) if (result.status === 'rejected') console.warn('[extensions] auto-update failed', result.reason);
  toastr?.clear(banner);
  return results.some(result => result.status === 'fulfilled' && !result.value.isUpToDate);
}

/** The app's own page (not a tool's tab), which keeps the settings. */
const mainPage = (): boolean => !new URLSearchParams(location.search).has('mytavern-tab');

/** Discover and activate third-party extensions (once, at startup, as ST's loadExtensionSettings). */
export function loadExtensions(): Promise<void> {
  return (discovered ??= (async () => {
    await eventSource.emit(event_types.EXTENSIONS_FIRST_LOAD);
    try {
      const v = await fetch('/version').then(r => r.json());
      if (v?.pkgVersion) clientVersion = String(v.pkgVersion);
      if (v?.agent) agent = String(v.agent);
    } catch { /* keep the default */ }
    let entries: ExtensionEntry[] = [];
    try {
      entries = await api.extensions();
    } catch (err) {
      console.error('[extensions] discovery failed', err);
    }
    const disabled = () => loadedDisabled ?? extensionSettings().disabledExtensions ?? [];
    records = plan(entries, disabled());
    changed();
    // ST: after an update of ST (here, of the SillyTavern version myTavern follows) and with config.json's
    // extensions.autoUpdate on, the extensions not disabled whose manifest asks for it (auto_update) are
    // updated before they load, so the page runs the new code at once
    if (mainPage() && !safeMode() && st.settings && st.settings.currentVersion !== clientVersion) {
      // ST skips the global extensions for a user who is not an admin: the server would refuse their update
      const candidates = extensionsToAutoUpdate(records, { enabled: !!st.boot?.enableExtensionsAutoUpdate, lastVersion: st.settings.currentVersion, version: clientVersion })
        .filter(r => !r.global || isAdminUser());
      if (candidates.length && await autoUpdateExtensions(candidates)) {
        entries = await api.extensions().catch(() => entries);
        records = plan(entries, disabled());
        changed();
      }
      // not awaited: the extensions need not wait for the save
      void st.saveSettings({ currentVersion: clientVersion });
    }
    for (const record of records) {
      if (record.status !== 'loading') continue;
      await activate(record);
      changed();
    }
    document.getElementById('extensions_details')?.classList.toggle('warning', records.some(r => r.status === 'failed'));
  })());
}

/** Manifest `generate_interceptor` functions of active extensions, in loading order (ST runGenerationInterceptors). */
export function generationInterceptors(): Array<(chat: any[], contextSize: number, abort: (immediately?: boolean) => void, type: string) => unknown> {
  return records
    .filter(r => r.status === 'active' && r.manifest.generate_interceptor)
    .map(r => (globalThis as any)[String(r.manifest.generate_interceptor)])
    .filter(fn => typeof fn === 'function');
}

// ---- installing, updating, deleting (ST's extension manager) ----------------------------------------

/** ST installExtension: clone from Git, then activate the new extension right away. `global`: for every user (admins). */
export async function installExtension(url: string, branch = '', global = false): Promise<ExtensionRecord> {
  const entry = await api.installExtension(url, branch, global);
  await (discovered ?? Promise.resolve());
  const record = plan([...records.filter(r => r.name !== entry.name), entry], extensionSettings().disabledExtensions ?? []).find(r => r.name === entry.name)!;
  records = [...records.filter(r => r.name !== entry.name), record];
  changed();
  if (record.status === 'loading') {
    await activate(record);
    await callHook(record, 'install');
    changed();
  }
  await eventSource.emit(event_types.EXTENSION_SETTINGS_LOADED, { display_name: entry.manifest.display_name, folderName: entry.folder });
  return record;
}

/** Fetch and fast-forward the extension's repository; the running page keeps the old code until reloaded. */
export async function updateExtension(record: ExtensionRecord): Promise<ExtensionVersion & { isUpToDate: boolean }> {
  const result = await api.updateExtension(record.folder);
  if (!result.isUpToDate) {
    record.updatedTo = result.commit;
    const fresh = (await api.extensions().catch(() => [])).find(e => e.folder === record.folder);
    if (fresh) record.manifest = fresh.manifest;
    await callHook(record, 'update');
    changed();
  }
  return result;
}

/** Delete the extension's folder. Returns whether its code is running in this page (then reload). */
export async function deleteExtension(record: ExtensionRecord): Promise<boolean> {
  await callHook(record, 'delete');
  await api.deleteExtension(record.folder);
  // a later reinstall starts enabled, as a fresh install does
  const ext = extensionSettings();
  if ((ext.disabledExtensions ?? []).some((v: string) => sameExtension(v, record.name))) {
    ext.disabledExtensions = ext.disabledExtensions.filter((v: string) => !sameExtension(v, record.name));
    await st.saveSettings({ extensionSettings: ext });
  }
  records = records.filter(r => r !== record);
  changed();
  return modules.has(record.name) || record.status === 'loading';
}

export const extensionVersion = (record: ExtensionRecord, fetchRemote = false) => api.extensionVersion(record.folder, fetchRemote);

const availableRecords = () => records.filter(r => r.status !== 'replaced');

/** ST extensions.js state for the module bridge (st-modules.ts). */
export const extensionApi = {
  clientVersion: () => agent,
  /** ST extensionNames: everything usable here, built-ins under ST's names */
  names: (): string[] => [...BUILTIN_EXTENSIONS.map(b => b.name), ...availableRecords().map(r => r.name)],
  types: (): Record<string, string> => Object.fromEntries([...BUILTIN_EXTENSIONS.map(b => [b.name, 'system']), ...availableRecords().map(r => [r.name, r.global ? 'global' : 'local'])]),
  find: (name: string): { name: string; enabled: boolean } | null => {
    const found = builtinExtension(name)?.name ?? availableRecords().find(r => sameExtension(r.name, name))?.name;
    return found ? { name: found, enabled: extensionConfigured(found) } : null;
  },
  manifest: (name: string): Record<string, unknown> | null => {
    const builtin = builtinExtension(name);
    if (builtin) return { display_name: builtin.displayName, homePage: builtin.homePage, author: 'myTavern' };
    return availableRecords().find(r => sameExtension(r.name, name))?.manifest ?? null;
  },
  setEnabled: (name: string, enabled: boolean, reload = true) => setExtensionEnabled(extensionApi.find(name)?.name ?? name, enabled, reload),
};

export function installExtensionSlashCommands(register: Register): void {
  for (const action of ['enable', 'disable', 'toggle', 'state', 'exists']) register(`extension-${action}`, async (ctx, cmd) => {
    await (discovered ?? Promise.resolve());
    const found = extensionApi.find(ctx.text(cmd));
    if (action === 'exists') return String(!!found);
    if (!found) return '';
    if (action === 'state') return String(found.enabled);
    const next = action === 'enable' || action === 'toggle' && (cmd.named.state === undefined ? !found.enabled : /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'state')));
    if (next !== found.enabled) await setExtensionEnabled(found.name, next, !/^(false|off|no|0)$/i.test(ctx.arg(cmd, 'reload')));
    return found.name;
  });
  register('reload-page', async (ctx, cmd) => {
    const { persistSettings } = await import('../store'); await st.session?.flush(); await persistSettings();
    const timeout = Number(ctx.arg(cmd, 'delay', '100')); if (timeout > 0) await new Promise(resolve => setTimeout(resolve, timeout)); location.reload(); return '';
  });
}
