import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { bundleVersion, installBundle, trustBuiltins, type BuiltinBundle } from '../src/server/builtin';
import { STData } from '../src/server/stdata';
import { readCardFromPng } from '../src/server/png';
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

describe('a built-in card\'s picture', () => {
  const png = (r: number, g: number, b: number, width: number) => sharp({ create: { width, height: 12, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();
  const bundle = (avatar?: Buffer, description = 'first'): BuiltinBundle => ({
    name: 'Pictured', world: [], preset: null,
    card: { spec: 'chara_card_v3', name: 'Pictured', data: { name: 'Pictured', description, extensions: { world: 'Pictured' } } },
    ...(avatar ? { avatar: avatar.toString('base64') } : {}),
  });

  it('comes with the bundle, for a new card and for one an earlier build installed', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-builtin-'));
    try {
      const lib = new STData(root, path.join(root, 'backups'));
      // an earlier build without a picture: the default one
      await installBundle(lib, bundle());
      const file = lib.avatarPath('Pictured.png');
      const before = await sharp(fs.readFileSync(file)).metadata();
      // this build brings one: the card it finds gets it, with the new text
      await installBundle(lib, bundle(await png(200, 60, 20, 8), 'second'));
      let image = fs.readFileSync(file);
      expect((await sharp(image).metadata()).width).toBe(8);
      expect(before.width).not.toBe(8);
      expect(readCardFromPng(image).data.description).toBe('second');
      // and the next build's replaces it
      await installBundle(lib, bundle(await png(20, 60, 200, 10), 'third'));
      image = fs.readFileSync(file);
      expect((await sharp(image).metadata()).width).toBe(10);
      expect(readCardFromPng(image).data.description).toBe('third');
      // a card installed anew has it at once
      const fresh = new STData(path.join(root, 'fresh'), path.join(root, 'fresh-backups'));
      await installBundle(fresh, bundle(await png(1, 2, 3, 9)));
      expect((await sharp(fs.readFileSync(fresh.avatarPath('Pictured.png'))).metadata()).width).toBe(9);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('changes the version of the bundle, so a build with a new picture is installed', async () => {
    expect(bundleVersion(bundle(await png(1, 2, 3, 8)))).not.toBe(bundleVersion(bundle(await png(3, 2, 1, 8))));
    expect(bundleVersion(bundle())).not.toBe(bundleVersion(bundle(await png(1, 2, 3, 8))));
  });
});
