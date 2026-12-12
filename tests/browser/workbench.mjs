// The workbench (src/web/st/workbench.ts, src/web/ui/workbench/): a chat with a working directory opens it
// around the chat: the explorer at the left edge, the editor on the right. Its explorer lists the folder with git marks and makes files; a file opens in
// CodeMirror, saves with Ctrl+S, follows changes on disk, and says so when the user has changes of their
// own. A tool's change under review opens as a diff tab, accepted or rejected there. The panel shows the
// chat's background commands with their output. On a phone it fills the screen, one view at a time.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { buildCard } from '../../examples/lyra/build.ts';
import { stDefaultPreset } from '../../src/server/st/index.ts';
import { UPSTREAM, installUpstream, requireUpstream } from './upstream.mjs';

requireUpstream('workbench', UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-workbench-'));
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

// a project in git: one file committed then changed, one folder ignored
const proj = path.join(fs.realpathSync.native(fixture), 'proj').replaceAll('\\', '/').replace(/^[a-z]:/, d => d.toUpperCase());
fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
fs.mkdirSync(path.join(proj, 'dist'), { recursive: true });
fs.writeFileSync(path.join(proj, 'src', 'game.js'), 'export const speed = 1;\n');
fs.writeFileSync(path.join(proj, '.gitignore'), 'dist/\n');
fs.writeFileSync(path.join(proj, 'dist', 'out.js'), '// built\n');
let git = true;
try {
  const g = args => execFileSync('git', args, { cwd: proj, windowsHide: true, stdio: 'ignore' });
  g(['init', '-q']);
  g(['add', '.']);
  g(['-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'start']);
  fs.writeFileSync(path.join(proj, 'src', 'game.js'), 'export const speed = 2;\n');
} catch { git = false; }

installUpstream(path.join(fixture, 'app'), UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);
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
  await settings({ activeProfile: 'mock', presetName: 'Default', maxSteps: 4, extensionSettings: { variables: { global: {} }, tavern_helper: { script: { enabled: { global: true, presets: [], characters: ['Lyra.png'] }, popuped: { presets: [], characters: ['Lyra.png'] } } } } });

  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'Set BROWSER_EXECUTABLE');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length === 1);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(0));
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Write'), null, { timeout: 15000 });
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
    }, before, { timeout: 60000 });
    return (await chat()).slice(before).flatMap(m => m.extra?.tool_invocations ?? []);
  };
  const editorText = () => page.locator('.mt-wb-tab-body:not(.displayNone) .cm-content').innerText();
  const workbench = page.locator('.mt-workbench');

  // ---- a chat with a working directory opens the workbench beside it -----------------------------------
  assert.equal(await workbench.count(), 0, 'nothing is made before it is needed');
  await page.evaluate(async dir => {
    const c = window.SillyTavern.getContext();
    c.chatMetadata.mytavern_cwd = dir;
    await c.eventSource.emit('mytavern_folders_changed', { cwd: dir, dirs: [] });
  }, proj);
  await workbench.waitFor({ state: 'visible' });
  const sheld = await page.locator('#sheld').boundingBox();
  const bench = await workbench.boundingBox();
  assert(sheld.x + sheld.width <= bench.x + 1, `the chat moves aside: chat ends at ${sheld.x + sheld.width}, the workbench starts at ${bench.x}`);
  // the explorer at the left edge, the chat between it and the editor (VS Code with Claude Code's panel)
  const side = await page.locator('.mt-wb-sidebar').boundingBox();
  assert(side.x <= 1 && side.x + side.width <= sheld.x + 1, `the explorer is left of the chat: ${JSON.stringify(side)}, chat starts at ${sheld.x}`);
  // the explorer's right edge and the editor's left edge are dragged to resize them
  const dragBy = async (x, dx) => {
    await page.mouse.move(x, 400);
    await page.mouse.down();
    await page.mouse.move(x + dx, 400, { steps: 5 });
    await page.mouse.up();
  };
  await dragBy(side.x + side.width, 80);
  const wider = await page.locator('.mt-wb-sidebar').boundingBox();
  assert(Math.abs(wider.width - side.width - 80) <= 3, `the explorer is 80px wider: ${side.width} → ${wider.width}`);
  await dragBy(bench.x, -15);
  const benchWider = await workbench.boundingBox();
  assert(Math.abs(benchWider.width - bench.width - 15) <= 3, `the editor is 15px wider (the chat keeps 320px): ${bench.width} → ${benchWider.width}`);
  const sheldAfter = await page.locator('#sheld').boundingBox();
  assert(sheldAfter.x >= wider.x + wider.width - 1 && sheldAfter.x + sheldAfter.width <= benchWider.x + 1, 'the chat stays between them');

  // ---- the explorer ------------------------------------------------------------------------------
  const row = name => page.locator('.mt-wb-explorer .mt-wb-row', { has: page.locator('.mt-wb-name', { hasText: new RegExp(`^${name.replace('.', '\\.')}$`) }) });
  await row('src').waitFor();
  await row('src').click();
  await row('game.js').waitFor();
  if (git) {
    await page.waitForFunction(() => [...document.querySelectorAll('.mt-wb-explorer .mt-wb-row')].some(r => r.textContent.includes('game.js') && r.classList.contains('mt-wb-mark-M')));
    assert(await row('src').evaluate(r => r.classList.contains('mt-wb-mark-dir')), 'its folder shows a change inside');
    assert(await row('dist').evaluate(r => r.classList.contains('mt-faint')), 'an ignored folder is faint');
  }

  // ---- the editor: open, change, save; changes on disk come in ------------------------------------------
  await row('game.js').click();
  await page.locator('.mt-wb-tab.active', { hasText: 'game.js' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.mt-wb-tab-body:not(.displayNone) .cm-content')?.textContent.includes('speed = 2'));
  await page.locator('.mt-wb-tab-body:not(.displayNone) .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// 改过');
  await page.locator('.mt-wb-tab.active .mt-wb-dirty').waitFor();
  await page.keyboard.press('Control+s');
  await page.locator('.mt-wb-tab.active .mt-wb-dirty').waitFor({ state: 'detached' });
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'game.js'), 'utf8'), 'export const speed = 2;\n// 改过', 'saved to disk');
  // a change on disk to a file with no unsaved changes is taken in
  fs.writeFileSync(path.join(proj, 'src', 'game.js'), 'export const speed = 3;\n');
  await page.waitForFunction(() => document.querySelector('.mt-wb-tab-body:not(.displayNone) .cm-content')?.textContent.includes('speed = 3'), null, { timeout: 10000 });
  // with unsaved changes, the tab says so and the user chooses
  await page.locator('.mt-wb-tab-body:not(.displayNone) .cm-content').click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type('// 我的');
  fs.writeFileSync(path.join(proj, 'src', 'game.js'), 'export const speed = 4;\n');
  await page.locator('.mt-wb-banner').waitFor({ timeout: 10000 });
  has(await editorText(), '// 我的', 'the user\'s changes stay meanwhile');
  await page.locator('.mt-wb-banner .menu_button').first().click();
  await page.waitForFunction(() => document.querySelector('.mt-wb-tab-body:not(.displayNone) .cm-content')?.textContent.includes('speed = 4'));
  await page.locator('.mt-wb-tab.active .mt-wb-dirty').waitFor({ state: 'detached' });

  // a new file from the explorer's menu
  await row('src').click({ button: 'right' });
  await page.locator('.mt-wb-menu .list-group-item').first().click();
  await page.locator('dialog[open] .popup-input').fill('level.js');
  await page.locator('dialog[open] .popup-button-ok').click();
  await page.locator('.mt-wb-tab.active', { hasText: 'level.js' }).waitFor();
  assert(fs.existsSync(path.join(proj, 'src', 'level.js')), 'the file is made');

  // ---- a tool's change under review: a diff tab -----------------------------------------------------
  let pending = turn(mock('Write', { file_path: 'src/enemy.js', content: 'export const enemies = 3;\n' }));
  await page.locator('.mt-wb-tab.active.mt-wb-tab-diff', { hasText: 'enemy.js' }).waitFor({ timeout: 30000 });
  await page.waitForFunction(() => document.querySelector('.mt-wb-tab-body:not(.displayNone) .cm-content')?.textContent.includes('enemies = 3'));
  assert(await page.locator('#mt-approval').isVisible(), 'the panel above the message box asks too');
  await page.locator('.mt-wb-review .menu_button:has(.fa-check)').click();
  let calls = await pending;
  has(calls[0].result, 'Created', 'accepted in the workbench');
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'enemy.js'), 'utf8'), 'export const enemies = 3;\n');
  await page.locator('.mt-wb-tab-diff').waitFor({ state: 'detached' });
  assert.equal(await page.locator('#mt-approval').count(), 0, 'and the panel is gone');
  pending = turn(mock('Write', { file_path: 'src/boss.js', content: 'export const boss = true;\n' }));
  await page.locator('.mt-wb-tab-diff', { hasText: 'boss.js' }).waitFor({ timeout: 30000 });
  await page.locator('.mt-wb-review .mt-wb-reason').fill('先不要 boss');
  await page.locator('.mt-wb-review .menu_button:has(.fa-xmark)').click();
  calls = await pending;
  has(calls[0].result, '先不要 boss', 'rejected with the reason');
  assert(!fs.existsSync(path.join(proj, 'src', 'boss.js')), 'nothing written');
  // the same change answered in the panel closes its diff
  pending = turn(mock('Write', { file_path: 'src/boss.js', content: 'export const boss = 1;\n' }));
  await page.locator('.mt-wb-tab-diff', { hasText: 'boss.js' }).waitFor({ timeout: 30000 });
  await page.locator('#mt-approval .mt-approval-option').first().click();
  await pending;
  await page.locator('.mt-wb-tab-diff').waitFor({ state: 'detached' });

  // ---- background commands in the panel ----------------------------------------------------------
  // Lyra asks nothing in bypassPermissions; myTavern asks once whether she may run commands
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/mode bypassPermissions'));
  pending = turn(mock('Bash', { command: 'node -e "console.log(\'工作台\'); setTimeout(() => {}, 60000)"', run_in_background: true, description: 'a long command' }));
  await page.locator('#mt-approval .mt-approval-option[data-choice="mytavern:always"]').click({ timeout: 30000 });
  calls = await pending;
  has(calls[0].result, 'running in background', 'started');
  await page.locator('.mt-wb-statusbar .fa-terminal').click();
  await page.locator('.mt-wb-process-list .mt-wb-row', { hasText: 'a long command' }).waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('.mt-wb-output')?.textContent.includes('工作台'), null, { timeout: 15000 });
  await page.locator('.mt-wb-process-list .mt-wb-row .fa-square').click();
  await page.locator('.mt-wb-process-list .mt-wb-row .fa-stop').waitFor({ timeout: 15000 });

  // ---- closing and opening it again; a phone -------------------------------------------------------
  // the explorer and the panel switch from the status bar; the top bar's button closes it all
  await page.locator('.mt-wb-statusbar .fa-table-columns').click();
  await page.locator('.mt-wb-sidebar').waitFor({ state: 'detached' });
  await page.locator('.mt-wb-statusbar .fa-table-columns').click();
  await page.locator('.mt-wb-sidebar').waitFor();
  await page.locator('#mt-workbench-button .drawer-icon').click();
  await workbench.waitFor({ state: 'hidden' });
  assert(!(await page.evaluate(() => document.body.classList.contains('mt-workbench-open'))), 'the chat takes its room back');
  await page.locator('#mt-workbench-button .drawer-icon').click();
  await workbench.waitFor({ state: 'visible' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('.mt-wb-phonebar').waitFor();
  const full = await workbench.boundingBox();
  assert(full.x <= 1 && full.width >= 388, 'it fills a phone\'s screen');
  await page.locator('.mt-wb-phone-tab:has(.fa-comments)').click();
  await workbench.waitFor({ state: 'hidden' });
  await page.locator('#mt-workbench-button .drawer-icon').click();
  await page.locator('.mt-wb-phone-tab.active:has(.fa-folder-tree)').waitFor();
  await row('src').waitFor();

  assert.deepEqual(errors, [], 'no page errors');
  console.log('workbench: ok');
} catch (err) {
  console.error(serverLog.slice(-3000));
  throw err;
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
