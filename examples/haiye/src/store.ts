/**
 * Where the scripts keep things: the game data, read from the card's worldbook (its 资料 entries), and
 * the state, one chat variable. Both scripts (the engine and the interface) use this module; each has
 * its own copy of the data.
 */
import { BOOK, parseData, type GameData } from './data';
import { ctx, g } from './env';
import { VAR, type GameState } from './state';

/** emitted after every change, so the interface redraws */
export const CHANGED = '骇夜:更新';

let loading: Promise<GameData> | undefined;

/** The game data; read once, again after the worldbook changes. */
export function gameData(): Promise<GameData> {
  return (loading ??= (async () => {
    let book = BOOK;
    try { book = g.getCharWorldbookNames('current').primary || BOOK; } catch { /* no character: the default name */ }
    const entries = await g.getWorldbook(book);
    return parseData(entries.map(e => ({ name: e.name, content: e.content })), text => g.YAML.parse(text));
  })().catch(err => {
    loading = undefined;
    throw err;
  }));
}
export function reloadData() { loading = undefined; }

/** The state of this chat, a copy to change. */
export function loadState(): GameState | undefined {
  try {
    const s = g.getVariables({ type: 'chat' })[VAR];
    return s && typeof s === 'object' ? structuredClone(s) : undefined;
  } catch {
    return undefined;
  }
}

export async function saveState(s: GameState): Promise<void> {
  await g.updateVariablesWith(vars => { vars[VAR] = s; return vars; }, { type: 'chat' });
  void g.eventEmit(CHANGED);
}

/**
 * Changes the saved state where it is (the action list), on the latest copy, so it cannot write back an
 * older state over a tool's change made meanwhile. Not recorded on a message: a regenerate leaves it.
 */
export async function editState(fn: (s: GameState) => void): Promise<void> {
  await g.updateVariablesWith(vars => {
    const s = vars[VAR];
    if (s && typeof s === 'object') fn(s as GameState);
    return vars;
  }, { type: 'chat' });
  void g.eventEmit(CHANGED);
}

/**
 * A change made outside a tool call (the interface's buttons), recorded on the chat's last message
 * where myTavern can: regenerating or deleting that message undoes it with the message's tool calls.
 */
export async function saveRecorded(s: GameState): Promise<void> {
  const c = ctx(), last = c.chat.length - 1;
  if (c.recordChanges && last >= 0) await c.recordChanges(last, () => saveState(s));
  else await saveState(s);
}
