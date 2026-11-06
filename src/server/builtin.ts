/**
 * Built-in content, like SillyTavern's Seraphina: `npm run build` writes Lyra (examples/lyra) to
 * dist/builtin/Lyra.json, and the server installs it into the library on start. dataDir/builtin.json
 * records the installed version of each item: a newer build replaces the card, its worldbook and its
 * preset (edits to them are lost; copy them to keep changes), and an item the user deleted stays deleted.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { normalizeCard } from '../core/st/card';
import type { Preset, WorldEntry } from '../core/st/types';
import type { STData } from './stdata';

export interface BuiltinBundle {
  name: string;
  card: Record<string, any>;
  world: WorldEntry[];
  preset: Record<string, unknown> | null;
}

export const builtinDir = path.resolve('dist/builtin');

export const bundleVersion = (bundle: BuiltinBundle) => crypto.createHash('sha256').update(JSON.stringify(bundle)).digest('hex').slice(0, 16);

const avatarOf = (bundle: BuiltinBundle) => `${bundle.name}.png`;

/** Write a bundle's card, worldbook and preset into the library, replacing earlier versions. */
export async function installBundle(lib: STData, bundle: BuiltinBundle): Promise<void> {
  const avatar = avatarOf(bundle);
  const character = normalizeCard(bundle.card, avatar);
  if (fs.existsSync(lib.avatarPath(avatar))) await lib.saveCharacter(avatar, character, { backup: false });
  else await lib.createCharacter(character);
  await lib.saveWorld(bundle.card.data.extensions.world, { entries: Object.fromEntries(bundle.world.map(e => [e.uid, e])) }, { backup: false });
  if (bundle.preset) await lib.savePreset(bundle.name, bundle.preset as unknown as Preset);
}

/** Install the built-in items that are new or changed since the last start. */
export async function installBuiltins(lib: STData, dataDir: string): Promise<void> {
  if (!fs.existsSync(builtinDir)) return;
  const stateFile = path.join(dataDir, 'builtin.json');
  let state: Record<string, string> = {};
  try {
    state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch { /* first start */ }
  let changed = false;
  for (const file of fs.readdirSync(builtinDir).filter(f => f.endsWith('.json'))) {
    try {
      const bundle = JSON.parse(fs.readFileSync(path.join(builtinDir, file), 'utf8')) as BuiltinBundle;
      const version = bundleVersion(bundle);
      if (state[bundle.name] === version) continue;
      const installed = bundle.name in state;
      // installed before and no longer there: the user deleted it
      if (!installed || fs.existsSync(lib.avatarPath(avatarOf(bundle)))) {
        await installBundle(lib, bundle);
        console.log(`${installed ? 'Updated' : 'Installed'} the built-in character ${bundle.name}`);
      }
      state[bundle.name] = version;
      changed = true;
    } catch (err) {
      console.warn(`[builtin] ${file}:`, (err as Error).message);
    }
  }
  if (changed) fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
