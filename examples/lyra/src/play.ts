/**
 * Lyra's tools for a card in play: preview_prompt and playtest (myTavern's sandboxed play-test,
 * src/web/st/playtest.ts), read_chat (a card's saved chats, read-only), and run_command (STscript).
 */
import { getMessageVariables } from '@core/st/chat';
import type { ChatMessage, ChatSummary } from '@core/st/types';
import { ctx, g, type PlaytestCache, type PlaytestOptions, type PlaytestPreview } from './env';
import * as F from './format';
import { findCard, splitPath, ToolError } from './store';
import { OUTPUT_LIMIT } from './limits';

const enc = encodeURIComponent;
const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length} characters; the first ${max} are shown)` : text);

function cardOf(card: string) {
  const parts = splitPath(card);
  const name = parts[0] === 'characters' ? parts[1] : parts[0];
  if (!name) throw new ToolError('card is a character card, such as characters/<card> or just the card name');
  const ref = findCard(name);
  if (!ref) throw new ToolError(`character card ${name} does not exist`);
  return ref;
}

function presetOf(preset: string): string {
  const all = ctx().getPresetManager('openai').getAllPresets();
  const name = String(preset ?? '').replace(/^presets\//, '').replace(/\/$/, '').trim();
  if (!name) throw new ToolError(`name the preset to play with (the one the author plays this card with; ask them if you do not know). Presets: ${all.join(', ')}`);
  if (!all.includes(name)) throw new ToolError(`preset ${name} does not exist. Presets: ${all.join(', ')}`);
  if (name === ctx().getPresetManager('openai').getSelectedPresetName()) {
    throw new ToolError(`${name} is the preset of this chat (Lyra's own), not one to play with. Use the preset the author plays with; ask them if you do not know. Presets: ${all.join(', ')}`);
  }
  return name;
}

/** The connection profile to play with, by name; without one, the one in use. */
function connectionOf(connection?: string): { id?: string; name: string } {
  const cm = ctx().extensionSettings.connectionManager;
  const name = String(connection ?? '').trim();
  if (!name) return { name: cm?.profiles.find(p => p.id === cm.selectedProfile)?.name ?? 'the one in use' };
  const all = cm?.profiles ?? [];
  const hit = all.find(p => p.name === name) ?? all.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (!hit) throw new ToolError(`connection ${name} does not exist. Connections: ${all.map(p => p.name).join(', ') || '(none)'}`);
  return { id: hit.id, name: hit.name };
}

function worldbooksOf(worldbooks?: string[]): string[] {
  const names = (Array.isArray(worldbooks) ? worldbooks : []).map(w => String(w ?? '').replace(/^worldbooks\//, '').replace(/\/$/, '').trim()).filter(Boolean);
  for (const name of names) if (!ctx().worldNames.includes(name)) throw new ToolError(`worldbook ${name} does not exist`);
  return [...new Set(names)];
}

function variablesOf(yaml?: string): Record<string, unknown> | undefined {
  if (!yaml?.trim()) return undefined;
  let v: unknown;
  try {
    v = g.YAML.parse(yaml);
  } catch (err) {
    throw new ToolError(`variables is not valid YAML: ${(err as Error).message}`);
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ToolError('variables must be a YAML object, such as paths under stat_data');
  return v as Record<string, unknown>;
}

function playtestApi() {
  const api = ctx().playtest;
  if (!api) throw new ToolError('this version of myTavern cannot playtest; update myTavern');
  return api;
}

interface PlayArgs { card: string; preset: string; connection?: string; worldbooks?: string[]; greeting?: number; variables?: string; restart?: boolean }
function optionsOf(a: PlayArgs): { o: PlaytestOptions; where: string } {
  const connection = connectionOf(a.connection);
  const o = { avatar: cardOf(a.card).avatar, preset: presetOf(a.preset), connection: connection.id, worldbooks: worldbooksOf(a.worldbooks), greeting: Math.max(0, Math.floor(Number(a.greeting ?? 0)) || 0), variables: variablesOf(a.variables), restart: !!a.restart };
  const books = o.worldbooks.length ? `global worldbooks ${o.worldbooks.join(', ')}` : 'no global worldbooks';
  return { o, where: `card ${a.card}, preset ${o.preset}, connection ${connection.name}, ${books}, greeting ${o.greeting}` };
}

// ---- variables ---------------------------------------------------------------------------------

const statOf = (vars: unknown): unknown => (vars && typeof vars === 'object' && 'stat_data' in vars ? (vars as any).stat_data : vars);

function flatten(value: unknown, path: string, out: Map<string, string>): void {
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) {
    for (const [k, v] of Object.entries(value)) flatten(v, path ? `${path}.${k}` : k, out);
  } else out.set(path, JSON.stringify(value));
}

/** Changed paths of the MVU variables (stat_data), one per line. */
export function variableDiff(before: unknown, after: unknown, max = 80): string[] {
  const a = new Map<string, string>(), b = new Map<string, string>();
  flatten(statOf(before), '', a);
  flatten(statOf(after), '', b);
  const lines: string[] = [];
  // an empty object is a leaf: filling it (or emptying it) shows as its new (or removed) children only
  const hasChildren = (m: Map<string, string>, k: string) => [...m.keys()].some(x => x.startsWith(`${k}.`));
  for (const [k, v] of b) {
    if (!a.has(k)) { if (!(v === '{}' && hasChildren(a, k))) lines.push(`+ ${k}: ${v}`); }
    else if (a.get(k) !== v) lines.push(`~ ${k}: ${a.get(k)} → ${v}`);
  }
  for (const [k, v] of a) if (!b.has(k) && !(v === '{}' && hasChildren(b, k))) lines.push(`- ${k}`);
  return lines.length > max ? [...lines.slice(0, max), `… (${lines.length} changes)`] : lines;
}

const problemLines = (title: string, list: string[]) => (list.length ? [`[${title}]`, ...list.map(p => `- ${p}`)] : []);

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The prompt cache between this turn's request and the previous turn's. */
export function cacheLines(c: PlaytestCache | null, turn: number): string[] {
  if (!c) return turn > 1 ? [] : ['[Cache] This is the first turn: there is no previous request to compare with; reported from the next turn on.'];
  const pct = c.totalTokens ? Math.round((c.matchedTokens / c.totalTokens) * 100) : 0;
  const head = `[Cache] The first ~${c.matchedTokens} tokens (${pct}%) of this request are the same as the previous turn's and can be read from the cache.`;
  if (!c.at) return [head, 'The two requests are identical.'];
  const src = (s: string | null) => (s ? ` (${s})` : '');
  const where = [
    `The first difference is in message ${c.at.message} (${c.at.role}), after "…${oneLine(c.at.context)}":`,
    `- previous turn: "${oneLine(c.at.previous)}…"${src(c.at.previousSource)}`,
    `- this turn: "${oneLine(c.at.current)}…"${src(c.at.currentSource)}`,
  ];
  if (c.complete) return [head, "The requests are the same up to the previous turn's player input; what follows is new this turn. The card and preset add no cache misses.", ...where];
  return [head, ...where, c.complete === false
    ? "This difference comes before the previous turn's player input: everything after it is processed again every turn. Common causes: text that changes every turn (EJS reading variables, random or time macros) placed before or around the character definition; a single-turn entry at depth 1 or more, which moves every turn; a prompt regex with a depth limit. Differences from the player's preset are not the card's. See the knowledge base [Basics] Prompt order and insertion positions, on the cache."
    : 'Whether this difference comes after the previous turn\'s player input could not be told.'];
}

// ---- playtest ----------------------------------------------------------------------------------

// Each turn in full (the reply, reasoning, variables and the request), for read_file, search and shell:
// workspace/playtest/<card>/turn-N.txt, and preview.txt for the last preview. A new play-test clears the card's turns.
const playDir = (avatar: string) => `playtest/${avatar.replace(/\.png$/i, '').replace(/[<>:"|?*\\/]/g, '_')}`;

const requestText = (messages: Array<{ role: string; content: string }>) =>
  messages.map((m, i) => `----- #${i} ${m.role} -----\n${m.content}`).join('\n');

/** Write `text` into the workspace; the path shown to the model, or null (no workspace, or it failed). */
async function saveRun(avatar: string, file: string, text: string, fresh: boolean): Promise<string | null> {
  const w = ctx().workspace;
  if (!w) return null;
  const dir = playDir(avatar);
  try {
    if (fresh) {
      const { files } = await w.list();
      for (const f of files) if (f.path.startsWith(`${dir}/turn-`)) await w.remove(f.path);
    }
    await w.write(`${dir}/${file}`, text);
    return `workspace/${dir}/${file}`;
  } catch {
    return null;
  }
}

async function playtestTool(a: PlayArgs & { input?: string }): Promise<string> {
  const api = playtestApi();
  const { o, where } = optionsOf(a);
  if (!String(a.input ?? '').trim()) {
    const s = await api.start(o);
    const stat = statOf(s.variables);
    return [
      `${s.fresh ? 'Started a playtest' : 'Playtest in progress'} (${where}; ${s.greetings} greetings; ${s.turns} turns played)`,
      '[Greeting]', clip(s.greeting, 3000),
      '[Initial variables]', stat == null ? '(no variables: the card does not use MVU, or they were not initialized)' : clip(F.dumpYaml(stat).trimEnd(), 4000),
      ...problemLines('Problems', s.problems),
    ].join('\n');
  }
  const t = await api.send(o, String(a.input));
  const saved = await saveRun(o.avatar, `turn-${t.turn}.txt`, [
    `Turn ${t.turn}: ${where}`,
    `[Player input]\n${a.input}`,
    `[AI reply] (${t.reply.length} characters)\n${t.reply}`,
    ...(t.reasoning ? [`[Reasoning] (${t.reasoning.length} characters)\n${t.reasoning}`] : []),
    `[Variables before the turn]\n${F.dumpYaml(statOf(t.variablesBefore) ?? null).trimEnd()}`,
    `[Variables after the turn]\n${F.dumpYaml(statOf(t.variablesAfter) ?? null).trimEnd()}`,
    `[Request sent] (${t.request?.length ?? 0} messages)\n${requestText(t.request ?? [])}`,
  ].join('\n\n'), t.fresh || t.turn === 1);
  const changes = variableDiff(t.variablesBefore, t.variablesAfter);
  const hasVars = statOf(t.variablesAfter) != null;
  const lostUpdate = hasVars && !changes.length && /<(?:UpdateVariable|JSONPatch)>/i.test(t.reply);
  return [
    `Turn ${t.turn}${t.fresh ? ' (a new playtest)' : ''}: ${where}${t.promptTokens ? `; prompt ${t.promptTokens} tokens` : ''}`,
    ...(t.error ? [`Generation failed: ${t.error}`] : []),
    `[AI reply] (${t.reply.length} characters)`, clip(t.reply, 12000) || '(empty)',
    ...(saved ? [`(The full reply, reasoning, variables before and after, and the request sent are in ${saved}; from a shell command, which starts in the workspace, that is ${saved.slice('workspace/'.length)}.)`] : []),
    '[Variable changes]', ...(hasVars ? (changes.length ? changes : ['(none)']) : ['(no variables: the card does not use MVU, or they were not initialized)']),
    ...(lostUpdate ? ['Note: the reply has an update block but no variable changed. Most likely the whole update was rejected (a path one level short or long, a value of the wrong type, data the schema refuses) — or the block is incomplete. Look at the block in the saved turn, apply it to the variables before the turn with try_run on the schema to see the error, and fix the rule or format that made the AI write it wrong; do not just loosen the schema to let wrong data through. Then restart and replay the turn with the same input to confirm the variables update.'] : []),
    `[Activated entries] (${t.lore.length}) ${t.lore.join(', ') || 'none'}`,
    ...(t.frames ? [`[UI] This reply rendered ${t.frames} frontend UIs`] : []),
    ...cacheLines(t.cache, t.turn),
    ...problemLines('Problems', t.problems),
    ...problemLines('Not written (a playtest changes no data)', t.blocked),
  ].join('\n');
}

// ---- preview_prompt ----------------------------------------------------------------------------


function outline(p: PlaytestPreview): string[] {
  const lines: string[] = [];
  const total = p.blocks.reduce((n, b) => n + b.tokens, 0);
  lines.push(`${p.messages.length} messages, ~${total} tokens`);
  p.messages.forEach((m, i) => {
    const blocks = p.blocks.filter(b => b.message === i);
    const tokens = blocks.reduce((n, b) => n + b.tokens, 0);
    const labels = blocks.map(b => b.label).filter(Boolean);
    const shown = labels.length > 8 ? [...labels.slice(0, 8), `… ${labels.length} parts`] : labels;
    lines.push(`#${i} ${m.role} ${tokens} tokens ${m.content.length} chars: ${shown.join(', ') || m.content.slice(0, 40).replace(/\s+/g, ' ')}`);
  });
  return lines;
}

function excerpts(p: PlaytestPreview, match: string): string[] {
  const out: string[] = [];
  p.messages.forEach((m, i) => {
    let at = m.content.indexOf(match);
    let hits = 0;
    while (at >= 0 && hits < 5) {
      out.push(`----- #${i} ${m.role}, at character ${at} -----`, m.content.slice(Math.max(0, at - 300), at + match.length + 600));
      at = m.content.indexOf(match, at + match.length);
      hits++;
    }
  });
  return out.length ? out : [`No message contains "${match}"`];
}

async function previewPrompt(a: PlayArgs & { input?: string; messages?: number[]; match?: string }): Promise<string> {
  const api = playtestApi();
  const { o, where } = optionsOf(a);
  const input = String(a.input ?? '').trim() || '(continue)';
  const p = await api.preview(o, input);
  const saved = await saveRun(o.avatar, 'preview.txt', `The next turn's prompt (${where}, ${p.turns} turns played, player input "${input}")\n\n${requestText(p.messages)}`, p.fresh);
  const lines = [
    `The next turn's prompt (${where}, ${p.turns} turns played, player input "${clip(input, 60)}"; not sent)`,
    ...outline(p),
    `[Activated entries] (${p.lore.length}) ${p.lore.join(', ') || 'none'}`,
    ...problemLines('Problems', p.problems),
    ...(saved ? [`(Every message in full is in ${saved}; from a shell command, which starts in the workspace, that is ${saved.slice('workspace/'.length)}.)`] : []),
  ];
  if (a.match) lines.push('', `[Where "${a.match}" appears]`, ...excerpts(p, a.match));
  const indexes = (Array.isArray(a.messages) ? a.messages : []).map(Number).filter(i => Number.isInteger(i) && i >= 0 && i < p.messages.length);
  for (const i of indexes) lines.push(`===== #${i} ${p.messages[i].role} =====`, p.messages[i].content);
  if (!a.match && !indexes.length) lines.push('(messages shows chosen messages in full; match finds where a text appears)');
  return clip(lines.join('\n'), OUTPUT_LIMIT);
}

// ---- read_chat ---------------------------------------------------------------------------------

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { cache: 'no-cache' });
  if (!res.ok) throw new ToolError(`reading failed: ${res.status}`);
  return res.json() as Promise<T>;
}

async function readChat({ card, chat, from, count, variables }: { card: string; chat?: string; from?: number; count?: number; variables?: boolean }): Promise<string> {
  const ref = cardOf(card);
  // reading a card's chats is reading the card: the user is asked as for the card
  await getJson(`/api/characters/${enc(ref.avatar)}`);
  const chats = (await getJson<ChatSummary[]>(`/api/characters/${enc(ref.avatar)}/chats`)).sort((x, y) => y.lastDate - x.lastDate);
  if (!chat) {
    if (!chats.length) return `The character card ${ref.stem} has no chats yet`;
    return [`Chats of ${ref.stem} (latest first):`, ...chats.map(c => `${c.file.replace(/\.jsonl$/, '')}  ${c.messageCount} messages  ${new Date(c.lastDate).toLocaleString()}`)].join('\n');
  }
  const wanted = chat === 'latest' ? chats[0]?.file : chats.find(c => c.file === chat || c.file === `${chat}.jsonl`)?.file;
  if (!wanted) throw new ToolError(`no such chat: ${chat}. Without chat, read_chat lists the card's chats`);
  const data = await getJson<{ messages: ChatMessage[] }>(`/api/chats/${enc(ref.avatar)}/${enc(wanted)}`);
  const msgs = data.messages ?? [];
  const n = Math.min(50, Math.max(1, Math.floor(Number(count ?? 10)) || 10));
  const start = from === undefined ? Math.max(0, msgs.length - n) : Math.max(0, Math.floor(Number(from)) || 0);
  const shown = msgs.slice(start, start + n);
  const lines = [`${wanted.replace(/\.jsonl$/, '')}: ${msgs.length} messages; showing ${start}-${start + shown.length - 1}`];
  const varLines: string[] = [];
  if (variables) {
    for (let i = start + shown.length - 1; i >= start; i--) {
      const vars = getMessageVariables(msgs[i]);
      if (vars && Object.keys(vars).length) {
        varLines.push(`[Variables of #${i}]`, clip(F.dumpYaml(statOf(vars)).trimEnd(), 8000));
        break;
      }
      if (i === start) varLines.push('(none of the messages shown has variables)');
    }
  }
  // whole messages within the budget; the rest is a next page
  let budget = OUTPUT_LIMIT - varLines.join('\n').length - 300;
  shown.forEach((m, i) => {
    if (i > 0 && budget <= 0) return;
    const tools = (m.extra as any)?.tool_invocations as Array<{ name: string }> | undefined;
    const who = m.is_user ? 'user' : m.is_system ? 'system' : 'AI';
    const block = `----- #${start + i} ${m.name} (${who})${tools?.length ? `, called ${tools.map(t => t.name).join(', ')}` : ''} -----\n${clip(m.mes ?? '', 4000)}`;
    if (i > 0 && block.length + 1 > budget) { budget = 0; return; }
    lines.push(block);
    budget -= block.length + 1;
  });
  const last = start + lines.length - 2;
  if (last < start + shown.length - 1) {
    lines[0] = lines[0].replace(/showing \d+-\d+$/, `showing ${start}-${last}`);
    lines.push(`… (#${last + 1}-${start + shown.length - 1} not shown: a result holds at most ${OUTPUT_LIMIT} characters; continue with from: ${last + 1})`);
  }
  return [...lines, ...varLines].join('\n');
}

// ---- run_command -------------------------------------------------------------------------------

async function runCommand({ command }: { command: string }): Promise<string> {
  const text = String(command ?? '').trim();
  if (!text.startsWith('/')) throw new ToolError('command is a slash command (STscript) starting with /; join several with |');
  const r = await ctx().executeSlashCommandsWithOptions(text, { handleParserErrors: false, handleExecutionErrors: false });
  if (r.isError) throw new ToolError(r.errorMessage || 'the command failed');
  if (r.isAborted) return `The command was aborted${r.abortReason ? `: ${r.abortReason}` : ''}`;
  const pipe = r.pipe === undefined || r.pipe === null ? '' : typeof r.pipe === 'string' ? r.pipe : JSON.stringify(r.pipe);
  return pipe ? `Done. Result:\n${clip(pipe, 8000)}` : 'Done (no result)';
}

// ---- definitions -------------------------------------------------------------------------------

const lines = (...parts: string[]) => parts.join('\n');
const playParams = {
  card: { type: 'string', description: 'The character card, such as characters/<card>' },
  preset: { type: 'string', description: 'The preset to play with: the one the author plays this card with, not Lyra\'s own' },
  connection: { type: 'string', description: 'The API connection profile to play with, by name: the one the author plays this card with; default the one in use (this chat\'s). Changes nothing outside the playtest' },
  worldbooks: { type: 'array', items: { type: 'string' }, description: 'Global worldbooks the author plays this card with, besides the card\'s own; default none. Not your knowledge base' },
  greeting: { type: 'integer', description: 'Greeting number: 0 is the first message, 1 on are alternate greetings; default 0' },
  variables: { type: 'string', description: 'YAML merged into the greeting\'s variables at the start, such as the stat_data state to test; starts the playtest over' },
};

export const PLAY_TOOLS = [
  {
    name: 'playtest', run: playtestTool,
    format: (a: any) => `playtest ${a.card ?? ''}${a.input ? '' : ' (start)'}`,
    description: lines(
      'Plays one turn of a card in a sandbox: a new, unsaved chat with the given preset, connection and global worldbooks, where the card\'s scripts, regexes, MVU and templates run as in play. Sends input as the player, waits for the reply and the variable update, and returns the reply, the variable changes, the activated entries, how many UIs rendered, errors, and the prompt cache compared with the previous turn (how much of the request stayed the same, and which entry the first difference came from).',
      '',
      'When to use: the card is playable and you need to see what the AI actually does — after writing or changing rules, output formats, variables or a UI. Play 2-3 turns; one turn shows little.',
      'Instead: preview_prompt (free) to see what would be sent; try_run for one regex, template or schema.',
      '',
      'Usage:',
      '- Each turn is a real AI request and costs money.',
      '- The same card, preset, connection, worldbooks and greeting continue from the last turn; changing any of them, variables, or restart start over. Without input it only starts, returning the greeting and the initial variables.',
      '- The preset, connection and worldbooks apply only inside the sandbox: the author\'s own setup and this chat stay as they are. Do not switch them with run_command for a playtest.',
      '- variables tests a state directly (a fight, affection 80) without playing up to it; write full paths, with every level under stat_data — a wrong level adds a new variable instead.',
      '- UIs that need clicks (an opening page, a character form) cannot be clicked: set the variables they would set and send the message they would send.',
      '- The result shows at most 12000 characters of the reply. The whole turn — the full reply, reasoning, variables before and after, and the request sent — is saved to workspace/playtest/<card>/turn-N.txt: read or search it before concluding anything about what the result does not show (such as whether an update block is complete).',
      '- Nothing is saved to the card or its chats.',
    ),
    parameters: { type: 'object', properties: { ...playParams, input: { type: 'string', description: 'What the player says or does this turn; without it, only start' }, restart: { type: 'boolean', description: 'Start over from the greeting' } }, required: ['card', 'preset'] },
  },
  {
    name: 'preview_prompt', run: previewPrompt,
    format: (a: any) => `preview_prompt ${a.card ?? ''}`,
    description: lines(
      'Shows the prompt the next turn would send, without sending it (free). It shares playtest\'s sandbox: the same card, preset, connection, worldbooks and greeting continue its progress. Entry activation, EJS, macros, regexes and script injections run as in play.',
      '',
      'When to use: after changing where or how entries are activated, to check what is in the prompt and where; to see what an EJS branch or the variable list renders to in place.',
      '',
      'Usage:',
      '- By default it returns an outline: each message\'s role, tokens and parts, and the activated entries. messages gives chosen messages in full; match finds where a text (entry content, a variable name) appears.',
      '- Every message in full is saved to workspace/playtest/<card>/preview.txt, for search or shell (grep, diff with a saved turn).',
      '- input is the player\'s next message (default "(continue)"); keyword entries react to it.',
    ),
    parameters: { type: 'object', properties: { ...playParams, input: { type: 'string', description: 'The player\'s next message; default "(continue)"' }, messages: { type: 'array', items: { type: 'integer' }, description: 'Message numbers to show in full' }, match: { type: 'string', description: 'Text to find' } }, required: ['card', 'preset'] },
  },
  {
    name: 'read_chat', run: readChat,
    format: (a: any) => `read_chat ${a.card ?? ''}${a.chat ? ` ${a.chat}` : ''}`,
    description: lines(
      'Reads a card\'s saved chats, read-only. Without chat it lists them; with chat (a name, or latest) it shows messages — the last 10, or from/count; variables: true adds the MVU variables of the last message shown that has them.',
      '',
      'When to use: the author says something happened while they played ("just now it…"): look at what actually happened before explaining or changing anything.',
    ),
    parameters: { type: 'object', properties: { card: { type: 'string', description: 'The character card, such as characters/<card>' }, chat: { type: 'string', description: 'A chat name, or latest' }, from: { type: 'integer', description: 'First message, from 0' }, count: { type: 'integer', description: 'How many messages; default 10, at most 50' }, variables: { type: 'boolean', description: 'Add the variables' } }, required: ['card'] },
  },
  {
    name: 'run_command', run: runCommand,
    format: (a: any) => `run_command ${String(a.command ?? '').slice(0, 60)}`,
    description: lines(
      'Runs slash commands (STscript) in the app and returns the result.',
      '',
      'When to use: settings-like things: switching the preset (/preset), switching global worldbooks (/world), reading or setting variables, running Quick Replies. Command syntax: the knowledge base STscript/ entries.',
      '',
      '- Commands start with /; join several with |.',
      '- Switching the author\'s preset or global worldbooks changes their setup: say so, and switch back when you are done unless they want it kept.',
    ),
    parameters: { type: 'object', properties: { command: { type: 'string', description: 'Commands starting with /, joined with |' } }, required: ['command'] },
  },
] as const;
