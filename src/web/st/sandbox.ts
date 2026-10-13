/**
 * The app as a play-test's sandbox (st/playtest.ts opens it in a hidden iframe; st/sandbox-guard.ts
 * keeps it from changing any data). It opens the card in a new chat that is never saved, with the
 * card's scripts, regexes and world books and the chosen preset, as a player's chat would be; then it
 * plays turns (real requests to the AI) or previews a turn (everything a generation does up to the
 * request, which is captured instead of sent, and the chat put back).
 */
import { cloneDeep, merge } from 'lodash-es';
import { getMessageVariables, setMessageVariables } from '@core/st/chat';
import type { LLMMessage } from '@core/llm/types';
import { countMessagesTokens, countTokens, getTokenizerModel } from '@core/tokens';
import type { PromptSnapshot } from '@core/session';
import { generate, openChat } from '../store';
import { st } from './state';
import { iframeLogs } from './th/logs';
import { PREVIEW_STOP, SANDBOX, sandboxCapture, sandboxRecord } from './sandbox-guard';

export interface SandboxStart { greeting: string; greetings: number; variables: unknown; problems: string[] }
export interface SandboxTurn {
  reply: string;
  reasoning: string;
  error: string | null;
  variablesBefore: unknown;
  variablesAfter: unknown;
  lore: string[];
  frames: number;
  promptTokens: number | null;
  /** the messages sent to the AI (empty when the request failed) */
  request: Array<{ role: string; content: string }>;
  /** how much of this turn's request the previous turn's request began with (null on the first turn) */
  cache: SandboxCache | null;
  problems: string[];
  blocked: string[];
}
/** Prompt-cache view of consecutive turns: a provider reads from its cache the start two requests share. */
export interface SandboxCache {
  matchedTokens: number;
  totalTokens: number;
  /** the shared start reaches the previous turn's input (what follows is new this turn); null when it cannot be told */
  complete: boolean | null;
  /** the first difference; null when the requests are the same */
  at: {
    message: number;
    role: string;
    /** the text just before it, the same in both requests */
    context: string;
    previous: string;
    current: string;
    previousSource: string | null;
    currentSource: string | null;
  } | null;
}
export interface SandboxPreview {
  messages: Array<{ role: string; content: string }>;
  blocks: Array<{ message: number; role: string; kind: string; tokens: number; label: string }>;
  lore: string[];
  problems: string[];
}
export interface SandboxApi {
  start(opts: { greeting?: number; variables?: Record<string, unknown> }): Promise<SandboxStart>;
  send(text: string): Promise<SandboxTurn>;
  preview(text: string): Promise<SandboxPreview>;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const lastVars = () => cloneDeep(getMessageVariables(st.session?.messages.at(-1)) ?? null);

/** Wait until the last message's variables stop changing (MVU updates them after the reply). */
async function settle(min = 800, quiet = 1500, max = 20000): Promise<void> {
  const start = Date.now();
  let seen = JSON.stringify(lastVars());
  let since = Date.now();
  while (Date.now() - start < max) {
    await sleep(250);
    const now = JSON.stringify(lastVars());
    if (now !== seen) {
      seen = now;
      since = Date.now();
    } else if (Date.now() - start >= min && Date.now() - since >= quiet) return;
  }
}

/** Problems since `mark` (a log count): the app's own and the script frames' errors and warnings. */
function problemsSince(mark: number): string[] {
  const logs = iframeLogs.get().slice(mark).filter(l => l.level === 'error' || l.level === 'warn')
    .map(l => `${l.level === 'error' ? 'error' : 'warning'} (script ${l.iframe}): ${l.message.slice(0, 500)}`);
  return [...sandboxRecord.problems.filter(p => !p.includes(PREVIEW_STOP)), ...logs].slice(0, 60);
}

function begin(): number {
  sandboxRecord.problems.length = 0;
  sandboxRecord.blocked.length = 0;
  return iframeLogs.get().length;
}

const loreNames = (snap: PromptSnapshot | null) => (snap?.plan.lore.activated ?? []).map(e => `${e.world}/${e.comment || e.uid}`);

// ---- prompt cache --------------------------------------------------------------------------------

/** The request a turn sent, kept to compare the next turn's with. */
interface SentTurn { messages: LLMMessage[]; snap: PromptSnapshot; input: string }
let previousTurn: SentTurn | null = null;

/**
 * Where text at `offset` of a sent message comes from: the one world entry or prompt block that has
 * verbatim the text before it on its line (shortened until found), or else the nearest whole line
 * around it. Sent text is rendered and the sources are not: EJS output and macros are not in them,
 * the static text around is.
 */
function sourceAt(snap: PromptSnapshot, text: string, offset: number): string | null {
  const blocks = snap.result.blocks.map(b => ({ label: b.label, text: snap.result.messages[b.message]?.content ?? '' }));
  const find = (s: string): string | null => {
    const entries = snap.plan.lore.activated.filter(e => String(e.content ?? '').includes(s));
    if (entries.length) return entries.length === 1 ? `worldbook entry ${entries[0].world}/${entries[0].comment || entries[0].uid}` : null;
    const found = blocks.filter(b => b.text.includes(s));
    return found.length === 1 ? found[0].label : null;
  };
  const head = text.slice(Math.max(text.lastIndexOf('\n', offset - 1) + 1, offset - 160), offset).trimStart();
  for (let n = head.length; n >= 4; n--) {
    const hit = find(head.slice(0, n));
    if (hit) return hit;
  }
  const lines = (s: string) => s.split('\n').map(l => l.trim()).filter(l => l.length >= 4);
  for (const line of [...lines(text.slice(0, offset)).slice(-12).reverse(), ...lines(text.slice(offset)).slice(0, 3)]) {
    const hit = find(line);
    if (hit) return hit;
  }
  return null;
}

function compareTurns(prev: SentTurn, cur: SentTurn, model: string): SandboxCache {
  const a = prev.messages, b = cur.messages;
  let i = 0;
  while (i < a.length && i < b.length && a[i].role === b[i].role && a[i].content === b[i].content) i++;
  const totalTokens = countMessagesTokens(b, model);
  // the previous input as sent this turn: matching through it is the most two turns can share
  const input = prev.input.trim().slice(0, 80);
  const j = input ? b.findLastIndex(m => m.role === 'user' && m.content.includes(input)) : -1;
  if (i >= b.length) return { matchedTokens: totalTokens, totalTokens, complete: true, at: null };
  const x = i < a.length ? a[i].content : '', y = b[i].content;
  let c = 0;
  if (i < a.length && a[i].role === b[i].role) while (c < x.length && c < y.length && x[c] === y[c]) c++;
  const matchedTokens = countMessagesTokens(b.slice(0, i), model) + (c ? countTokens(y.slice(0, c), model) : 0);
  const complete = j < 0 ? null : i > j || (i === j && c >= y.indexOf(input) + input.length);
  return {
    matchedTokens, totalTokens, complete,
    at: {
      message: i + 1,
      role: b[i].role,
      context: y.slice(Math.max(0, c - 60), c),
      previous: i < a.length ? x.slice(c, c + 80) : "(the previous turn's request ended here)",
      current: y.slice(c, c + 80),
      previousSource: i < a.length ? sourceAt(prev.snap, x, c) : null,
      currentSource: sourceAt(cur.snap, y, c),
    },
  };
}

const textMessages = (messages: LLMMessage[]) => messages.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content) }));

const api: SandboxApi = {
  async start({ greeting = 0, variables }) {
    const mark = begin();
    previousTurn = null;
    await openChat(SANDBOX!.avatar);
    const session = st.session;
    if (!session) throw new Error("this card's chat could not be opened");
    const first = session.messages[0];
    const greetings = first?.swipes?.length ?? (first ? 1 : 0);
    if (greeting > 0) {
      if (greeting >= greetings) throw new Error(`this card has only ${greetings} greetings (numbers 0-${greetings - 1})`);
      await session.setSwipe(0, greeting);
    }
    await settle(1500, 1500, 15000);
    if (variables && first) {
      setMessageVariables(first, merge(getMessageVariables(first) ?? {}, variables));
      session.touch();
    }
    return { greeting: first?.mes ?? '', greetings, variables: lastVars(), problems: problemsSince(mark) };
  },

  async send(text) {
    const session = st.session;
    if (!session) throw new Error('the playtest has not started');
    const mark = begin();
    const before = lastVars();
    await generate('normal', text);
    await settle();
    const last = session.messages.at(-1);
    const index = session.messages.length - 1;
    const frames = document.querySelectorAll(`#chat .mes[mesid="${index}"] iframe`).length;
    const snap = session.lastPrompt;
    const sent = snap && !session.lastError ? { messages: snap.messages, snap, input: text } : null;
    const model = session.config.tokenizerModel ?? getTokenizerModel(session.config.model, session.config.api);
    const cache = sent && previousTurn ? compareTurns(previousTurn, sent, model) : null;
    previousTurn = sent;
    return {
      reply: last && !last.is_user ? last.mes : '',
      reasoning: String(last?.extra?.reasoning ?? ''),
      error: session.lastError,
      variablesBefore: before,
      variablesAfter: lastVars(),
      lore: loreNames(session.lastPrompt),
      frames,
      promptTokens: session.promptUsage?.input ?? null,
      request: textMessages(sent?.messages ?? []),
      cache,
      problems: problemsSince(mark),
      blocked: [...sandboxRecord.blocked],
    };
  },

  async preview(text) {
    const session = st.session;
    if (!session) throw new Error('the playtest has not started');
    const mark = begin();
    const messages = cloneDeep(session.messages);
    const metadata = cloneDeep(session.header.chat_metadata);
    let sent: LLMMessage[] | null = null;
    sandboxCapture.request = request => { sent = request.messages; };
    try {
      await generate('normal', text);
    } finally {
      sandboxCapture.request = undefined;
      // the turn never happened: the chat as it was (objects scripts hold stay the same)
      session.messages.splice(0, session.messages.length, ...messages);
      const meta = session.header.chat_metadata;
      for (const k of Object.keys(meta)) if (!(k in metadata)) delete meta[k];
      Object.assign(meta, metadata);
      session.ui?.reloaded();
    }
    const snap = session.lastPrompt;
    if (!sent || !snap) throw new Error(session.lastError && !session.lastError.includes(PREVIEW_STOP) ? session.lastError : 'no prompt was produced');
    return {
      messages: textMessages(sent),
      blocks: snap.result.blocks.map(b => ({ message: b.message, role: b.role, kind: b.kind, tokens: b.tokens, label: b.label })),
      lore: loreNames(snap),
      problems: problemsSince(mark),
    };
  },
};

export function serveSandbox(): void {
  (window as any).__mytavernSandbox = api;
}

