import { describe, expect, it } from 'vitest';
import { trustBuiltins } from '../src/server/builtin';
import type { AppSettings } from '../src/server/settings';

const settings = (patch: Partial<AppSettings> = {}) => ({ trustedScripts: ['Other.png'], allowedRegex: [], extensionSettings: {}, ...patch }) as unknown as AppSettings;

describe('built-in cards are trusted', () => {
  it('runs a newly installed card\'s scripts and regexes, as if the user allowed them', () => {
    const patch = trustBuiltins(settings(), [{ avatar: 'Lyra.png', scripts: true, regex: true }])!;
    expect(patch.trustedScripts).toBeUndefined();
    expect(patch.allowedRegex).toEqual(['Lyra.png']);
    const ext = patch.extensionSettings as any;
    expect(ext.mytavern_asked).toEqual(['Lyra.png']);
    expect(ext.tavern_helper.script.enabled.characters).toEqual(['Lyra.png']);
    expect(ext.tavern_helper.script.popuped.characters).toEqual(['Lyra.png']);
  });

  it('keeps the answer the user already gave', () => {
    const decided = settings({ extensionSettings: { mytavern_asked: ['Lyra.png'] } as any });
    expect(trustBuiltins(decided, [{ avatar: 'Lyra.png', scripts: true, regex: false }])).toBeNull();
  });

  it('changes nothing for a card without scripts or regexes', () => {
    expect(trustBuiltins(settings(), [{ avatar: 'Plain.png', scripts: false, regex: false }])).toBeNull();
  });

  it('leaves the settings it was given alone', () => {
    const before = settings({ extensionSettings: { tavern_helper: { script: { enabled: { global: true, characters: ['Other.png'] } } } } as any });
    const patch = trustBuiltins(before, [{ avatar: 'Lyra.png', scripts: true, regex: false }])!;
    expect((before.extensionSettings as any).tavern_helper.script.enabled.characters).toEqual(['Other.png']);
    expect((patch.extensionSettings as any).tavern_helper.script.enabled).toEqual({ global: true, characters: ['Other.png', 'Lyra.png'] });
  });
});
