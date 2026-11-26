import { describe, expect, it } from 'vitest';
import { settingsChangeEvents } from '../src/core/st/settings-events';

describe('settings change events', () => {
  const base = { presetName: 'Default', personaAvatar: 'me.png', source: 'custom', model: 'gpt-5' };

  it('raises nothing when nothing changed', () => {
    expect(settingsChangeEvents(base, { ...base })).toEqual([]);
  });

  it('follows the preset, the persona and the connection', () => {
    expect(settingsChangeEvents(base, { ...base, presetName: 'Other' })).toEqual([{ event: 'PRESET_CHANGED', args: [{ apiId: 'openai', name: 'Other' }] }]);
    expect(settingsChangeEvents(base, { ...base, personaAvatar: 'alt.png' })).toEqual([{ event: 'PERSONA_CHANGED', args: ['alt.png'] }]);
    expect(settingsChangeEvents(base, { ...base, source: 'claude' })).toEqual([{ event: 'CHATCOMPLETION_SOURCE_CHANGED', args: ['claude'] }]);
    expect(settingsChangeEvents(base, { ...base, model: 'claude-opus-4-6' })).toEqual([{ event: 'CHATCOMPLETION_MODEL_CHANGED', args: ['claude-opus-4-6'] }]);
  });

  it('reports every change of one edit in a stable order', () => {
    expect(settingsChangeEvents(base, { presetName: 'Other', personaAvatar: 'alt.png', source: 'makersuite', model: 'gemini-3-pro' }).map(x => x.event)).toEqual([
      'PRESET_CHANGED',
      'PERSONA_CHANGED',
      'CHATCOMPLETION_SOURCE_CHANGED',
      'CHATCOMPLETION_MODEL_CHANGED',
    ]);
  });

  it('treats a missing value as empty', () => {
    expect(settingsChangeEvents({}, {})).toEqual([]);
    expect(settingsChangeEvents({}, { personaAvatar: 'alt.png' })).toEqual([{ event: 'PERSONA_CHANGED', args: ['alt.png'] }]);
  });
});
