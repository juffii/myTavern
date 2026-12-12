// Run by Start.bat before the server: installs dependencies when package.json / package-lock.json changed
// and rebuilds dist/web when its inputs changed, so an updated copy (git pull, a newer zip unpacked over
// the old folder) never starts on stale node_modules or a stale build. Changes are detected by content
// hashes, not mtimes: a GitHub zip keeps commit times, which can be older than the local build.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));

const files = p => {
  if (!fs.existsSync(p)) return [];
  if (!fs.statSync(p).isDirectory()) return [p];
  // build output (examples/lyra/dist) is not an input
  return fs.readdirSync(p).filter(name => name !== 'dist').sort().flatMap(name => files(path.join(p, name)));
};
const hash = inputs => {
  const h = crypto.createHash('sha256');
  for (const f of inputs.flatMap(files)) h.update(f.replaceAll('\\', '/')).update('\0').update(fs.readFileSync(f)).update('\0');
  return h.digest('hex');
};
const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : '');
// npm is npm.cmd on Windows, which spawn only finds through a shell
const tryNpm = (...args) => spawnSync(`npm ${args.join(' ')}`, { stdio: 'inherit', shell: true }).status;
const npm = (...args) => {
  const status = tryNpm(...args);
  if (status !== 0) process.exit(status ?? 1);
};

const installStamp = 'node_modules/.mytavern-install';
const depInputs = ['package.json', 'package-lock.json'];
if (!fs.existsSync('node_modules') || read(installStamp) !== hash(depInputs)) {
  console.log('Installing dependencies...');
  // audit and funding notices are about the dependency tree, not this install: `npm audit` shows them on demand.
  // npm ci installs what package-lock.json says and leaves the file as it is. npm install rewrites it, each npm
  // version its own way: the stamp of a release package then did not match the file the package holds, and a
  // changed file stood in the way of the next git pull. Only where npm ci cannot (an npm that finds the lock file
  // out of step) npm install does it.
  if (tryNpm('ci', '--no-audit', '--no-fund') !== 0) {
    console.log('npm ci did not work here; installing with npm install...');
    npm('install', '--no-audit', '--no-fund');
  }
  // npm install may have rewritten package-lock.json, so hash after it
  fs.writeFileSync(installStamp, hash(depInputs));
}

// dist/web is emptied by every build, so the stamp lives one level up
const buildStamp = 'dist/.mytavern-build';
const buildInputs = [...depInputs, 'vite.config.ts', 'tsconfig.json', 'src', 'public', 'examples/lyra'];
const buildHash = hash(buildInputs);
if (!fs.existsSync('dist/web/index.html') || read(buildStamp) !== buildHash) {
  console.log('Building...');
  npm('run', 'build');
  fs.writeFileSync(buildStamp, buildHash);
}
