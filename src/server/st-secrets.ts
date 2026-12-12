/**
 * ST's secrets API (src/endpoints/secrets.js): keys under ST's names (`api_key_stability`, …), several
 * per name with one active, kept in `script-secrets.json` in ST's secrets.json format. A name that is
 * also a chat completion source (`api_key_openai` → openai) falls back to the key a connection profile
 * keeps for it, so a key entered once in API Connections serves extensions too, as in ST.
 */
import type { Hono } from 'hono';
import type { SettingsStore } from './settings';
import type { ServerConfig } from './config';

/** ST src/endpoints/secrets.js SECRET_KEYS */
export const SECRET_KEYS = {
  _MIGRATED: '_migrated',
  HORDE: 'api_key_horde',
  MANCER: 'api_key_mancer',
  VLLM: 'api_key_vllm',
  APHRODITE: 'api_key_aphrodite',
  TABBY: 'api_key_tabby',
  OPENAI: 'api_key_openai',
  NOVEL: 'api_key_novel',
  CLAUDE: 'api_key_claude',
  DEEPL: 'deepl',
  LIBRE: 'libre',
  LIBRE_URL: 'libre_url',
  LINGVA_URL: 'lingva_url',
  OPENROUTER: 'api_key_openrouter',
  AI21: 'api_key_ai21',
  ONERING_URL: 'oneringtranslator_url',
  DEEPLX_URL: 'deeplx_url',
  MAKERSUITE: 'api_key_makersuite',
  VERTEXAI: 'api_key_vertexai',
  SERPAPI: 'api_key_serpapi',
  TOGETHERAI: 'api_key_togetherai',
  MISTRALAI: 'api_key_mistralai',
  CUSTOM: 'api_key_custom',
  OOBA: 'api_key_ooba',
  INFERMATICAI: 'api_key_infermaticai',
  DREAMGEN: 'api_key_dreamgen',
  NOMICAI: 'api_key_nomicai',
  KOBOLDCPP: 'api_key_koboldcpp',
  LLAMACPP: 'api_key_llamacpp',
  COHERE: 'api_key_cohere',
  PERPLEXITY: 'api_key_perplexity',
  GROQ: 'api_key_groq',
  AZURE_TTS: 'api_key_azure_tts',
  FEATHERLESS: 'api_key_featherless',
  HUGGINGFACE: 'api_key_huggingface',
  STABILITY: 'api_key_stability',
  CUSTOM_OPENAI_TTS: 'api_key_custom_openai_tts',
  TAVILY: 'api_key_tavily',
  CHUTES: 'api_key_chutes',
  ELECTRONHUB: 'api_key_electronhub',
  NANOGPT: 'api_key_nanogpt',
  BFL: 'api_key_bfl',
  COMFY_RUNPOD: 'api_key_comfy_runpod',
  FALAI: 'api_key_falai',
  GENERIC: 'api_key_generic',
  DEEPSEEK: 'api_key_deepseek',
  SERPER: 'api_key_serper',
  AIMLAPI: 'api_key_aimlapi',
  XAI: 'api_key_xai',
  FIREWORKS: 'api_key_fireworks',
  VERTEXAI_SERVICE_ACCOUNT: 'vertexai_service_account_json',
  MINIMAX: 'api_key_minimax',
  MINIMAX_GROUP_ID: 'minimax_group_id',
  MOONSHOT: 'api_key_moonshot',
  COMETAPI: 'api_key_cometapi',
  AZURE_OPENAI: 'api_key_azure_openai',
  ZAI: 'api_key_zai',
  SILICONFLOW: 'api_key_siliconflow',
  ELEVENLABS: 'api_key_elevenlabs',
  POLLINATIONS: 'api_key_pollinations',
  VOLCENGINE_APP_ID: 'volcengine_app_id',
  VOLCENGINE_ACCESS_KEY: 'volcengine_access_key',
  WORKERS_AI: 'api_key_workers_ai',
} as const;

/** These are the keys that are safe to expose, even if allowKeysExposure is false */
const EXPORTABLE_KEYS: string[] = [SECRET_KEYS.LIBRE_URL, SECRET_KEYS.LINGVA_URL, SECRET_KEYS.ONERING_URL, SECRET_KEYS.DEEPLX_URL];

/** The id of the entry that stands for a connection profile's key. */
const CONNECTION_ID = 'connection';

export interface SecretState { id: string; value: string; label: string; active: boolean }

export class STSecrets {
  constructor(readonly settings: SettingsStore, private config: ServerConfig) {}

  /** the completion source a key name belongs to (`api_key_openai` → openai) */
  private sourceOf(key: string): string | null {
    return key.startsWith('api_key_') ? key.slice('api_key_'.length) : null;
  }

  /** ST readSecret: the active (or the given) secret of a name, else the connection profile's key. */
  readSecret(key: string, id: string | null = null): string {
    const list = this.settings.stSecrets()[key];
    if (Array.isArray(list) && list.length && id !== CONNECTION_ID) {
      const secret = list.find(s => (id ? s.id === id : s.active));
      if (secret?.value) return secret.value;
    }
    const source = this.sourceOf(key);
    return (source && this.settings.connectionKeySync(source)?.value) || '';
  }

  /** ST getMaskedValue */
  private masked(value: string, key: string): string {
    if (this.config.allowKeysExposure || EXPORTABLE_KEYS.includes(key)) return value;
    const threshold = 10;
    const exposedChars = 3;
    const placeholder = '*';
    if (value.length <= threshold) return placeholder.repeat(threshold);
    return `${placeholder.repeat(threshold - exposedChars)}${value.slice(-exposedChars)}`;
  }

  /** ST getSecretState: every name, with its masked secrets or null. */
  getSecretState(): Record<string, SecretState[] | null> {
    const secrets = this.settings.stSecrets();
    const state: Record<string, SecretState[] | null> = {};
    const keys = new Set<string>([...Object.values(SECRET_KEYS), ...Object.keys(secrets)]);
    keys.delete(SECRET_KEYS._MIGRATED);
    for (const key of keys) {
      const own = Array.isArray(secrets[key]) ? secrets[key] : [];
      const list: SecretState[] = own.map(s => ({ id: s.id, value: this.masked(s.value, key), label: s.label, active: s.active }));
      const source = this.sourceOf(key);
      const connection = source ? this.settings.connectionKeySync(source) : null;
      if (connection && !own.some(s => s.active)) list.push({ id: CONNECTION_ID, value: this.masked(connection.value, key), label: `${connection.profileName} (API Connections)`, active: true });
      state[key] = list.length ? list : null;
    }
    return state;
  }

  /** ST readSecretState: which names have a secret. */
  readSecretState(): Record<string, boolean> {
    return Object.fromEntries(Object.entries(this.getSecretState()).map(([k, v]) => [k, Array.isArray(v) && v.length > 0]));
  }

  /** The routes, answered with this object's secrets (one user's); mountSTSecrets for the requesting user's. */
  mount(app: Hono): void {
    mountSTSecrets(app, () => this, this.config);
  }
}

/** ST's secrets routes (src/endpoints/secrets.js), each answered with the secrets `secrets()` gives (the requesting user's). */
export function mountSTSecrets(app: Hono, secrets: () => STSecrets, config: ServerConfig): void {
  const body = async (c: any) => c.req.json().catch(() => ({}));

  app.post('/api/secrets/write', async c => {
    const { key, value, label } = await body(c);
    if (!key || typeof value !== 'string') return c.text('Invalid key or value', 400);
    const id = await secrets().settings.manageScriptSecret(String(key), 'write', value, '', String(label ?? ''), true);
    return c.json({ id });
  });

  app.post('/api/secrets/read', c => c.json(secrets().getSecretState()));

  app.post('/api/secrets/view', c => {
    if (!config.allowKeysExposure) return c.body(null, 403);
    const out: Record<string, string> = {};
    for (const key of Object.keys(secrets().getSecretState())) {
      const value = secrets().readSecret(key);
      if (value) out[key] = value;
    }
    return c.json(out);
  });

  app.post('/api/secrets/find', async c => {
    const { key, id } = await body(c);
    if (!key) return c.text('Key is required', 400);
    if (!config.allowKeysExposure && !EXPORTABLE_KEYS.includes(key)) return c.body(null, 403);
    if (!secrets().getSecretState()[key]) return c.body(null, 404);
    return c.json({ value: secrets().readSecret(String(key), id ? String(id) : null) });
  });

  app.post('/api/secrets/delete', async c => {
    const { key, id } = await body(c);
    if (!key) return c.text('Key and ID are required', 400);
    if (id !== CONNECTION_ID) await secrets().settings.manageScriptSecret(String(key), 'delete', String(id ?? ''), '', '', false);
    return c.body(null, 204);
  });

  app.post('/api/secrets/rotate', async c => {
    const { key, id } = await body(c);
    if (!key || !id) return c.text('Key and ID are required', 400);
    if (id !== CONNECTION_ID) await secrets().settings.manageScriptSecret(String(key), 'id', String(id), '', '', false);
    return c.body(null, 204);
  });

  app.post('/api/secrets/rename', async c => {
    const { key, id, label } = await body(c);
    if (!key || !id || !label) return c.text('Key, ID, and label are required', 400);
    if (id !== CONNECTION_ID) await secrets().settings.manageScriptSecret(String(key), 'rename', String(label), String(id), '', false);
    return c.body(null, 204);
  });

  app.post('/api/secrets/settings', c => c.json({ allowKeysExposure: !!config.allowKeysExposure }));
}
