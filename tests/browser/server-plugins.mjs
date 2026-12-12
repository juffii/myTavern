/**
 * SillyTavern server plugins (src/server/plugins.ts, ST's plugin-loader.js): off unless enabled; files and
 * folders load by ST's rules (package.json main, index.*, CommonJS and ESM, `info` checks, unique ids);
 * routes answer under /api/plugins/<id> with ST's body parsers and `request.user`; the extensions manager
 * lists what loaded and why the rest did not.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
const { prepareFixture } = await import('./prepare.ts');

const fixture = path.resolve('data/browser-server-plugins');
cleanupFixture(fixture);
const { stDir, appDir } = await prepareFixture(fixture);
const plugins = path.join(appDir, 'plugins');
const write = (rel, text) => { const f = path.join(plugins, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
// a folder entered through package.json "main", CommonJS
write('demo/package.json', JSON.stringify({ name: 'demo', main: 'src/main.cjs' }));
write('demo/src/main.cjs', `
exports.info = { id: 'demo', name: 'Demo plugin', description: 'Echoes what it gets' };
exports.init = async router => {
  router.post('/echo', (req, res) => res.json({ body: req.body, handle: req.user.profile.handle, characters: req.user.directories.characters, files: req.user.directories.files }));
  router.get('/status/:code', (req, res) => res.sendStatus(Number(req.params.code)));
};
exports.exit = async () => {};
`);
// a single ES module with a default export
write('esm.mjs', `export default { info: { id: 'esm', name: 'ESM plugin', description: 'Default export' }, init(router) { router.get('/hello', (req, res) => res.send('hello ' + (req.query.who ?? ''))); } };`);
// a folder entered through index.js, without routes
write('quiet/index.js', `module.exports = { info: { id: 'quiet', name: 'Quiet', description: 'No routes' }, init() {} };`);
// refused, as ST refuses them
write('bad-id.js', `module.exports = { info: { id: 'Bad ID', name: 'x', description: 'x' }, init() {} };`);
write('dup.cjs', `module.exports = { info: { id: 'demo', name: 'Again', description: 'x' }, init() {} };`);
write('no-init.js', `module.exports = { info: { id: 'noinit', name: 'x', description: 'x' } };`);
write('no-info.js', `module.exports = { init() {} };`);
write('notes.txt', 'not a plugin');

const start = env => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off', ...env },
  });
  let out = '';
  const timer = setTimeout(() => reject(Error('Server startup timed out\n' + out)), 60000);
  child.stderr.on('data', d => (out += d));
  child.once('exit', code => { clearTimeout(timer); reject(Error(`Server exited: ${code}\n${out}`)); });
  child.stdout.on('data', b => {
    out += b;
    const m = String(b).match(/server on (http:\/\/[^\s]+)/);
    if (m) { clearTimeout(timer); resolve({ child, url: m[1], output: () => out }); }
  });
});

let server, browser;
try {
  // off by default, as in ST: nothing loads and the routes do not exist
  server = await start({});
  let state = await fetch(`${server.url}/api/server-plugins`).then(r => r.json());
  assert.equal(state.enabled, false);
  assert.deepEqual(state.plugins, []);
  assert.equal((await fetch(`${server.url}/api/plugins/demo/echo`, { method: 'POST' })).status, 404);
  server.child.kill();

  server = await start({ MYTAVERN_SERVER_PLUGINS: '1' });
  state = await fetch(`${server.url}/api/server-plugins`).then(r => r.json());
  assert.equal(state.enabled, true);
  const byFile = Object.fromEntries(state.plugins.map(p => [p.file, p]));
  assert.deepEqual(Object.keys(byFile).sort(), ['bad-id.js', 'demo', 'dup.cjs', 'esm.mjs', 'no-info.js', 'no-init.js', 'quiet']);
  assert.deepEqual(byFile.demo, { file: 'demo', id: 'demo', name: 'Demo plugin', description: 'Echoes what it gets', loaded: true, routes: true });
  assert.equal(byFile['esm.mjs'].loaded, true);
  assert.equal(byFile.quiet.loaded, true);
  assert.equal(byFile.quiet.routes, false);
  assert.match(byFile['bad-id.js'].error, /invalid plugin ID 'Bad ID'/);
  assert.match(byFile['dup.cjs'].error, /plugin ID 'demo' is already in use/);
  assert.match(byFile['no-init.js'].error, /no init function/);
  assert.match(byFile['no-info.js'].error, /plugin info not found/);
  assert.match(server.output(), /3 server plugin\(s\) are currently loaded/);

  // ST's body parsers and request.user, with myTavern's data directories
  const echo = await fetch(`${server.url}/api/plugins/demo/echo`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ a: [1, 2], b: '中文' }) });
  assert.equal(echo.status, 200);
  const echoed = await echo.json();
  assert.deepEqual(echoed.body, { a: [1, 2], b: '中文' });
  assert.equal(echoed.handle, 'default-user');
  assert.equal(path.resolve(echoed.characters), path.join(appDir, 'default-user', 'characters'));
  assert.equal(path.resolve(echoed.files), path.join(appDir, 'default-user', 'user', 'files'));
  const form = await fetch(`${server.url}/api/plugins/demo/echo`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'x=1&y[z]=2' }).then(r => r.json());
  assert.deepEqual(form.body, { x: '1', y: { z: '2' } }, 'urlencoded bodies are parsed extended, as in ST');
  assert.equal(await fetch(`${server.url}/api/plugins/esm/hello?who=ST`).then(r => r.text()), 'hello ST');
  const teapot = await fetch(`${server.url}/api/plugins/demo/status/418`);
  assert.equal(teapot.status, 418);
  assert.equal(await teapot.text(), "I'm a Teapot");
  assert.equal((await fetch(`${server.url}/api/plugins/quiet/anything`)).status, 404, 'a plugin without routes has none');
  assert.equal((await fetch(`${server.url}/api/plugins/missing/x`)).status, 404);
  // the same-origin guard still stands in front of plugin routes
  assert.equal((await fetch(`${server.url}/api/plugins/esm/hello`, { headers: { Origin: 'https://evil.example' } })).status, 403);

  // the extensions manager lists them
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ locale: 'en-US' });
  page.on('pageerror', e => console.log('Page error:', String(e)));
  await page.goto(server.url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.locator('#extensions_details').click();
  const section = page.locator('[data-group="server-plugins"]');
  await section.locator('.mt-ext-row').first().waitFor();
  assert.equal(await section.locator('h4').textContent(), 'Server plugins (7)');
  assert.equal(await section.locator('[data-name="demo"] .mt-ext-status').textContent(), 'Loaded, routes at /api/plugins/demo');
  assert.match(await section.locator('[data-name="dup.cjs"] .mt-ext-status').textContent(), /already in use/);
  await page.locator('select[aria-label="Extension filter"]').selectOption('problem');
  assert.equal(await section.locator('.mt-ext-row').count(), 4, 'Only the plugins that did not load count as problems');
  console.log('PASS server plugins: off by default, ST loading rules, routes with ST body parsing and request.user, manager list');
} finally {
  await browser?.close();
  server?.child.kill();
}
