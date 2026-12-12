// The preview (src/server/preview.ts, src/web/st/preview.ts): a chat's folder served under /preview/ with
// the preview agent in its pages, shown in the workbench's preview tab; requests a page makes for / go to its
// preview; a dev server's port is passed through, its WebSocket too. Lyra's Eval with a url runs in the
// window and returns what the page logged; with screenshot it runs in the server's headless browser and
// returns a picture. mt-eval --url does the same from a command.
import path from 'node:path';
import fs from 'node:fs';
import http from 'node:http';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { buildCard } from '../../examples/lyra/build.ts';
import { stDefaultPreset } from '../../src/server/st/index.ts';
import { UPSTREAM, installUpstream, requireUpstream } from './upstream.mjs';

requireUpstream('preview', UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-preview-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
const built = await buildCard();
await data.createCharacter(normalizeCard(built.card, 'Lyra.png'));
await data.saveWorld('Lyra', { entries: Object.fromEntries(built.world.map(e => [e.uid, e])) });
await data.savePreset('Default', {
  ...stDefaultPreset(),
  prompts: [{ identifier: 'main', name: 'Main Prompt', content: 'You help.', role: 'system', system_prompt: true }, { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 256,
});

// a small game: arrow keys move it; it loads /data.json from the folder's root and misses a file
const proj = path.join(fs.realpathSync.native(fixture), 'game').replaceAll('\\', '/').replace(/^[a-z]:/, d => d.toUpperCase());
fs.mkdirSync(path.join(proj, 'js'), { recursive: true });
fs.writeFileSync(path.join(proj, 'index.html'), `<!doctype html><html><head><meta charset="utf-8"><title>小游戏</title><link rel="stylesheet" href="/style.css"></head>
<body><div id="pos">0</div><div id="data"></div><script src="js/game.js"></script></body></html>`);
fs.writeFileSync(path.join(proj, 'style.css'), 'body { background: rgb(1, 2, 3); }');
fs.writeFileSync(path.join(proj, 'data.json'), '{"name":"蛇"}');
fs.writeFileSync(path.join(proj, 'js', 'game.js'), `let x = 0;
window.addEventListener('keydown', e => { if (e.keyCode === 39) x++; if (e.key === 'ArrowLeft') x--; document.getElementById('pos').textContent = String(x); });
fetch('/data.json').then(r => r.json()).then(d => { document.getElementById('data').textContent = d.name; });
fetch('missing.json');
console.log('game ready');
`);

// a dev server: a page that opens a WebSocket to its own port
const dev = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(`<html><head></head><body><script>const ws = new WebSocket('ws://localhost:' + PORT + '/hmr'); ws.onmessage = e => { document.title = e.data; };</script></body></html>`.replace('PORT', String(dev.address().port)));
});
dev.on('upgrade', (req, socket) => {
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  const msg = Buffer.from(`ws ${req.url} ${req.headers.host}`);
  socket.write(Buffer.concat([Buffer.from([0x81, msg.length]), msg]));
});
await new Promise(resolve => dev.listen(0, '127.0.0.1', resolve));
const devPort = dev.address().port;

installUpstream(path.join(fixture, 'app'), UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);
// Lyra works without asking here (permissions have their own tests): myTavern allows her everything,
// and her own mode is bypassPermissions
fs.mkdirSync(path.join(fixture, 'app', 'default-user', 'storage', 'lyra'), { recursive: true });
fs.writeFileSync(path.join(fixture, 'app', 'default-user', 'storage', 'lyra', 'settings.json'), JSON.stringify({ mode: 'bypassPermissions' }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_ALLOW_SHELL: '1' } });
let serverLog = '';
child.stderr.on('data', b => { serverLog += b; });
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject); child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const settings = body => fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  await settings({ activeProfile: 'mock', appPermissions: { 'character:Lyra.png': { name: 'Lyra', grants: [{ kind: '*', name: '*', access: '*' }] } }, presetName: 'Default', maxSteps: 4, extensionSettings: { variables: { global: {} }, tavern_helper: { script: { enabled: { global: true, presets: [], characters: ['Lyra.png'] }, popuped: { presets: [], characters: ['Lyra.png'] } } } } });

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length === 1);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Eval'), null, { timeout: 15000 });
  const has = (text, part, label) => assert(String(text).includes(part), `${label}: expected「${part}」in\n${text}`);
  const mock = (name, args) => `[[mock-tool ${name} ${JSON.stringify(args)}]]`;
  const chat = () => page.evaluate(() => window.SillyTavern.getContext().chat);
  const turn = async text => {
    const before = (await chat()).length;
    await page.fill('#send_textarea', text);
    await page.click('#send_but');
    await page.waitForFunction(n => {
      const c = window.SillyTavern.getContext().chat;
      return c.length > n + 1 && !document.body.classList.contains('mt-generating') && !c.at(-1).is_user;
    }, before, { timeout: 90000 });
    return (await chat()).slice(before).flatMap(m => m.extra?.tool_invocations ?? []);
  };

  // ---- the server: a folder's files, the agent in its pages, / moved under the preview -------------
  const reg = await (await fetch(`${url}/api/preview`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: proj }) })).json();
  assert.match(reg.url, /^\/preview\/[0-9a-f]{12}\/$/, 'a folder gets an address');
  const html = await (await fetch(`${url}${reg.url}`)).text();
  has(html, '<head><script src="/preview/_/agent.js"></script>', 'the agent is the first script');
  const moved = await fetch(`${url}/style.css`, { headers: { referer: `${url}${reg.url}` }, redirect: 'manual' });
  assert.equal(moved.status, 307);
  assert.equal(moved.headers.get('location'), `${reg.url}style.css`, 'a request for / from a preview page goes to its preview');
  assert.equal((await fetch(`${url}${reg.url}..%2f..%2fst/settings.json`)).status, 404, 'nothing outside the folder');
  assert.equal(await (await fetch(`${url}/preview/port/${devPort}/x`)).text().then(t => t.includes('WebSocket')), true, 'a port is passed through');

  // ---- the window: /preview opens the chat's working directory ------------------------------------
  await page.evaluate(async dir => {
    const c = window.SillyTavern.getContext();
    c.chatMetadata.mytavern_cwd = dir;
    await c.eventSource.emit('mytavern_folders_changed', { cwd: dir, dirs: [] });
  }, proj);
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/preview'));
  await page.locator('.mt-workbench .mt-wb-tab.active:has(.fa-display)').waitFor({ state: 'visible' });
  const frame = page.frameLocator('.mt-preview-frame');
  await frame.locator('#data', { hasText: '蛇' }).waitFor({ timeout: 15000 });
  assert.equal(await frame.locator('body').evaluate(b => getComputedStyle(b).backgroundColor), 'rgb(1, 2, 3)', 'the stylesheet at / came from the folder');
  assert.equal(await page.locator('.mt-wb-preview-bar input').inputValue(), reg.url, 'the address bar shows the page');
  // what the page logged and failed to load is in the console
  await page.waitForFunction(() => window.SillyTavern.getContext().preview.logs().some(l => l.kind === 'network' && l.text.includes('missing.json')));
  await page.locator('.mt-wb-preview-bar .mt-wb-badge-button').click();
  await page.locator('.mt-wb-console .mt-preview-log-log', { hasText: 'game ready' }).waitFor();
  assert.equal(await page.locator('.mt-wb-preview-bar .mt-wb-badge').textContent(), '1', 'one failed load');

  // ---- Eval with a url runs in the window ------------------------------------------------------------
  let calls = await turn(mock('Eval', { url: '.', code: 'await preview.key("ArrowRight"); await preview.key("ArrowRight"); return document.getElementById("pos").textContent' }));
  has(calls[0].result, `The preview shows ${reg.url}`, 'the window already showed it');
  has(calls[0].result, 'Returned:\n2', 'keys reached the page');
  has(calls[0].result, '[log] game ready', 'its logs since the last call');
  has(calls[0].result, 'missing.json', 'and its failed loads');
  assert.equal(await frame.locator('#pos').textContent(), '2', 'the user sees the same page');
  calls = await turn(mock('Eval', { code: 'print(document.title); return document.getElementById("data").textContent' }));
  has(calls[0].result, `In the preview: ${reg.url}`, 'a call without url stays in the window');
  has(calls[0].result, 'Printed:\n小游戏', 'print');
  has(calls[0].result, 'Logs since the last call: none.', 'nothing new logged');
  calls = await turn(mock('Eval', { url: 'js/game.js', code: '' }));
  has(calls[0].result, `${reg.url}js/game.js`, 'a file of the folder, relative to the working directory');
  // a dev server's port, its WebSocket through the preview
  calls = await turn(mock('Eval', { url: String(devPort), code: 'await preview.waitFor(() => document.title.startsWith("ws")); return document.title' }));
  has(calls[0].result, `The preview shows /preview/port/${devPort}/`, 'a port');
  has(calls[0].result, `ws /hmr localhost:${devPort}`, 'the WebSocket reached the dev server as its own');
  // restart reloads; the logs of the new load are there
  calls = await turn(mock('Eval', { url: '.', code: '' }));
  has(calls[0].result, '[log] game ready', 'loaded again');

  // ---- a screenshot by the server's headless browser --------------------------------------------------
  calls = await turn(mock('Eval', { url: 'index.html', screenshot: true, width: 390, height: 844, code: 'await preview.key("ArrowLeft"); return document.getElementById("pos").textContent' }));
  has(calls[0].result, 'Returned:\n-1', 'the code ran in a page of its own');
  has(calls[0].result, 'The picture is saved to', 'a picture');
  has(calls[0].result, '[log] game ready', 'its logs');
  const shotPath = calls[0].result.match(/saved to (\S+\.png)/)[1];
  const png = fs.readFileSync(shotPath);
  assert.equal(png.readUInt32BE(16), 390, 'the width asked for');
  assert(shotPath.includes('/scratch/'), `in the chat's scratch folder: ${shotPath}`);
  calls = await turn(mock('Eval', { screenshot: true, url: 'index.html', code: 'return document.getElementById("pos").textContent' }));
  has(calls[0].result, 'Returned:\n-1', 'the headless page keeps its state on the same url');
  assert.equal(await frame.locator('#pos').textContent(), '0', 'the user\'s window is another page');
  // the headless page may not call myTavern
  calls = await turn(mock('Eval', { screenshot: true, code: 'const r = await fetch(new Request(location.origin + "/api/settings")); return r.status' }));
  has(calls[0].result, 'Returned:\n404', 'its requests for / stay in the preview');

  // ---- mt-eval --url ------------------------------------------------------------------------------
  // with user accounts (the suite's MYTAVERN_ACCOUNTS=1), a command is the user's by its token, which
  // myTavern's own shell gives the commands it runs
  const token = process.env.MYTAVERN_ACCOUNTS === '1'
    ? (await (await fetch(`${url}/api/shell`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ command: 'echo "$MYTAVERN_TOKEN"' }) })).json()).stdout.trim()
    : '';
  const out = await new Promise((resolve, reject) => execFile(process.execPath, ['scripts/mt-eval.mjs', '--url', proj, '-e', 'await preview.key("ArrowRight"); return document.title + " " + document.getElementById("pos").textContent'],
    { env: { ...process.env, MYTAVERN_URL: url, MYTAVERN_DATA: path.join(fixture, 'app', 'default-user'), ...(token ? { MYTAVERN_TOKEN: token } : {}) }, windowsHide: true, timeout: 60000 }, (err, stdout, stderr) => (err ? reject(new Error(`${err.message}\n${stderr}`)) : resolve({ stdout, stderr }))));
  has(out.stdout, '小游戏 1', 'mt-eval runs in the preview');
  has(out.stderr, '[log] game ready', 'and prints its logs');

  // ---- the preview tab closes ---------------------------------------------------------------------
  await page.locator('.mt-wb-tab:has(.fa-display) .mt-wb-tab-close').click();
  await page.locator('.mt-wb-tab:has(.fa-display)').waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().preview.url()), null, 'its page stopped');
  assert.deepEqual(errors, [], 'no page errors');
  console.log('preview: ok');
} catch (err) {
  console.error(serverLog.slice(-3000));
  throw err;
} finally {
  await browser?.close();
  // the server's headless browser lets go of its profile in the fixture as the server ends
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  dev.close();
  cleanupFixture(fixture);
}
