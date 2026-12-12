import fs from 'node:fs/promises';
import path from 'node:path';
import { STData } from '../../src/server/stdata';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card';

/** What the default user's folder keeps over a fixture's runs: what sat beside the library before user folders. */
const KEPT = new Set(['settings.json', 'secrets.json', 'script-secrets.json', 'builtin.json', 'startup-modules.json', 'previews.json',
  'extensions', 'vectors', 'backups', 'usage', 'generations', 'logs', 'scratch', 'storage']);

/**
 * The test character, world book and preset in `<dir>/st`, with myTavern's data folder in `<dir>/app` (the
 * default user's folder `userDir` in it) started over. Tests that run at the same time use different directories.
 * `builtins`: the default user gets the built-in characters as on a first start (a test of what a new folder holds).
 */
export async function prepareFixture(dir: string, { builtins = false } = {}): Promise<{ stDir: string; appDir: string; userDir: string }> {
  const root = path.resolve(dir, 'st');
  const userDir = path.resolve(dir, 'app', 'default-user');
  await fs.mkdir(root, { recursive: true });
  // the user's cards, chats and copies of changed world books start over with the fixture; its settings and
  // extensions stay unless the test writes its own. What a run from before user folders left in the old
  // places goes: the server would move it into the user's folder over this run's files
  for (const old of ['library', ...KEPT]) await fs.rm(path.resolve(dir, 'app', old), { recursive: true, force: true });
  for (const name of await fs.readdir(userDir).catch(() => [] as string[])) {
    if (!KEPT.has(name)) await fs.rm(path.join(userDir, name), { recursive: true, force: true });
  }
  // Only the fixture's own character: to this user the built-in ones (Lyra) are ones it removed, which the server
  // leaves removed. With them the order of the list and its counts would depend on what the last build made.
  const removed: Record<string, string> = {};
  for (const file of await fs.readdir(path.resolve('dist/builtin')).catch(() => [] as string[])) {
    if (!file.endsWith('.json')) continue;
    try { removed[JSON.parse(await fs.readFile(path.resolve('dist/builtin', file), 'utf8')).name] = 'removed'; } catch { /* not a bundle */ }
  }
  await fs.mkdir(userDir, { recursive: true });
  if (builtins) await fs.rm(path.join(userDir, 'builtin.json'), { force: true });
  else await fs.writeFile(path.join(userDir, 'builtin.json'), JSON.stringify(removed));
  const data = new STData(root);
  if (!(await data.listCharacters()).length) await data.createCharacter(normalizeCard({ name: 'RefactorTest', description: 'Test character.', first_mes: 'Hello.', extensions: { world: 'TestWorld' } }, 'RefactorTest.png'));
  await data.saveWorld('TestWorld', { entries: {
    '0': normalizeWorldEntry({ uid: 0, constant: true, position: 4, content: 'BLUE_BEFORE' }, 0),
    '1': normalizeWorldEntry({ uid: 1, key: ['dragon'], position: 0, content: 'GREEN_SNAPSHOT' }, 1),
  } });
  await data.savePreset('Default', {
    prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'charDescription', marker: true }, { identifier: 'chatHistory', marker: true }, { identifier: 'tail', role: 'system', content: 'PRESET_TAIL {{lastUserMessage}}', mytavern: { anchor: 'input' } }],
    prompt_order: [{ character_id: 100001, order: ['main', 'charDescription', 'chatHistory', 'tail'].map(identifier => ({ identifier, enabled: true })) }],
    openai_max_context: 16000, openai_max_tokens: 1000,
  });
  console.log('Isolated fixture ready');
  return { stDir: root, appDir: path.resolve(dir, 'app'), userDir };
}
