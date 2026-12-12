import { describe, expect, it } from 'vitest';
import { fromSTSettings, parseBytes, toSTSettings, type WireSettings } from '../src/core/st/settings-wire';

const settings = (): WireSettings => ({
  personas: [{ avatar: 'me.png', name: 'Me' }, { avatar: 'other.png', name: 'Other' }],
  personaAvatar: 'me.png',
  currentVersion: '1.19.0',
  powerUser: { chat_width: 50 },
  extensionSettings: { memory: { on: true }, variables: { global: { a: 1 } } },
  regex: [{ scriptName: 'r' }],
  tags: [{ id: 't', name: 'Tag' }],
  tagMap: { 'a.png': ['t'] },
  globalLorebooks: ['Book'],
  charLore: [{ name: 'a', extraBooks: ['Book'] }],
  worldInfo: { depth: 4, budgetPercent: 25, overflowAlert: 0, order: 'kept' },
  accountStorage: { key: 'value' },
});

describe("SillyTavern's settings object", () => {
  it('carries the settings under the names ST saves them', () => {
    const st = toSTSettings(settings()) as any;
    expect(Object.keys(st)).toEqual(['accountStorage', 'currentVersion', 'username', 'user_avatar', 'main_api', 'world_info_settings', 'power_user', 'extension_settings', 'tags', 'tag_map']);
    expect([st.username, st.user_avatar, st.main_api]).toEqual(['Me', 'me.png', 'openai']);
    expect(st.world_info_settings).toMatchObject({ world_info: { globalSelect: ['Book'], charLore: [{ name: 'a', extraBooks: ['Book'] }] }, world_info_depth: 4, world_info_budget: 25, world_info_overflow_alert: false });
    // ST keeps the global regex scripts among the extension settings
    expect(st.extension_settings).toEqual({ memory: { on: true }, variables: { global: { a: 1 } }, regex: [{ scriptName: 'r' }] });
  });

  it('gives the same settings back', () => {
    const before = settings();
    const patch = fromSTSettings(JSON.parse(JSON.stringify(toSTSettings(before))), before);
    expect(patch).toEqual({ ...before, personas: undefined, worldInfo: { ...before.worldInfo, overflowAlert: false } });
  });

  it('sets what a changed object holds and leaves alone what it lacks or has in another shape', () => {
    const before = settings();
    const st = JSON.parse(JSON.stringify(toSTSettings(before)));
    st.extension_settings.memory.on = false;
    st.extension_settings.regex.push({ scriptName: 'second' });
    st.world_info_settings.world_info_depth = 9;
    st.user_avatar = 'other.png';
    const patch = fromSTSettings(st, before);
    expect([patch.extensionSettings?.memory.on, patch.extensionSettings && 'regex' in patch.extensionSettings, patch.regex?.length]).toEqual([false, false, 2]);
    expect([patch.worldInfo?.depth, patch.worldInfo?.order, patch.personaAvatar]).toEqual([9, 'kept', 'other.png']);
    // a persona there is none of, a part that is missing, a part of the wrong kind
    expect(fromSTSettings({ user_avatar: 'nobody.png', power_user: [], tags: {}, extension_settings: null, accountStorage: { a: 1, b: 'two' } }, before)).toEqual({ accountStorage: { b: 'two' } });
    expect(fromSTSettings(null, before)).toEqual({});
    expect(fromSTSettings({ extension_settings: { memory: {} } }, before)).toEqual({ extensionSettings: { memory: {} } });
  });

  it('reads sizes as ST writes them', () => {
    expect([parseBytes('256kb', 0), parseBytes('8mb', 0), parseBytes(' 1.5 KB ', 0), parseBytes(1000, 0), parseBytes('0', 5)]).toEqual([262144, 8388608, 1536, 1000, 0]);
    expect([parseBytes('lots', 7), parseBytes(undefined, 7), parseBytes(-1, 7)]).toEqual([7, 7, 7]);
  });
});
