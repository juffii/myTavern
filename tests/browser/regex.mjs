import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { Library } from '../../src/server/library.ts';
import { normalizeCard } from '../../src/core/st/card.ts';
import { normalizeRegexScript } from '../../src/core/regex.ts';

const fixture = path.resolve('data/browser-regex');
const stDir = path.join(fixture, 'st');
fs.mkdirSync(stDir, { recursive: true });
// the server's view: myTavern's own data over SillyTavern's directory
const data = new Library(path.join(fixture, 'app', 'library'), undefined, stDir);
if (!(await data.listCharacters()).length) await data.createCharacter(normalizeCard({ name: 'RegexTest', first_mes: 'Hello.' }, 'RegexTest.png'));
await data.savePreset('Default', { prompts: [], prompt_order: [], openai_max_context: 16000, openai_max_tokens: 1000 });
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(fixture, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser, page;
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
  assert.equal(path.resolve(bootstrap.st.dir), stDir, 'Only fixture data may be modified');
  const avatar = bootstrap.characters.find(c => c.name === 'RegexTest').avatar;
  const script = (id, patch = {}) => normalizeRegexScript({ id, scriptName: id, findRegex: '/Hello/g', replaceString: 'Welcome', placement: [2], markdownOnly: true, ...patch });
  await fetch(`${url}/api/settings`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ regex: [script('display'), script('disabled', { disabled: true }), script('prompt', { markdownOnly: false, promptOnly: true })],
      allowedRegex: [], allowedPresetRegex: ['Default'], presetName: 'Default', extensionSettings: { regex_presets: [], variables: { global: {} } }, activeProfile: 'mock', permissionMode: 'allow' }),
  }).then(r => r.json());
  const character = await data.getCharacter(avatar);
  character.data.extensions.regex_scripts = [];
  await data.saveCharacter(avatar, character);
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  if (!executablePath) throw new Error('Set BROWSER_EXECUTABLE to an installed Chromium browser');
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1458, height: 1100 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'RegexTest')));
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.locator('#regex_container > .inline-drawer > .inline-drawer-toggle').click();
  const panel = page.locator('.mt-regex-panel');
  const idle = () => page.waitForFunction(() => document.querySelector('.mt-regex-panel')?.getAttribute('aria-busy') === 'false');
  const settled = () => page.waitForFunction(() => {
    const el = document.querySelector('#rm_extensions_block');
    return el.getAnimations({ subtree: true }).every(a => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity)
      && !window.jQuery(el).find('*').addBack().is(':animated');
  });
  const row = id => panel.locator(`[data-regex-id="${id}"]`);
  await idle();
  await page.waitForFunction(() => document.querySelector('#rm_extensions_block').getBoundingClientRect().height > 300);
  await settled();
  assert((await page.locator('#chat').innerText()).includes('Welcome'), 'Display regex updates rendered chat');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chat[0].mes), 'Hello.');
  // ST colors, borders, radii, button padding and typography must be inherited.
  const nativeStyle = await page.evaluate(() => {
    const reference = document.createElement('div'); reference.className = 'regex_settings';
    reference.innerHTML = '<div class="regex-script-label flex-container flexnowrap"><div class="regex_script_name flex1">ST reference</div><div class="menu_button"><i class="fa-solid fa-pencil"></i></div></div>';
    document.querySelector('.mt-regex-panel').parentElement.append(reference);
    const properties = ['borderRadius', 'borderColor', 'paddingTop', 'paddingRight', 'backgroundColor', 'fontSize'];
    const read = el => Object.fromEntries(properties.map(p => [p, getComputedStyle(el)[p]]));
    const result = { actualRow: read(document.querySelector('.mt-regex-row .regex-script-label')), referenceRow: read(reference.firstChild), actualButton: read(document.querySelector('.mt-regex-row .menu_button')), referenceButton: read(reference.querySelector('.menu_button')) };
    reference.remove(); return result;
  });
  assert.deepEqual(nativeStyle.actualRow, nativeStyle.referenceRow);
  assert.deepEqual(nativeStyle.actualButton, nativeStyle.referenceButton);
  await page.screenshot({ path: path.join(fixture, 'panel.png'), fullPage: true });
  // Editor preview uses real captures and trim handling with isolated variable writes.
  await page.locator('#open_regex_editor').click();
  const modal = page.locator('.mt-modal');
  await modal.getByLabel('Script Name', { exact: true }).fill('captures');
  await modal.getByLabel('Find Regex', { exact: true }).fill('/(?<word>hello)-(world)/g');
  await modal.getByLabel('Replace With', { exact: true }).fill('$<word>|$2|{{setvar::regex_preview::yes}}{{getvar::regex_preview}}');
  await modal.getByLabel('Trim Out (one per line)', { exact: true }).fill('lo');
  await modal.getByLabel('Test text', { exact: true }).fill('hello-world');
  assert.equal(await modal.getByLabel('Test result', { exact: true }).inputValue(), 'hel|world|yes');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().chatMetadata.variables?.regex_preview), undefined);
  await modal.getByLabel('Only Format Display', { exact: true }).check();
  await modal.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForSelector('.mt-modal', { state: 'detached' }); await idle();
  const saved = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  const captureId = saved.settings.regex.find(s => s.scriptName === 'captures').id;
  assert(captureId);
  // Save switch preset, change order/toggles, reapply and verify persistence.
  await page.locator('#regex_preset_create').click();
  await page.locator('dialog.popup .popup-input').fill('Snapshot');
  await page.locator('dialog.popup .popup-button-ok').click(); await idle();
  await row('display').getByRole('switch').click(); await idle();
  await row(captureId).locator('.drag-handle').press('ArrowUp'); await idle();
  assert((await page.locator('#regex_presets_block').innerText()).includes('Modified'));
  await page.locator('#regex_preset_apply').click(); await idle();
  assert.equal(await row('display').getByRole('switch').getAttribute('aria-checked'), 'true');
  assert(!(await page.locator('#regex_presets_block').innerText()).includes('Modified'));
  // Batch disable/enable, then move to preset and verify destination file.
  await page.locator('#regex_bulk_edit').click();
  await row(captureId).getByRole('checkbox').check();
  await panel.locator('.mt-regex-bulk').getByRole('button', { name: 'Disable', exact: true }).click(); await idle();
  assert.equal(await row(captureId).getByRole('switch').getAttribute('aria-checked'), 'false');
  await panel.locator('.mt-regex-bulk').getByRole('button', { name: 'Enable', exact: true }).click(); await idle();
  await panel.locator('.mt-regex-bulk').getByRole('button', { name: 'Move to Preset Scripts', exact: true }).click(); await idle();
  assert.equal(await panel.locator('#saved_preset_scripts [data-regex-id]').count(), 1);
  const storedPreset = await fetch(`${url}/api/presets/Default`).then(r => r.json());
  assert.equal(storedPreset.extensions.regex_scripts[0].id, captureId);
  await page.locator('#regex_bulk_edit').click();
  // Export and import scripts; IDs must be unique and invalid files must be rejected.
  await row(captureId).getByRole('button', { name: 'More actions for captures', exact: true }).click();
  const downloadEvent = page.waitForEvent('download');
  await row(captureId).getByRole('button', { name: 'Export', exact: true }).click();
  const exported = await downloadEvent; const exportPath = path.join(fixture, 'export.json'); await exported.saveAs(exportPath);
  assert.equal(JSON.parse(fs.readFileSync(exportPath, 'utf8')).id, captureId);
  await page.locator('#import_regex').click();
  const chooserEvent = page.waitForEvent('filechooser');
  await modal.getByRole('button', { name: 'Choose JSON files' }).click();
  await (await chooserEvent).setFiles(exportPath); await idle();
  const imported = await fetch(`${url}/api/bootstrap`).then(r => r.json()).then(b => b.settings.regex.find(s => s.scriptName === 'captures'));
  assert(imported.id !== captureId);
  const beforeInvalid = await panel.locator('#saved_regex_scripts [data-regex-id]').count();
  await page.locator('#import_regex').click();
  const invalidChooser = page.waitForEvent('filechooser');
  await modal.getByRole('button', { name: 'Choose JSON files' }).click();
  await (await invalidChooser).setFiles({ name: 'invalid.json', mimeType: 'application/json', buffer: Buffer.from('[null]') }); await idle();
  assert.equal(await panel.locator('#saved_regex_scripts [data-regex-id]').count(), beforeInvalid);
  await page.locator('#import_regex').click();
  const cancelledChooser = page.waitForEvent('filechooser');
  await modal.getByRole('button', { name: 'Choose JSON files' }).click(); await cancelledChooser;
  await page.evaluate(() => document.querySelector('body > input[type="file"]').dispatchEvent(new Event('cancel'))); await idle();
  assert.equal(await page.locator('body > input[type="file"]').count(), 0);
  // Move a script to the card and confirm scope permissions remain independent.
  await row(imported.id).getByRole('button', { name: 'More actions for captures', exact: true }).click();
  await row(imported.id).getByRole('button', { name: 'Move to Scoped Scripts', exact: true }).click(); await idle();
  assert.equal(await page.getByRole('switch', { name: 'Allow Scoped Scripts to run', exact: true }).getAttribute('aria-checked'), 'false');
  await page.getByRole('switch', { name: 'Allow Scoped Scripts to run', exact: true }).click(); await idle();
  assert.equal((await data.getCharacter(avatar)).data.extensions.regex_scripts[0].id, imported.id);
  assert.equal(await page.locator('#scoped_scripts_block').evaluate(el => getComputedStyle(el).opacity), '1');
  // Debugger exposes skips and shares stage/depth rules with execution.
  await page.locator('#open_regex_debugger').click();
  await modal.getByLabel('Input text', { exact: true }).fill('Hello.');
  await modal.getByRole('button', { name: 'Run test', exact: true }).click();
  assert.equal(await modal.getByLabel('Final result', { exact: true }).inputValue(), 'Welcome.');
  assert((await modal.innerText()).includes('Script is disabled'));
  assert((await modal.innerText()).includes('Doesn\'t apply to this stage'));
  await page.screenshot({ path: path.join(fixture, 'debugger.png'), fullPage: true });
  await page.keyboard.press('Escape');
  // Refresh restores saved global, preset and character scripts and switch presets.
  await page.reload();
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
  await page.evaluate(() => window.SillyTavern.getContext().selectCharacterById(window.SillyTavern.getContext().characters.findIndex(c => c.name === 'RegexTest')));
  await page.locator('#extensions-settings-button .drawer-toggle').click();
  await page.locator('#regex_container > .inline-drawer > .inline-drawer-toggle').click();
  await settled();
  assert.equal(await row(captureId).count(), 1);
  assert.equal(await row(imported.id).count(), 1);
  assert.equal(await page.locator('#regex_presets option:checked').innerText(), 'Snapshot');
  await page.setViewportSize({ width: 390, height: 844 });
  await settled();
  await page.screenshot({ path: path.join(fixture, 'mobile.png'), fullPage: true });
  assert(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Regex panel does not overflow on mobile');
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ regex: 'editor, preview isolation, ST style metrics, presets, ordering, batch, export/import, scope moves, debugger, reload, mobile', errors }));
} catch (error) {
  if (page) {
    console.log('Regex browser state:', await page.evaluate(() => ({ modal: document.querySelector('.mt-modal')?.textContent, drawer: document.querySelector('#rm_extensions_block')?.outerHTML.slice(0, 1300) })));
    await page.screenshot({ path: path.join(fixture, 'failure.png'), fullPage: true });
  }
  throw error;
} finally { if (browser) await browser.close(); child.kill(); }
