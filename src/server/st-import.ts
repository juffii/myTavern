/**
 * Re-importing settings and API keys from SillyTavern's settings.json and secrets.json (User Settings,
 * offered when stDataDir is set). Nothing myTavern has is replaced but what the user is told:
 *
 * - Added: ST's chat completion connections as new connection profiles under ST's names (a name myTavern
 *   already has gets " (2)", " (3)"…): every Connection Manager profile of mode `cc`, and ST's current
 *   connection unless a selected Connection Manager profile stands for it. Each gets the API keys of its source
 *   from secrets.json as new keys (the one its `secret-id` names, else ST's active one, selected), and its proxy
 *   password. A source myTavern has no connection type for is skipped.
 * - Overwritten: the world info settings, the global lorebooks, the personas (with the persona ST had selected;
 *   their pictures are copied when myTavern has no file of that name) and the selected preset (when that preset
 *   is in the library).
 *
 * The mapping follows the one myTavern's first start used to make (git 332240a).
 */
import { randomUUID } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import { COMPLETION_SOURCES, connectionSettings } from '../core/llm/connections';
import type { ConnectionProfile, ConnectionSettings } from '../core/llm/types';
import type { Persona } from '../core/st/types';
import { summarizeSTSettings } from './stdata';
import type { AppSettings, WorldInfoSettings } from './settings';

type StoredProfile = AppSettings['profiles'][number];
type KeyChoice = { id: string; name: string; ref: string };

/** ST's model setting of each source (oai_settings). */
const MODEL_KEY: Record<string, string> = {
  openai: 'openai_model', claude: 'claude_model', openrouter: 'openrouter_model', deepseek: 'deepseek_model', makersuite: 'google_model',
  custom: 'custom_model', siliconflow: 'siliconflow_model', moonshot: 'moonshot_model', zai: 'zai_model', xai: 'xai_model',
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

/**
 * What a request to ST's Custom source carries besides its address, as ST applies it (src/util.js
 * mergeObjectWithYaml and excludeKeysByYaml): additional headers and body parameters as YAML or JSON text (an
 * object, or a list of objects), and the body parameters to leave out (a list, an object's keys, or one name).
 */
export function customSourceParameters(body: { custom_include_headers?: unknown; custom_include_body?: unknown; custom_exclude_body?: unknown }): { extraHeaders: Record<string, string>; extraBody: Record<string, unknown>; excludeBody: string[] } {
  const merged = (text: unknown): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    if (typeof text !== 'string' || !text) return out;
    try {
      const parsed = parseYaml(text);
      if (Array.isArray(parsed)) { for (const item of parsed) if (item && typeof item === 'object' && !Array.isArray(item)) Object.assign(out, item); }
      else if (parsed && typeof parsed === 'object') Object.assign(out, parsed);
    } catch { /* as ST: text that does not parse adds nothing */ }
    return out;
  };
  const excluded = (text: unknown): string[] => {
    if (typeof text !== 'string' || !text) return [];
    try {
      const parsed = parseYaml(text);
      if (Array.isArray(parsed)) return parsed.map(String);
      if (parsed && typeof parsed === 'object') return Object.keys(parsed);
      return typeof parsed === 'string' ? [parsed] : [];
    } catch { return []; }
  };
  const headers = Object.entries(merged(body.custom_include_headers)).filter(([, value]) => value !== null && value !== undefined && typeof value !== 'object');
  return { extraHeaders: Object.fromEntries(headers.map(([name, value]) => [name, String(value)])), extraBody: merged(body.custom_include_body), excludeBody: excluded(body.custom_exclude_body) };
}

/** A connection of ST, before its keys are read. */
interface PlannedConnection {
  name: string;
  source: string;
  model: string;
  baseUrl: string;
  /** ST secret-id (Connection Manager), else the source's active key */
  secretId?: string;
  /** the proxy password: ST's current one, or a named proxy preset's */
  proxyPassword?: string;
  presetName?: string;
  fields: Partial<ConnectionProfile>;
  /** Connection Manager `exclude`, as myTavern's excludedSettings */
  excluded?: Array<keyof ConnectionSettings>;
}

export interface STImportPreview {
  /** profiles to be added, under the names they will get */
  profiles: Array<{ name: string; source: string; model: string }>;
  /** ST connections left out, and why */
  skipped: Array<{ name: string; reason: string }>;
  overwrite: {
    worldInfo: WorldInfoSettings;
    globalLorebooks: string[];
    personas: string[];
    /** the persona ST had selected */
    persona: string;
    /** the preset ST had selected; '' when the library does not have it (then the preset is left as it is) */
    presetName: string;
  };
}

export interface STImportPlan {
  preview: STImportPreview;
  connections: PlannedConnection[];
  personas: Persona[];
  personaAvatar: string;
}

/** `name`, or `name (2)`, `name (3)`… when it is taken. */
function freeName(name: string, taken: Set<string>): string {
  let next = name;
  for (let i = 2; taken.has(next); i++) next = `${name} (${i})`;
  taken.add(next);
  return next;
}

/** What importing ST's settings.json `raw` would add and overwrite, given myTavern's profile names and presets. */
export function planSTImport(raw: any, profileNames: string[], presetNames: string[]): STImportPlan {
  const st = summarizeSTSettings(raw);
  const oai = raw?.oai_settings ?? {};
  const proxies: Array<{ name?: string; url?: string; password?: string }> = Array.isArray(raw?.proxies) ? raw.proxies : [];
  const custom = () => ({ extraBody: parseObject(oai.custom_include_body), extraHeaders: parseObject(oai.custom_include_headers) as Record<string, string>, excludeBody: parseExcluded(oai.custom_exclude_body) });
  const known = (source: string) => COMPLETION_SOURCES.find(s => s.id === source && s.id !== 'mock');
  const skipped: STImportPreview['skipped'] = [];
  const planned: Array<Omit<PlannedConnection, 'name'> & { stName: string }> = [];

  const manager = raw?.extension_settings?.connectionManager;
  const managed = (Array.isArray(manager?.profiles) ? manager.profiles : []).filter((p: any) => p?.mode === 'cc' && p.name);
  // the current connection, unless the selected Connection Manager profile is it
  if (!managed.some((p: any) => p.id && p.id === manager?.selectedProfile)) {
    const c = st.connection;
    const source = known(c.source);
    if (!source) skipped.push({ name: c.model || c.source, reason: `unsupported source ${c.source}` });
    else if (source.id === 'custom' && !c.customUrl) skipped.push({ name: c.customModel || 'custom', reason: 'no custom URL' });
    else {
      const model = source.id === 'custom' ? c.customModel : String(oai[MODEL_KEY[source.id] ?? ''] ?? c.model ?? '');
      planned.push({
        stName: model || source.label, source: source.id, model,
        baseUrl: source.id === 'custom' ? c.customUrl : (source.proxy && c.reverseProxy) || source.url,
        proxyPassword: source.proxy && c.reverseProxy && oai.proxy_password ? String(oai.proxy_password) : undefined,
        fields: {
          postProcessing: c.postProcessing || 'none',
          bypassStatusCheck: !!oai.bypass_status_check,
          showExternalModels: !!oai.show_external_models,
          ...(source.id === 'custom' ? custom() : {}),
        },
      });
    }
  }
  const excludedKeys: Record<string, keyof ConnectionSettings> = { api: 'source', 'api-url': 'baseUrl', model: 'model', preset: 'presetName', proxy: 'proxyPresetId', 'secret-id': 'keyId', 'prompt-post-processing': 'postProcessing' };
  for (const saved of managed) {
    const sourceId = String(saved.api ?? st.connection.source ?? 'custom');
    const source = known(sourceId);
    if (!source) { skipped.push({ name: String(saved.name), reason: `unsupported source ${sourceId}` }); continue; }
    const proxy = source.proxy ? proxies.find(p => p?.name && p.name === saved.proxy && p.url) : undefined;
    const baseUrl = source.id === 'custom' ? String(saved['api-url'] ?? oai.custom_url ?? '') : proxy?.url || source.url;
    if (!baseUrl) { skipped.push({ name: String(saved.name), reason: 'no custom URL' }); continue; }
    const excluded = (Array.isArray(saved.exclude) ? saved.exclude : []).map((key: string) => excludedKeys[key]).filter(Boolean);
    if (excluded.includes('source')) excluded.push('provider');
    planned.push({
      stName: String(saved.name), source: source.id, model: String(saved.model ?? ''), baseUrl,
      secretId: saved['secret-id'] ? String(saved['secret-id']) : undefined,
      proxyPassword: proxy?.password || undefined,
      presetName: saved.preset || st.presetName || 'Default',
      fields: { postProcessing: saved['prompt-post-processing'] || 'none', ...(source.id === 'custom' ? custom() : {}) },
      excluded,
    });
  }

  const taken = new Set(profileNames);
  const connections: PlannedConnection[] = planned.map(({ stName, ...c }) => ({ ...c, name: freeName(stName, taken) }));
  const { globalSelect, charLore: _charLore, ...worldInfo } = st.wi;
  const persona = st.personas.find(p => p.avatar === st.userAvatar) ?? st.personas[0];
  return {
    connections,
    personas: st.personas,
    personaAvatar: persona?.avatar ?? '',
    preview: {
      profiles: connections.map(c => ({ name: c.name, source: c.source, model: c.model })),
      skipped,
      overwrite: {
        worldInfo,
        globalLorebooks: [...globalSelect],
        personas: st.personas.map(p => p.name),
        persona: persona?.name ?? '',
        presetName: presetNames.includes(st.presetName) ? st.presetName : '',
      },
    },
  };
}

/** ST's keys of a source in secrets.json: a list of { id, value, label, active }, or one string in older versions. */
function stKeys(secrets: any, source: string): Array<{ id: string; value: string; label: string; active: boolean }> {
  const v = secrets?.[`api_key_${source}`];
  if (typeof v === 'string') return v ? [{ id: '', value: v, label: 'API Key', active: true }] : [];
  return Array.isArray(v) ? v.filter(k => typeof k?.value === 'string' && k.value).map(k => ({ id: String(k.id ?? ''), value: k.value, label: String(k.label || 'API Key'), active: !!k.active })) : [];
}

/**
 * The settings the import writes: the profiles to append (with key references to `secrets`, new values for
 * myTavern's secrets.json) and the overwritten settings. `secrets` is ST's secrets.json.
 */
export function applySTImport(plan: STImportPlan, secrets: any): { profiles: StoredProfile[]; secrets: Record<string, string>; patch: Partial<AppSettings> } {
  const values: Record<string, string> = {};
  // each ST key is copied once, however many profiles use it
  const copied = new Map<string, string>();
  const copy = (value: string): string => {
    let ref = copied.get(value);
    if (!ref) {
      const id = randomUUID();
      values[id] = value;
      ref = `local:${id}`;
      copied.set(value, ref);
    }
    return ref;
  };
  const profiles = plan.connections.map(c => {
    const keys = stKeys(secrets, c.source);
    const choices: KeyChoice[] = keys.map(k => ({ id: randomUUID(), name: k.label, ref: copy(k.value) }));
    const index = c.secretId ? keys.findIndex(k => k.id === c.secretId) : -1;
    const chosen = choices[index >= 0 ? index : Math.max(0, keys.findIndex(k => k.active))];
    const source = COMPLETION_SOURCES.find(s => s.id === c.source)!;
    const p: StoredProfile = {
      id: randomUUID(), name: c.name, provider: source.provider, source: c.source, baseUrl: c.baseUrl, model: c.model,
      ...c.fields,
      keyId: chosen?.id,
      keyRef: chosen?.ref,
      sourceKeyRefs: { [c.source]: chosen?.ref },
      keyChoices: { [c.source]: choices },
      ...(c.proxyPassword ? { proxyKeyRefs: { [c.source]: copy(c.proxyPassword) } } : {}),
    };
    if (c.excluded) {
      // a Connection Manager profile: its recorded settings, without the ones it leaves to the current connection
      p.saved = connectionSettings(p, c.presetName);
      p.excludedSettings = c.excluded;
      for (const key of c.excluded) delete p.saved[key];
    }
    return p;
  });
  const { overwrite } = plan.preview;
  const patch: Partial<AppSettings> = {
    worldInfo: overwrite.worldInfo,
    globalLorebooks: overwrite.globalLorebooks,
    personas: plan.personas,
    personaAvatar: plan.personaAvatar,
    ...(overwrite.presetName ? { presetName: overwrite.presetName } : {}),
  };
  return { profiles, secrets: values, patch };
}
