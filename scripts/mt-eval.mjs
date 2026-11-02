#!/usr/bin/env node
/**
 * mt-eval: run JavaScript inside a read-only copy of the myTavern page (the play-test sandbox: every
 * write is kept in memory, nothing reaches the data) and print what it returns. For AI tools' shell
 * commands, where Tavern Helper, MVU, EJS and the prompt assembly only exist in the page.
 *
 *   mt-eval [options] <file.js>          mt-eval [options] -e '<code>'
 *
 * The code is the body of an async function with
 *   ctx      SillyTavern.getContext()          TH       the Tavern Helper functions
 *   sandbox  start({greeting, variables}) / preview(input) / send(input) of the sandbox (send is a real AI request)
 *   print    print(...values): a line of output
 * and `return` prints its value (JSON for objects).
 *
 * Options:
 *   --card <name|avatar>   open the sandbox for this character card (its scripts, regexes, world books); characters/<card> works too
 *   --preset <name>        the preset (default: the one in use)
 *   --connection <name>    the API connection profile (default: the one in use)
 *   --worldbook <name>     a global world book to play with, besides the card's own (repeat for more; default none)
 *   --start                open the card's chat first (greeting 0), as sandbox.start() does
 *   --greeting <n>         the greeting to start with (implies --start)
 *   --vars <file>          YAML or JSON merged into the greeting's variables (implies --start)
 *   --width <px> --height <px>   the page size (default 1280x900)
 *   --shot <file.png>      screenshot after the code runs: the page, or --selector's first element
 *   --selector <css>       e.g. '#chat .mes:last-child iframe'
 *   --timeout <seconds>    for the whole run (default 120)
 * Needs MYTAVERN_URL (and MYTAVERN_AUTH when myTavern has a password), set for shell commands, and
 * Chrome or Edge (MYTAVERN_BROWSER to name another Chromium).
 */
import fs from 'node:fs';
import path from 'node:path';

const usage = () => { console.error('usage: mt-eval [--card <card>] [--preset <name>] [--connection <name>] [--worldbook <name>]... [--start] [--vars <file>] [--shot <png> [--selector <css>]] (<file.js> | -e <code>)'); process.exit(2); };
const args = process.argv.slice(2);
const opt = {};
let code;
for (let i = 0; i < args.length; i++) {
  const a = args[i];
  const value = () => (i + 1 < args.length ? args[++i] : usage());
  if (a === '-e' || a === '--eval') code = value();
  else if (a === '--start') opt.start = true;
  else if (a === '--worldbook') (opt.worldbook ??= []).push(value().replace(/^worldbooks\//, '').replace(/\/+$/, ''));
  else if (a.startsWith('--')) opt[a.slice(2)] = value();
  else if (code === undefined) code = fs.readFileSync(a, 'utf8');
  else usage();
}
if (code === undefined) usage();

const base = (process.env.MYTAVERN_URL || 'http://127.0.0.1:8100').replace(/\/$/, '');
const [user, ...pass] = (process.env.MYTAVERN_AUTH || '').split(':');
const auth = user ? { username: user, password: pass.join(':') } : undefined;
const headers = auth ? { Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}` } : {};
const getJson = async p => {
  const res = await fetch(`${base}${p}`, { headers });
  if (!res.ok) throw new Error(`${p}: ${res.status} ${res.statusText}`);
  return res.json();
};

let chromium;
try { ({ chromium } = await import('playwright-core')); } catch {
  console.error('mt-eval needs playwright-core (npm install in the myTavern folder)');
  process.exit(1);
}
const executablePath = [process.env.MYTAVERN_BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
if (!executablePath) { console.error('mt-eval needs Chrome or Edge (or set MYTAVERN_BROWSER)'); process.exit(1); }

async function cardAvatar(name) {
  if (!name) return '';
  const cards = await getJson('/api/characters');
  // the file tree's form works too: characters/<card>/
  name = name.replace(/^characters\//, '').replace(/\/+$/, '');
  const stem = name.replace(/\.png$/i, '');
  const hit = cards.find(c => c.avatar === name || c.avatar === `${stem}.png` || c.name === name);
  if (!hit) throw new Error(`no character card "${name}"`);
  return hit.avatar;
}

function connectionId(settings, name) {
  if (!name) return settings.activeProfile ?? '';
  const profiles = (settings.profiles ?? []).filter(p => !p.draft);
  const hit = profiles.find(p => p.id === name || p.name === name) ?? profiles.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (!hit) throw new Error(`no connection "${name}"; connections: ${profiles.map(p => p.name).join(', ')}`);
  return hit.id;
}

async function variablesOf(file) {
  if (!file) return undefined;
  const text = fs.readFileSync(file, 'utf8');
  try { return JSON.parse(text); } catch { /* YAML */ }
  const { parse } = await import('yaml');
  return parse(text);
}

const timeout = (Number(opt.timeout) || 120) * 1000;
const timer = setTimeout(() => { console.error(`mt-eval: timed out after ${timeout / 1000} s`); process.exit(124); }, timeout);
const browser = await chromium.launch({ executablePath, headless: true });
let failed = false;
try {
  const avatar = await cardAvatar(opt.card);
  const settings = await getJson('/api/settings');
  const preset = opt.preset?.replace(/^presets\//, '').replace(/\/+$/, '') ?? settings.presetName ?? '';
  const connection = connectionId(settings, opt.connection);
  const context = await browser.newContext({ viewport: { width: Number(opt.width) || 1280, height: Number(opt.height) || 900 }, ...(auth ? { httpCredentials: auth } : {}) });
  const page = await context.newPage();
  page.on('pageerror', e => console.error(`[page error] ${e.message}`));
  const params = new URLSearchParams({ 'mytavern-sandbox': '1', avatar, preset, connection, safemode: '1' });
  for (const name of opt.worldbook ?? []) params.append('worldbook', name);
  await page.goto(`${base}/?${params}`);
  await page.waitForFunction(() => window.__mytavernSandbox || document.querySelector('.mt-fatal pre'), null, { timeout });
  const fatal = await page.evaluate(() => document.querySelector('.mt-fatal pre')?.textContent);
  if (fatal) throw new Error(`myTavern did not start: ${fatal}`);
  const variables = await variablesOf(opt.vars);
  if (opt.start || opt.greeting !== undefined || variables) {
    if (!avatar) throw new Error('--start, --greeting and --vars need --card');
    await page.evaluate(o => window.__mytavernSandbox.start(o), { greeting: Number(opt.greeting) || 0, ...(variables ? { variables } : {}) });
  }
  const result = await page.evaluate(async src => {
    const out = [];
    const show = v => (typeof v === 'string' ? v : (() => { try { return JSON.stringify(v, null, 2); } catch { return String(v); } })());
    const print = (...values) => { out.push(values.map(show).join(' ')); };
    try {
      const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
      const value = await new AsyncFunction('ctx', 'TH', 'sandbox', 'print', src)(window.SillyTavern.getContext(), window.TavernHelper, window.__mytavernSandbox, print);
      return { out, value: value === undefined ? undefined : show(value) };
    } catch (err) {
      return { out, error: err?.stack || String(err) };
    }
  }, code);
  if (result.out.length) console.log(result.out.join('\n'));
  if (result.value !== undefined) console.log(result.value);
  if (result.error) { console.error(result.error); failed = true; }
  if (opt.shot) {
    const file = path.resolve(opt.shot);
    if (opt.selector) await page.locator(opt.selector).first().screenshot({ path: file });
    else await page.screenshot({ path: file, fullPage: true });
    console.error(`[screenshot] ${file}`);
  }
} catch (err) {
  console.error(err?.message || String(err));
  failed = true;
} finally {
  clearTimeout(timer);
  await browser.close();
}
process.exit(failed ? 1 : 0);
