/**
 * myTavern's own settings (data/settings.json) and locally stored API keys (data/secrets.json).
 *
 * On first run the relevant parts of SillyTavern's settings.json are imported (connection, preset,
 * personas, world info settings, global regex, extension settings such as Tavern Helper / MVU /
 * Prompt Template, theme). From then on myTavern owns its copy; "re-import" refreshes it.
 * ST's settings.json is never written, because a running ST would overwrite it anyway.
 */
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sourceOf, normalizeEndpoint, connectionSettings } from '../core/llm/connections';
import { parse as parseYaml } from 'yaml';
import type { ConnectionProfile } from '../core/llm/types';
import type { Persona, RegexScript } from '../core/st/types';
import type { STData, STSettingsSummary } from './stdata';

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
  tags?: Array<{ id: string; name: string; [key: string]: unknown }>;
  tagMap?: Record<string, string[]>;
  version: 2;
  connectionUiVersion?: 2;
  profiles: StoredProfile[];
  activeProfile: string;
  autoConnect?: boolean;
  proxyPresets?: Array<{ id: string; name: string; url: string; keyRef?: string; hasPassword?: boolean }>;
  presetName: string;
  personaAvatar: string;
  maxSteps: number;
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
    showToolCalls: boolean;
    fontSize: number;
    inspector: boolean;
    sendOnEnter: boolean;
  };
  /** last time ST settings were imported (ms) */
  importedAt?: number;
}

const ST_ENDPOINTS: Record<string, { provider: ConnectionProfile['provider']; baseUrl: string; secret: string }> = {
  openai: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', secret: 'api_key_openai' },
  claude: { provider: 'anthropic', baseUrl: 'https://api.anthropic.com', secret: 'api_key_claude' },
  openrouter: { provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', secret: 'api_key_openrouter' },
  deepseek: { provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', secret: 'api_key_deepseek' },
  siliconflow: { provider: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', secret: 'api_key_siliconflow' },
  makersuite: { provider: 'openai', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', secret: 'api_key_makersuite' },
  moonshot: { provider: 'openai', baseUrl: 'https://api.moonshot.cn/v1', secret: 'api_key_moonshot' },
  xai: { provider: 'openai', baseUrl: 'https://api.x.ai/v1', secret: 'api_key_xai' },
  zai: { provider: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', secret: 'api_key_zai' },
};

function parseObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = typeof value === 'string' ? parseYaml(value) : value;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

function parseExcluded(value: unknown): string[] {
  try {
    const parsed = typeof value === 'string' ? parseYaml(value) : value;
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === 'string') : [];
  } catch { return []; }
}

/** power_user keys myTavern imports (theme + chat display). */
const POWER_USER_KEYS = [
  'instruct', 'context', 'sysprompt', 'custom_stopping_strings', 'custom_stopping_strings_macro', 'user_prompt_bias', 'movingUI', 'movingUIState', 'movingUIPreset',
  'theme', 'main_text_color', 'italics_text_color', 'underline_text_color', 'quote_text_color', 'blur_tint_color', 'chat_tint_color',
  'user_mes_blur_tint_color', 'bot_mes_blur_tint_color', 'shadow_color', 'border_color', 'shadow_width', 'blur_strength', 'font_scale',
  'chat_width', 'chat_display', 'avatar_style', 'fast_ui_mode', 'noShadows', 'custom_css', 'timestamps_enabled', 'timestamp_model_icon',
  'mesIDDisplay_enabled', 'message_token_count_enabled', 'timer_enabled', 'hotswap_enabled', 'reduced_motion', 'compact_input_area',
  'show_swipe_num_all_messages', 'expand_message_actions', 'send_on_enter', 'auto_scroll_chat_to_bottom', 'encode_tags',
  'forbid_external_media', 'auto_fix_generated_markdown', 'trim_sentences', 'trim_spaces', 'collapse_newlines', 'pin_examples',
  'strip_examples', 'disable_group_trimming', 'persona_description_lorebook', 'reasoning', 'sort_field', 'sort_order', 'swipe_numbers',
  'fastui_bg_color', 'click_to_edit', 'confirm_message_delete', 'continue_on_send', 'single_line', 'gestures', 'smooth_streaming',
  'smooth_streaming_speed', 'stscript', 'chat_truncation', 'zoomed_avatar_magnification', 'avatar_style', 'waifuMode',
  'quick_continue', 'quick_impersonate', 'auto_load_chat', 'toastr_position', 'aux_field', 'show_card_avatar_urls', 'world_import_dialog',
  'allow_name2_display', 'enableZenSliders', 'enableLabMode', 'bogus_folders', 'hideChatAvatars_enabled', 'default_persona', 'persona_show_notifications',
];

function stPowerUser(raw: any): Record<string, any> {
  const pu = raw?.power_user ?? {};
  const out: Record<string, any> = {};
  for (const k of POWER_USER_KEYS) if (pu[k] !== undefined) out[k] = pu[k];
  return out;
}

export class SettingsStore {
  private file: string;
  private secretsFile: string;
  data!: AppSettings;

  constructor(private dataDir: string) {
    this.file = path.join(dataDir, 'settings.json');
    this.secretsFile = path.join(dataDir, 'secrets.json');
  }

  async load(st: STData): Promise<AppSettings> {
    let stSummary: STSettingsSummary | null = null;
    let stRaw: any = null;
    if (st.available) {
      try {
        stSummary = await st.settingsSummary();
        stRaw = await st.rawSettings();
      } catch (err) {
        console.warn('[settings] cannot read SillyTavern settings:', (err as Error).message);
      }
    }
    const defaults = this.defaults(stSummary, stRaw);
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
    for (const p of this.data.profiles) {
      const keys = this.keyList(p);
      if (p.saved && !p.saved.keyId && !p.excludedSettings?.includes('keyId')) p.saved.keyId = keys.find(k => k.ref === p.keyRef)?.id;
    }
    if (!this.data.profiles.some(p => p.id === this.data.activeProfile)) this.data.activeProfile = this.data.profiles[0].id;
    this.save();
    return this.data;
  }

  /** Refresh the ST-derived parts (keeps connection profiles, trust lists and myTavern-only options). */
  async reimport(st: STData): Promise<AppSettings> {
    const summary = await st.settingsSummary();
    const raw = await st.rawSettings();
    const d = this.defaults(summary, raw);
    this.data = {
      ...this.data,
      extensionSettings: d.extensionSettings,
      tags: d.tags,
      tagMap: d.tagMap,
      powerUser: d.powerUser,
      personas: d.personas,
      worldInfo: d.worldInfo,
      globalLorebooks: d.globalLorebooks,
      charLore: d.charLore,
      regex: d.regex,
      background: d.background,
      allowedRegex: [...new Set([...this.data.allowedRegex, ...d.allowedRegex])],
      allowedPresetRegex: [...new Set([...this.data.allowedPresetRegex, ...d.allowedPresetRegex])],
      importedAt: Date.now(),
    };
    this.save();
    return this.data;
  }

  private defaults(st: STSettingsSummary | null, raw: any): AppSettings {
    const profiles: AppSettings['profiles'] = [];
    const proxyPresets: NonNullable<AppSettings['proxyPresets']> = [{ id: 'none', name: 'None', url: '' }, ...(raw?.proxies ?? []).filter((p: any) => p?.name && p.url).map((p: any) => ({ id: randomUUID(), name: String(p.name), url: String(p.url), keyRef: p.password ? `stproxy:${p.name}` : undefined }))];
    if (st) {
      const c = st.connection;
      if (c.source === 'custom' && c.customUrl) {
        profiles.push({
          id: 'st-custom',
          name: `ST: ${c.customModel || 'custom'}`,
          provider: 'openai',
          source: 'custom',
          baseUrl: c.customUrl,
          model: c.customModel,
          keyRef: 'st:api_key_custom',
          toolMode: 'native',
          postProcessing: c.postProcessing || 'none',
          extraBody: parseObject(raw?.oai_settings?.custom_include_body),
          extraHeaders: parseObject(raw?.oai_settings?.custom_include_headers) as Record<string, string>,
          excludeBody: parseExcluded(raw?.oai_settings?.custom_exclude_body),
          bypassStatusCheck: !!raw?.oai_settings?.bypass_status_check,
        });
      } else if (ST_ENDPOINTS[c.source]) {
        const ep = ST_ENDPOINTS[c.source];
        profiles.push({
          id: `st-${c.source}`,
          name: `ST: ${c.model || c.source}`,
          provider: ep.provider,
          source: c.source,
          baseUrl: c.reverseProxy || ep.baseUrl,
          model: c.model,
          keyRef: `st:${ep.secret}`,
          toolMode: 'native',
          postProcessing: 'none',
          bypassStatusCheck: !!raw?.oai_settings?.bypass_status_check,
          showExternalModels: !!raw?.oai_settings?.show_external_models,
          proxyPresetId: proxyPresets.find(p => p.name === raw?.selected_proxy?.name)?.id,
          proxyKeyRefs: raw?.oai_settings?.proxy_password ? { [c.source]: 'stproxy:__current' } : undefined,
        });
      }
    }
    const connectionManager = raw?.extension_settings?.connectionManager;
    for (const saved of connectionManager?.profiles ?? []) {
      if (saved?.mode !== 'cc' || !saved.id || !saved.name) continue;
      const source = String(saved.api ?? st?.connection.source ?? 'custom');
      const endpoint = source === 'custom' ? { provider: 'openai' as const, baseUrl: String(saved['api-url'] ?? raw?.oai_settings?.custom_url ?? ''), secret: 'api_key_custom' } : ST_ENDPOINTS[source];
      if (!endpoint || profiles.some(p => p.id === saved.id)) continue;
      const proxy = proxyPresets.find(p => p.name === saved.proxy);
      const p: StoredProfile = {
        id: saved.id, name: String(saved.name), provider: endpoint.provider, source,
        baseUrl: proxy?.url || endpoint.baseUrl, model: String(saved.model ?? ''),
        keyRef: `st:${endpoint.secret}${saved['secret-id'] ? `:${saved['secret-id']}` : ''}`,
        proxyPresetId: proxy?.id, toolMode: 'native', postProcessing: saved['prompt-post-processing'] || 'none',
        extraBody: source === 'custom' ? parseObject(raw?.oai_settings?.custom_include_body) : {},
        extraHeaders: source === 'custom' ? parseObject(raw?.oai_settings?.custom_include_headers) as Record<string, string> : {},
        excludeBody: source === 'custom' ? parseExcluded(raw?.oai_settings?.custom_exclude_body) : [],
      };
      p.saved = connectionSettings(p, saved.preset || st?.presetName || 'Default');
      const excluded: Record<string, keyof NonNullable<StoredProfile['saved']>> = { api: 'source', 'api-url': 'baseUrl', model: 'model', preset: 'presetName', proxy: 'proxyPresetId', 'secret-id': 'keyId', 'prompt-post-processing': 'postProcessing' };
      p.excludedSettings = (saved.exclude ?? []).map((key: string) => excluded[key]).filter(Boolean);
      if (p.excludedSettings!.includes('source')) p.excludedSettings!.push('provider');
      for (const key of p.excludedSettings!) delete p.saved[key];
      profiles.push(p);
    }
    profiles.push(mockProfile());
    const persona = st?.personas.find(p => p.avatar === st.userAvatar) ?? st?.personas[0];
    const ext = structuredClone(raw?.extension_settings ?? {});
    ext.variables ??= {};
    ext.variables.global ??= {};
    const thScript = ext.tavern_helper?.script;
    const enabledChars: string[] = thScript?.enabled?.characters ?? [];
    const enabledPresets: string[] = thScript?.enabled?.presets ?? [];
    const { globalSelect: _g, charLore: _c, ...wi } = st?.wi ?? ({} as any);
    return {
      version: 2,
      connectionUiVersion: 2,
      autoConnect: !!raw?.power_user?.auto_connect,
      proxyPresets,
      profiles,
      activeProfile: profiles.find(p => p.id === connectionManager?.selectedProfile)?.id ?? profiles[0].id,
      presetName: st?.presetName ?? 'Default',
      personaAvatar: persona?.avatar ?? '',
      maxSteps: 6,
      trustedScripts: enabledChars.map(n => `${n}.png`),
      trustedPresetScripts: [...enabledPresets],
      allowedRegex: [...(st?.characterAllowedRegex ?? [])],
      allowedPresetRegex: Object.values(st?.presetAllowedRegex ?? {}).flat(),
      characterVars: {},
      presetVars: {},
      scriptVars: {},
      extensionSettings: ext,
      tags: structuredClone(raw?.tags ?? []),
      tagMap: structuredClone(raw?.tag_map ?? {}),
      powerUser: stPowerUser(raw),
      personas: st?.personas ?? [],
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
        ...wi,
      },
      globalLorebooks: [...(st?.wi.globalSelect ?? [])],
      charLore: structuredClone(st?.wi.charLore ?? []),
      regex: structuredClone(st?.regex ?? []),
      background: { name: raw?.background?.name ?? '', fitting: raw?.background?.fitting ?? 'classic' },
      authorNote: {
        prompt: String(ext.note?.default ?? ''),
        interval: Number(ext.note?.defaultInterval ?? 1),
        position: Number(ext.note?.defaultPosition ?? 1),
        depth: Number(ext.note?.defaultDepth ?? 4),
        role: Number(ext.note?.defaultRole ?? 0),
      },
      ui: { theme: 'st', showReasoning: true, showToolCalls: true, fontSize: 15, inspector: false, sendOnEnter: true },
      importedAt: Date.now(),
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

  /** Settings as sent to the browser: profiles carry `hasKey` instead of key references. */
  async publicView(st: STData): Promise<AppSettings> {
    const profiles = await Promise.all(
      this.data.profiles.map(async p => {
        const { keyRef, sourceKeyRefs: _refs, keyChoices: _choices, proxyKeyRefs: _proxyRefs, ...rest } = p;
        return { ...rest, keyId: this.keyList(p).find(k => k.ref === p.keyRef)?.id, hasKey: !!(await this.resolveKey({ id: p.id, keyRef }, st)), hasProxyPassword: !!(await this.resolveKey({ id: p.id, keyRef: this.proxyKeyRef(p) }, st)) };
      }),
    );
    const proxyPresets = await Promise.all((this.data.proxyPresets ?? []).map(async proxy => {
      const { keyRef, ...rest } = proxy;
      return { ...rest, hasPassword: !!(await this.resolveKey({ id: proxy.id, keyRef }, st)) };
    }));
    return { ...this.data, profiles, proxyPresets };
  }

  private readSecrets(): Record<string, string> {
    if (!fs.existsSync(this.secretsFile)) return {};
    try {
      return JSON.parse(fs.readFileSync(this.secretsFile, 'utf8'));
    } catch {
      return {};
    }
  }

  private async scriptSecrets(key: string, st: STData): Promise<{ file: string; all: Record<string, Array<{ id: string; label: string; value: string; active: boolean }>> }> {
    if (!/^[\w-]+$/.test(key)) throw new Error('Invalid secret key');
    const file = path.join(path.dirname(this.secretsFile), 'script-secrets.json');
    const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    if (!Object.hasOwn(all, key)) {
      const importedFile = st.dir('secrets.json'); const imported = fs.existsSync(importedFile) ? JSON.parse(fs.readFileSync(importedFile, 'utf8'))[key] : undefined;
      all[key] = Array.isArray(imported) ? imported.map(s => ({ id: String(s.id), label: String(s.label ?? ''), value: String(s.value ?? ''), active: !!s.active })) : typeof imported === 'string' ? [{ id: randomUUID(), label: 'SillyTavern', value: imported, active: true }] : [];
      fs.writeFileSync(file, JSON.stringify(all, null, 2));
    }
    return { file, all };
  }

  async manageScriptSecret(key: string, action: 'id' | 'write' | 'delete' | 'rename' | 'read', value: string, id: string, label: string, allowEmpty: boolean, st: STData): Promise<string> {
    const { file, all } = await this.scriptSecrets(key, st), list = all[key];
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
      for (let i = choices.length - 1; i >= 0; i--) if ((choices[i].ref.startsWith(`script:${key}:`) || choices[i].ref.startsWith(`st:${key}`)) && !list.some(s => s.id === choices[i].id)) choices.splice(i, 1);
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
      choices.push({ id: randomUUID(), name: p.keyRef.startsWith('st:') ? 'SillyTavern' : 'API Key', ref: p.keyRef });
    }
    return choices;
  }

  async listKeys(profileId: string, st: STData) {
    const p = this.data.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const list = this.keyList(p);
    this.save();
    const available = await Promise.all(list.map(async k => await this.resolveKey({ id: p.id, keyRef: k.ref }, st) ? k : null));
    return available.filter((k): k is NonNullable<typeof k> => !!k).map(k => ({ id: k.id, name: k.name, active: k.ref === p.keyRef, imported: k.ref.startsWith('st:') }));
  }

  async manageKey(profileId: string, id: string, action: 'select' | 'delete' | 'rename', name?: string, st?: STData) {
    const p = this.data.profiles.find(x => x.id === profileId);
    if (!p) throw new Error('unknown connection profile');
    const list = this.keyList(p);
    const key = list.find(k => k.id === id);
    if (!key) throw new Error('unknown API key');
    if (key.ref.startsWith('script:') && st) {
      const [, bucket, secretId] = key.ref.split(':');
      await this.manageScriptSecret(bucket, action === 'select' ? 'id' : action, action === 'rename' ? name?.trim() || key.name : secretId, secretId, '', false, st);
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
    if (!source.proxy || normalizeEndpoint(profile.baseUrl) === normalizeEndpoint(source.url)) return undefined;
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

  async resolveKey(profile: { id: string; keyRef?: string }, st: STData): Promise<string | null> {
    if ('provider' in profile) {
      const proxyRef = this.proxyKeyRef(profile as StoredProfile);
      if (proxyRef) return this.resolveKey({ id: profile.id, keyRef: proxyRef }, st);
    }
    if (profile.keyRef?.startsWith('script:')) { const [, key, id] = profile.keyRef.split(':'); const { all } = await this.scriptSecrets(key, st); return all[key]?.find(s => s.id === id)?.value ?? null; }
    if (!profile.keyRef) return null;
    if (profile.keyRef.startsWith('stproxy:')) {
      if (!st.available) return null;
      const raw = await st.rawSettings();
      if (profile.keyRef === 'stproxy:__current') return raw?.oai_settings?.proxy_password || null;
      return raw?.proxies?.find((p: any) => p.name === profile.keyRef!.slice(8))?.password ?? null;
    }
    if (profile.keyRef.startsWith('st:')) {
      const [key, id] = profile.keyRef.slice(3).split(':');
      return st.available ? st.secret(key, id) : null;
    }
    if (profile.keyRef.startsWith('local:')) return this.readSecrets()[profile.keyRef.slice(6)] ?? null;
    return null;
  }
}

/** Settings written by earlier versions. */
function migrate(s: AppSettings & Record<string, any>, defaults: AppSettings): AppSettings {
  for (const key of ['layout', 'enabledTools', 'loreMode', 'lorePlacement', 'stateBlock', 'mvu']) delete s[key];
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
export function normalizeProfiles(list: AppSettings['profiles']): AppSettings['profiles'] {
  const out: AppSettings['profiles'] = [];
  for (const p of list ?? []) {
    if (!p?.id || out.some(x => x.id === p.id)) continue;
    out.push(p.id === 'mock' ? { ...p, provider: 'mock', source: 'mock', draft: false, baseUrl: '', model: p.model || 'mock', keyRef: undefined } : p);
  }
  if (!out.some(p => p.id === 'mock')) out.push(mockProfile());
  return out;
}

function mockProfile(): AppSettings['profiles'][number] {
  return { id: 'mock', name: 'Mock (offline test)', provider: 'mock', baseUrl: '', model: 'mock', toolMode: 'native', postProcessing: 'none' };
}
