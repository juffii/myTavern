/**
 * Built-in content, like SillyTavern's Seraphina: `npm run build` writes Lyra (examples/lyra) to
 * dist/builtin/Lyra.json, and the server installs it into each user's library when it first opens that
 * user's folder. The user's builtin.json records the installed version of each item: a newer build replaces the card, its worldbook and its
 * preset (edits to them are lost; copy them to keep changes), and an item the user deleted stays deleted.
 * A built-in card's scripts and regexes run without the trust prompt, unless the user already decided.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeCard } from '../core/st/card';
import type { Preset, WorldEntry } from '../core/st/types';
import type { STData } from './stdata';
import type { AppSettings } from './settings';

export interface BuiltinBundle {
  name: string;
  card: Record<string, any>;
  world: WorldEntry[];
  preset: Record<string, unknown> | null;
  /** the card's picture, a PNG in base64; a bundle without one gets the default picture */
  avatar?: string;
}

export const builtinDir = path.resolve('dist/builtin');

export const bundleVersion = (bundle: BuiltinBundle) => crypto.createHash('sha256').update(JSON.stringify(bundle)).digest('hex').slice(0, 16);

const avatarOf = (bundle: BuiltinBundle) => `${bundle.name}.png`;

/** Write a bundle's card, worldbook and preset into the library, replacing earlier versions. */
export async function installBundle(lib: STData, bundle: BuiltinBundle): Promise<void> {
  const avatar = avatarOf(bundle);
  const character = normalizeCard(bundle.card, avatar);
  const image = bundle.avatar ? Buffer.from(bundle.avatar, 'base64') : undefined;
  if (fs.existsSync(lib.avatarPath(avatar))) {
    await lib.saveCharacter(avatar, character, { backup: false });
    // the picture of this build too: an earlier one had another, or none
    if (image) await lib.replaceCharacterImage(avatar, image, { backup: false });
  } else await lib.createCharacter(character, image);
  await lib.saveWorld(bundle.card.data.extensions.world, { entries: Object.fromEntries(bundle.world.map(e => [e.uid, e])) }, { backup: false });
  if (bundle.preset) await lib.savePreset(bundle.name, bundle.preset as unknown as Preset);
}

/** A card the server installed or updated, and what it embeds. */
export interface InstalledBuiltin {
  avatar: string;
  scripts: boolean;
  regex: boolean;
}

/**
 * Install the built-in items that are new or changed since the last start into a user's library, the state
 * kept in `userRoot/builtin.json`; the cards it wrote. `bundles`: where the built bundles are.
 */
export async function installBuiltins(lib: STData, userRoot: string, bundles = builtinDir): Promise<InstalledBuiltin[]> {
  const written: InstalledBuiltin[] = [];
  if (!fs.existsSync(bundles)) return written;
  const stateFile = path.join(userRoot, 'builtin.json');
  let state: Record<string, string> = {};
  try {
    state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch { /* first start */ }
  let changed = false;
  for (const file of fs.readdirSync(bundles).filter(f => f.endsWith('.json'))) {
    try {
      const bundle = JSON.parse(fs.readFileSync(path.join(bundles, file), 'utf8')) as BuiltinBundle;
      const version = bundleVersion(bundle);
      if (state[bundle.name] === version) continue;
      const installed = bundle.name in state;
      // installed before and no longer there: the user deleted it
      if (!installed || fs.existsSync(lib.avatarPath(avatarOf(bundle)))) {
        await installBundle(lib, bundle);
        const ext = bundle.card.data?.extensions ?? {};
        written.push({ avatar: avatarOf(bundle), scripts: (ext.tavern_helper?.scripts ?? []).some((x: any) => x?.content?.trim()), regex: (ext.regex_scripts ?? []).length > 0 });
        console.log(`${installed ? 'Updated' : 'Installed'} the built-in character ${bundle.name}`);
      }
      state[bundle.name] = version;
      changed = true;
    } catch (err) {
      console.warn(`[builtin] ${file}:`, (err as Error).message);
    }
  }
  if (changed) fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  return written;
}

/**
 * The settings that trust installed built-in cards, as if the user had allowed them when asked: their
 * regexes run (the regex extension's allow list) and their scripts are enabled in Tavern Helper's records
 * (`extension_settings.tavern_helper.script`), so neither asks. A card myTavern already set up keeps the
 * user's answer. Null when nothing changes.
 */
export function trustBuiltins(settings: AppSettings, cards: InstalledBuiltin[]): Partial<AppSettings> | null {
  const ext = structuredClone(settings.extensionSettings ?? {}) as Record<string, any>;
  const asked: string[] = (ext.mytavern_asked ??= []);
  const fresh = cards.filter(c => (c.scripts || c.regex) && !asked.includes(c.avatar));
  if (!fresh.length) return null;
  const add = (list: string[] | undefined, avatar: string) => (list?.includes(avatar) ? list : [...(list ?? []), avatar]);
  const patch: Partial<AppSettings> = { extensionSettings: ext };
  for (const c of fresh) {
    asked.push(c.avatar);
    if (c.scripts) {
      const script = (((ext.tavern_helper ??= {}).script ??= {}));
      script.enabled = { ...script.enabled, characters: add(script.enabled?.characters, c.avatar) };
      script.popuped = { ...script.popuped, characters: add(script.popuped?.characters, c.avatar) };
    }
    if (c.regex) patch.allowedRegex = add(patch.allowedRegex ?? settings.allowedRegex, c.avatar);
  }
  return patch;
}
