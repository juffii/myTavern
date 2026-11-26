/**
 * Which ST events a settings change should raise, as a pure function so it can be tested without the
 * page. ST emits these from its settings panels; myTavern emits them from saveSettings, so extensions
 * that follow preset / persona / connection changes see them like in ST.
 */

export interface SettingsSnapshot {
  presetName?: string;
  personaAvatar?: string;
  /** ST chat_completion_source of the active connection */
  source?: string;
  /** model of the active connection */
  model?: string;
}

export type SettingsEventName = 'PRESET_CHANGED' | 'PERSONA_CHANGED' | 'CHATCOMPLETION_SOURCE_CHANGED' | 'CHATCOMPLETION_MODEL_CHANGED';

export function settingsChangeEvents(prev: SettingsSnapshot, next: SettingsSnapshot): Array<{ event: SettingsEventName; args: unknown[] }> {
  const out: Array<{ event: SettingsEventName; args: unknown[] }> = [];
  if ((prev.presetName ?? '') !== (next.presetName ?? '')) out.push({ event: 'PRESET_CHANGED', args: [{ apiId: 'openai', name: next.presetName ?? '' }] });
  if ((prev.personaAvatar ?? '') !== (next.personaAvatar ?? '')) out.push({ event: 'PERSONA_CHANGED', args: [next.personaAvatar ?? ''] });
  if ((prev.source ?? '') !== (next.source ?? '')) out.push({ event: 'CHATCOMPLETION_SOURCE_CHANGED', args: [next.source ?? ''] });
  if ((prev.model ?? '') !== (next.model ?? '')) out.push({ event: 'CHATCOMPLETION_MODEL_CHANGED', args: [next.model ?? ''] });
  return out;
}
