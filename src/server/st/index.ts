/**
 * What myTavern takes from the SillyTavern release it follows (written by scripts/sync-st.ts): the
 * export names of ST's modules, ST's lib.js and constants.js, the model lists of its connection panel,
 * and the default chat completion preset ST gives every new user.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import type { ModuleExports } from '../extensions';
import type { Preset } from '../../core/st/types';

const dir = path.dirname(fileURLToPath(import.meta.url));
const modules = JSON.parse(fs.readFileSync(path.join(dir, 'modules.json'), 'utf8')) as { version: string; modules: Record<string, ModuleExports> };

/** the SillyTavern version these files come from */
export const stVersion = modules.version;

/** Export names of ST module `key` (path under ST's public folder, e.g. `scripts/popup.js`). */
export const stModuleExports = (key: string): ModuleExports | undefined => (Object.hasOwn(modules.modules, key) ? modules.modules[key] : undefined);

/** ST's constants.js: it imports nothing and only declares values, so it is served as it is. */
export const stConstantsSource = () => fs.readFileSync(path.join(dir, 'constants.js'), 'utf8');

/** model choices of ST's connection panel by its select id (`model_<id>_select`), with labels and order */
export const stModelCatalog = JSON.parse(fs.readFileSync(path.join(dir, 'models.json'), 'utf8')) as Record<string, Array<{ id: string; name: string }>>;

/** ST's default/content/presets/openai/Default.json */
export const stDefaultPreset = () => JSON.parse(fs.readFileSync(path.join(dir, 'default-preset.json'), 'utf8')) as Preset;

let libBundle: Promise<string> | null = null;
/** ST's /lib.js: lib.js bundled with the libraries it names, as ST builds it with webpack on start. */
export function stLibBundle(): Promise<string> {
  return (libBundle ??= build({
    entryPoints: [path.join(dir, 'lib.js')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    minify: true,
    write: false,
    logLevel: 'silent',
  }).then(result => result.outputFiles[0].text).catch(error => { libBundle = null; throw error; }));
}
