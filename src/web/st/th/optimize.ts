/**
 * Tavern Helper "优化" options that have a myTavern equivalent (panel/optimize/*): they force a few
 * display settings, the world-info global settings and the preset context length.
 */
import { st } from '../state';
import { eventSource, event_types } from '../bus';
import { thSettings } from './scripts';

export const MAX_CONTEXT = 2000000;

const INCOMPATIBLE_OPTIONS: Array<[string, boolean]> = [
  ['auto_fix_generated_markdown', false],
  ['trim_sentences', false],
  ['forbid_external_media', false],
  ['encode_tags', false],
  ['allow_name1_display', true],
  ['allow_name2_display', true],
];

const RECOMMENDED_WORLDBOOK: Record<string, unknown> = {
  depth: 2,
  budgetPercent: 100,
  budgetCap: 0,
  minActivations: 0,
  minActivationsDepthMax: 0,
  maxRecursionSteps: 0,
  // ST world_info_character_strategy: 1 = character_first
  characterStrategy: 1,
  includeNames: false,
  recursive: true,
  caseSensitive: false,
  matchWholeWords: false,
  useGroupScoring: false,
  overflowAlert: false,
};

function optimize(): Record<string, boolean> {
  return thSettings().optimize;
}

/** Context length the prompt is assembled with when "最大化预设上下文长度" is on. */
export function maxContextOverride(): number | undefined {
  return st.settings && optimize().maximize_preset_context_length ? MAX_CONTEXT : undefined;
}

export async function applyOptimizations(): Promise<void> {
  const s = st.settings;
  if (!s) return;
  const o = optimize();
  const patch: Record<string, unknown> = {};
  if (o.disable_incompatible_option) {
    const pu = (s.powerUser ??= {});
    let changed = false;
    for (const [key, expected] of INCOMPATIBLE_OPTIONS) {
      if (pu[key] !== expected) {
        pu[key] = expected;
        changed = true;
      }
    }
    if (changed) patch.powerUser = pu;
  }
  if (o.force_recommended_worldbook_global_settings) {
    const wi: Record<string, unknown> = { ...(s.worldInfo as any) };
    if (Object.entries(RECOMMENDED_WORLDBOOK).some(([k, v]) => wi[k] !== v)) patch.worldInfo = { ...wi, ...RECOMMENDED_WORLDBOOK };
  }
  if (Object.keys(patch).length) await st.saveSettings(patch as any);
}

let installed = false;
export function installOptimize(): void {
  if (installed) return;
  installed = true;
  eventSource.on(event_types.APP_INITIALIZED, () => void applyOptimizations());
}
