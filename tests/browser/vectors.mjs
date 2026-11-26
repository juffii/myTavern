// Vector Storage end to end: chat vectorization takes a relevant old message out of the history and
// inserts it as the extension prompt; World Info vectorization activates an entry without its keyword.
// Embeddings come from a local OpenAI-compatible stand-in (letter counts) through the "custom" source.
import path from 'node:path';
import http from 'node:http';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
const { STData } = await import('../../src/server/stdata.ts');
const { normalizeCard, normalizeWorldEntry } = await import('../../src/core/st/card.ts');
const DIR = path.resolve('data/browser-vectors');
// a fixture of its own: the browser tests run in parallel
await fs.promises.rm(DIR, { recursive: true, force: true });
const data = new STData(path.join(DIR, 'st'));
await fs.promises.mkdir(path.join(DIR, 'st'), { recursive: true });
await data.createCharacter(normalizeCard({ name: 'VectorTest', description: 'Test character.', first_mes: 'Hello.', extensions: { world: 'TestWorld' } }, 'VectorTest.png'));
await data.saveWorld('TestWorld', { entries: {
  '0': normalizeWorldEntry({ uid: 0, constant: true, position: 4, content: 'BLUE_BEFORE' }, 0),
  '1': normalizeWorldEntry({ uid: 1, key: ['dragon'], position: 0, content: 'GREEN_SNAPSHOT' }, 1),
} });
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'charDescription', marker: true }, { identifier: 'chatHistory', marker: true }],
  prompt_order: [{ character_id: 100001, order: ['main', 'charDescription', 'chatHistory'].map(identifier => ({ identifier, enabled: true })) }],
  openai_max_context: 16000, openai_max_tokens: 1000,
});

const letters = 'abcdefghijklmnopqrstuvwxyz';
const embed = text => [...letters].map(ch => [...text.toLowerCase()].filter(c => c === ch).length + 0.01);
const embedder = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    const body = JSON.parse(raw || '{}');
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: body.input.map((t, index) => ({ index, embedding: embed(t) })) }));
  });
});
await new Promise(resolve => embedder.listen(0, '127.0.0.1', resolve));
const embedUrl = `http://127.0.0.1:${embedder.address().port}/v1`;

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: path.join(DIR, 'st'), MYTAVERN_DATA_DIR: path.join(DIR, 'app'), MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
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
  const page = await browser.newPage({ viewport: { width: 1400, height: 960 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') console.log('Browser console:', m.text()); });
  try {
    const bootstrap = await fetch(`${url}/api/bootstrap`).then(r => r.json());
    assert.equal(path.resolve(bootstrap.st.dir), path.join(DIR, 'st'), 'Refusing to modify non-fixture data');
    await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ activeProfile: 'mock', permissionMode: 'allow' }) });
    await page.goto(url);
    await page.waitForFunction(() => window.SillyTavern?.getContext().characters?.length > 0);
    await page.evaluate(async embedUrl => {
      const ctx = window.SillyTavern.getContext();
      ctx.extensionSettings.vectors = {
        source: 'custom', custom_url: embedUrl, custom_model: 'letters', enabled_chats: true, protect: 2, insert: 1, query: 1, score_threshold: 0,
        template: 'Past events:\n{{text}}', position: 0, message_chunk_size: 0, enabled_world_info: true, enabled_for_all: true, max_entries: 2,
      };
      await ctx.selectCharacterById(ctx.characters.findIndex(c => c.name === 'VectorTest'));
      ctx.chat.splice(1);
    }, embedUrl);
    assert(await page.locator('#mt_vectors_settings').count(), 'settings panel is mounted');

    const send = async text => {
      const before = await page.evaluate(() => window.SillyTavern.getContext().chat.length);
      await page.locator('#send_textarea').fill(text);
      await page.locator('#send_but').click();
      await page.waitForFunction(n => window.SillyTavern.getContext().chat.length >= n + 2 && !document.body.classList.contains('mt-generating'), before);
    };
    await send('zebra zoo zebra zoo');
    await send('apple banana cherry');
    await send('kettle lamp mirror');

    // "Vectorize All" from the panel
    await page.evaluate(() => [...document.querySelectorAll('#mt_vectors_settings .menu_button')].find(b => b.textContent.includes('Vectorize All')).click());
    const file = await page.evaluate(() => window.SillyTavern.getContext().getCurrentChatId());
    const listed = async () => (await fetch(`${url}/api/vector/list`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'custom', apiUrl: embedUrl, model: 'letters', collectionId: file }) })).json();
    for (let i = 0; i < 50 && (await listed()).length < 7; i++) await new Promise(r => setTimeout(r, 200));
    assert.equal((await listed()).length, 7, 'greeting and six messages are vectorized');

    await send('zebra');
    const result = await page.evaluate(() => {
      const ctx = window.SillyTavern.getContext();
      const user = ctx.chat.findLast(m => m.is_user);
      return { inserted: ctx.extensionPrompts['3_vectors']?.value ?? '', lore: (user.extra?.mytavern?.lore ?? []).map(l => l.content) };
    });
    assert.match(result.inserted, /^Past events:\n.*zebra zoo zebra zoo/s);
    // vectorized WI: the closest entry to "zebra" by letters activates without its keyword
    assert(result.lore.includes('GREEN_SNAPSHOT'), `the green entry was force-activated: ${JSON.stringify(result.lore)}`);

    // stats mark vectorized messages
    await page.evaluate(() => [...document.querySelectorAll('#mt_vectors_settings .menu_button')].find(b => b.textContent.includes('View Stats')).click());
    await page.waitForFunction(() => document.querySelectorAll('#chat .mes.vectorized').length >= 7);

    // summaries on the extension's own connection (the offline mock source)
    await page.evaluate(() => {
      const ctx = window.SillyTavern.getContext();
      ctx.extensionSettings.vectors = { ...ctx.extensionSettings.vectors, summarize: true, summary_source: 'custom', summary_threshold: 0, summary_connection: { source: 'mock', model: 'mock', baseUrl: '', key: '' } };
    });
    await page.evaluate(() => [...document.querySelectorAll('#mt_vectors_settings .menu_button')].find(b => b.textContent.includes('Purge Vectors')).click());
    await page.locator('.popup-button-ok').click();
    for (let i = 0; i < 50 && (await listed()).length; i++) await new Promise(r => setTimeout(r, 100));
    const vectorUsage = async () => (await fetch(`${url}/api/usage`).then(r => r.json())).filter(r => r.source === 'vectors').length;
    const usageBefore = await vectorUsage();
    await page.evaluate(() => [...document.querySelectorAll('#mt_vectors_settings .menu_button')].find(b => b.textContent.includes('Vectorize All')).click());
    for (let i = 0; i < 100 && (await listed()).length < 9; i++) await new Promise(r => setTimeout(r, 200));
    const summarized = await (await fetch(`${url}/api/vector/query`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'custom', apiUrl: embedUrl, model: 'letters', collectionId: file, searchText: 'zebra', topK: 20 }) })).json();
    assert.equal(summarized.metadata.length, 9);
    assert(summarized.metadata.every(m => m.text.startsWith('（模拟回复）')), 'every message was stored as its summary');
    const summaries = await vectorUsage() - usageBefore;
    assert.equal(summaries, 9, 'summary requests are recorded as Vector Storage');

    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ vectorized: (await listed()).length, inserted: result.inserted.split('\n')[1], lore: result.lore, summaries, errors }));
  } catch (error) {
    console.log('Browser state:', await page.evaluate(() => ({ toasts: document.querySelector('#toast-container')?.textContent, chat: window.SillyTavern?.getContext().chat?.map(m => m.mes) })));
    await page.screenshot({ path: path.join(DIR, 'failure.png'), fullPage: true });
    throw error;
  }
} finally { if (browser) await browser.close(); child.kill(); embedder.close(); }
