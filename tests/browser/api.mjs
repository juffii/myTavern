import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
import { STData } from '../../src/server/stdata.ts';
import { normalizeCard } from '../../src/core/st/card.ts';

const root = path.resolve(`data/browser-api/run-${Date.now()}`);
const stDir = path.join(root, 'st'); fs.mkdirSync(stDir, { recursive: true });
const data = new STData(stDir);
await data.createCharacter(normalizeCard({ name: 'ApiTest', first_mes: 'Hello.' }, 'ApiTest.png'));
await data.savePreset('Default', { prompts: [], prompt_order: [], openai_max_context: 16000, openai_max_tokens: 1000 });
const requests = [];
const upstream = http.createServer(async (req, res) => {
  let body = ''; for await (const chunk of req) body += chunk;
  requests.push({ url: req.url, authorization: req.headers.authorization, headers: req.headers, body: body ? JSON.parse(body) : null });
  res.setHeader('Content-Type', 'application/json');
  if (req.url.startsWith('/slow')) {
    const timer = setTimeout(() => res.end(JSON.stringify({ data: [{ id: 'stale-model' }] })), 1500);
    timer.unref(); return;
  }
  if (req.url.startsWith('/nomodel') && req.url.endsWith('/models')) { res.statusCode = 404; res.end('{}'); return; }
  if (req.url.endsWith('/models')) { res.end(JSON.stringify({ data: [{ id: 'model-b' }, { id: 'model-a' }, { id: 'model-a' }] })); return; }
  res.end(JSON.stringify({ choices: [{ message: { content: req.url.startsWith('/empty') ? '' : 'Hello from fixture' }, finish_reason: 'stop' }] }));
});
await new Promise(resolve => upstream.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${upstream.address().port}`;
// myTavern imports no connections from SillyTavern: start from an unsaved custom connection of its own
fs.mkdirSync(path.join(root, 'app', 'default-user'), { recursive: true });
fs.writeFileSync(path.join(root, 'app', 'default-user', 'settings.json'), JSON.stringify({ version: 2, connectionUiVersion: 2, activeProfile: 'fixture', profiles: [
  { id: 'fixture', name: 'Fixture', provider: 'openai', source: 'custom', baseUrl: `${base}/good`, model: 'model-b', toolMode: 'native', postProcessing: 'none' },
  { id: 'mock', name: 'Mock (offline test)', provider: 'mock', source: 'mock', baseUrl: '', model: 'mock', toolMode: 'native', postProcessing: 'none' },
] }));
const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: path.join(root, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
let browser, page;
try {
  const url = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Server startup timed out')), 15000);
    child.once('error', reject); child.once('exit', code => { clearTimeout(timeout); reject(new Error(`Server exited ${code}`)); });
    child.stdout.on('data', buffer => { const match = String(buffer).match(/server on (http:\/\/[^\s]+)/); if (match) { clearTimeout(timeout); resolve(match[1]); } });
  });
  const settings = () => fetch(`${url}/api/settings`).then(r => r.json());
  const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
  assert.equal(path.resolve(bootstrap.st.dir), stDir, 'Only fixture data may be changed');
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  await page.addInitScript(() => localStorage.setItem('language', 'en'));
  const errors = []; page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url); await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length > 0);
  if (!(await page.locator('#rm_api_block').getAttribute('class')).includes('openDrawer')) await page.locator('#API-status-top').click();
  await page.locator('#custom_model_id').waitFor({ state: 'visible' });
  const connected = () => page.waitForFunction(() => document.querySelector('.online_status_indicator')?.classList.contains('success') && !document.querySelector('.api_loading'));
  const idle = () => page.waitForFunction(() => !document.querySelector('#connection_profile_spinner'));
  const closePopup = async () => {
    const dialog = page.locator('dialog[open]').last(); const id = await dialog.getAttribute('data-id');
    await dialog.locator('.popup-button-ok').click();
    await page.waitForFunction(id => !document.querySelector(`dialog[data-id="${id}"]`), id);
  };
  const create = async name => {
    await page.locator('#create_connection_profile').click();
    await page.locator('dialog[open] .popup-input').fill(name); await closePopup(); await idle();
    return page.locator('#connection_profiles').inputValue();
  };
  assert.equal(await page.locator('#connection_profiles option[value=""]').count(), 1);
  await page.locator('#api_key_custom').fill('fixture-key-one');
  await page.locator('#custom_model_id').fill('model-b');
  assert.equal(await page.locator('#api_key_custom').inputValue(), 'fixture-key-one', 'Blur keeps the draft key until Connect');
  await page.locator('.manage-api-keys:not([data-key])').click();
  await page.locator('dialog[open] .secretKeyManager').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.secretKeyManagerItem').count(), 0, 'Opening the key manager never saves or deletes keys');
  await closePopup();
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(await page.locator('#api_key_custom').inputValue(), '');
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-key-one');
  assert.deepEqual(await page.locator('#model_custom_select option').evaluateAll(options => options.map(o => o.value)), ['model-a', 'model-b']);
  await page.locator('#model_custom_select').selectOption('model-a');
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a');
  await page.locator('#update_connection_profile').click(); await idle();
  const originalId = await page.locator('#connection_profiles').inputValue();
  await page.locator('#custom_model_id').fill('unsaved-model');
  assert((await page.locator('#connection_profiles option:checked').innerText()).endsWith('*'));
  // a settings save: whole (/api/settings) or as changes (/api/settings/changes), each with a query
  const SETTINGS_SAVE = /\/api\/settings(\/changes)?(\?|$)/;
  const isSettingsSave = r => SETTINGS_SAVE.test(r.url()) && r.method() === 'PATCH';
  await page.route(SETTINGS_SAVE, async route => {
    if (isSettingsSave(route.request()) && route.request().postData()?.includes('slow-first')) {
      const response = await route.fetch(); await new Promise(resolve => setTimeout(resolve, 700));
      await route.fulfill({ response });
    } else await route.continue();
  });
  const firstWrite = page.waitForRequest(r => isSettingsSave(r) && r.postData()?.includes('slow-first'));
  await page.locator('#custom_model_id').fill('slow-first'); await firstWrite;
  await page.locator('#custom_model_id').fill('rapid-last');
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'rapid-last', 'A delayed save response cannot replace a newer edit');
  assert.equal((await settings()).profiles.find(p => p.id === originalId).model, 'rapid-last');
  await page.unroute(SETTINGS_SAVE);
  await page.locator('#reload_connection_profile').click(); await idle(); await connected();
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a');
  const copyId = await create('Alpha');
  assert((await settings()).profiles.find(p => p.id === copyId).hasKey, 'New profiles preserve their selected key');
  await page.locator('#connection_profiles').selectOption(''); await idle();
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a', '<None> preserves the live connection');
  assert(await page.locator('#update_connection_profile').isDisabled());
  await page.locator('#chat_completion_source').selectOption('openai');
  assert.equal(await page.locator('#api_key_openai').inputValue(), '');
  assert((await page.locator('#api_key_openai').getAttribute('placeholder')).includes('Missing'));
  await page.locator('.mt-api-drawer-toggle').click();
  await page.locator('#openai_reverse_proxy').fill(`${base}/good`);
  assert.equal(await page.locator('#openai_reverse_proxy').inputValue(), `${base}/good`, 'Proxy text is editable immediately');
  await page.locator('#api_key_openai').fill('fixture-openai-key');
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-openai-key');
  await page.locator('#openai_proxy_password').fill('fixture-proxy-password');
  assert.equal(await page.locator('#openai_proxy_password').getAttribute('type'), 'password');
  await page.locator('#openai_proxy_password_show').click();
  assert.equal(await page.locator('#openai_proxy_password').getAttribute('type'), 'text');
  await page.locator('#openai_reverse_proxy_name').fill('Fixture Proxy');
  await page.locator('#save_proxy').click();
  await page.waitForFunction(() => document.querySelector('#openai_proxy_preset')?.value && document.querySelector('#openai_proxy_password')?.value === '');
  const proxyId = await page.locator('#openai_proxy_preset').inputValue();
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-proxy-password', 'Proxy passwords replace the provider key');
  await page.locator('#openai_proxy_preset').selectOption('none');
  assert.equal(await page.locator('#openai_reverse_proxy').inputValue(), '');
  await page.locator('#openai_proxy_preset').selectOption(proxyId);
  assert.equal(await page.locator('#openai_reverse_proxy').inputValue(), `${base}/good`);
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-proxy-password');
  await page.locator('#delete_proxy').click(); await closePopup();
  await page.waitForFunction(() => document.querySelector('#openai_proxy_preset')?.value === 'none');
  assert(!(await settings()).proxyPresets.some(p => p.id === proxyId));
  await page.locator('#openai_reverse_proxy').fill(`${base}/nomodel`);
  await page.locator('#api_button_openai').click();
  await page.waitForFunction(() => !document.querySelector('.api_loading'));
  assert(!(await page.locator('.online_status_indicator').getAttribute('class')).includes('success'));
  await page.locator('#openai_bypass_status_check').check();
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(await page.locator('.online_status_text').innerText(), 'Status check bypassed');
  await page.locator('#chat_completion_source').selectOption('custom');
  assert.equal(await page.locator('#custom_api_url_text').inputValue(), `${base}/good`);
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a');
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-key-one', 'Source switches restore the correct key');
  const draftId = (await settings()).activeProfile;
  const staleKey = await fetch(`${url}/api/profiles/${draftId}/key`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'wrong-source-key', source: 'openai' }) });
  assert.equal(staleKey.status, 409, 'A key submitted for a previous source cannot change the current source credential');
  await page.locator('.manage-api-keys:not([data-key])').click();
  await page.locator('dialog[open] .secretKeyManager').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.secretKeyManagerItem').count(), 1);
  await page.locator('.secretKeyManagerItem button[title="Delete"]').click();
  await page.locator('dialog[open] .popup-button-cancel').last().click();
  await page.waitForFunction(() => document.querySelectorAll('dialog[open]').length === 1);
  assert.equal(await page.locator('.secretKeyManagerItem').count(), 1, 'Cancelling key deletion keeps the key');
  await closePopup();

  await page.locator('#customize_additional_parameters').click();
  await page.locator('#custom_include_body').fill('temperature: 0.25\nfixture: yes');
  await page.locator('#custom_include_headers').fill('X-Fixture: api-panel');
  await page.locator('#custom_exclude_body').fill('- max_tokens');
  await closePopup();
  await page.locator('#test_api_button').click(); await connected();
  assert.equal(requests.at(-1).headers['x-fixture'], 'api-panel');
  assert.equal(requests.at(-1).body.temperature, 0.25);
  assert(!('max_tokens' in requests.at(-1).body));
  await page.locator('#custom_api_url_text').fill(`${base}/nomodel`);
  await page.locator('#api_button_openai').click(); await connected();
  assert.equal(await page.locator('.online_status_text').innerText(), 'Status check bypassed');
  await page.locator('#test_api_button').click(); await connected();
  await page.locator('#custom_api_url_text').fill(`${base}/empty`);
  await page.locator('#test_api_button').click();
  await page.waitForFunction(() => !document.querySelector('.api_loading'));
  assert(!(await page.locator('.online_status_indicator').getAttribute('class')).includes('success'), 'An empty completion is not a successful test');
  await page.locator('#custom_api_url_text').fill(`${base}/slow`);
  await page.locator('#api_button_openai').click();
  await page.locator('.api_loading').waitFor({ state: 'visible' });
  await page.locator('.api_loading').click();
  await page.locator('#custom_api_url_text').fill(`${base}/good`);
  await page.locator('#api_button_openai').click(); await connected();
  await page.waitForTimeout(1700);
  assert(!(await page.locator('#model_custom_select').innerText()).includes('stale-model'), 'Cancelled requests cannot replace the current model list');
  await page.locator('#connection_profiles').selectOption(copyId); await idle(); await connected();
  await page.locator('#delete_connection_profile').click(); await closePopup(); await idle();
  assert.equal(await page.locator('#connection_profiles').inputValue(), '');
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a', 'Deleting a profile preserves current connection settings');
  assert(!(await settings()).profiles.some(p => p.id === copyId));
  await page.locator('#connection_profiles').selectOption(originalId); await idle(); await connected();
  await page.locator('.manage-api-keys:not([data-key])').click(); await page.locator('dialog[open] .secretKeyManager').waitFor({ state: 'visible' });
  await page.locator('.secretKeyManagerActions button').click();
  await page.locator('dialog[open] .popup-input').last().fill('fixture-second-key');
  await page.locator('dialog[open] #newSecretLabel').fill('Second Key'); await closePopup();
  await page.waitForFunction(() => document.querySelector('.secretKeyManagerList')?.textContent.includes('Second Key'));
  await closePopup();
  await page.locator('#reload_connection_profile').click(); await idle(); await connected();
  // the reload reconnects after the profile's spinner is gone: the status still shows the earlier connection
  // until then, so the request with the restored key is waited for rather than read at once
  for (let i = 0; i < 100 && requests.at(-1).authorization !== 'Bearer fixture-key-one'; i++) await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(requests.at(-1).authorization, 'Bearer fixture-key-one', 'Reload restores the credential recorded in the profile');
  await page.locator('#auto-connect-checkbox').check();
  await page.waitForResponse(r => isSettingsSave(r.request()));
  await page.reload(); await connected();
  if (!(await page.locator('#rm_api_block').getAttribute('class')).includes('openDrawer')) await page.locator('#API-status-top').click();
  const settled = () => page.waitForFunction(() => {
    const drawer = document.querySelector('#rm_api_block');
    return drawer.classList.contains('openDrawer') && drawer.getBoundingClientRect().height > 450 && drawer.getAnimations({ subtree: true }).every(a => a.playState !== 'running' || a.effect?.getComputedTiming().endTime === Infinity);
  });
  await settled();
  assert.equal(await page.locator('#custom_model_id').inputValue(), 'model-a');
  await page.screenshot({ path: path.join(root, 'api-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await settled();
  await page.screenshot({ path: path.join(root, 'api-mobile.png'), fullPage: true });
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'The mobile drawer must not overflow horizontally');
  assert.deepEqual(errors, []);
  assert(!(JSON.stringify(await settings())).includes('fixture-key-one'), 'Public settings never expose secret values');
  assert.equal(await page.evaluate(() => window.SillyTavern.getContext().onlineStatus), 'Valid');
  // A cold non-OpenAI tokenizer on a slow cloud link must not block the whole phone page.
  await data.savePreset('Default', { prompts: [{ identifier: 'phone-prompt', role: 'system', content: 'Phone prompt' }],
    prompt_order: [{ character_id: 100001, order: [{ identifier: 'phone-prompt', enabled: true }] }], openai_max_context: 16000, openai_max_tokens: 1000 });
  const phoneSettings = await settings();
  await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    autoConnect: false, activeProfile: originalId, profiles: [...phoneSettings.profiles, {
      id: 'phone-gemini', name: 'Phone Gemini', provider: 'openai', source: 'custom', baseUrl: `${base}/good`, model: 'gemini-2.5-pro',
    }, {
      id: 'phone-claude', name: 'Phone Claude', provider: 'openai', source: 'custom', baseUrl: `${base}/good`, model: 'claude-sonnet-4-5',
    }],
    personas: phoneSettings.personas.map(p => ({ ...p, description: 'Phone persona' })),
  }) });
  await page.addInitScript(() => {
    window.__syncTokenizerRequests = [];
    const open = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function (method, url, async = true, ...rest) {
      if (async === false && String(url).includes('/api/tokenizers/')) window.__syncTokenizerRequests.push(String(url));
      return open.call(this, method, url, async, ...rest);
    };
  });
  let releaseTokens;
  const tokenGate = new Promise(resolve => { releaseTokens = resolve; });
  let tokenRequests = 0;
  // Gemini's tokenizer runs in the counting worker; failing its download leaves counting to the (held) server requests
  await page.route('**/api/tokenizers/gemma/model', route => route.fulfill({ status: 503, body: 'unavailable' }));
  await page.route('**/api/tokenizers/gemma/encode', async route => {
    ++tokenRequests;
    await tokenGate;
    await route.continue();
  });
  await page.reload();
  await page.waitForFunction(() => window.SillyTavern?.getContext().characters.length > 0);
  await page.locator('#API-status-top').click();
  try {
    await page.locator('#connection_profiles').selectOption('phone-gemini', { timeout: 5000 });
    await page.waitForFunction(() => document.querySelector('#custom_model_id')?.value === 'gemini-2.5-pro', null, { timeout: 5000 });
    // Token requests are still held open, yet an unrelated drawer can already be opened.
    await page.waitForFunction(() => document.querySelector('#connection_profiles')?.value === 'phone-gemini');
    // the new profile's token counts are requested (and held open) before the drawer is opened
    for (let i = 0; i < 100 && !tokenRequests; i++) await page.waitForTimeout(50);
    assert(tokenRequests > 0, 'The regression must exercise a cold remote tokenizer');
    await page.locator('#ai-config-button .drawer-toggle').click({ timeout: 5000 });
    assert.deepEqual(await page.evaluate(() => window.__syncTokenizerRequests), [], 'UI token counts never issue synchronous network requests');
  } finally { releaseTokens(); }
  // ST's SentencePiece message count: role and content joined, less 3; it must match the server's tokenizer exactly
  const gemmaTokens = await fetch(`${url}/api/tokenizers/gemma/encode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'system\n\nPhone prompt' }) }).then(r => r.json());
  await page.waitForFunction(expected => document.querySelector('[data-pm-identifier="phone-prompt"] .prompt_manager_prompt_tokens')?.textContent.trim() === String(expected), gemmaTokens.ids.length - 3);
  let claudeServerCounts = 0;
  await page.route('**/api/tokenizers/claude/encode', async route => { ++claudeServerCounts; await route.continue(); });
  const browserTokenizerLoad = page.waitForResponse(r => r.url().endsWith('/api/tokenizers/claude/json') && r.ok());
  await page.locator('#API-status-top').click();
  await page.locator('#connection_profiles').selectOption('phone-claude');
  await browserTokenizerLoad;
  const claudeTokens = await fetch(`${url}/api/tokenizers/claude/encode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '\n\nHuman: Phone prompt' }) }).then(r => r.json());
  await page.waitForFunction(expected => document.querySelector('[data-pm-identifier="phone-prompt"] .prompt_manager_prompt_tokens')?.textContent.trim() === String(expected), Math.max(0, claudeTokens.ids.length - 1));
  assert.equal(claudeServerCounts, 0, 'Switching to Claude loads its tokenizer in the counting worker, without server encode requests');
  // back to Gemini: the counts made once are kept (ST's token cache), no request again
  await page.unroute('**/api/tokenizers/gemma/model');
  await page.unroute('**/api/tokenizers/gemma/encode');
  let gemmaServerCounts = 0;
  await page.route('**/api/tokenizers/gemma/encode', async route => { ++gemmaServerCounts; await route.continue(); });
  await page.locator('#API-status-top').click();
  await page.locator('#connection_profiles').selectOption('phone-gemini');
  await page.waitForFunction(expected => document.querySelector('[data-pm-identifier="phone-prompt"] .prompt_manager_prompt_tokens')?.textContent.trim() === String(expected), gemmaTokens.ids.length - 3);
  assert.equal(gemmaServerCounts, 0, 'Counts made once are kept, not asked for again');
  assert.deepEqual(await page.evaluate(() => window.__syncTokenizerRequests), []);
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ checks: 'profiles, keys, source isolation, proxy, models, extra parameters, test failure, cancellation, auto-connect, mobile, cold tokenizer responsiveness', requests: requests.length, screenshots: root, errors }));
} catch (err) {
  console.error('API browser failure:', err);
  if (page) {
    await page.screenshot({ path: path.join(root, 'failure.png'), fullPage: true }).catch(() => {});
    console.error(await page.evaluate(() => ({ api: document.querySelector('#mt-api')?.textContent, toasts: document.querySelector('#toast-container')?.textContent })));
  }
  throw err;
} finally {
  if (browser) await browser.close(); child.kill(); upstream.closeAllConnections(); await new Promise(resolve => upstream.close(resolve));
}
