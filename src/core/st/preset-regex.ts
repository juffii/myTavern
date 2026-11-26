/**
 * Preset regex scripts, including the ones the SPreset extension binds to a preset.
 *
 * SPreset keeps its own regex bindings in `extensions.SPreset.RegexBinding.regexes` and installs them
 * at runtime in ST. Without the extension they would never run, so myTavern merges them into the
 * preset's scripts for generation. Same-named scripts prefer the preset's own copy (that is the one
 * the author exports and the one the regex panel edits); disabled entries are kept and skipped by the
 * engine like any other disabled script.
 */
import type { Preset } from './types';

export function presetRegexScripts(preset: Preset | null | undefined): any[] {
  const ext = (preset as any)?.extensions ?? {};
  const own = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
  const bound = ext?.SPreset?.RegexBinding?.regexes;
  if (!Array.isArray(bound) || !bound.length) return own;
  const names = new Set(own.map((s: any) => s?.scriptName).filter(Boolean));
  const extra = bound.filter((s: any) => s?.scriptName && !names.has(s.scriptName));
  return extra.length ? [...own, ...extra] : own;
}
