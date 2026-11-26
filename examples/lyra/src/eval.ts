/**
 * Eval: JavaScript run in Lyra's tab (src/web/st/tab.ts), a myTavern page in a browser tab of its own that
 * plays a character card with a chosen preset, connection and global worldbooks. The code runs inside
 * that page, with its tab API (src/web/st/tab-api.ts) and the page's own globals.
 */
import { ctx, type TabOptions } from './env';
import { findCard, ToolError } from './store';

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

interface EvalArgs { code: string; character?: string; preset?: string; connection?: string; worldbooks?: string[]; restart?: boolean; timeout?: number; description?: string }

async function runEval(args: EvalArgs): Promise<string> {
  const st = ctx();
  if (!st.tab) throw new ToolError('this version of myTavern cannot open a tab for tools');
  const code = String(args.code ?? '');
  if (!code.trim()) throw new ToolError('code is the JavaScript to run');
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
  const timeout = Math.min(Math.max(Number(args.timeout) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);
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
  '- Output over 20000 characters is saved to workspace/tool-results/ and you get its start: return what you need, not whole objects.',
);

export const EVAL_TOOLS = [
  {
    name: 'Eval', run: runEval,
    format: (a: any) => `Eval ${String(a.description || a.code || '').split('\n')[0].slice(0, 80)}`,
    description: EVAL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        code: { type: 'string', description: 'JavaScript: the body of an async function run in the tab' },
        character: { type: 'string', description: 'The character card to play, such as characters/<name>; opens the tab' },
        preset: { type: 'string', description: 'The preset to play with, such as presets/<name>' },
        connection: { type: 'string', description: 'The connection profile to play with, by name; default the one in use' },
        worldbooks: { type: 'array', items: { type: 'string' }, description: 'Global worldbooks to play with besides the card\'s own; default none' },
        restart: { type: 'boolean', description: 'Load the tab anew even when it plays the same' },
        timeout: { type: 'integer', description: `Timeout in milliseconds; default ${DEFAULT_TIMEOUT}, at most ${MAX_TIMEOUT}` },
        description: { type: 'string', description: 'What the code does, in 5-10 words, shown to the user' },
      },
      required: ['code'],
    },
  },
] as const;
