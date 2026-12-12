/**
 * Which extensions a page load activates, following SillyTavern's activateExtensions(): manifests in
 * `loading_order` (then display name), skipping disabled ones and those whose Extras modules,
 * extension dependencies or minimum client version are not met. myTavern adds one outcome: an
 * extension myTavern ships as a built-in port is replaced by it.
 */

export interface ExtensionManifest {
  display_name?: string;
  loading_order?: number | string;
  requires?: unknown;
  optional?: unknown;
  dependencies?: unknown;
  minimum_client_version?: string;
  js?: string;
  css?: string;
  author?: string;
  version?: string;
  homePage?: string;
  generate_interceptor?: string;
  i18n?: Record<string, string>;
  hooks?: Record<string, string>;
  [k: string]: unknown;
}

export interface ExtensionEntry {
  name: string;
  folder: string;
  manifest: ExtensionManifest;
  /** in the extensions every user has (ST's global type), not the user's own */
  global?: boolean;
}

/** Git state of an installed extension (server: /api/extensions/:folder/version). */
export interface ExtensionVersion {
  /** whether the folder is a Git repository (only those can be updated) */
  git: boolean;
  branch?: string;
  commit?: string;
  remoteUrl?: string;
  /** commits the remote branch is ahead by; only after fetching */
  behind?: number;
}

/** The built-in extensions, under SillyTavern's names for the ones it has: what the page lists as system extensions and the server answers in /api/extensions/discover. */
export const BUILTIN_EXTENSION_NAMES = ['expressions', 'stable-diffusion', 'attachments', 'quick-reply', 'regex', 'connection-manager', 'vectors', 'context-manager'] as const;

export interface BuiltinRef {
  name: string;
  /** folder names (or repository names in `homePage`) of the extensions this port stands in for */
  replaces: string[];
}

export type PlanState = 'load' | 'disabled' | 'replaced' | 'blocked' | 'safe-mode';

export interface PlannedExtension extends ExtensionEntry {
  state: PlanState;
  /** why a `blocked` extension does not load */
  reason?: string;
  /** built-in that stands in for a `replaced` extension */
  replacedBy?: string;
}

const fold = (v: string) => v.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const short = (v: string) => v.replace(/^third-party\//, '');
/** Extension names compare like ST's findExtension: the `third-party/` prefix, case and accents are optional. */
export const sameExtension = (a: string, b: string) => fold(short(a)) === fold(short(b));

/** ST versionCompare: whether `version` is at least `minimum`. */
export function versionAtLeast(version: string, minimum: string): boolean {
  return (version || '0.0.0').localeCompare(String(minimum), undefined, { numeric: true, sensitivity: 'base' }) > -1;
}

const order = (m: ExtensionManifest) => parseInt(String(m.loading_order ?? ''), 10) || 0;
export const byLoadingOrder = (a: ExtensionEntry, b: ExtensionEntry) => order(a.manifest) - order(b.manifest) || String(a.manifest.display_name ?? a.folder).localeCompare(String(b.manifest.display_name ?? b.folder));

function repository(homePage: unknown): string {
  try {
    return new URL(String(homePage)).pathname.split('/').filter(Boolean).pop()?.replace(/\.git$/i, '') ?? '';
  } catch {
    return '';
  }
}

/** Whether an installed extension is the one called `name`, by its folder or its manifest's homePage repository. */
export function isExtension(entry: ExtensionEntry, name: string): boolean {
  const repo = repository(entry.manifest.homePage);
  return sameExtension(name, entry.folder) || (!!repo && sameExtension(name, repo));
}

export function replacingBuiltin(entry: ExtensionEntry, builtins: BuiltinRef[]): BuiltinRef | undefined {
  return builtins.find(b => b.replaces.some(r => isExtension(entry, r)));
}

export function planExtensions(entries: ExtensionEntry[], opts: { builtins: BuiltinRef[]; disabled: string[]; clientVersion: string; safeMode?: boolean; safeModeKeeps?: string[]; extrasModules?: string[] }): PlannedExtension[] {
  const isDisabled = (name: string) => opts.disabled.some(d => sameExtension(d, name));
  const modules = opts.extrasModules ?? [];
  const planned: PlannedExtension[] = [...entries].sort(byLoadingOrder).map(entry => {
    const builtin = replacingBuiltin(entry, opts.builtins);
    if (builtin) return { ...entry, state: 'replaced', replacedBy: builtin.name };
    if (isDisabled(entry.name)) return { ...entry, state: 'disabled' };
    // safe mode skips every third-party extension but those it is told to keep (by folder or repository)
    if (opts.safeMode && !opts.safeModeKeeps?.some(name => isExtension(entry, name))) return { ...entry, state: 'safe-mode' };
    const m = entry.manifest;
    if (m.minimum_client_version && !versionAtLeast(opts.clientVersion, String(m.minimum_client_version))) {
      return { ...entry, state: 'blocked', reason: `Needs SillyTavern ${m.minimum_client_version} or later (compatible with ${opts.clientVersion} now)` };
    }
    const missingModules = Array.isArray(m.requires) ? m.requires.map(String).filter(r => !modules.includes(r)) : [];
    if (missingModules.length) return { ...entry, state: 'blocked', reason: `Needs Extras modules: ${missingModules.join(', ')}` };
    return { ...entry, state: 'load' };
  });
  // Dependencies: a built-in counts while enabled; another extension while it loads (repeat, since a
  // blocked dependency blocks its dependents in turn).
  for (let changed = true; changed;) {
    changed = false;
    for (const item of planned) {
      const deps = item.manifest.dependencies;
      if (item.state !== 'load' || !Array.isArray(deps)) continue;
      const unmet = deps.map(String).filter(dep => {
        const builtin = opts.builtins.find(b => sameExtension(b.name, dep) || b.replaces.some(r => sameExtension(r, dep)));
        if (builtin) return isDisabled(builtin.name);
        return !planned.some(other => other !== item && other.state === 'load' && sameExtension(other.name, dep));
      });
      if (unmet.length) {
        Object.assign(item, { state: 'blocked', reason: `Required extensions are unavailable or disabled: ${unmet.join(', ')}` });
        changed = true;
      }
    }
  }
  return planned;
}

/**
 * ST loadExtensionSettings → autoUpdateExtensions(false): nothing unless auto-update is on (config
 * `extensions.autoUpdate`) and the client version differs from the one the settings last saw; then the
 * extensions not disabled whose manifest asks for it (`auto_update`). One a built-in port replaces does not
 * run, so it is left as it is; so is everything in safe mode.
 */
export function extensionsToAutoUpdate<T extends { manifest: ExtensionManifest; status: string }>(items: readonly T[], opts: { enabled: boolean; lastVersion?: string; version: string }): T[] {
  if (!opts.enabled || opts.lastVersion === opts.version) return [];
  return items.filter(item => !['disabled', 'replaced', 'safe-mode'].includes(item.status) && !!item.manifest.auto_update);
}

/** A SillyTavern server plugin (data/plugins), as the server tried to load it. */
export interface PluginStatus {
  /** the file or folder in the plugins directory */
  file: string;
  id?: string;
  name?: string;
  description?: string;
  loaded: boolean;
  error?: string;
  /** whether it registered routes under /api/plugins/<id> */
  routes?: boolean;
}

export interface PluginsState {
  enabled: boolean;
  dir: string;
  plugins: PluginStatus[];
}
