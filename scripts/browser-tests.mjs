// Builds the web bundle (the browser tests load dist/), then runs every tests/browser/*.mjs, several at a time.
// Each test uses its own fixture directory and a random port. Usage: npm run test:browser:all [-- name ...]
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';

const dir = path.resolve('tests/browser');
const all = fs.readdirSync(dir).filter(f => f.endsWith('.mjs') && !['cleanup.mjs', 'upstream.mjs', 'accounts-fetch.mjs'].includes(f)).map(f => f.slice(0, -4));
const picked = process.argv.slice(2);
const tests = picked.length ? all.filter(t => picked.includes(t)) : all;
if (!tests.length) throw new Error(`No browser tests match: ${picked.join(', ')} (have: ${all.join(', ')})`);

/** a test that hangs (a wait that never ends) fails after this long; its server and browser go with it */
const TIMEOUT_MS = Number(process.env.BROWSER_TEST_TIMEOUT ?? 240) * 1000;
const killTree = child => {
  if (process.platform === 'win32') spawn('taskkill', ['/F', '/T', '/PID', String(child.pid)], { windowsHide: true });
  else child.kill('SIGKILL');
};
const run = (args, opts = {}, timeoutMs = 0) => new Promise(resolve => {
  const child = spawn(process.execPath, args, { windowsHide: true, ...opts });
  let output = '';
  child.stdout?.on('data', b => (output += b)); child.stderr?.on('data', b => (output += b));
  const timer = timeoutMs ? setTimeout(() => { output += `\nTimed out after ${timeoutMs / 1000}s`; killTree(child); }, timeoutMs) : null;
  child.on('exit', code => { if (timer) clearTimeout(timer); resolve({ code, output }); });
});

const build = await run([path.resolve('node_modules/vite/bin/vite.js'), 'build'], { stdio: 'inherit' });
if (build.code !== 0) process.exit(build.code ?? 1);

// each test starts its own server and browser: all at once, the slower machines time out starting them
const limit = Math.max(2, Math.min(8, Math.floor(os.availableParallelism() / 2)));
let running = 0;
const queue = [];
const slot = async () => { while (running >= limit) await new Promise(r => queue.push(r)); running++; };
const free = () => { running--; queue.shift()?.(); };

const started = Date.now();
const results = await Promise.all(tests.map(async name => {
  await slot();
  const t0 = Date.now(), { code, output } = await run(['--import', 'tsx', path.join(dir, `${name}.mjs`)], {}, TIMEOUT_MS).finally(free);
  const ok = code === 0;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name} (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
  if (!ok) console.log(output.trimEnd().split('\n').slice(-20).map(l => `    ${l}`).join('\n'));
  return ok;
}));
const failed = results.filter(ok => !ok).length;
console.log(`\n${tests.length - failed}/${tests.length} browser tests passed in ${((Date.now() - started) / 1000).toFixed(0)}s`);
process.exit(failed ? 1 : 0);
