/**
 * Tavern Helper (JS-Slash-Runner) and Prompt Template (ST-Prompt-Template) are third-party extensions,
 * installed from Git as in SillyTavern. Tests that need them copy them from a SillyTavern install on
 * this computer into the fixture: `ST_EXTENSIONS_DIR`, or the default user's extensions of a
 * SillyTavern folder next to myTavern's. Without one those tests are skipped.
 */
import fs from 'node:fs';
import path from 'node:path';

export const UPSTREAM = { tavernHelper: 'JS-Slash-Runner', promptTemplate: 'ST-Prompt-Template' };

export function upstreamDir() {
  const dir = process.env.ST_EXTENSIONS_DIR || path.resolve('..', 'SillyTavern', 'data', 'default-user', 'extensions');
  return fs.existsSync(dir) ? dir : null;
}

/** Whether every one of `names` can be installed. */
export function hasUpstream(...names) {
  const dir = upstreamDir();
  return !!dir && names.every(name => fs.existsSync(path.join(dir, name, 'manifest.json')));
}

/** Copies the extensions `names` into the fixture's default user's extension folder (`<appDir>/default-user/extensions`), without their Git data. */
export function installUpstream(appDir, ...names) {
  const dir = upstreamDir();
  for (const name of names) {
    const from = path.join(dir, name);
    fs.cpSync(from, path.join(appDir, 'default-user', 'extensions', name), {
      recursive: true,
      filter: source => !source.split(path.sep).some(part => part === '.git' || part === 'node_modules'),
    });
  }
}

/** Ends the test as skipped when `names` can't be installed. */
export function requireUpstream(label, ...names) {
  if (hasUpstream(...names)) return true;
  console.log(JSON.stringify({ [label]: `skipped: ${names.join(', ')} not found; set ST_EXTENSIONS_DIR to a SillyTavern extensions folder that has them` }));
  process.exit(0);
}
