// Builds the web bundle (the browser tests load dist/), then runs every tests/browser/*.mjs in parallel.
// Each test uses its own fixture directory and a random port. Usage: npm run test:browser:all [-- name ...]
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const dir = path.resolve('tests/browser');
const all = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && f !== 'cleanup.mjs').map(f => f.slice(0, -4));
const picked = process.argv.slice(2);
const tests = picked.length ? all.filter(t => picked.includes(t)) : all;
if (!tests.length) throw new Error(`No browser tests match: ${picked.join(', ')} (have: ${all.join(', ')})`);

const run = (args, opts = {}) => new Promise(resolve => {
  const child = spawn(process.execPath, args, { windowsHide: true, ...opts });
  let output = '';
  child.stdout?.on('data', b => (output += b)); child.stderr?.on('data', b => (output += b));
  child.on('exit', code => resolve({ code, output }));
});

const build = await run([path.resolve('node_modules/vite/bin/vite.js'), 'build'], { stdio: 'inherit' });
if (build.code !== 0) process.exit(build.code ?? 1);

const started = Date.now();
const results = await Promise.all(tests.map(async name => {
  const t0 = Date.now(), { code, output } = await run(['--import', 'tsx', path.join(dir, `${name}.mjs`)]);
  const ok = code === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  if (!ok) console.log(output.trimEnd().split('\n').slice(-20).map(l => `    ${l}`).join('\n'));
  return ok;
}));
const failed = results.filter(ok => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} browser tests passed in ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
