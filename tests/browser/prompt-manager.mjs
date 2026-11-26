import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chromium } from 'playwright-core';
import { cleanupFixture } from './cleanup.mjs';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

fs.mkdirSync(path.resolve('data'), { recursive: true });
const fixture = fs.mkdtempSync(path.resolve('data/browser-prompt-manager-'));
const stDir = path.join(fixture, 'st');
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'PromptTest', first_mes: 'Hello.' }, ''));
await data.savePreset('Default', {
  prompts: [
    { identifier: 'main', name: 'Main Prompt', content: 'Write as {{char}}', role: 'system', system_prompt: true },
    { identifier: 'note', name: 'Note', content: 'A note.', role: 'system', system_prompt: false },
    { identifier: 'spare', name: 'Spare', content: 'Spare text.', role: 'user', system_prompt: false },
    { identifier: 'chatHistory', name: 'Chat History', marker: true, system_prompt: true },
  ],
  prompt_order: [
    { character_id: 100001, order: ['main', 'note', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) },
    { character_id: 5, order: ['note', 'main'].map(identifier => ({ identifier, enabled: true })) },
  ],
  openai_max_context: 16000, openai_max_tokens: 256,
});
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off', MYTAVERN_LOG: 'off' },
});
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject);
    child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited: ${code}`)); });
    child.stdout.on('data', buffer => {
      const match = String(buffer).match(/server on (http:\/\/[^\s]+)/);
      if (match) { clearTimeout(timeout); resolve(match[1]); }
    });
  });
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir);
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow', presetName: 'Default' }) });
  const executablePath = process.env.BROWSER_EXECUTABLE || [
    'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/google-chrome',
  ].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', error => { errors.push(String(error)); console.log('Page error:', String(error)); });
  page.on('console', message => { if (message.type() === 'error') console.log('Browser console:', message.text()); });
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.locator('#leftNavDrawerIcon').click();
  const list = page.locator('#completion_prompt_manager_list');
  await list.waitFor();
  const row = id => list.locator(`li[data-pm-identifier="${id}"]`);
  const poolRow = id => page.locator(`.mt-pm-pool li[data-pm-unused="${id}"]`);
  // Loading the preset appends ST's default prompts it lacks (sanitizeServiceSettings); they wait in the
  // unused prompts after the fixture's own, which are the ones this test moves around
  const stDefaults = ['worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'enhanceDefinitions', 'nsfw', 'worldInfoAfter', 'dialogueExamples', 'jailbreak'];
  const poolIds = () => page.locator('.mt-pm-pool li[data-pm-unused]').evaluateAll((ls, skip) => ls.map(l => l.dataset.pmUnused).filter(id => !skip.includes(id)), stDefaults);
  const tool = icon => page.locator(`.mt-pm-toolbar .${icon}`);
  const ids = () => list.locator('li[data-pm-identifier]').evaluateAll(ls => ls.map(l => l.dataset.pmIdentifier));
  const expectOrder = async (expected, message) => {
    await page.waitForFunction(expected => [...document.querySelectorAll('#completion_prompt_manager_list li[data-pm-identifier]')].map(l => l.dataset.pmIdentifier).join() === expected.join(), expected).catch(() => {});
    assert.deepEqual(await ids(), expected, message);
  };
  /** Drags a grip with the mouse to just inside the top ('above') or bottom edge of `target`, once the grip stops moving. */
  const drag = async (grip, target, where, during) => {
    await grip.scrollIntoViewIfNeeded();
    let from = await grip.boundingBox();
    for (let still = 0; still < 3;) {
      await page.waitForTimeout(100);
      const box = await grip.boundingBox();
      still = box.y === from.y ? still + 1 : 0;
      from = box;
    }
    const to = await target.boundingBox();
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    const y = where === 'above' ? to.y + 3 : to.y + to.height - 1;
    for (let i = 1; i <= 8; i++) await page.mouse.move(to.x + 40, from.y + (y - from.y) * i / 8);
    // The open gap and auto-scroll move the target; aim again until it holds still, like a user following it
    for (let i = 0, still = 0, last = null; i < 50 && still < 3; i++) {
      await page.waitForTimeout(100);
      const box = await target.boundingBox();
      still = last && box.y === last.y && box.x === last.x ? still + 1 : 0;
      await page.mouse.move(box.x + 40, where === 'above' ? box.y + 3 : box.y + box.height - 1);
      last = box;
    }
    await during?.();
    await page.mouse.up();
  };

  await expectOrder(['main', 'note', 'chatHistory'], 'Initial order');
  const poolToggle = page.locator('.mt-pm-top .mt-pm-pool-toggle');
  assert.equal(await poolToggle.locator('small').textContent(), `(${1 + stDefaults.length})`, 'The unused prompts are counted in their header');
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.mt-pm-top')).position), 'sticky', 'The toolbar stays pinned');
  assert.equal(await page.locator('.mt-pm-pool li').count(), 0, 'The remaining prompts start collapsed');

  // New prompt goes right below the selection and opens the editor
  await row('main').locator('.completion_prompt_manager_prompt_name').click();
  assert.equal(await row('main').getAttribute('aria-selected'), 'true');
  await tool('fa-plus').click();
  await page.locator('#completion_prompt_manager_popup_edit').waitFor();
  await page.locator('#completion_prompt_manager_popup_edit .fa-close').click();
  const created = (await ids())[1];
  assert(!['main', 'note', 'chatHistory'].includes(created), 'New prompt is inserted below the selected row');
  assert.equal(await row(created).getAttribute('aria-selected'), 'true', 'New prompt becomes the selection');
  assert.match(await row(created).locator('.prompt-manager-inspect-action').textContent(), /\S/, 'New prompt has a visible name');

  // Drag the new prompt by its grip to the end, then step it back up with the toolbar arrow
  await drag(row(created).locator('.drag-handle'), row('chatHistory'), 'below');
  await expectOrder(['main', 'note', 'chatHistory', created], 'Dragging a new entry moves it');
  await tool('fa-arrow-up').click();
  await expectOrder(['main', 'note', created, 'chatHistory'], 'Move up');

  // Keyboard: Alt+ArrowUp moves the focused row, ArrowDown moves the selection
  await row(created).focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expectOrder(['main', created, 'note', 'chatHistory'], 'Alt+ArrowUp moves the row');
  await page.keyboard.press('ArrowDown');
  assert.equal(await row('note').getAttribute('aria-selected'), 'true', 'ArrowDown selects the next row');

  // Duplicate puts a copy below the selected row
  await tool('fa-clone').click();
  const copy = (await ids())[3];
  assert.equal(await row(copy).locator('.prompt-manager-inspect-action').textContent(), 'Note (2)');

  // Rows in the order have delete (preset prompts only), remove, edit and the switch
  assert.equal(await row('main').locator('.prompt-manager-delete-action').count(), 0, 'System prompts cannot be deleted');
  assert.equal(await row('main').locator('.prompt-manager-detach-action').count(), 1);
  await row(copy).locator('.prompt-manager-delete-action').click();
  await page.locator('.popup-button-ok').click();
  await expectOrder(['main', created, 'note', 'chatHistory'], 'Delete removes the copy');

  // Remove takes an entry out of the order; dragging a row onto the collapsed remaining prompts does the same
  assert.equal(await row('main').locator('.prompt-manager-detach-action').isVisible(), false, 'Remove only shows on the hovered or selected row');
  await row('main').hover();
  await page.mouse.move(0, 0);
  assert.equal(await row('main').locator('.prompt-manager-detach-action').evaluate(el => getComputedStyle(el).visibility), 'hidden', 'Remove hides as soon as the pointer leaves');
  await row('main').hover();
  await row('main').locator('.prompt-manager-detach-action').click();
  await expectOrder([created, 'note', 'chatHistory'], 'Remove takes the entry out of the order');
  await drag(row('note').locator('.drag-handle'), poolToggle, 'below', async () => {
    assert.equal(await page.locator('.mt-pm-pool-toggle.mt-pm-pool-target').count(), 1, 'The collapsed unused prompts highlight as a drop target');
  });
  await expectOrder([created, 'chatHistory'], 'Dragging a row out of the order removes it');
  await poolToggle.click();
  assert.deepEqual(await poolIds(), ['main', 'note', 'spare'], 'Removed prompts stay in the preset');
  assert.equal(await page.locator('.mt-pm-pool .fa-trash-can').count(), 0, 'Remaining prompts offer insert and edit only');
  assert.equal(await poolRow('main').locator('.mt-pm-insert').count(), 1);

  // Unused prompts have their own selection (the order keeps its own) and double-click edits rather than inserts
  await poolRow('main').locator('.completion_prompt_manager_prompt_name').click();
  assert.equal(await poolRow('main').getAttribute('aria-selected'), 'true', 'Unused prompts can be selected');
  await page.mouse.move(0, 0);
  assert(await poolRow('main').locator('.mt-pm-insert').isVisible(), 'Insert shows on the selected unused prompt');
  await poolRow('note').locator('.completion_prompt_manager_prompt_name').dblclick();
  await page.locator('#completion_prompt_manager_popup_edit').waitFor();
  await page.locator('#completion_prompt_manager_popup_edit .fa-close').click();
  assert.deepEqual(await poolIds(), ['main', 'note', 'spare'], 'Double-click edits an unused prompt instead of inserting it');

  // Dragging inside the remaining prompts reorders them; the row follows the pointer and a gap opens
  await drag(poolRow('spare').locator('.drag-handle'), poolRow('main'), 'above', async () => {
    assert(await page.locator('body > .mt-pm-ghost').isVisible(), 'A copy of the dragged row follows the pointer');
    assert(await poolRow('main').evaluate(li => parseFloat(li.style.marginTop)) > 0, 'A gap opens where the row lands');
    if (process.env.PM_SCREENSHOT) await page.locator('.mt-pm').screenshot({ path: process.env.PM_SCREENSHOT.replace(/\.png$/, '-drag.png') });
  });
  assert.deepEqual(await poolIds(), ['spare', 'main', 'note']);

  // Insert goes below the selection; dragging a remaining prompt into the order places it
  await row(created).locator('.completion_prompt_manager_prompt_name').click();
  await poolRow('spare').hover();
  await poolRow('spare').locator('.mt-pm-insert').click();
  await expectOrder([created, 'spare', 'chatHistory'], 'Insert goes below the selected row');
  await drag(poolRow('main').locator('.drag-handle'), row(created), 'above');
  await expectOrder(['main', created, 'spare', 'chatHistory'], 'Dragging into the order inserts above');
  await drag(poolRow('note').locator('.drag-handle'), row('spare'), 'below');
  await expectOrder(['main', created, 'spare', 'note', 'chatHistory'], 'Dragging into the order inserts below');
  assert.deepEqual(await poolIds(), []);

  if (process.env.PM_SCREENSHOT) {
    await row('note').locator('.completion_prompt_manager_prompt_name').click();
    await page.locator('.mt-pm').screenshot({ path: process.env.PM_SCREENSHOT });
  }

  // Ctrl + click selects several rows, which the toolbar arrows step together
  const name = r => r.locator('.completion_prompt_manager_prompt_name');
  await name(row('main')).click();
  await name(row('spare')).click({ modifiers: ['Control'] });
  assert.equal(await page.locator('.mt-pm-count').textContent(), '2 selected', 'The toolbar counts the selected rows');
  await tool('fa-arrow-down').click();
  await expectOrder([created, 'main', 'note', 'spare', 'chatHistory'], 'Move down steps every selected row');

  // Shift + click selects a range from the row selected last; dragging one of them carries them all
  await name(row('main')).click({ modifiers: ['Shift'] });
  assert.equal(await page.locator('.mt-pm-count').textContent(), '3 selected', 'Shift + click selects a range');
  await drag(row('main').locator('.drag-handle'), row('chatHistory'), 'below', async () => {
    assert.equal(await page.locator('body > .mt-pm-ghost .mt-pm-ghost-count').textContent(), '+2', 'The dragged copy counts the rows it carries');
    assert.equal(await row('note').evaluate(li => li.classList.contains('mt-pm-carried')), true, 'The carried rows are marked');
  });
  await expectOrder([created, 'chatHistory', 'main', 'note', 'spare'], 'Dragging a selected row moves the whole selection');
  await row('main').focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expectOrder([created, 'main', 'note', 'spare', 'chatHistory'], 'Alt+ArrowUp steps the selection');

  // The selection drags out of the order and back in together
  await drag(row('main').locator('.drag-handle'), poolToggle, 'below');
  await expectOrder([created, 'chatHistory'], 'Dragging the selection out removes it from the order');
  assert.deepEqual(await poolIds(), ['main', 'note', 'spare']);
  await name(poolRow('main')).click();
  await name(poolRow('spare')).click({ modifiers: ['Control'] });
  await drag(poolRow('spare').locator('.drag-handle'), row(created), 'above');
  await expectOrder(['main', 'spare', created, 'chatHistory'], 'Dragging selected unused prompts inserts them together');
  assert.deepEqual(await poolIds(), ['note']);
  assert.equal(await row('main').getAttribute('aria-selected'), 'true', 'The inserted rows stay selected');
  assert.equal(await row('spare').getAttribute('aria-selected'), 'true');

  // The edits reach the preset file
  const deadline = Date.now() + 8000;
  let saved;
  do {
    await new Promise(r => setTimeout(r, 300));
    saved = await fetch(`${url}/api/presets/Default`).then(r => r.json());
  } while (saved.prompt_order[0].order.length !== 4 && Date.now() < deadline);
  assert.deepEqual(saved.prompt_order[0].order.map(o => o.identifier), ['main', 'spare', created, 'chatHistory']);
  assert.deepEqual(saved.prompt_order[1], { character_id: 5, order: ['note', 'main'].map(identifier => ({ identifier, enabled: true })) }, 'Other characters keep their own order');
  assert(!saved.prompts.some(p => p.identifier === copy), 'Deleted prompt is removed from the file');
  assert.deepEqual(errors, []);
  console.log('PASS prompt manager: insert below selection, drag in/out/within both lists, arrows, keyboard, duplicate, delete, remove, multi-select moves, saved');
} finally {
  await browser?.close();
  const exited = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  if (child.exitCode === null) child.kill();
  await exited; cleanupFixture(fixture);
}
