/**
 * SillyTavern's settings.json as myTavern's settings give it, and back: the object ST's page sends whole to
 * /api/settings/save and reads from /api/settings/get. Only the settings myTavern keeps are in it; the rest of
 * ST's (its own connection, Text Completion and background settings) have no place here and are left out.
 */

/** ST's world info option names and the names myTavern's `worldInfo` keeps them under. */
export const WORLD_INFO_SETTINGS = {
  world_info_depth: 'depth',
  world_info_min_activations: 'minActivations',
  world_info_min_activations_depth_max: 'minActivationsDepthMax',
  world_info_budget: 'budgetPercent',
  world_info_include_names: 'includeNames',
  world_info_recursive: 'recursive',
  world_info_overflow_alert: 'overflowAlert',
  world_info_case_sensitive: 'caseSensitive',
  world_info_match_whole_words: 'matchWholeWords',
  world_info_character_strategy: 'characterStrategy',
  world_info_budget_cap: 'budgetCap',
  world_info_use_group_scoring: 'useGroupScoring',
  world_info_max_recursion_steps: 'maxRecursionSteps',
} as const;

/** The settings of myTavern that ST's settings object carries. */
export interface WireSettings {
  personas: Array<{ avatar: string; name: string }>;
  personaAvatar: string;
  currentVersion?: string;
  powerUser: Record<string, any>;
  extensionSettings: Record<string, any>;
  /** ST keeps the global regex scripts in `extension_settings.regex` */
  regex: unknown[];
  tags?: unknown[];
  tagMap?: Record<string, string[]>;
  globalLorebooks: string[];
  charLore: Array<{ name: string; extraBooks: string[] }>;
  worldInfo: Record<string, any>;
  accountStorage?: Record<string, string>;
}

/** The names of the settings a save of ST's settings object writes. */
export const WIRE_SETTINGS = ['accountStorage', 'currentVersion', 'personaAvatar', 'worldInfo', 'globalLorebooks', 'charLore', 'powerUser', 'extensionSettings', 'regex', 'tags', 'tagMap'] as const;

const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

/** ST's settings object, in the order ST's saveSettings writes it. The values are the settings' own objects. */
export function toSTSettings(s: WireSettings): Record<string, unknown> {
  const wi = s.worldInfo ?? {};
  return {
    accountStorage: s.accountStorage ?? {},
    currentVersion: s.currentVersion,
    username: s.personas.find(p => p.avatar === s.personaAvatar)?.name ?? 'User',
    user_avatar: s.personaAvatar,
    main_api: 'openai',
    world_info_settings: {
      world_info: { globalSelect: s.globalLorebooks, charLore: s.charLore },
      ...Object.fromEntries(Object.entries(WORLD_INFO_SETTINGS).map(([name, key]) => [name, name === 'world_info_overflow_alert' ? !!wi[key] : wi[key]])),
    },
    power_user: s.powerUser,
    extension_settings: { ...s.extensionSettings, regex: s.regex },
    tags: s.tags ?? [],
    tag_map: s.tagMap ?? {},
  };
}

/**
 * What saving ST's settings object `body` sets in myTavern's settings: the parts of it that are there and have
 * the right shape (an object ST would have written whole; here a part that is missing leaves its setting alone).
 */
export function fromSTSettings(body: unknown, current: WireSettings): Partial<WireSettings> {
  const patch: Partial<WireSettings> = {};
  if (!isObject(body)) return patch;
  if (isObject(body.accountStorage)) patch.accountStorage = Object.fromEntries(Object.entries(body.accountStorage).filter(([, value]) => typeof value === 'string')) as Record<string, string>;
  if (typeof body.currentVersion === 'string') patch.currentVersion = body.currentVersion;
  // the persona in use, when it is one there is
  if (typeof body.user_avatar === 'string' && current.personas.some(p => p.avatar === body.user_avatar)) patch.personaAvatar = body.user_avatar;
  const wi = body.world_info_settings;
  if (isObject(wi)) {
    if (isObject(wi.world_info)) {
      if (Array.isArray(wi.world_info.globalSelect)) patch.globalLorebooks = wi.world_info.globalSelect.map(String);
      if (Array.isArray(wi.world_info.charLore)) {
        patch.charLore = wi.world_info.charLore
          .filter((entry: unknown) => isObject(entry) && typeof entry.name === 'string' && Array.isArray(entry.extraBooks))
          .map((entry: any) => ({ ...entry, extraBooks: entry.extraBooks.map(String) }));
      }
    }
    const worldInfo = { ...current.worldInfo };
    for (const [name, key] of Object.entries(WORLD_INFO_SETTINGS)) if (wi[name] !== undefined && wi[name] !== null) worldInfo[key] = wi[name];
    patch.worldInfo = worldInfo;
  }
  if (isObject(body.power_user)) patch.powerUser = body.power_user;
  if (isObject(body.extension_settings)) {
    const { regex, ...rest } = body.extension_settings;
    patch.extensionSettings = rest;
    if (Array.isArray(regex)) patch.regex = regex;
  }
  if (Array.isArray(body.tags)) patch.tags = body.tags;
  if (isObject(body.tag_map)) patch.tagMap = body.tag_map;
  return patch;
}

/** ST's `performance.requestCompression` as the page gets it (`request_compression` of /api/settings/get). */
export interface RequestCompression {
  enabled: boolean;
  /** bytes: smaller bodies are sent as they are */
  minPayloadSize: number;
  /** bytes: larger bodies are sent as they are (0: no limit) */
  maxPayloadSize: number;
  /** milliseconds the page waits for the compression before it sends the body as it is */
  timeout: number;
}

/** A size as ST's config.yaml writes them (`256kb`, `8mb`, a number of bytes), in bytes. */
export function parseBytes(value: unknown, fallback: number): number {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return Math.floor(value);
  const match = typeof value === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*(b|kb|mb|gb)?\s*$/i.exec(value) : null;
  if (!match) return fallback;
  const unit = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3 }[(match[2] ?? 'b').toLowerCase() as 'b' | 'kb' | 'mb' | 'gb'];
  return Math.floor(Number(match[1]) * unit);
}
