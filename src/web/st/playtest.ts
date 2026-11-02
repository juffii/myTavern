/**
 * Play-testing a character card for an AI tool (Lyra's playtest and preview_prompt): a sandboxed copy of
 * the app in a hidden iframe (st/sandbox-guard.ts, st/sandbox.ts) opens the card with a chosen preset,
 * connection and global world books in a chat that is never saved, then plays turns or previews the
 * prompt of a turn; the app's own preset, connection and global world books stay as they are. One
 * play-test at a time; it lasts until another card, preset, connection, world books or greeting is
 * asked for, or the open chat changes.
 * Running the card's scripts and sending its prompts to the AI asks the user first (permission `run`).
 */
import { checkAccess } from '../api';
import { eventSource, event_types } from './bus';
import { worldNames } from './data';
import { st } from './state';
import type { SandboxApi, SandboxPreview, SandboxStart, SandboxTurn } from './sandbox';

export interface PlaytestOptions {
  /** the card's avatar file name */
  avatar: string;
  preset: string;
  /** the connection profile's id; default the one in use */
  connection?: string;
  /** global world books to play with, besides the card's own; default none */
  worldbooks?: string[];
  greeting?: number;
  /** merged into the greeting's variables (stat_data …) */
  variables?: Record<string, unknown>;
  /** start over even when the card, preset and greeting are the same */
  restart?: boolean;
}

interface Running { key: string; frame: HTMLIFrameElement; api: SandboxApi; started: SandboxStart; turns: number }
let running: Running | null = null;
let starting: Promise<Running> | null = null;

const BOOT_TIMEOUT = 90_000;

function close(): void {
  running?.frame.remove();
  running = null;
}

/** The connection profile `o` plays with: the one asked for, else the one in use. */
function connectionOf(o: PlaytestOptions): string {
  const s = st.settings!;
  if (!o.connection) return s.activeProfile;
  const profile = s.profiles.find(p => !p.draft && p.id === o.connection);
  if (!profile) throw new Error(`no connection profile ${o.connection}`);
  return profile.id;
}

const worldbooksOf = (o: PlaytestOptions) => [...new Set(o.worldbooks ?? [])].sort();

async function open(o: PlaytestOptions): Promise<Running> {
  await checkAccess({ kind: 'character', name: o.avatar }, 'run');
  await checkAccess({ kind: 'preset', name: o.preset }, 'read');
  const worldbooks = worldbooksOf(o);
  for (const name of worldbooks) {
    if (!worldNames.includes(name)) throw new Error(`no worldbook ${name}`);
    await checkAccess({ kind: 'world', name }, 'read');
  }
  const params = new URLSearchParams({ 'mytavern-sandbox': '1', avatar: o.avatar, preset: o.preset, connection: connectionOf(o), safemode: '1' });
  for (const name of worldbooks) params.append('worldbook', name);
  close();
  const frame = document.createElement('iframe');
  frame.title = 'myTavern play-test';
  frame.setAttribute('aria-hidden', 'true');
  // laid out like a desktop page (script frames measure themselves), out of sight
  Object.assign(frame.style, { position: 'fixed', left: '-20000px', top: '0', width: '1100px', height: '900px', border: '0' });
  frame.src = `/?${params}`;
  document.body.appendChild(frame);
  try {
    const api = await new Promise<SandboxApi>((resolve, reject) => {
      const started = Date.now();
      const poll = setInterval(() => {
        const ready = (frame.contentWindow as any)?.__mytavernSandbox as SandboxApi | undefined;
        const failed = frame.contentDocument?.querySelector('.mt-fatal pre')?.textContent;
        if (ready) { clearInterval(poll); resolve(ready); }
        else if (failed) { clearInterval(poll); reject(new Error(failed)); }
        else if (Date.now() - started > BOOT_TIMEOUT) { clearInterval(poll); reject(new Error('the playtest sandbox did not start in time')); }
      }, 200);
    });
    const started = await api.start({ greeting: o.greeting, variables: o.variables });
    return { key: keyOf(o), frame, api, started, turns: 0 };
  } catch (err) {
    frame.remove();
    throw err;
  }
}

const keyOf = (o: PlaytestOptions) => JSON.stringify([o.avatar, o.preset, o.greeting ?? 0, connectionOf(o), worldbooksOf(o)]);

/** The play-test of `o`: the running one when it is the same card, preset, connection, world books and greeting, else a new one. */
async function session(o: PlaytestOptions): Promise<{ run: Running; fresh: boolean }> {
  if (starting) await starting.catch(() => {});
  if (running && !o.restart && !o.variables && running.key === keyOf(o)) return { run: running, fresh: false };
  starting = open(o);
  try {
    running = await starting;
    return { run: running, fresh: true };
  } finally {
    starting = null;
  }
}

export const playtest = {
  /** Start (or keep) the play-test of `o`; the greeting and variables it starts with. */
  async start(o: PlaytestOptions): Promise<SandboxStart & { fresh: boolean; turns: number }> {
    const { run, fresh } = await session(o);
    return { ...run.started, fresh, turns: run.turns };
  },
  /** Play one turn: send `text` as the user, wait for the reply and the variable update. */
  async send(o: PlaytestOptions, text: string): Promise<SandboxTurn & { fresh: boolean; turn: number }> {
    const { run, fresh } = await session(o);
    const turn = await run.api.send(text);
    run.turns++;
    return { ...turn, fresh, turn: run.turns };
  },
  /** The prompt the next turn would send with `text` as the user's input, without sending it. */
  async preview(o: PlaytestOptions, text: string): Promise<SandboxPreview & { fresh: boolean; turns: number }> {
    const { run, fresh } = await session(o);
    return { ...(await run.api.preview(text)), fresh, turns: run.turns };
  },
  close,
  status: () => (running ? { key: JSON.parse(running.key) as [string, string, number, string, string[]], turns: running.turns } : null),
};

eventSource.on(event_types.CHAT_CHANGED, close);
window.addEventListener('pagehide', close);
