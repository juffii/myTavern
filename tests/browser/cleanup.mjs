import fs from 'node:fs';
import path from 'node:path';

export function cleanupFixture(fixture) {
  const root = fs.realpathSync(path.resolve('data'));
  const target = path.resolve(fixture);
  if (!target.startsWith(root + path.sep) || !/^browser-[\w-]+$/.test(path.basename(target))) throw Error('Refusing to clean a non-fixture directory');
  if (!fs.existsSync(target)) return;
  if (fs.lstatSync(target).isSymbolicLink() || fs.realpathSync(target) !== target) throw Error('Refusing to clean a redirected fixture');
  // a browser the test server started may still be letting go of its profile there
  fs.rmSync(target, { recursive: true, force: true, maxRetries: 80, retryDelay: 250 });
}

