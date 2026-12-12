/**
 * myTavern's own settings (data/default-user/settings.json) and locally stored API keys (data/default-user/secrets.json).
 *
 * A fresh install starts from defaults: SillyTavern's settings.json and secrets.json are not read,
 * except to copy the keys earlier versions referred to there (migrateSTSecrets). ST's files are
 * never written, because a running ST would overwrite them anyway.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { normalizeEndpoint, sourceOf, usesProxy } from '../core/llm/connections';
import type { ConnectionProfile } from '../core/llm/types';
import type { Persona, RegexScript } from '../core/st/types';
import type { STData } from './stdata';
import type { UserCacheRule } from '../core/context/cache-user-rules';

export interface WorldInfoSettings {
  depth: number;
  budgetPercent: number;
  budgetCap: number;
  recursive: boolean;
  caseSensitive: boolean;
  matchWholeWords: boolean;
  useGroupScoring: boolean;
  maxRecursionSteps: number;
  minActivations: number;
  minActivationsDepthMax: number;
  includeNames: boolean;
  characterStrategy: number;
  overflowAlert?: boolean;
}

type StoredProfile = ConnectionProfile & {
  keyRef?: string;
  sourceKeyRefs?: Record<string, string | undefined>;
  keyChoices?: Record<string, Array<{ id: string; name: string; ref: string }>>;
  proxyKeyRefs?: Record<string, string | undefined>;
};

export interface AppSettings {
  /** prompt-cache rules the user added or overrode (core/context/cache-user-rules.ts) */
  cacheRules?: UserCacheRule[];
  tags?: Array<{ id: string; name: string; [key: string]: unknown }>;
  tagMap?: Record<string, string[]>;
  version: 2;
  connectionUiVersion?: 2;
  profiles: StoredProfile[];
  activeProfile: string;
  autoConnect?: boolean;
  /** ST cc_sort_models / cc_group_models: order of the model lists that have prices and context sizes */
  sortModels?: string;
  groupModels?: boolean;
  /** ST bias_presets: logit bias presets by name (the preset picks one with bias_preset_selected) */
  biasPresets?: Record<string, Array<{ id?: string; text: string; value: number }>>;
  proxyPresets?: Array<{ id: string; name: string; url: string; keyRef?: string; hasPassword?: boolean }>;
  /** Vector Storage API keys by embedding source (secret references, never sent to the browser) */
  vectorKeyRefs?: Record<string, string>;
  presetName: string;
  personaAvatar: string;
  maxSteps: number;
  /** how the agent offers tools to the model, for every connection */
  toolMode: 'native' | 'text' | 'off';
  /** undo what tool calls changed when their messages are regenerated, swiped away, deleted or left out of a branch */
  rollback: 'ask' | 'always' | 'never';
  /** what each app (a card's scripts, an extension) is always allowed, by app id (web/st/permissions.ts) */
  appPermissions?: Record<string, { name: string; grants: Array<{ kind: string; name: string; access: string }> }>;
  /** folders opened for chats, the latest first */
  recentFolders?: string[];
  /** where AI tools search the web (server/search.ts); keys are secrets under ST's names, such as api_key_tavily */
  webSearch?: { provider?: string; searxngUrl?: string };
  /** character avatars whose embedded scripts may run */
  trustedScripts: string[];
  /** preset names whose embedded scripts may run */
  trustedPresetScripts: string[];
  /** character avatars whose embedded regex scripts are enabled */
  allowedRegex: string[];
  /** preset names whose embedded regex scripts are enabled */
  allowedPresetRegex: string[];
  /** @deprecated kept for migration — Tavern Helper stores these in the card / preset / script data */
  characterVars: Record<string, Record<string, any>>;
  presetVars: Record<string, Record<string, any>>;
  scriptVars: Record<string, Record<string, any>>;
  /** SillyTavern `extension_settings` (Tavern Helper, MVU, Prompt Template, variables.global, …) */
  extensionSettings: Record<string, any>;
  /** SillyTavern `power_user` subset: theme colors and chat display options */
  powerUser: Record<string, any>;
  /** ST's settings.json `currentVersion`: the SillyTavern version the page last started with (extensions auto-update when it changes) */
  currentVersion?: string;
  /** SillyTavern's AccountStorage: per-account string values (welcome assistant, list page sizes, …) */
  accountStorage?: Record<string, string>;
  personas: Persona[];
  worldInfo: WorldInfoSettings;
  /** globally active world books */
  globalLorebooks: string[];
  /** extra books bound to characters: `{ name: <card file name without .png>, extraBooks }` */
  charLore: Array<{ name: string; extraBooks: string[] }>;
  /** global regex scripts */
  regex: RegexScript[];
  background: { name: string; fitting: string };
  /** default Author's Note for new chats */
  authorNote: { prompt: string; interval: number; position: number; depth: number; role: number };
  ui: {
    theme: 'st' | 'system' | 'light' | 'dark';
    showReasoning: boolean;
    /** how tool calls appear in chat: process blocks, SillyTavern's own markup, or not at all */
    toolCallRender: 'lines' | 'block' | 'sillytavern' | 'hidden';
    fontSize: number;
    inspector: boolean;
    sendOnEnter: boolean;
  };
}

/** SillyTavern's mask: the last 3 characters behind 7 asterisks; short values are all asterisks. */
export function maskSecret(value: string): string {
  return value.length <= 10 ? '*'.repeat(10) : '*'.repeat(7) + value.slice(-3);
}

export class SettingsStore {
  private file: string;
  private secretsFile: string;
  data!: AppSettings;

  constructor(private dataDir: string) {
    this.file = path.join(dataDir, 'settings.json');
    this.secretsFile = path.join(dataDir, 'secrets.json');
  }

  /** `st` (SillyTavern's data directory) is only read to move keys earlier versions referred to. */
  async load(st: STData): Promise<AppSettings> {
    const defaults = this.defaults();
    if (fs.existsSync(this.file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file, 'utf8'));
        if (saved.connectionUiVersion !== 2) {
          for (const p of saved.profiles ?? []) {
            if (['merge', 'semi', 'strict'].includes(p.postProcessing)) p.postProcessing += '_tools';
            if (!p.source && p.keyRef?.startsWith('st:api_key_')) p.source = p.keyRef.slice('st:api_key_'.length).split(':')[0];
          }
          saved.connectionUiVersion = 2;
        }
        this.data = migrate({ ...defaults, ...saved, ui: { ...defaults.ui, ...(saved.ui ?? {}) } }, defaults);
        this.save();
      } catch {
        this.data = defaults;
      }
    } else {
      this.data = defaults;
      this.save();
    }
    this.data.profiles = normalizeProfiles(this.data.profiles);
    this.migrateSTSecrets(st);
    for (const p of this.data.profiles) {
      const keys = this.keyList(p);
      if (p.saved && !p.saved.keyId && !p.excludedSettings?.includes('keyId')) p.saved.keyId = keys.find(k => k.ref === p.keyRef)?.id;
    }
    if (!this.data.profiles.some(p => p.id === this.data.activeProfile)) this.data.activeProfile = this.data.profiles[0].id;
    this.save();
    return this.data;
  }

  /** A fresh install's settings (nothing is taken from SillyTavern). */
  private defaults(): AppSettings {
    const profiles: AppSettings['profiles'] = [mockProfile()];
    return {
      version: 2,
      connectionUiVersion: 2,
      autoConnect: false,
      proxyPresets: [{ id: 'none', name: 'None', url: '' }],
      profiles,
      activeProfile: profiles[0].id,
      presetName: 'Default',
      personaAvatar: '',
      maxSteps: 6,
      toolMode: 'native',
      rollback: 'ask',
      trustedScripts: [],
      trustedPresetScripts: [],
      allowedRegex: [],
      allowedPresetRegex: [],
      characterVars: {},
      presetVars: {},
      scriptVars: {},
      extensionSettings: { variables: { global: {} } },
      tags: [],
      tagMap: {},
      powerUser: {},
      personas: [],
      worldInfo: {
        depth: 2,
        budgetPercent: 25,
        budgetCap: 0,
        recursive: false,
        caseSensitive: false,
        matchWholeWords: false,
        useGroupScoring: false,
        maxRecursionSteps: 0,
        minActivations: 0,
        minActivationsDepthMax: 0,
        includeNames: true,
        characterStrategy: 1,
      },
      globalLorebooks: [],
      charLore: [],
      regex: [],
      background: { name: '', fitting: 'classic' },
      authorNote: { prompt: '', interval: 1, position: 1, depth: 4, role: 0 },
      ui: { theme: 'st', showReasoning: true, toolCallRender: 'block', fontSize: 15, inspector: false, sendOnEnter: true },
    };
  }

  save(): void {
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.data = { ...this.data, ...patch, version: 2 };
    this.save();
    return this.data;
  }

  /**
   * Keys are myTavern's own (data/default-user/secrets.json). Earlier versions referred to SillyTavern's secrets
   * and proxy passwords instead; the ones still referred to are copied once, then never read again.
   */
  private migrateSTSecrets(st: STData) {
    const refs = new Set<string>();
    const visit = (ref?: string) => { if (ref?.startsWith('st:') || ref?.startsWith('stproxy:')) refs.add(ref); };
    for (const p of this.data.profiles) {
      visit(p.keyRef);
      Object.values(p.sourceKeyRefs ?? {}).forEach(visit);
      Object.values(p.proxyKeyRefs ?? {}).forEach(visit);
      Object.values(p.keyChoices ?? {}).flat().forEach(k => visit(k.ref));
    }
    for (const proxy of this.data.proxyPresets ?? []) visit(proxy.keyRef);
    // without SillyTavern's files the references stay (unusable) until they can be copied
    if (!refs.size || !st.available) return;
    const read = (name: string) => { try { return JSON.parse(fs.readFileSync(st.dir(name), 'utf8')); } catch { return {}; } };
    const stSecrets = read('secrets.json'), stSettings = read('settings.json');
    const secrets = this.readSecrets();
    const moved = new Map<string, string | undefined>();
    for (const ref of refs) {
      let value: unknown;
      if (ref.startsWith('stproxy:')) {
        value = ref === 'stproxy:__current' ? stSettings?.oai_settings?.proxy_password : stSettings?.proxies?.find((p: any) => p?.name === ref.slice(8))?.password;
      } else {
        const [key, id] = ref.slice(3).split(':');
        const v = stSecrets[key];
        value = typeof v === 'string' ? v : Array.isArray(v) ? (id ? v.find((x: any) => x?.id === id) : v.find((x: any) => x?.active) ?? v[0])?.value : undefined;
      }
      const id = randomUUID();
      if (typeof value === 'string' && value) secrets[id] = value;
      moved.set(ref, typeof value === 'string' && value ? `local:${id}` : undefined);
    }
    const map = (ref?: string) => (ref && moved.has(ref) ? moved.get(ref) : ref);
    const mapRecord = (r?: Record<string, string | undefined>) => r && Object.fromEntries(Object.entries(r).map(([k, v]) => [k, map(v)]));
    for (const p of this.data.profiles) {
      p.keyRef = map(p.keyRef);
      p.sourceKeyRefs = mapRecord(p.sourceKeyRefs);
      p.proxyKeyRefs = mapRecord(p.proxyKeyRefs);
      for (const choices of Object.values(p.keyChoices ?? {})) {
        for (let i = choices.length - 1; i >= 0; i--) {
          const ref = map(choices[i].ref);
          if (ref) choices[i].ref = ref; else choices.splice(i, 1);
        }
      }
    }
    for (const proxy of this.data.proxyPresets ?? []) proxy.keyRef = map(proxy.keyRef);
    fs.writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2));
    this.save();
  }

  /** Settings as sent to the browser: profiles carry `hasKey` instead of key references. */
  async publicView(): Promise<AppSettings> {
    // read once for every profile and proxy (each asks about two keys), and without blocking the server
    const secrets = await this.readSecretsAsync();
    const profiles = await Promise.all(
      this.data.profiles.map(async p => {
        const { keyRef, sourceKeyRefs: _refs, keyChoices: _choices, proxyKeyRefs: _proxyRefs, ...rest } = p;
        return { ...rest, keyId: this.keyList(p).find(k => k.ref === p.keyRef)?.id, hasKey: !!(await this.resolveKey({ id: p.id, keyRef }, secrets)), hasProxyPassword: !!(await this.resolveKey({ id: p.id, keyRef: this.proxyKeyRef(p) }, secrets)) };
      }),
    );
    const proxyPresets = await Promise.all((this.data.proxyPresets ?? []).map(async proxy => {
      const { keyRef, ...rest } = proxy;
      return { ...rest, hasPassword: !!(await this.resolveKey({ id: proxy.id, keyRef }, secrets)) };
    }));
    const { vectorKeyRefs: _vectorKeys, ...data } = this.data;
    return { ...data, profiles, proxyPresets };
  }

  private readSecrets(): Record<string, string> {
    if (!fs.existsSync(this.secretsFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.secretsFile, 'utf8'));
    } catch {
      return {};
    }
  }

  private async readSecretsAsync(): Promise<Record<string, string>> {
    try {
      return JSON.parse(await fsp.readFile(this.secretsFile, 'utf8'));
    } catch {
      return {};
    }
  }

  private async scriptSecrets(key: string): Promise<{ file: string; all: Record<string, Array<{ id: string; label: string; value: string; active: boolean }>> }> {
    if (!/^[\w-]+$/.test(key)) throw new Error('Invalid secret key');
    const file = path.join(path.dirname(this.secretsFile), 'script-secrets.json');
    const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    all[key] ??= [];
    return { file, all };
  }

  async manageScriptSecret(key: string, action: 'id' | 'write' | 'delete' | 'rename' | 'read', value: string, id: string, label: string, allowEmpty: boolean): Promise<string> {
    const { file, all } = await this.scriptSecrets(key), list = all[key];
    let secret = list.find(s => s.id === (action === 'rename' ? id : value) || s.label === (action === 'rename' ? id : value));
    if (action !== 'id') secret ??= list.find(s => s.active);
    let result = '';
    if (action === 'write') {
      if (!value && !allowEmpty) return '';
      for (const s of list) s.active = false;
      secret = { id: randomUUID(), value, label: label || `API Key ${list.length + 1}`, active: true }; list.push(secret); result = secret.id;
    } else if (action === 'id') {
      if (value && !secret) return '';
      if (value) for (const s of list) s.active = s === secret;
      result = (value ? secret : list.find(s => s.active))?.id ?? '';
    } else if (action === 'read') return secret?.value ?? '';
    else if (secret) {
      result = secret.id;
      if (action === 'rename') { if (!value) return ''; secret.label = value; }
      else { list.splice(list.indexOf(secret), 1); if (secret.active && list.length) list[0].active = true; }
    }
    fs.writeFileSync(file, JSON.stringify(all, null, 2));
    const source = key.replace(/^api_key_/, '');
    for (const profile of this.data.profiles) {
      const choices = (profile.keyChoices ??= {})[source] ??= [];
      for (let i = choices.length - 1; i >= 0; i--) if (choices[i].ref.startsWith(`script:${key}:`) && !list.some(s => s.id === choices[i].id)) choices.splice(i, 1);
      for (const s of list) { const existing = choices.find(c => c.id === s.id); const data = { id: s.id, name: s.label, ref: `script:${key}:${s.id}` }; if (existing) Object.assign(existing, data); else choices.push(data); }
      const ref = list.find(s => s.active); (profile.sourceKeyRefs ??= {})[source] = ref ? `script:${key}:${ref.id}` : undefined;
      if (sourceOf(profile).id === source) profile.keyRef = profile.sourceKeyRefs[source];
    }
    this.save(); return result;
  }

  setKey(profileId: string, key: string, name?: string): void {
    const p = this.data.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const source = sourceOf(p).id;
    const choices = this.keyList(p);
    const s = this.readSecrets();
    if (key) {
      const id = randomUUID();
      s[id] = key;
      p.keyRef = `local:${id}`;
      choices.push({ id, name: name?.trim() || `API Key ${choices.length + 1}`, ref: p.keyRef });
    } else p.keyRef = undefined;
    (p.sourceKeyRefs ??= {})[source] = p.keyRef;
    fs.writeFileSync(this.secretsFile, JSON.stringify(s, null, 2));
    this.save();
  }

  private keyList(p: StoredProfile) {
    const choices = (p.keyChoices ??= {})[sourceOf(p).id] ??= [];
    if (p.keyRef && !choices.some(k => k.ref === p.keyRef)) {
      choices.push({ id: randomUUID(), name: 'API Key', ref: p.keyRef });
    }
    return choices;
  }

  /** Saved keys of a profile, with values masked like SillyTavern does (unless key exposure is allowed). */
  async listKeys(profileId: string, expose = false) {
    const p = this.data.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const list = this.keyList(p);
    this.save();
    const available = await Promise.all(list.map(async k => ({ k, value: await this.resolveKey({ id: p.id, keyRef: k.ref }) })));
    return available.filter(({ value }) => !!value).map(({ k, value }) => ({ id: k.id, name: k.name, value: expose ? value! : maskSecret(value!), active: k.ref === p.keyRef }));
  }

  /** A saved key's value (only for key exposure). */
  async keyValue(profileId: string, id: string): Promise<string | null> {
    const p = this.data.profiles.find(x => x.id === profileId);
    const key = p && this.keyList(p).find(k => k.id === id);
    return key ? this.resolveKey({ id: p.id, keyRef: key.ref }) : null;
  }

  async manageKey(profileId: string, id: string, action: 'select' | 'delete' | 'rename', name?: string) {
    const p = this.data.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const list = this.keyList(p);
    const key = list.find(k => k.id === id);
    if (!key) throw new Error('unknown API key');
    if (key.ref.startsWith('script:')) {
      const [, bucket, secretId] = key.ref.split(':');
      await this.manageScriptSecret(bucket, action === 'select' ? 'id' : action, action === 'rename' ? name?.trim() || key.name : secretId, secretId, '', false);
      return;
    }
    if (action === 'select') p.keyRef = key.ref;
    else if (action === 'rename') key.name = name?.trim() || key.name;
    else {
      list.splice(list.indexOf(key), 1);
      if (p.keyRef === key.ref) p.keyRef = list[0]?.ref;
    }
    (p.sourceKeyRefs ??= {})[sourceOf(p).id] = p.keyRef;
    if (action === 'delete' && key.ref.startsWith('local:')) {
      const used = this.data.profiles.some(profile => profile.keyRef === key.ref
        || Object.values(profile.sourceKeyRefs ?? {}).includes(key.ref)
        || Object.values(profile.proxyKeyRefs ?? {}).includes(key.ref)
        || Object.values(profile.keyChoices ?? {}).some(choices => choices.some(choice => choice.ref === key.ref)))
        || this.data.proxyPresets?.some(proxy => proxy.keyRef === key.ref);
      if (!used) {
        const secrets = this.readSecrets(); delete secrets[key.ref.slice(6)];
        fs.writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2));
      }
    }
    this.save();
  }

  copyKeys(fromId: string, toId: string) {
    const from = this.data.profiles.find(p => p.id === fromId);
    const to = this.data.profiles.find(p => p.id === toId);
    if (!from || !to) throw new Error('unknown connection profile');
    const refs = { ...from.sourceKeyRefs, [sourceOf(from).id]: from.keyRef };
    to.sourceKeyRefs = refs;
    to.keyChoices = structuredClone(from.keyChoices ?? {});
    to.proxyKeyRefs = { ...from.proxyKeyRefs };
    to.keyRef = refs[sourceOf(to).id];
    this.save();
  }

  /** Only this method accepts browser profiles; secret references always come from server state. */
  mergeProfiles(profiles: AppSettings['profiles']) {
    return normalizeProfiles(profiles.map(p => {
      const old = this.data.profiles.find(x => x.id === p.id);
      const { keyRef: _ref, sourceKeyRefs: _refs, keyChoices: _choices, proxyKeyRefs: _proxy, hasProxyPassword: _hasProxy, hasKey: _has, keyId, ...rest } = p;
      const refs = { ...old?.sourceKeyRefs, ...(old ? { [sourceOf(old).id]: old.keyRef } : {}) };
      const source = sourceOf(p).id;
      const selected = old?.keyChoices?.[source]?.find(k => k.id === keyId);
      if (selected) refs[source] = selected.ref;
      return { ...rest, sourceKeyRefs: refs, keyChoices: old?.keyChoices, proxyKeyRefs: old?.proxyKeyRefs, keyRef: refs[source] };
    }));
  }

  setProxyPassword(profileId: string, password: string) {
    const p = this.data.profiles.find(p => p.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const source = sourceOf(p).id;
    const secrets = this.readSecrets();
    const id = randomUUID();
    if (password) secrets[id] = password;
    (p.proxyKeyRefs ??= {})[source] = password ? `local:${id}` : undefined;
    p.proxyPresetId = undefined;
    fs.writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2));
    this.save();
  }

  saveProxy(profileId: string, name: string) {
    const p = this.data.profiles.find(p => p.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    if (!name.trim() || name === 'None') throw new Error('Please enter a proxy name');
    const proxies = this.data.proxyPresets ??= [{ id: 'none', name: 'None', url: '' }];
    const existing = proxies.find(proxy => proxy.name === name.trim());
    const proxy = { id: existing?.id ?? randomUUID(), name: name.trim(), url: p.baseUrl, keyRef: this.proxyKeyRef(p) };
    if (existing) proxies.splice(proxies.indexOf(existing), 1, proxy); else proxies.push(proxy);
    p.proxyPresetId = proxy.id;
    this.save();
  }

  deleteProxy(id: string) {
    if (id === 'none') throw new Error('Cannot delete the default proxy preset');
    this.data.proxyPresets = (this.data.proxyPresets ?? []).filter(p => p.id !== id);
    for (const p of this.data.profiles) if (p.proxyPresetId === id) p.proxyPresetId = undefined;
    this.save();
  }

  private proxyKeyRef(profile: StoredProfile) {
    const source = sourceOf(profile);
    if (!source.proxy || !usesProxy(profile)) return undefined;
    const preset = this.data.proxyPresets?.find(p => p.id === profile.proxyPresetId);
    return preset ? preset.keyRef : profile.proxyKeyRefs?.[source.id];
  }

  savedProfile(id: string): StoredProfile | undefined {
    const p = this.data.profiles.find(p => p.id === id); if (!p) return undefined;
    const active = this.data.profiles.find(p => p.id === this.data.activeProfile) ?? p;
    const result: StoredProfile = { ...p, ...p.saved };
    for (const field of p.excludedSettings ?? []) (result as any)[field] = (active as any)[field];
    const source = sourceOf(result).id, owner = p.excludedSettings?.includes('keyId') ? active : p;
    result.keyRef = result.keyId ? owner.keyChoices?.[source]?.find(k => k.id === result.keyId)?.ref : owner.sourceKeyRefs?.[source] ?? (source === sourceOf(owner).id ? owner.keyRef : undefined);
    return result;
  }

  /** Store key values under the ids given (references `local:<id>`), as an import's new keys. */
  addSecrets(values: Record<string, string>): void {
    if (!Object.keys(values).length) return;
    fs.writeFileSync(this.secretsFile, JSON.stringify({ ...this.readSecrets(), ...values }, null, 2));
  }

  /** Vector Storage: save (or with an empty key, forget) the key of an embedding source. */
  setVectorKey(source: string, key: string): void {
    const refs = this.data.vectorKeyRefs ??= {};
    const secrets = this.readSecrets();
    const old = refs[source];
    if (old?.startsWith('local:')) delete secrets[old.slice(6)];
    if (key) {
      const id = randomUUID();
      secrets[id] = key;
      refs[source] = `local:${id}`;
    } else delete refs[source];
    fs.writeFileSync(this.secretsFile, JSON.stringify(secrets, null, 2));
    this.save();
  }

  /**
   * Vector Storage: the key of an embedding source — its own, else the key a connection profile keeps
   * for the matching completion source (the active profile first), as ST reads both from one secrets file.
   */
  async vectorKey(source: string, completionSource?: string): Promise<{ key: string | null; from: 'vectors' | 'connection' | null }> {
    const own = this.data.vectorKeyRefs?.[source];
    const value = own ? await this.resolveKey({ id: '', keyRef: own }) : null;
    if (value) return { key: value, from: 'vectors' };
    if (!completionSource) return { key: null, from: null };
    const profiles = [...this.data.profiles].sort((a, b) => Number(b.id === this.data.activeProfile) - Number(a.id === this.data.activeProfile));
    for (const p of profiles) {
      const ref = p.sourceKeyRefs?.[completionSource] ?? (sourceOf(p).id === completionSource ? p.keyRef : undefined);
      const key = ref ? await this.resolveKey({ id: p.id, keyRef: ref }) : null;
      if (key) return { key, from: 'connection' };
    }
    return { key: null, from: null };
  }

  /** The secrets kept under ST's names (script-secrets.json, ST's secrets.json format). */
  stSecrets(): Record<string, Array<{ id: string; label: string; value: string; active: boolean }>> {
    const file = path.join(path.dirname(this.secretsFile), 'script-secrets.json');
    try {
      return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    } catch {
      return {};
    }
  }

  /**
   * The key a connection profile keeps for `completionSource` (the active profile first), read at once:
   * ST keeps the keys of its chat connections and of its extensions in one secrets file.
   */
  connectionKeySync(completionSource: string): { value: string; profileId: string; profileName: string } | null {
    const profiles = [...this.data.profiles].sort((a, b) => Number(b.id === this.data.activeProfile) - Number(a.id === this.data.activeProfile));
    for (const p of profiles) {
      const ref = p.sourceKeyRefs?.[completionSource] ?? (sourceOf(p).id === completionSource ? p.keyRef : undefined);
      let value: string | null = null;
      if (ref?.startsWith('local:')) value = this.readSecrets()[ref.slice(6)] ?? null;
      else if (ref?.startsWith('script:')) { const [, key, id] = ref.split(':'); value = this.stSecrets()[key]?.find(s => s.id === id)?.value ?? null; }
      if (value) return { value, profileId: p.id, profileName: p.name ?? p.id };
    }
    return null;
  }

  /** A saved key by its id (ST's secret_id: the ids /api/secrets hands out are these), whichever connection holds it. */
  async keyById(id: string): Promise<string | null> {
    for (const p of this.data.profiles) {
      const key = [...this.keyList(p), ...Object.values(p.keyChoices ?? {}).flat()].find(k => k.id === id);
      if (key) return this.resolveKey({ id: p.id, keyRef: key.ref });
    }
    return null;
  }

  /** `secrets`: secrets.json as the caller read it already (one read for many keys). */
  async resolveKey(profile: { id: string; keyRef?: string }, secrets?: Record<string, string>): Promise<string | null> {
    if ('provider' in profile) {
      const proxyRef = this.proxyKeyRef(profile as StoredProfile);
      if (proxyRef) return this.resolveKey({ id: profile.id, keyRef: proxyRef }, secrets);
    }
    if (profile.keyRef?.startsWith('script:')) { const [, key, id] = profile.keyRef.split(':'); const { all } = await this.scriptSecrets(key); return all[key]?.find(s => s.id === id)?.value ?? null; }
    if (!profile.keyRef) return null;
    if (profile.keyRef.startsWith('local:')) return (secrets ?? this.readSecrets())[profile.keyRef.slice(6)] ?? null;
    return null;
  }
}

/** Settings written by earlier versions. */
function migrate(s: AppSettings & Record<string, any>, defaults: AppSettings): AppSettings {
  // the permission mode and rules are apps' own now (Lyra keeps hers), and grants are per app (appPermissions)
  for (const key of ['layout', 'enabledTools', 'loreMode', 'lorePlacement', 'stateBlock', 'mvu', 'permissionMode', 'permissionRules', 'folderRules']) delete s[key];
  if (s.version !== 2) {
    // v1 kept globals separately and had no ST-derived copies
    const ext = s.extensionSettings && Object.keys(s.extensionSettings).length ? s.extensionSettings : defaults.extensionSettings;
    ext.variables ??= {};
    ext.variables.global = { ...(ext.variables.global ?? {}), ...(s.globals ?? {}) };
    s.extensionSettings = ext;
    if (typeof s.ejs === 'boolean') {
      ext.EjsTemplate ??= {};
      ext.EjsTemplate.enabled = s.ejs;
    }
    delete s.globals;
    delete s.ejs;
    s.trustedPresetScripts ??= defaults.trustedPresetScripts;
    s.trustedScripts = [...new Set([...(s.trustedScripts ?? []), ...defaults.trustedScripts])];
    if (s.ui && (s.ui.theme as string) === 'system') s.ui.theme = 'st';
    s.version = 2;
  }
  return s;
}

/**
 * Profile ids are unique, and the id `mock` is the built-in offline profile: it always stays a mock
 * (it can be renamed, but never pointed at a real endpoint) and is re-added when missing.
 */
/** Google AI Studio connections used its OpenAI-compatible endpoint before; they now speak Gemini's own API. */
const GOOGLE_OPENAI_URL = 'https://generativelanguage.googleapis.com/v1beta/openai';
function migrateGoogle<T extends { source?: string; provider?: string; baseUrl?: string }>(p: T | undefined): void {
  if (!p || p.source !== 'makersuite' || p.provider !== 'openai') return;
  p.provider = 'gemini';
  if (p.baseUrl !== undefined && normalizeEndpoint(p.baseUrl).toLowerCase() === GOOGLE_OPENAI_URL) p.baseUrl = 'https://generativelanguage.googleapis.com';
}

export function normalizeProfiles(list: AppSettings['profiles']): AppSettings['profiles'] {
  const out: AppSettings['profiles'] = [];
  for (const p of list ?? []) {
    if (!p?.id || out.some(x => x.id === p.id)) continue;
    migrateGoogle(p);
    migrateGoogle(p.saved);
    for (const s of Object.values(p.sourceSettings ?? {})) migrateGoogle(s);
    out.push(p.id === 'mock' ? { ...p, provider: 'mock', source: 'mock', draft: false, baseUrl: '', model: p.model || 'mock', keyRef: undefined } : p);
  }
  if (!out.some(p => p.id === 'mock')) out.push(mockProfile());
  return out;
}

function mockProfile(): AppSettings['profiles'][number] {
  return { id: 'mock', name: 'Mock (offline test)', provider: 'mock', baseUrl: '', model: 'mock', postProcessing: 'none' };
}
