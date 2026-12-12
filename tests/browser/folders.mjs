// A chat's folders (src/web/st/files.ts, examples/lyra/src/disk.ts): with a working directory, Lyra's file
// tools take relative paths from it, Glob and Grep search it (what .gitignore leaves out is skipped), and the
// first file read in a subfolder brings its LYRA.md; the chat opens with the folder's LYRA.md and git state
// in its context. Bash starts there and cd carries over; a command left running in the background is told
// to the chat when it ends, and TaskStop stops one. In the ask mode, a change to the folder is shown as a
// diff first, and an export of many files is asked about once.
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card.ts';
import { buildCard } from '../../examples/lyra/build.ts';
import { stDefaultPreset } from '../../src/server/st/index.ts';
import { UPSTREAM, installUpstream, requireUpstream } from './upstream.mjs';

// Lyra's tools are her Tavern Helper script
requireUpstream('folders', UPSTREAM.tavernHelper, UPSTREAM.promptTemplate);

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-folders-'));
const stDir = path.join(fixture, 'st'), data = new STData(stDir);
const built = await buildCard();
await data.createCharacter(normalizeCard(built.card, 'Lyra.png'));
await data.saveWorld('Lyra', { entries: Object.fromEntries(built.world.map(e => [e.uid, e])) });
await data.saveWorld('测试书', { entries: {
  0: normalizeWorldEntry({ uid: 0, comment: '世界观', content: '旧的世界观', constant: true, order: 10 }, 0),
  1: normalizeWorldEntry({ uid: 1, comment: '人物', content: '阿明是猎人', key: ['阿明'], order: 20 }, 1),
} });
await data.savePreset('Default', {
  ...stDefaultPreset(),
  prompts: [{ identifier: 'main', name: 'Main Prompt', content: 'You help.', role: 'system', system_prompt: true }, { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true }],
  prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'chatHistory', enabled: true }] }],
  openai_max_context: 16000, openai_max_tokens: 256,
});

// the user's project: instructions at the top and in a subfolder, a file git ignores
const proj = path.join(fs.realpathSync.native(fixture), 'proj').replaceAll('\\', '/').replace(/^[a-z]:/, d => d.toUpperCase());
fs.mkdirSync(path.join(proj, 'src', 'sub'), { recursive: true });
fs.writeFileSync(path.join(proj, 'LYRA.md'), '项目说明：缩进用两个空格。');
fs.writeFileSync(path.join(proj, 'src', 'sub', 'LYRA.md'), '子目录说明：这里是游戏逻辑。');
fs.writeFileSync(path.join(proj, 'src', 'sub', 'game.js'), 'export const speed = 1;\n');
fs.writeFileSync(path.join(proj, '.gitignore'), 'ignored.txt\n');
fs.writeFileSync(path.join(proj, 'ignored.txt'), 'speed');
let git = true;
try { execFileSync('git', ['init', '-q'], { cwd: proj, windowsHide: true }); } catch { git = false; }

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
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  if (process.env.DEBUG_CONSOLE) page.on('console', m => console.log('[page]', m.type(), m.text().slice(0, 500)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length === 1);
  await page.evaluate(async () => {
    const c = window.SillyTavern.getContext();
    await c.selectCharacterById(0);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'Read'), null, { timeout: 15000 });
  const has = (text, part, label) => assert(String(text).includes(part), `${label}: expected「${part}」in\n${text}`);
  const mock = (name, args) => `[[mock-tool ${name} ${JSON.stringify(args)}]]`;
  const chat = () => page.evaluate(() => window.SillyTavern.getContext().chat);
  const idle = () => page.waitForFunction(() => !document.body.classList.contains('mt-generating'), null, { timeout: 60000 });
  /** Send a message and wait for the turn to end; the tool calls it made. */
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
  const contextNow = () => page.evaluate(() => window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '');
  /** Lyra's settings.json (her mode and rules) */
  const lyraSettings = () => { try { return JSON.parse(fs.readFileSync(path.join(fixture, 'app', 'default-user', 'storage', 'lyra', 'settings.json'), 'utf8')); } catch { return {}; } };
  const waitFor = async (check, label) => {
    for (let i = 0; i < 150; i++) { if (check()) return; await page.waitForTimeout(100); }
    assert.fail(label);
  };
  const slash = command => page.evaluate(c => window.SillyTavern.getContext().executeSlashCommandsWithOptions(c), command);

  // ---- Lyra's mode: shown above the input box, switched there with Shift+Tab or /mode ------------------
  const modeChip = () => page.evaluate(() => document.querySelector('#lyra-mode')?.dataset.mode);
  await page.waitForFunction(() => document.querySelector('#lyra-mode')?.dataset.mode === 'default', null, { timeout: 15000 });
  await page.locator('#send_textarea').focus();
  await page.keyboard.press('Shift+Tab');
  await page.waitForFunction(() => document.querySelector('#lyra-mode')?.dataset.mode === 'acceptEdits');
  if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, 'lyra-mode.png') });
  await waitFor(() => lyraSettings().mode === 'acceptEdits', 'the mode is kept in settings.json');
  await slash('/mode default');
  assert.equal(await modeChip(), 'default');
  // the first part works with edits accepted
  await slash('/mode acceptEdits');

  // ---- the working directory: the chat opens with its LYRA.md and git state --------------------------
  // opened from the chat list: the picker browses the server's folders; a fresh chat takes the folder itself
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('mt-open', { detail: 'chats' })));
  await page.locator('#select_chat_div').waitFor();
  await page.locator('.mt-modal .menu_button:has(.fa-folder-open)').click();
  const picker = page.locator('.mt-folder-picker');
  await picker.waitFor();
  await picker.locator('input.text_pole').fill(path.dirname(proj));
  await picker.locator('input.text_pole').press('Enter');
  await page.waitForFunction(dir => document.querySelector('.mt-folder-picker input.text_pole')?.value.toLowerCase() === dir.toLowerCase(), path.dirname(proj));
  await picker.locator('.mt-folder-row', { hasText: /^proj$/ }).click();
  await page.waitForFunction(dir => document.querySelector('.mt-folder-picker input.text_pole')?.value.toLowerCase() === dir.toLowerCase(), proj);
  await picker.locator('.mt-modal-footer .menu_button').first().click();
  await page.waitForFunction(dir => (window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '').includes(`Working directory: ${dir}`), proj, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.mytavern_cwd), proj, 'the chat keeps its folder');
  await page.waitForFunction(async dir => JSON.stringify((await (await fetch('/api/settings', { cache: 'no-cache' })).json()).recentFolders) === JSON.stringify([dir]), proj, { timeout: 15000 });
  // /add-dir adds another; Lyra's environment follows
  fs.mkdirSync(path.join(fixture, 'assets'), { recursive: true });
  const assets = path.join(fs.realpathSync.native(fixture), 'assets').replaceAll('\\', '/').replace(/^[a-z]:/, d => d.toUpperCase());
  await page.evaluate(dir => window.SillyTavern.getContext().executeSlashCommandsWithOptions(`/add-dir ${dir}`), assets);
  await page.waitForFunction(dir => (window.SillyTavern.getContext().extensionPrompts['lyra-context']?.value ?? '').includes(`Additional working directories: ${dir}`), assets, { timeout: 15000 });
  const context = await contextNow();
  has(context, '项目说明：缩进用两个空格。', 'the folder\'s LYRA.md');
  if (git) {
    has(context, 'Is a git repository: yes', 'a repository');
    has(context, 'Current branch:', 'its git state');
    has(context, '?? LYRA.md', 'its status');
  }

  // ---- the file tools take relative paths from it ------------------------------------------------
  let calls = await turn(mock('Write', { file_path: 'index.html', content: '<h1>贪吃蛇</h1>\n' }));
  has(calls[0].result, `Created ${proj}/index.html`, 'a relative path is in the working directory');
  assert.equal(fs.readFileSync(path.join(proj, 'index.html'), 'utf8'), '<h1>贪吃蛇</h1>\n');
  calls = await turn([mock('Read', { file_path: 'src/sub/game.js' }), mock('Glob', { pattern: '**/*.js' }), mock('Glob', { pattern: '*.txt' }), mock('Grep', { pattern: 'speed' })].join(' '));
  const [read, globJs, globTxt, grep] = calls;
  has(read.result, 'export const speed = 1;', 'read a file of the folder');
  has(read.result, '子目录说明：这里是游戏逻辑。', 'the first read in a subfolder brings its LYRA.md');
  has(globJs.result, `${proj}/src/sub/game.js`, 'Glob searches the working directory');
  has(globTxt.result, 'No files under', '.gitignore is respected');
  has(grep.result, `${proj}/src/sub/game.js`, 'Grep searches the working directory');
  assert(!grep.result.includes('ignored.txt'), `Grep skips what git ignores: ${grep.result}`);
  calls = await turn(mock('Read', { file_path: 'src/sub/game.js', offset: 1 }));
  assert(!calls[0].result.includes('子目录说明'), 'a subfolder\'s LYRA.md comes once');

  // ---- Bash starts there, and cd carries over within the chat's folders ---------------------------------
  const cwdOf = r => String(r).match(/\[stdout\]\n(.+)/)?.[1].trim().replaceAll('\\', '/');
  const printCwd = 'node -p "process.cwd()"';
  // commands are asked about when edits are accepted too: first myTavern asks whether Lyra may run
  // commands (with Lyra's own choices), then Lyra asks for each one, and "in this folder" keeps a rule
  const answered = async (text, choice) => {
    const pending = turn(text);
    await page.waitForSelector('#mt-approval', { timeout: 30000 });
    const asked = await page.locator('#mt-approval').innerText();
    const choices = await page.locator('#mt-approval .mt-approval-option').evaluateAll(els => els.map(e => e.dataset.choice));
    await page.locator(`#mt-approval .mt-approval-option[data-choice="${choice}"]`).click();
    return { calls: await pending, asked, choices };
  };
  const first = await answered(mock('Bash', { command: printCwd }), 'mytavern:always');
  assert(first.choices.includes('mytavern:always'), `myTavern asks for Lyra: ${first.choices}`);
  has(first.asked, 'Bash(node -p:*)', 'Lyra\'s rule offered with it');
  calls = first.calls;
  assert.equal(cwdOf(calls[0].result).toLowerCase(), proj.toLowerCase(), `the first command starts in the working directory: ${calls[0].result}`);
  const appGrants = async () => (await (await fetch(`${url}/api/settings`, { cache: 'no-cache' })).json()).appPermissions?.['character:Lyra.png']?.grants ?? [];
  assert.deepEqual(await appGrants(), [{ kind: 'shell', name: '', access: 'run' }], 'myTavern keeps what Lyra may do');
  const second = await answered(mock('Bash', { command: 'node -p 1+1' }), 'rule');
  assert(!second.choices.includes('mytavern:always'), `only Lyra asks now: ${second.choices}`);
  await waitFor(() => lyraSettings().folders?.[proj]?.allow?.includes('Bash(node -p:*)'), 'the rule is kept for the folder');
  calls = await turn(mock('Bash', { command: 'node -p 2+2' }));
  has(calls[0].result, '[stdout]\n4', 'a command the folder\'s rule covers runs without asking');
  // another command asks again; this chat always allows them from here on
  await answered(mock('Bash', { command: 'cd src' }), 'chat');
  assert.deepEqual(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.lyra_permissions), [{ kind: 'shell', name: '', access: 'run' }]);
  calls = await turn(mock('Bash', { command: printCwd }));
  assert.equal(cwdOf(calls[0].result).toLowerCase(), `${proj}/src`.toLowerCase(), `cd carries over: ${calls[0].result}`);
  calls = await turn(mock('Bash', { command: `cd "${fixture.replaceAll('\\', '/')}"` }));
  has(calls[0].result, `was reset to ${proj}`, 'a command that ends outside the chat\'s folders sends the next one back');
  calls = await turn(mock('Bash', { command: printCwd }));
  assert.equal(cwdOf(calls[0].result).toLowerCase(), proj.toLowerCase(), 'back at the start');

  // ---- a command in the background: its end is told to the chat ----------------------------------------
  calls = await turn(mock('Bash', { command: 'node -e "setTimeout(() => console.log(\'后台完成\'), 1500)"', run_in_background: true, description: '等一会儿' }));
  has(calls[0].result, 'Command running in background with ID: ', 'a background command');
  const output = calls[0].result.match(/Output is being written to: (\S+)/)[1];
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.is_user && m.mes.includes('<task-notification>')), null, { timeout: 30000 });
  await idle();
  const notice = (await chat()).find(m => m.is_user && m.mes.includes('<task-notification>')).mes;
  for (const part of ['<status>completed</status>', `<output-file>${output}</output-file>`, 'Background command "等一会儿" completed (exit code 0)']) has(notice, part, 'the notification');
  assert(!(await chat()).at(-1).is_user, 'the model answered the notification');
  has(fs.readFileSync(output, 'utf8'), '后台完成', 'the output file');
  // TaskStop stops a command left running
  calls = await turn(mock('Bash', { command: 'node -e "setInterval(() => {}, 1000)"', run_in_background: true, description: '一直跑' }));
  const id = calls[0].result.match(/with ID: (\S+)\./)[1];
  calls = await turn(mock('TaskStop', { task_id: id }));
  has(calls[0].result, `Stopped ${id}`, 'TaskStop');
  // a stopped command is told too, as Claude Code tells it
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.is_user && m.mes.includes('<status>killed</status>')), null, { timeout: 30000 });
  await page.waitForFunction(() => !document.body.classList.contains('mt-generating') && !window.SillyTavern.getContext().chat.at(-1).is_user, null, { timeout: 60000 });

  // ---- asking before edits: a change to the folder is shown first; an export of many files is asked once --
  await slash('/mode default');
  const answerAll = async (pending, max) => {
    let asked = 0;
    for (;;) {
      const next = await Promise.race([
        page.waitForSelector('#mt-approval', { timeout: 60000 }).then(() => 'ask'),
        pending.then(() => 'done'),
      ]);
      if (next === 'done') return asked;
      const text = await page.locator('#mt-approval').innerText();
      await page.locator('#mt-approval .mt-approval-option').first().click();
      await page.waitForFunction(() => !document.querySelector('#mt-approval'), null, { timeout: 10000 }).catch(() => {});
      asked++;
      assert(asked <= max, `asked more than ${max} times; last: ${text}`);
      answerAll.last = text;
    }
  };
  // a read of the folder is not asked; the edit is shown as a diff, and "always allow in this folder" keeps Edit(src/sub/**)
  const edited = await answered([mock('Read', { file_path: 'src/sub/game.js' }), mock('Edit', { file_path: 'src/sub/game.js', old_string: 'speed = 1', new_string: 'speed = 2' })].join(' '), 'rule');
  has(edited.asked, 'game.js', 'the ask names the file');
  has(edited.asked, 'Edit(src/sub/**)', 'the rule offered for the file');
  has(edited.calls[1].result, 'Edited', 'the allowed edit');
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'sub', 'game.js'), 'utf8'), 'export const speed = 2;\n');
  await waitFor(() => lyraSettings().folders?.[proj]?.allow?.includes('Edit(src/sub/**)'), 'the edit rule is kept for the folder');
  let pending = turn(mock('Edit', { file_path: 'src/sub/game.js', old_string: 'speed = 2', new_string: 'speed = 3' }));
  assert.equal(await answerAll(pending, 0), 0, 'an edit the rule covers is not asked about');
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'sub', 'game.js'), 'utf8'), 'export const speed = 3;\n');
  pending = turn(mock('Export', { path: 'worldbooks/测试书', folder: 'cards' }));
  // reading the book is asked (myTavern, for Lyra), then writing its two files, once for both (Lyra)
  assert.equal(await answerAll(pending, 2), 2, 'an export of two files is asked about once');
  has(answerAll.last, '2', 'both files in one ask');
  has(answerAll.last, '人物.txt', 'the ask lists the files');
  calls = await pending;
  has(calls[0].result, `Exported 2 files of worldbooks/测试书 to ${proj}/cards/worldbooks/测试书`, 'the export');
  assert(fs.existsSync(path.join(proj, 'cards', 'worldbooks', '测试书', '人物.txt')), 'its files are there');

  // ---- rewind: the files the tools changed from a message on go back as they were ---------------------
  const userIndex = async part => (await chat()).findIndex(m => m.is_user && m.mes.includes(part));
  const rewindAt = async (index, result) => {
    void slash('/rewind');
    const pick = page.locator(`dialog[open] [data-index="${index}"]`);
    await pick.waitFor();
    await pick.click();
    const dialog = page.locator('dialog[open]:has(.popup-button-custom)');
    await dialog.waitFor({ timeout: 10000 }).catch(async err => {
      console.log('[toasts]', await page.evaluate(() => [document.querySelector('#toast-container')?.innerText, [...document.querySelectorAll('dialog')].map(d => `${d.open}: ${d.innerText.slice(0, 300)}`)]));
      throw err;
    });
    const text = await dialog.innerText();
    await dialog.locator(`.popup-button-custom[data-result="${result}"]`).click();
    await dialog.waitFor({ state: 'detached' });
    return text;
  };
  const firstWrite = await userIndex('index.html');
  const offered = await rewindAt(firstWrite, 1003);
  for (const part of [`${proj}/index.html`, `${proj}/src/sub/game.js`, `${proj}/cards/worldbooks/测试书/人物.txt`]) has(offered, part, 'the files to put back');
  await page.waitForFunction(p => !document.querySelector('dialog[open]'), null);
  const gone = path.join(proj, 'cards', 'worldbooks', '测试书', '人物.txt');
  for (let i = 0; i < 100 && (fs.existsSync(path.join(proj, 'index.html')) || fs.existsSync(gone)); i++) await page.waitForTimeout(100);
  assert(!fs.existsSync(path.join(proj, 'index.html')), 'a file the tools made is deleted');
  assert.equal(fs.readFileSync(path.join(proj, 'src', 'sub', 'game.js'), 'utf8'), 'export const speed = 1;\n', 'a file the tools changed is as it was');
  assert(!fs.existsSync(path.join(proj, 'cards', 'worldbooks', '测试书', '人物.txt')), 'an export is taken back');
  // the conversation only: the messages from there on go, the message's text comes back into the input box
  const last = await userIndex('TaskStop');
  const before = (await chat()).length;
  await rewindAt(last, 1002);
  await page.waitForFunction(n => window.SillyTavern.getContext().chat.length === n, last, { timeout: 10000 });
  assert(before > last, 'messages were there');
  has(await page.locator('#send_textarea').inputValue(), 'TaskStop', 'the message is back in the input box');
  await page.fill('#send_textarea', '');

  // ---- plan mode: tools only read; ExitPlanMode puts the plan before the user, whose approval ends it ------
  await slash('/mode plan');
  await page.waitForFunction(async () => {
    const tool = window.SillyTavern.getContext().ToolManager.tools.find(x => x.name === 'ExitPlanMode');
    return !!tool && !!(await tool.shouldRegister());
  }, null, { timeout: 15000 });
  calls = await turn(mock('Write', { file_path: 'plan.txt', content: '计划' }));
  has(calls[0].result, 'Plan mode is on', 'a write is refused in plan mode');
  assert(!fs.existsSync(path.join(proj, 'plan.txt')), 'nothing was written');
  has(await page.evaluate(() => window.SillyTavern.getContext().extensionPrompts.lyra_plan_mode?.value ?? ''), 'Plan mode is on', 'the model is reminded');
  const planned = turn(mock('ExitPlanMode', { plan: '1. 写 plan.txt\n2. 检查它' }));
  const planDialog = page.locator('dialog[open]');
  await planDialog.waitFor();
  has(await planDialog.innerText(), '写 plan.txt', 'the plan is shown');
  await planDialog.locator(`.popup-button-custom[data-result="1002"]`).click();
  calls = await planned;
  has(calls[0].result, 'The user approved your plan', 'approved');
  await page.waitForFunction(() => document.querySelector('#lyra-mode')?.dataset.mode === 'default', null, { timeout: 15000 });
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().extensionPrompts.lyra_plan_mode?.value ?? ''), '', 'the reminder goes');
  const written = await answered(mock('Write', { file_path: 'plan.txt', content: '计划' }), 'yes');
  has(written.calls[0].result, 'Created', 'after the approval, a write goes on as the mode asks');

  // /init asks Lyra to write the folder's LYRA.md, as a message of the user's
  const beforeInit = (await chat()).length;
  await page.evaluate(() => window.SillyTavern.getContext().executeSlashCommandsWithOptions('/init'));
  await page.waitForFunction(n => {
    const c = window.SillyTavern.getContext().chat;
    return c.length > n + 1 && !document.body.classList.contains('mt-generating') && !c.at(-1).is_user;
  }, beforeInit, { timeout: 60000 });
  const init = (await chat())[beforeInit];
  assert(init.is_user, '/init sends a user message');
  has(init.mes, 'create a LYRA.md file in it', 'the /init prompt');
  has(init.mes, 'This file guides Lyra when she works in this folder.', 'the whole prompt, as written');

  // the chat list shows each chat's folder
  const avatar = await page.evaluate(() => window.SillyTavern.getContext().characters[0].avatar);
  await page.waitForFunction(async ([a, dir]) => (await (await fetch(`/api/characters/${encodeURIComponent(a)}/chats`)).json()).some(c => c.cwd === dir), [avatar, proj], { timeout: 15000 });

  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true }));
} catch (err) {
  console.error(serverLog.slice(-4000));
  throw err;
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited;
  cleanupFixture(fixture);
}
