/**
 * SillyTavern's assets (src/endpoints/assets.js): the user's `assets` folder with ST's categories (bgm, ambient,
 * blip, live2d, vrm, character, temp), served at /assets/…, downloads into it from the hosts of
 * `whitelistImportDomains`, and the assets a character keeps in `characters/<name>/<category>/`.
 *
 * Downloads go through `fetch`, so the private address filter (private-address.ts, undici's global dispatcher)
 * applies to them as to every other request the server makes for a user.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import sanitize from 'sanitize-filename';

export const VALID_CATEGORIES = ['bgm', 'ambient', 'blip', 'live2d', 'vrm', 'character', 'temp'];

/** ST constants.js UNSAFE_EXTENSIONS */
const UNSAFE_EXTENSIONS = ['.php', '.exe', '.com', '.dll', '.pif', '.application', '.gadget', '.msi', '.jar', '.cmd', '.bat', '.reg', '.sh', '.py', '.js', '.jse', '.jsp', '.pdf', '.html', '.htm', '.hta', '.vb', '.vbs', '.vbe', '.cpl', '.msc', '.scr', '.sql', '.iso', '.img', '.dmg', '.ps1', '.ps1xml', '.ps2', '.ps2xml', '.psc1', '.psc2', '.msh', '.msh1', '.msh2', '.mshxml', '.msh1xml', '.msh2xml', '.scf', '.lnk', '.inf', '.doc', '.docm', '.docx', '.dot', '.dotm', '.dotx', '.xls', '.xlsm', '.xlsx', '.xlt', '.xltm', '.xltx', '.xlam', '.ppt', '.pptm', '.pptx', '.pot', '.potm', '.potx', '.ppam', '.ppsx', '.ppsm', '.pps', '.sldx', '.sldm', '.ws'];

/** ST validateAssetFileName: the refusal's text, or null for a name ST takes. */
export function assetFileNameError(name: unknown): string | null {
  const input = String(name ?? '');
  if (!/^[a-zA-Z0-9_\-.]+$/.test(input)) return 'Illegal character in filename; only alphanumeric, \'_\', \'-\' are accepted.';
  if (UNSAFE_EXTENSIONS.includes(path.extname(input).toLowerCase())) return 'Forbidden file extension.';
  if (input.startsWith('.')) return 'Filename cannot start with \'.\'';
  if (sanitize(input) !== input) return 'Reserved or long filename.';
  return null;
}

/** ST's category check: the category as named, or null for one ST does not have. */
export const assetCategory = (input: unknown): string | null => VALID_CATEGORIES.find(c => c == input) ?? null;

/** ST getFiles: every file under `dir`, recursively. */
function filesUnder(dir: string, files: string[] = []): string[] {
  if (!fs.existsSync(dir)) return files;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = path.join(dir, entry.name);
    if (entry.isDirectory()) filesUnder(name, files);
    else files.push(name);
  }
  return files;
}

/** ST ensureFoldersExist: a folder for each category (a file of a category's name goes). */
export function ensureAssetFolders(assetsDir: string): void {
  for (const category of VALID_CATEGORIES) {
    const dir = path.join(assetsDir, category);
    if (fs.existsSync(dir) && !fs.statSync(dir).isDirectory()) fs.unlinkSync(dir);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  }
}

/** ST clientRelativePath: the path from the user's folder, with ST's leading slash. */
const clientRelativePath = (root: string, file: string) => {
  if (!file.startsWith(root)) throw new Error('Input path does not start with the root directory');
  return file.slice(root.length).split(path.sep).join('/');
};

/** ST's /api/assets/get: the assets by category (live2d models, vrm models and animations, the other files). */
export function listAssets(root: string): Record<string, unknown> {
  const assetsDir = path.join(root, 'assets');
  const output: Record<string, any> = {};
  try {
    if (!fs.existsSync(assetsDir) || !fs.statSync(assetsDir).isDirectory()) return output;
    ensureAssetFolders(assetsDir);
    for (const { name: folder } of fs.readdirSync(assetsDir, { withFileTypes: true }).filter(f => f.isDirectory())) {
      if (folder == 'temp') continue;
      if (folder == 'live2d') {
        output[folder] = filesUnder(path.normalize(path.join(assetsDir, folder))).filter(file => file.includes('model') && file.endsWith('.json')).map(file => clientRelativePath(root, file));
        continue;
      }
      if (folder == 'vrm') {
        const of = (sub: string) => filesUnder(path.normalize(path.join(assetsDir, 'vrm', sub))).filter(file => !file.endsWith('.placeholder')).map(file => clientRelativePath(root, file));
        output.vrm = { model: of('model'), animation: of('animation') };
        continue;
      }
      output[folder] = fs.readdirSync(path.join(assetsDir, folder)).filter(file => file != '.placeholder').map(file => `assets/${folder}/${file}`);
    }
  } catch (err) {
    console.error(err);
  }
  return output;
}

/**
 * ST's download: `url` fetched into assets/temp, then moved into its category, or for `character` handed back
 * as the response's file. Throws on a failed download (ST's 500).
 */
export async function downloadAsset(root: string, url: string, category: string, filename: string): Promise<{ moved: true } | { file: Buffer }> {
  const assetsDir = path.join(root, 'assets');
  const temp = path.join(assetsDir, 'temp', filename);
  const target = path.join(assetsDir, category, filename);
  console.info('Request received to download', url, 'to', target);
  const res = await fetch(url);
  if (!res.ok || res.body === null) throw new Error(`Unexpected response ${res.statusText}`);
  // a download that failed before leaves its file: it goes
  if (fs.existsSync(temp)) await fsp.unlink(temp);
  await pipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(path.resolve(temp), { flags: 'wx' }));
  if (category === 'character') {
    const file = await fsp.readFile(temp);
    await fsp.unlink(temp);
    return { file };
  }
  console.info('Download finished, moving file from', temp, 'to', target);
  await fsp.copyFile(temp, target);
  await fsp.unlink(temp);
  return { moved: true };
}

/** ST's /api/assets/character: a character's assets of one category, as the URLs ST gives them. */
export function characterAssets(charactersDir: string, name: string, category: string): string[] {
  const dir = path.join(charactersDir, name, category);
  const output: string[] = [];
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return output;
  if (category == 'live2d') {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      for (const file of fs.readdirSync(path.join(dir, entry.name))) {
        if (file.includes('model') && file.endsWith('.json')) output.push(path.join('characters', name, category, entry.name, file));
      }
    }
    return output;
  }
  for (const file of fs.readdirSync(dir).filter(f => f != '.placeholder')) output.push(`/characters/${name}/${category}/${file}`);
  return output;
}
