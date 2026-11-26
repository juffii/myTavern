/**
 * getContext() surface parity: every key SillyTavern's context exposes exists here, so extensions that
 * read them find something (the list is tests/st-context-keys.json, taken from ST's st-context.js).
 * Presence is not behaviour: this guards the shape, the per-API tests guard the rest.
 */
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright-core';
const { prepareFixture } = await import('./prepare.ts');
const { stDir, appDir } = await prepareFixture('data/browser-st-context');
const expected = JSON.parse(fs.readFileSync(path.resolve('tests/st-context-keys.json'), 'utf8'));

const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], {
  windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, ST_DATA_DIR: stDir, MYTAVERN_DATA_DIR: appDir, MYTAVERN_PORT: '0', MYTAVERN_AUTH: 'off' },
});
child.stderr.on('data', d => process.stderr.write('[server] ' + d));
let browser;
try {
  const url = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('startup timed out')), 30000);
    child.once('exit', code => reject(Error('server exited ' + code)));
    child.stdout.on('data', b => { const m = String(b).match(/server on (http:\/\/[^\s]+)/); if (m) { clearTimeout(timer); resolve(m[1]); } });
  });
  const executablePath = process.env.BROWSER_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium'].find(p => fs.existsSync(p));
  assert(executablePath, 'A Chromium browser is required');
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  await page.goto(url);
  await page.waitForFunction(() => window.SillyTavern?.getContext()?.characters?.length > 0, null, { timeout: 30000 });
  await page.evaluate(async () => {
    const ctx = window.SillyTavern.getContext();
    await ctx.selectCharacterById(0);
  });
  await page.waitForFunction(() => window.SillyTavern.getContext().chat?.length > 0, null, { timeout: 30000 });

  const report = await page.evaluate(keys => {
    const ctx = window.SillyTavern.getContext();
    const missing = keys.filter(k => !(k in ctx));
    const undefinedValues = keys.filter(k => k in ctx && ctx[k] === undefined);
    const api = ['generate', 'sendStreamingRequest', 'sendGenerationRequest', 'stopGeneration', 'getCurrentChatId', 'saveChat', 'openCharacterChat', 'selectCharacterById', 'getTextTokens', 'getTokenCountAsync', 'setExtensionPrompt', 'executeSlashCommandsWithOptions', 'registerFunctionTool', 'unregisterFunctionTool', 'isToolCallingSupported', 'canPerformToolCalls', 'generateQuietPrompt', 'generateRaw', 'generateRawData', 'getPresetManager', 'messageFormatting', 'substituteParams', 'addOneMessage', 'deleteMessage', 'saveMetadata'];
    const nonFunctions = api.filter(k => typeof ctx[k] !== 'function');
    return { missing, undefinedValues, nonFunctions, count: Object.keys(ctx).length };
  }, expected);

  assert.deepEqual(report.missing, [], 'every ST context key exists');
  assert.deepEqual(report.undefinedValues, [], 'no ST context key is left undefined');
  assert.deepEqual(report.nonFunctions, [], 'the API-shaped keys are functions');
  assert(report.count >= expected.length);
  // The pieces extensions rely on at run time, not just as keys.
  const shape = await page.evaluate(() => {
    const ctx = window.SillyTavern.getContext();
    return {
      eventSourceOn: typeof ctx.eventSource?.on === 'function',
      streamingProcessor: typeof ctx.streamingProcessor === 'object' && ctx.streamingProcessor !== null,
      toolManager: typeof ctx.ToolManager?.registerFunctionTool === 'function',
      presetManager: typeof ctx.getPresetManager('openai')?.getSelectedPresetName === 'function',
      slash: typeof ctx.SlashCommandParser?.addCommandObject === 'function',
      registerTool: typeof ctx.registerFunctionTool === 'function',
      macros: typeof ctx.macros === 'object' && ctx.macros !== null,
      variables: typeof ctx.variables === 'object' && ctx.variables !== null,
    };
  });
  assert.deepEqual(shape, { eventSourceOn: true, streamingProcessor: true, toolManager: true, presetManager: true, slash: true, registerTool: true, macros: true, variables: true });
  assert.deepEqual(errors, []);
  console.log(`getContext parity: all ${expected.length} ST keys exist (context has ${report.count}).`);
} finally {
  await browser?.close();
  const stopped = child.exitCode === null ? once(child, 'exit') : Promise.resolve();
  child.kill();
  await stopped;
}
