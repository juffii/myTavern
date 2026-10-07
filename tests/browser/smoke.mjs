import path from 'node:path';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
await import('./prepare.ts');
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: path.resolve('data/browser-refactor/st'), MYTAVERN_DATA_DIR: path.resolve('data/browser-refactor/app'), MYTAVERN_PORT: '0' },
});
let browser;
try {
const url = await new Promise((resolve, reject) => {
  const timeout = setTimeout(() => reject(new Error('Test server startup timed out')), 15000);
  child.once('error', reject);
  child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Test server exited: ${code}`)); });
  child.stdout.on('data', buffer => {
    const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
    if (match) { clearTimeout(timeout); resolve(match[1]); }
  });
});
const executablePath = process.env.BROWSER_EXECUTABLE || [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/google-chrome',
].find(p => fs.existsSync(p));
if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
browser = await chromium.launch({ executablePath, headless: true });
const page = await browser.newPage({ viewport: { width: 1400, height: 960 } });
await page.addInitScript(() => localStorage.setItem('mytavern:wiSortRule', JSON.stringify('depth-asc')));
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') console.log('Browser console:', m.text()); });
page.on('response', async r => { if (r.status() >= 400) console.log('HTTP:', r.url(), r.status(), r.request().method() === 'HEAD' ? '(HEAD)' : (await r.text().catch(() => '')).slice(0, 300)); });
try {
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), path.resolve('data/browser-refactor/st'), 'Refusing to modify non-fixture data');
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock' }) });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  const tokenizerResult = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const ids = await ctx.getTextTokens(ctx.tokenizers.OPENAI, 'Hello, world!');
    return { ids, count: ctx.getTokenCount('Hello, world!', 2), asyncCount: await ctx.getTokenCountAsync('Hello, world!', 2), model: ctx.getTokenizerModel() };
  });
  assert.deepEqual(tokenizerResult.ids, [9906, 11, 1917, 0]);
  assert.equal(tokenizerResult.count, 6);
  assert.equal(tokenizerResult.asyncCount, 6);
  assert.equal(tokenizerResult.model, 'gpt-3.5-turbo');
  const claudeIds = await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    return ctx.getTextTokens(ctx.tokenizers.CLAUDE, '你好，世界！ Hello, world!');
  });
  assert(claudeIds.length > 0 && claudeIds.some(id => id !== 0), 'Claude returns actual token IDs');
  await page.evaluate(async () => {
    await window.SillyTavern.getContext().selectCharacterById(0);
    const ctx = window.SillyTavern.getContext();
    ctx.chat.splice(1); delete ctx.chatMetadata.timedWorldInfo;
    window.SillyTavern.getContext().registerFunctionTool({ name: 'echo_test', description: 'Test tool', parameters: { type: 'object', properties: {} }, action: () => 'TOOL_RESULT' });
  });
  await page.locator('#send_textarea').fill('dragon');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.some(m => m.mes.includes('模拟回复')) && !document.body.classList.contains('mt-generating'));
  const first = await page.evaluate(() => window.SillyTavern.getContext().chat);
  assert.equal(first.filter(m => m.extra?.tool_invocations).length, 1);
  assert.equal(first.find(m => m.is_user).extra.mytavern.lore[0].content, 'GREEN_SNAPSHOT');
  assert.equal(first.find(m => m.is_user).extra.mytavern.anchored.input.messages[0].content, 'PRESET_TAIL dragon');
  await page.locator('#send_textarea').fill('dragon again');
  await page.locator('#send_but').click();
  await page.waitForFunction(() => window.SillyTavern.getContext().chat.filter(m => m.mes.includes('模拟回复')).length === 2 && !document.body.classList.contains('mt-generating'));
  const second = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.saveChat();
    return { chat: ctx.chat, preview: await ctx.generate('normal', {}, true) };
  });
  assert.equal(second.chat.flatMap(m => m.extra?.mytavern?.lore ?? []).length, 1);
  assert.equal(second.preview.messages.filter(m => m.role === 'tool').length, 2);
  assert.equal(second.preview.messages.filter(m => m.content === 'GREEN_SNAPSHOT').length, 1);
  const suffixIndex = second.preview.messages.findIndex(m => m.content === 'PRESET_TAIL dragon again');
  assert(suffixIndex > second.preview.messages.findIndex(m => m.content === 'dragon again'));
  assert(suffixIndex < second.preview.messages.findLastIndex(m => m.role === 'tool'));
  assert(!second.preview.messages.some(m => m.content === 'PRESET_TAIL dragon'));
  assert(second.preview.messages.findIndex(m => m.content === 'BLUE_BEFORE') < second.preview.messages.findIndex(m => m.content === 'Hello.'));
  const slash = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const register = await ctx.executeSlashCommandsWithOptions('/tools-register name=echo_slash description="echo" parameters={"type":"object","properties":{"text":{"type":"string"}}} {: /return {{var::arg.text}} :}');
    const invoke = await ctx.executeSlashCommandsWithOptions('/tools-invoke parameters={"text":"SLASH_OK"} echo_slash');
    return { register, invoke };
  });
  assert.equal(slash.invoke.pipe, 'SLASH_OK');
  assert.equal(slash.invoke.isError, false);
  const background = await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    const before = JSON.stringify({ chat: ctx.chat, metadata: ctx.chatMetadata });
    const result = await window.TavernHelper.generateRaw({ ordered_prompts: [{ role: 'user', content: '{{setvar::background_only::yes}}<% setvar("background_ejs", "yes", {scope:"local"}) %>Background input' }] });
    return { unchanged: before === JSON.stringify({ chat: ctx.chat, metadata: ctx.chatMetadata }), result };
  });
  assert.equal(background.unchanged, true);
  assert(background.result.includes('模拟回复'));
  await page.evaluate(() => {
    const frame = document.createElement('iframe'); frame.id = 'TH-script--test--owned';
    frame.srcdoc = '<script src="/th/predefine.js"></script><script>SillyTavern.getContext().registerFunctionTool({name:"owned_test",description:"",parameters:{},action:()=>"owned"});</script>';
    document.body.appendChild(frame);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().ToolManager.tools.some(t => t.name === 'owned_test'));
  const released = await page.evaluate(() => {
    const manager = window.SillyTavern.getContext().ToolManager;
    manager.releaseOwner('TH-script--test--owned');
    document.getElementById('TH-script--test--owned').remove();
    return !manager.tools.some(t => t.name === 'owned_test');
  });
  assert(released);
  await page.locator('#WIDrawerIcon').click();
  await page.locator('#world_editor_select').selectOption('TestWorld');
  assert.equal(await page.locator('#world_info_sort_order').inputValue(), 'priority', 'Retired depth sorting falls back to priority');
  const worldEntry = page.locator('.world_entry[data-uid="0"]');
  const worldPosition = worldEntry.getByLabel('插入位置', { exact: true });
  const worldRole = worldEntry.getByLabel('插入角色', { exact: true });
  assert.equal(await worldPosition.inputValue(), 'history-before', 'Old depth entries default to before history');
  assert.deepEqual(await worldRole.locator('option').allTextContents(), ['⚙️', '👤', '🤖']);
  assert(await worldRole.isVisible(), 'Role column shows for chat-history positions');
  assert(!(await worldPosition.locator('option').allTextContents()).some(text => /@D|插入深度|at Depth/.test(text)));
  assert.equal(await worldEntry.locator('input[max="9999"]').count(), 1, 'Only order remains; insertion depth is removed');
  await page.locator('#OpenAllWIEntries').click();
  assert.equal(await worldEntry.locator('select option[value="before"]').count(), 0, 'No duplicate history position selector');
  for (const position of ['before', 'after']) {
    for (const [roleValue, role] of [['0', 'system'], ['1', 'user'], ['2', 'assistant']]) {
      await page.evaluate(({ position, roleValue }) => {
        const ctx = window.SillyTavern.getContext();
        window.__smokeWorldApplied = false;
        const applied = (name, book) => {
          const entry = book?.entries?.['0'];
          if (name !== 'TestWorld' || String(entry?.role) !== roleValue || entry?.mytavern?.historyPosition !== position) return;
          window.__smokeWorldApplied = true;
          ctx.eventSource.removeListener(ctx.event_types.WORLDINFO_UPDATED, applied);
        };
        ctx.eventSource.on(ctx.event_types.WORLDINFO_UPDATED, applied);
      }, { position, roleValue });
      const saved = page.waitForResponse(r => r.url().endsWith('/api/worlds/TestWorld') && r.request().method() === 'PUT');
      await worldPosition.selectOption(`history-${position}`);
      await worldRole.selectOption(roleValue);
      assert.equal((await saved).status(), 200);
      await page.waitForFunction(() => window.__smokeWorldApplied);
      const entry = await fetch(`${url}/api/worlds/TestWorld`).then(r => r.json()).then(book => book.entries['0']);
      assert.equal(entry.position, 4);
      assert.equal(entry.role, Number(roleValue));
      assert.equal(entry.mytavern.historyPosition, position);
      const preview = await page.evaluate(() => window.SillyTavern.getContext().generate('normal', {}, true));
      const loreIndex = preview.messages.findIndex(m => m.content === 'BLUE_BEFORE');
      assert.equal(preview.messages[loreIndex]?.role, role);
      if (position === 'before') assert(loreIndex < preview.messages.findIndex(m => m.content === 'Hello.'));
      else assert(loreIndex > preview.messages.findLastIndex(m => m.role === 'tool'));
    }
  }
  await page.locator('#world_refresh').click();
  assert.equal(await worldPosition.inputValue(), 'history-after');
  assert.equal(await worldRole.inputValue(), '2');
  await page.locator('#leftNavDrawerIcon').click();
  const tailEntry = page.locator('#completion_prompt_manager_list li[data-pm-identifier="tail"]');
  assert.equal(await tailEntry.locator('.fa-anchor').count(), 1, 'Input-anchored entries are marked');
  await tailEntry.locator('.prompt-manager-edit-action').click();
  const anchorSelect = page.locator('#mt_prompt_anchor');
  const roleSelect = page.locator('#completion_prompt_manager_popup_entry_form_role');
  assert.equal(await anchorSelect.inputValue(), 'input');
  await roleSelect.selectOption('assistant');
  assert.equal(await anchorSelect.inputValue(), 'request', 'Assistant entries cannot follow the input');
  assert(await anchorSelect.locator('option[value="input"]').isDisabled());
  await roleSelect.selectOption('system');
  await page.locator('#completion_prompt_manager_popup_edit .fa-save').click();
  await tailEntry.locator('.fa-anchor').waitFor({ state: 'detached' });
  const inline = await page.evaluate(() => window.SillyTavern.getContext().generate('normal', {}, true));
  assert.equal(inline.messages.at(-1).content, 'PRESET_TAIL dragon again', 'Default entries follow the last tool result');
  await page.screenshot({ path: 'data/browser-refactor/smoke.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ browser: 'Chrome', messages: second.chat.length, toolRecords: 2, loreSnapshots: 1, slash: slash.invoke.pipe, errors }));
} catch (error) {
  console.log('Browser state:', await page.evaluate(() => ({ errors: document.querySelector('#toast-container')?.textContent, chat: window.SillyTavern?.getContext().chat, body: document.body.className })));
  console.log('Page errors:', errors);
  await page.screenshot({ path: 'data/browser-refactor/failure.png', fullPage: true });
  throw error;
}
} finally { if (browser) await browser.close(); child.kill(); }
