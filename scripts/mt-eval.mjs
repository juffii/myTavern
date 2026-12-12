#!/usr/bin/env node
/**
 * mt-eval: run JavaScript in a myTavern page set up as a tool's tab (src/web/st/tab-page.ts), in a headless
 * browser, and print what it returns. The page plays a character card with a chosen preset, connection and
 * global world books; it works on the real data (its chats are saved, what scripts change is changed), and
 * only its settings and local storage stay in it. For shell commands and development, where Tavern Helper,
 * character scripts, EJS and the prompt assembly only exist in the page; Lyra uses her Eval tool instead.
 *
 *   mt-eval [options] <file.js>          mt-eval [options] -e '<code>'
 *   mt-eval --url <folder|file|port|URL> [options] -e '<code>'
 *
 * The code is the body of an async function with
 *   ctx      SillyTavern.getContext()          TH       the Tavern Helper functions (when it is installed)
 *   tab      start({ greeting, variables }) / preview(input) / send(input) of the page (send is a real AI
 *            request); start opens a new chat; variables are merged in by scope: { global, chat, message }
 *   print    print(...values): a line of output
 * and `return` prints its value (JSON for objects). Page globals (EjsTemplate, document…) are there too.
 *
 * With --url, the page is a preview instead (src/server/preview.ts): a folder or HTML file of this computer
 * (relative to where mt-eval runs), a port of this computer (5173) or a URL of it (http://localhost:5173/),
 * served by myTavern under /preview/. The code then has `preview` (the preview agent's run, click, key,
 * type, wait, waitFor) and print; what the page logged, threw and failed to load is printed to stderr.
 *
 * Options:
 *   --session <name>       keep the page open between runs: the first run with a name opens it, later runs
 *                          with the same name reuse it as it was left (the options below are then ignored),
 *                          so a play-test can go on turn by turn. It closes after 15 idle minutes.
 *   --close                with --session: close that session (no code needed)
 *   --character <name|avatar>   play this character card (its scripts, regexes, world books); characters/<name> works too
 *   --preset <name>        the preset (default: the one in use)
 *   --connection <name>    the API connection profile (default: the one in use)
 *   --worldbook <name>     a global world book to play with, besides the character card's own (repeat for more; default none)
 *   --start                open a new chat of the character first (greeting 0), as tab.start() does
 *   --greeting <n>         the greeting to start with (implies --start)
 *   --width <px> --height <px>   the page size (default 1280x900)
 *   --shot <file.png>      screenshot after the code runs: the page, or --selector's first element
 *   --selector <css>       e.g. '#chat .mes:last-child iframe'
 *   --timeout <seconds>    for the whole run (default 120)
 * Needs MYTAVERN_URL (and MYTAVERN_TOKEN with user accounts, MYTAVERN_AUTH when myTavern has a password),
 * set for shell commands, and Chrome or Edge (MYTAVERN_BROWSER to name another Chromium).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const IDLE_MS = 15 * 60_000;
const SELF = fileURLToPath(import.meta.url);
const sessionDir = path.join(process.env.MYTAVERN_DATA || path.join(os.tmpdir(), 'mytavern'), 'mt-eval');
const sessionFile = name => path.join(sessionDir, `${name.replace(/[^\w.-]/g, '_')}.json`);
const readSession = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const alive = pid => { try { process.kill(pid, 0); return true; } catch { return false; } };

let chromium;
const playwright = async () => {
  if (chromium) return chromium;
  try { ({ chromium } = await import('playwright-core')); } catch {
    console.error('mt-eval needs playwright-core (npm install in the myTavern folder)');
    process.exit(1);
  }
  return chromium;
};

/** Close a session's browser and forget it. */
async function closeSession(file) {
  const s = readSession(file);
  fs.rmSync(file, { force: true });
  if (!s) return false;
  try {
    const browser = await (await playwright()).connectOverCDP(`http://127.0.0.1:${s.port}`, { timeout: 5000 });
    const cdp = await browser.newBrowserCDPSession();
    await cdp.send('Browser.close').catch(() => {});
  } catch {
    if (s.pid && alive(s.pid)) try { process.kill(s.pid); } catch { /* gone */ }
  }
  if (s.profile) setTimeout(() => fs.rmSync(s.profile, { recursive: true, force: true }), 1000).unref?.();
  return true;
}

// ---- the watchdog: a detached process that closes an idle session ------------------------------

if (process.argv[2] === '--watchdog') {
  const file = process.argv[3];
  const tick = async () => {
    const s = readSession(file);
    if (!s || (s.pid && !alive(s.pid))) { fs.rmSync(file, { force: true }); process.exit(0); }
    if (Date.now() - s.last > IDLE_MS) { await closeSession(file); process.exit(0); }
  };
  setInterval(() => void tick(), 30_000);
  await tick();
} else {
  await main();
}

async function main() {
  const usage = () => { console.error('usage: mt-eval [--session <name> [--close]] [--url <folder|file|port|URL>] [--character <name>] [--preset <name>] [--connection <name>] [--worldbook <name>]... [--start] [--greeting <n>] [--shot <png> [--selector <css>]] (<file.js> | -e <code>)'); process.exit(2); };
  const args = process.argv.slice(2);
  const opt = {};
  let code;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    const value = () => (i + 1 < args.length ? args[++i] : usage());
    if (a === '-e' || a === '--eval') code = value();
    else if (a === '--start') opt.start = true;
    else if (a === '--close') opt.close = true;
    else if (a === '--worldbook') (opt.worldbook ??= []).push(value().replace(/^worldbooks\//, '').replace(/\/+$/, ''));
    else if (a.startsWith('--')) opt[a.slice(2)] = value();
    else if (code === undefined) code = fs.readFileSync(a, 'utf8');
    else usage();
  }
  if (opt.close) {
    if (!opt.session) usage();
    console.log((await closeSession(sessionFile(opt.session))) ? `Closed the session ${opt.session}` : `There is no session ${opt.session}`);
    process.exit(0);
  }
  if (code === undefined) usage();

  const base = (process.env.MYTAVERN_URL || 'http://127.0.0.1:8100').replace(/\/$/, '');
  const [user, ...pass] = (process.env.MYTAVERN_AUTH || '').split(':');
  const auth = user ? { username: user, password: pass.join(':') } : undefined;
  // the user's internal token (MYTAVERN_TOKEN, from myTavern's shell): this computer's requests with it are the user's
  const token = process.env.MYTAVERN_TOKEN || '';
  const authHeaders = auth ? { Authorization: `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}` } : {};
  const headers = { ...authHeaders, ...(token ? { 'X-MyTavern-Token': token } : {}) };
  /** The page's (or context's) requests to myTavern carry the token; requests to other sites never see it. */
  const sendToken = async target => {
    if (!token) return;
    const origin = new URL(base).origin;
    await target.route(url => url.origin === origin, route => route.continue({ headers: { ...route.request().headers(), 'x-mytavern-token': token } }));
  };
  const postJson = async (p, body) => {
    const res = await fetch(`${base}${p}`, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`${p}: ${json.error || `${res.status} ${res.statusText}`}`);
    return json;
  };
  const getJson = async p => {
    const res = await fetch(`${base}${p}`, { headers });
    if (!res.ok) throw new Error(`${p}: ${res.status} ${res.statusText}`);
    return res.json();
  };

  const executablePath = [process.env.MYTAVERN_BROWSER, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].find(p => p && fs.existsSync(p));
  if (!executablePath) { console.error('mt-eval needs Chrome or Edge (or set MYTAVERN_BROWSER)'); process.exit(1); }

  async function characterAvatar(name) {
    if (!name) return '';
    const characters = await getJson('/api/characters');
    // the file tree's form works too: characters/<name>/
    name = name.replace(/^characters\//, '').replace(/\/+$/, '');
    const stem = name.replace(/\.png$/i, '');
    const hit = characters.find(c => c.avatar === name || c.avatar === `${stem}.png` || c.name === name);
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

  /** The page's address for these options. */
  async function playUrl() {
    const avatar = await characterAvatar(opt.character ?? opt.card);
    const settings = await getJson('/api/settings');
    const preset = opt.preset?.replace(/^presets\//, '').replace(/\/+$/, '') ?? settings.presetName ?? '';
    const connection = connectionId(settings, opt.connection);
    const params = new URLSearchParams({ 'mytavern-tab': 'mt-eval', avatar, preset, connection, safemode: '1' });
    for (const name of opt.worldbook ?? []) params.append('worldbook', name);
    return { url: `${base}/?${params}`, avatar, preset };
  }

  /** The address of --url's preview. */
  async function previewUrl() {
    const t = String(opt.url).trim();
    if (t.startsWith('/preview/')) return `${base}${t}`;
    if (/^\d{1,5}$/.test(t)) return `${base}/preview/port/${t}/`;
    if (/^https?:\/\//i.test(t)) {
      const u = new URL(t);
      if (u.origin === new URL(base).origin) return t;
      return `${base}/preview/port/${u.port || (u.protocol === 'https:' ? '443' : '80')}${u.pathname}${u.search}${u.hash}`;
    }
    const full = path.resolve(t);
    const stat = fs.statSync(full, { throwIfNoEntry: false });
    if (!stat) throw new Error(`no such file or folder: ${full}`);
    const dir = stat.isDirectory() ? full : path.dirname(full);
    const { url } = await postJson('/api/preview', { dir: dir.replaceAll('\\', '/') });
    return `${base}${url}${stat.isDirectory() ? '' : encodeURIComponent(path.basename(full))}`;
  }

  /** Open the page and wait until it is ready (or myTavern's start-up error). */
  async function openTabPage(page, url, avatar) {
    await page.goto(url);
    await page.waitForFunction(() => window.__mytavernTab || document.querySelector('.mt-fatal pre'), null, { timeout });
    const fatal = await page.evaluate(() => document.querySelector('.mt-fatal pre')?.textContent);
    if (fatal) throw new Error(`myTavern did not start: ${fatal}`);
    if (opt.start || opt.greeting !== undefined) {
      if (!avatar) throw new Error('--start and --greeting need --character');
      await page.evaluate(o => window.__mytavernTab.start(o), { greeting: Number(opt.greeting) || 0 });
    }
  }

  const freePort = () => new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });

  /** A detached headless browser for a session, reachable over CDP; the watchdog closes it when idle. */
  async function startSession(file) {
    const port = await freePort();
    const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mytavern-mt-eval-'));
    const width = Number(opt.width) || 1280, height = Number(opt.height) || 900;
    const child = spawn(executablePath, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', `--window-size=${width},${height}`, 'about:blank'], { detached: true, stdio: 'ignore' });
    child.unref();
    for (let i = 0; i < 100; i++) {
      try { if ((await fetch(`http://127.0.0.1:${port}/json/version`)).ok) break; } catch { /* not up yet */ }
      await new Promise(r => setTimeout(r, 100));
    }
    const s = { port, pid: child.pid, profile, last: Date.now(), character: opt.character ?? opt.card ?? '', preset: opt.preset ?? '', ready: false };
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(s));
    spawn(process.execPath, [SELF, '--watchdog', file], { detached: true, stdio: 'ignore' }).unref();
    return s;
  }

  const timeout = (Number(opt.timeout) || 120) * 1000;
  const timer = setTimeout(() => { console.error(`mt-eval: timed out after ${timeout / 1000} s`); process.exit(124); }, timeout);
  const pw = await playwright();
  let browser, page, session, file;
  let failed = false;
  try {
    if (opt.session) {
      file = sessionFile(opt.session);
      session = readSession(file);
      if (session && !(session.pid && alive(session.pid))) { fs.rmSync(file, { force: true }); session = null; }
      const fresh = !session || !session.ready;
      if (!session) session = await startSession(file);
      browser = await pw.connectOverCDP(`http://127.0.0.1:${session.port}`);
      const context = browser.contexts()[0];
      page = context.pages().find(p => p.url().includes(opt.url ? '/preview/' : 'mytavern-tab')) ?? context.pages()[0] ?? await context.newPage();
      // set at every run: what a run sets goes when it disconnects
      await sendToken(page);
      if (opt.url) {
        if (fresh) {
          if (auth) await page.setExtraHTTPHeaders(authHeaders);
          await page.setViewportSize({ width: Number(opt.width) || 1280, height: Number(opt.height) || 900 });
        }
        page.on('pageerror', e => console.error(`[page error] ${e.message}`));
        const url = await previewUrl();
        if (fresh || page.url() !== url) await page.goto(url, { timeout });
        fs.writeFileSync(file, JSON.stringify({ ...session, url, ready: true, last: Date.now() }));
      } else if (fresh) {
        if (auth) await page.setExtraHTTPHeaders(authHeaders);
        await page.setViewportSize({ width: Number(opt.width) || 1280, height: Number(opt.height) || 900 });
        const { url, avatar } = await playUrl();
        page.on('pageerror', e => console.error(`[page error] ${e.message}`));
        await openTabPage(page, url, avatar);
        fs.writeFileSync(file, JSON.stringify({ ...session, ready: true, last: Date.now() }));
      } else {
        page.on('pageerror', e => console.error(`[page error] ${e.message}`));
        const asked = opt.character ?? opt.card;
        if ((asked && asked.replace(/^characters\//, '') !== session.character.replace(/^characters\//, '')) || (opt.preset && opt.preset !== session.preset)) {
          console.error(`[session] ${opt.session} plays ${session.character || 'no character card'} with ${session.preset || 'the preset in use'}; the options given were ignored (--close it to start another)`);
        }
      }
    } else {
      browser = await pw.launch({ executablePath, headless: true });
      const context = await browser.newContext({ viewport: { width: Number(opt.width) || 1280, height: Number(opt.height) || 900 }, ...(auth ? { httpCredentials: auth } : {}) });
      await sendToken(context);
      page = await context.newPage();
      page.on('pageerror', e => console.error(`[page error] ${e.message}`));
      if (opt.url) await page.goto(await previewUrl(), { timeout });
      else {
        const { url, avatar } = await playUrl();
        await openTabPage(page, url, avatar);
      }
    }
    // a preview: the agent runs the code and keeps the page's logs
    const result = opt.url ? await page.evaluate(async ([src, ms]) => {
      if (!window.__mtPreview) return { out: [], error: 'the page has no preview agent (it is not an HTML page of the preview)' };
      const r = await window.__mtPreview.run(src, ms);
      return { out: r.printed, value: r.value, error: r.error };
    }, [code, timeout]) : await page.evaluate(async src => {
      const out = [];
      const show = v => (typeof v === 'string' ? v : (() => { try { return JSON.stringify(v, null, 2); } catch { return String(v); } })());
      const print = (...values) => { out.push(values.map(show).join(' ')); };
      try {
        const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
        const value = await new AsyncFunction('ctx', 'TH', 'tab', 'print', src)(window.SillyTavern.getContext(), window.TavernHelper, window.__mytavernTab, print);
        return { out, value: value === undefined ? undefined : show(value) };
      } catch (err) {
        return { out, error: err?.stack || String(err) };
      }
    }, code);
    if (result.out.length) console.log(result.out.join('\n'));
    if (result.value !== undefined) console.log(result.value);
    if (result.error) { console.error(result.error); failed = true; }
    if (opt.url) {
      const logs = await page.evaluate(() => window.__mtPreview?.take() ?? []).catch(() => []);
      for (const l of logs) console.error(`[${l.kind}] ${l.text}`);
    }
    if (opt.shot) {
      const shot = path.resolve(opt.shot);
      if (opt.selector) await page.locator(opt.selector).first().screenshot({ path: shot });
      else await page.screenshot({ path: shot, fullPage: true });
      console.error(`[screenshot] ${shot}`);
    }
  } catch (err) {
    console.error(err?.message || String(err));
    failed = true;
  } finally {
    clearTimeout(timer);
    if (session && file) {
      const s = readSession(file);
      if (s) fs.writeFileSync(file, JSON.stringify({ ...s, last: Date.now() }));
    }
    // a session's browser stays open: only this connection ends
    await browser?.close().catch(() => {});
  }
  process.exit(failed ? 1 : 0);
}
