/**
 * Eval: JavaScript run in Lyra's tab (src/web/st/tab.ts), a myTavern page in a browser tab of its own that
 * plays a character card with a chosen preset, connection and global worldbooks. The code runs inside
 * that page, with its tab API (src/web/st/tab-api.ts) and the page's own globals.
 * With a url, it runs in the preview instead (a tab of the workbench) (src/web/st/preview.ts): a page of the chat's folders
 * or of a dev server, with the preview agent's helpers; with screenshot, in the server's headless browser,
 * which returns a picture.
 */
import { ctx, type PreviewRun, type TabOptions } from './env';
import { findCard, ToolError } from './store';
import { diskPath, workingDirectory } from './disk';
import { readPicture } from './disk-tools';

const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

const lines = (...parts: string[]) => parts.join('\n');
const nameOf = (value: unknown, root: string) => String(value ?? '').trim().replace(new RegExp(`^${root}/`), '').replace(/\/$/, '');

type OpenOptions = Partial<TabOptions> & { avatar: string; preset: string; restart?: boolean };

/**
 * The tab options from the call, the last tab's filling in what is not given; null when the call gives
 * none and the tab is open, to run in it as it is.
 */
function optionsOf(args: EvalArgs): OpenOptions | null {
  const st = ctx();
  const last = st.tab!.options();
  if (args.character === undefined && args.preset === undefined && args.connection === undefined && args.worldbooks === undefined) {
    if (!last) return null;
    if (args.restart) return { ...last, restart: true };
    // the user closed the tab: open it again as it was
    return st.tab!.window() ? null : last;
  }
  let avatar = last?.avatar;
  if (args.character !== undefined) {
    const card = findCard(nameOf(args.character, 'characters'));
    if (!card) throw new ToolError(`character card ${args.character} does not exist`);
    avatar = card.avatar;
  }
  const presets = st.getPresetManager('openai');
  const all = presets.getAllPresets();
  const preset = args.preset !== undefined ? nameOf(args.preset, 'presets') : last?.preset;
  if (!avatar || !preset) throw new ToolError(`the tab is not open: give character and preset (the preset the author plays this card with; ask them if you do not know). Presets: ${all.join(', ')}`);
  if (!all.includes(preset)) throw new ToolError(`preset ${preset} does not exist. Presets: ${all.join(', ')}`);
  if (preset === presets.getSelectedPresetName()) {
    throw new ToolError(`${preset} is the preset of this chat (Lyra's own), not one to play with. Use the preset the author plays with; ask them if you do not know. Presets: ${all.join(', ')}`);
  }
  let connection = last?.connection;
  if (args.connection !== undefined) {
    const profiles = st.extensionSettings.connectionManager?.profiles ?? [];
    const name = String(args.connection).trim();
    const hit = profiles.find(p => p.name === name) ?? profiles.find(p => p.name.toLowerCase() === name.toLowerCase());
    if (!hit) throw new ToolError(`connection ${name} does not exist. Connections: ${profiles.map(p => p.name).join(', ') || '(none)'}`);
    connection = hit.id;
  }
  let worldbooks = last?.worldbooks ?? [];
  if (args.worldbooks !== undefined) {
    worldbooks = (Array.isArray(args.worldbooks) ? args.worldbooks : [args.worldbooks]).map(w => nameOf(w, 'worldbooks')).filter(Boolean);
    for (const name of worldbooks) if (!st.worldNames.includes(name)) throw new ToolError(`worldbook ${name} does not exist`);
  }
  return { avatar, preset, connection, worldbooks, restart: args.restart };
}

/** A value as JSON, with what JSON cannot hold (cycles, DOM nodes, functions) as a short text. */
function show(value: unknown): string {
  if (typeof value === 'string') return value;
  const seen = new WeakSet<object>();
  try {
    return JSON.stringify(value, (_key, v) => {
      if (typeof v === 'function') return `[function ${v.name || 'anonymous'}]`;
      if (typeof v === 'bigint') return `${v}n`;
      if (v && typeof v === 'object') {
        if (typeof (v as any).nodeType === 'number' && typeof (v as any).nodeName === 'string') return `[${(v as any).nodeName} element]`;
        if (seen.has(v)) return '[circular]';
        seen.add(v);
      }
      return v;
    }, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

interface EvalArgs {
  code: string; character?: string; preset?: string; connection?: string; worldbooks?: string[]; restart?: boolean; timeout?: number; description?: string;
  url?: string; screenshot?: boolean; width?: number; height?: number; full_page?: boolean;
}

// ---- the preview ------------------------------------------------------------------------------------

/** where the last call ran: a call that names neither runs there again */
let lastTarget: 'tab' | 'preview' = 'tab';
const MAX_LOG_LINES = 100;

/** `url` as the preview takes it: a path on disk made absolute, a port or a URL of this computer as it is */
function previewTarget(url: string): string {
  const s = url.trim();
  if (!s || s === '.') {
    const cwd = workingDirectory();
    if (!cwd) throw new ToolError('the chat has no working directory: give url as an absolute path, a port or a URL of this computer');
    return cwd;
  }
  if (/^(https?:\/\/|\/preview\/)/i.test(s) || /^\d{1,5}$/.test(s)) return s;
  const p = diskPath(s);
  if (!p) throw new ToolError(`${url} is not on disk: give an absolute path, a path relative to the working directory, a port (5173) or a URL of this computer (http://localhost:5173/)`);
  return p;
}

function logLines(logs: Array<{ kind: string; text: string }>, label: string): string[] {
  if (!logs.length) return ['', `${label}: none.`];
  const shown = logs.slice(-MAX_LOG_LINES).map(l => `[${l.kind}] ${l.text}`);
  if (logs.length > MAX_LOG_LINES) shown.unshift(`(${logs.length - MAX_LOG_LINES} earlier lines left out)`);
  return ['', `${label}:`, ...shown];
}

function runLines(r: PreviewRun, ran: boolean): string[] {
  const out: string[] = [];
  if (r.printed.length) out.push('', 'Printed:', r.printed.join('\n'));
  if (r.value !== undefined) out.push('', 'Returned:', r.value);
  if (r.error) out.push('', r.error);
  if (ran && !r.printed.length && r.value === undefined && !r.error) out.push('', 'Done (nothing printed or returned).');
  return out;
}

const clampTimeout = (t: unknown) => Math.min(Math.max(Number(t) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);

/** with user accounts, the server's refusal of a preview to a user who is not an admin */
const PREVIEW_NOT_ADMIN = 'previews of ports on this computer, and of folders outside your own folders, are for admins only, and the myTavern account signed in is not an admin, so this account cannot open them. Preview pages in your own folders (the chat\'s scratch folder, your storage) instead, or tell the user (an admin of their myTavern can open them); do not work around it';

async function runPreview(args: EvalArgs): Promise<string | Array<Record<string, unknown>>> {
  try {
    return await previewOnce(args);
  } catch (err) {
    if (/only an admin|for admins only/.test(err instanceof Error ? err.message : String(err))) throw new ToolError(PREVIEW_NOT_ADMIN);
    throw err;
  }
}

async function previewOnce(args: EvalArgs): Promise<string | Array<Record<string, unknown>>> {
  const p = ctx().preview;
  if (!p) throw new ToolError('this version of myTavern has no preview');
  lastTarget = 'preview';
  const code = String(args.code ?? '');
  const timeout = clampTimeout(args.timeout);
  if (args.screenshot) {
    const url = args.url !== undefined ? previewTarget(String(args.url)) : undefined;
    const shot = await p.screenshot({ url, code, width: args.width, height: args.height, restart: !!args.restart, fullPage: !!args.full_page, timeout });
    const out = [`The headless browser's page on ${shot.url}. The picture is saved to ${shot.path} and attached below.`, ...runLines(shot, !!code.trim()), ...logLines(shot.logs, 'Logs since the last screenshot')];
    const picture = (await readPicture(shot.path)).find(part => part.type === 'image_url');
    return picture ? [{ type: 'text', text: out.join('\n') }, picture] : out.join('\n');
  }
  let head: string;
  if (args.url !== undefined || args.restart) {
    const target = args.url !== undefined ? previewTarget(String(args.url)) : p.url();
    if (!target) throw new ToolError('the preview is not open: give url to open it');
    const opened = await p.open(target, { reload: !!args.restart });
    head = opened.loaded ? `The preview shows ${opened.url}.` : `The preview is loading ${opened.url} (not done after 30 s).`;
  } else {
    if (!p.window()) throw new ToolError('the preview is not open: give url to open it');
    head = `In the preview: ${p.url()}.`;
  }
  const out = [head];
  if (code.trim()) out.push(...runLines(await p.run(code, timeout), true));
  out.push(...logLines(p.take(), 'Logs since the last call'));
  return out.join('\n');
}

// ---- the tab ------------------------------------------------------------------------------------

async function runEval(args: EvalArgs): Promise<string | Array<Record<string, unknown>>> {
  const st = ctx();
  const forTab = args.character !== undefined || args.preset !== undefined || args.connection !== undefined || args.worldbooks !== undefined;
  if (args.url !== undefined || args.screenshot) {
    if (forTab) throw new ToolError('url and screenshot are for a preview, character and preset for playing a character card: not both in one call');
    return runPreview(args);
  }
  if (!forTab && lastTarget === 'preview') return runPreview(args);
  if (!st.tab) throw new ToolError('this version of myTavern cannot open a tab for tools');
  const code = String(args.code ?? '');
  if (!code.trim()) throw new ToolError('code is the JavaScript to run');
  lastTarget = 'tab';
  const options = optionsOf(args);
  let win: Window | null;
  let fresh = false;
  if (options) ({ window: win, fresh } = await st.tab.open(options));
  else win = st.tab.window();
  if (!win) throw new ToolError('the tab is not open: give character and preset');
  const open = st.tab.options()!;
  const card = st.characters.find(c => c.avatar === open.avatar)?.name ?? open.avatar;
  const head = `${fresh ? 'Opened the tab' : 'In the tab'}: ${card} with the preset ${open.preset}${open.worldbooks.length ? `, global worldbooks ${open.worldbooks.join(', ')}` : ''}.`;

  const w = win as any;
  let fn: (...a: unknown[]) => Promise<unknown>;
  try {
    // made in the tab, so its globals (window, document) are the tab's
    fn = w.eval('(async () => {}).constructor')('tab', 'ctx', 'TH', 'EjsTemplate', 'print', code);
  } catch (err) {
    throw new ToolError(`the code does not parse: ${(err as Error).message}`);
  }
  const printed: string[] = [];
  const print = (...values: unknown[]) => { printed.push(values.map(show).join(' ')); };
  const timeout = clampTimeout(args.timeout);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const out: string[] = [head];
  try {
    const value = await Promise.race([
      fn(w.__mytavernTab, w.SillyTavern?.getContext(), w.TavernHelper ?? null, w.EjsTemplate ?? null, print),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new ToolError(`the code did not finish in ${timeout} ms; it may still be running in the tab`)), timeout); }),
    ]);
    if (printed.length) out.push('', 'Printed:', printed.join('\n'));
    if (value !== undefined) out.push('', 'Returned:', show(value));
    if (!printed.length && value === undefined) out.push('', 'Done (nothing printed or returned).');
  } catch (err) {
    if (printed.length) out.push('', 'Printed:', printed.join('\n'));
    const e = err as Error;
    out.push('', err instanceof ToolError ? e.message : `The code threw: ${e?.stack?.split('\n').slice(0, 6).join('\n') || String(err)}`);
  } finally {
    clearTimeout(timer);
  }
  return out.join('\n');
}

const EVAL_DESCRIPTION = lines(
  'Runs JavaScript in your tab: a myTavern page in a browser tab of its own, open on a character card with a chosen preset, connection and global worldbooks, where the card plays as it would for the player. Returns what the code prints and returns.',
  '',
  'When to use: to see what a character card does rather than what its files say — the prompt a turn sends, real turns, what its scripts, regexes, templates and UIs do. The API, what each call returns and examples: the docs page Lyra/Checking and playtesting.md.',
  '',
  '- character and preset open the tab. The preset is the one the author plays this card with, never Lyra\'s own; ask if you do not know. connection defaults to the one in use, worldbooks (global ones to add) to none.',
  '- Later calls without them run in the same tab, as the last call left it. A different character, preset, connection or worldbooks, or restart: true, loads it anew. If the user closed the tab, the next call opens it again.',
  '- The user can switch to the tab, watch and act in it. The first time, the browser may block it: a notice in the user\'s page asks them to click, and the call waits up to two minutes.',
  '- The code is the body of an async function run inside the tab: return a value (shown as JSON) or print(...) lines. In scope: tab (start, preview, send), ctx (SillyTavern.getContext()), TH (Tavern Helper), EjsTemplate (Prompt Template), and the tab\'s window and document.',
  '- The tab works on the real data. tab.start opens a new chat, saved like any other; what the card\'s scripts change in character cards, worldbooks and presets is changed. Only the tab\'s settings (its preset, connection, worldbooks, global and character variables) and its local storage stay in it.',
  '- tab.send is a real request to the AI, paid by the user; a large card\'s turn can be tens of thousands of tokens. tab.preview sends nothing.',
  '- Worldbook entries you change reach the open tab at once. After other changes (scripts, regexes, the card\'s fields, the preset), pass restart: true so the tab loads them anew.',
  '- While the tab is in the background the browser slows its timers (after five minutes, to once a minute). tab.start, preview and send wait on the user\'s page instead; your own setTimeout and the card\'s scripts do not.',
  '- Output over 20000 characters is saved to the chat\'s scratch folder and you get its start: return what you need, not whole objects.',
  '',
  'Previews: with url, the code runs in the preview instead, a tab of the workbench the user sees beside the chat: a page of the files you write (url is a folder or an HTML file, absolute or relative to the working directory; a folder shows its index.html) or of a dev server you started (url is its port, 5173, or http://localhost:5173/). myTavern serves it under /preview/ on its own origin, so it works on the user\'s phone too.',
  '- A call with url loads the page unless the preview shows it already; restart: true reloads it. Later calls without url or character run in the same page, as the last call left it.',
  '- In scope: preview — run, click(selector or element, { x, y }?) (click(null, { x, y }) clicks a point of the window), key(\'ArrowLeft\', { type: \'down\'|\'up\'|\'press\', hold, target }) (sets keyCode too), type(selector, text), wait(ms), waitFor(selector or function, timeout) — print, and the page\'s window and document. The events are synthetic: listeners get them, but the browser\'s own behaviour (moving focus by Tab, opening a native select) does not happen.',
  '- Each result ends with what the page logged, threw and failed to load since the last call (console, uncaught errors, failed requests), across reloads.',
  '- screenshot: true takes a picture instead: the code runs in a page of the server\'s headless browser (Chrome or Edge), kept for this chat, then the picture is attached for you to look at and saved in the scratch folder. That page is not the user\'s window: it opens url (default what the preview shows) and keeps its state between screenshot calls on the same url; restart reloads it. width and height set its size (default 1280x800; 390x844 is a phone), full_page takes the whole page. Each picture costs about 1-1.6k tokens.',
  '- Static files need no server: a game of HTML, JS and CSS works from its folder. A dev server (Vite and the like) you start with Bash run_in_background; requests its pages make for / are moved under the preview, and its hot reload works, but a base of /preview/port/<port>/ (Vite: --base) is the surest.',
);

export const EVAL_TOOLS = [
  {
    name: 'Eval', run: runEval,
    format: (a: any) => `Eval${a.screenshot ? ' (screenshot)' : ''} ${String(a.description || a.code || a.url || '').split('\n')[0].slice(0, 80)}`,
    description: EVAL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'JavaScript: the body of an async function run in the tab or the preview; may be empty with url' },
        url: { type: 'string', description: 'A preview to run in: a folder or HTML file (absolute, or relative to the working directory), a port (5173) or a URL of this computer' },
        screenshot: { type: 'boolean', description: 'Run in the server\'s headless browser instead and return a picture of the page' },
        width: { type: 'integer', description: 'With screenshot: the page width in CSS pixels; default 1280' },
        height: { type: 'integer', description: 'With screenshot: the page height; default 800' },
        full_page: { type: 'boolean', description: 'With screenshot: the whole page, not only what fits the window' },
        character: { type: 'string', description: 'The character card to play, such as characters/<name>; opens the tab' },
        preset: { type: 'string', description: 'The preset to play with, such as presets/<name>' },
        connection: { type: 'string', description: 'The connection profile to play with, by name; default the one in use' },
        worldbooks: { type: 'array', items: { type: 'string' }, description: 'Global worldbooks to play with besides the card\'s own; default none' },
        restart: { type: 'boolean', description: 'Load the tab (or the preview) anew even when it plays (shows) the same' },
        timeout: { type: 'integer', description: `Timeout in milliseconds; default ${DEFAULT_TIMEOUT}, at most ${MAX_TIMEOUT}` },
        description: { type: 'string', description: 'What the code does, in 5-10 words, shown to the user' },
      },
      required: ['code'],
    },
  },
] as const;
