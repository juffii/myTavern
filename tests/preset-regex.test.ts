import { describe, expect, it } from 'vitest';
import { presetRegexScripts } from '../src/core/st/preset-regex';

const script = (name: string, extra: Record<string, unknown> = {}) => ({ scriptName: name, findRegex: '/a/g', replaceString: 'b', placement: [2], ...extra });

describe('preset regex scripts', () => {
  it('returns the preset list when nothing else is bound', () => {
    const preset: any = { extensions: { regex_scripts: [script('own')] } };
    expect(presetRegexScripts(preset).map(s => s.scriptName)).toEqual(['own']);
    expect(presetRegexScripts(null)).toEqual([]);
  });

  it('adds the SPreset bindings the preset list does not carry', () => {
    const preset: any = {
      extensions: {
        regex_scripts: [script('own'), script('both')],
        SPreset: { RegexBinding: { regexes: [script('both', { replaceString: 'bound' }), script('only-bound'), script('off', { disabled: true })] } },
      },
    };
    const merged = presetRegexScripts(preset);
    expect(merged.map(s => s.scriptName)).toEqual(['own', 'both', 'only-bound', 'off']);
    expect(merged[1].replaceString).toBe('b');
  });

  it('tolerates extensions of another shape', () => {
    expect(presetRegexScripts({ extensions: { SPreset: { RegexBinding: {} } } } as any)).toEqual([]);
    expect(presetRegexScripts({ extensions: { regex_scripts: 'nope' } } as any)).toEqual([]);
  });
});
