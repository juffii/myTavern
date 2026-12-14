/**
 * Where the scripts keep things: the game data, read from the card's worldbook (its 资料 entries), and
 * the state, one chat variable. Both scripts (the engine and the interface) use this module; each has
 * its own copy of the data.
 *
 * In SillyTavern a change is also recorded for undoing (history.ts): a tool call's while the engine collects
 * them (collectChanges), a button's on the chat's last message (saveRecorded).
 */
import { BOOK, parseData, type GameData } from './data';
import { ctx, g, inMyTavern } from './env';
import { changeId, diff, LEDGER, RECORDS, type Change } from './history';
import { upgrade, VAR, type GameState } from './state';

/** emitted after every change, so the interface redraws */
export const CHANGED = '骇夜:更新';
/** SillyTavern: emitted when changes were undone or made again (st.ts), so the interface takes the state as it is now */
export const REVERTED = '骇夜:回退';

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
    return s && typeof s === 'object' ? upgrade(structuredClone(s)) : undefined;
  } catch {
    return undefined;
  }
}

/** SillyTavern: where the running tool calls' changes go until their message is added (engine-script.ts) */
let collecting: Change[] | undefined;
export function collectChanges(into: Change[] | undefined) { collecting = into; }

/**
 * Writes one of the card's chat variables. In SillyTavern, while a tool call runs (the engine collects) or with
 * `record`, the change is recorded: it goes into the ledger with the value, and is returned to be kept on its
 * message. In myTavern a plain write: myTavern records what a tool call writes itself.
 */
export async function writeVar(name: string, value: unknown, record = false): Promise<Change | undefined> {
  const recording = (record || !!collecting) && !inMyTavern();
  let change: Change | undefined;
  await g.updateVariablesWith(vars => {
    if (recording) {
      const ops = diff(vars[name], value);
      if (ops.length) {
        change = { id: changeId(), v: name, ops };
        vars[LEDGER] = [...(Array.isArray(vars[LEDGER]) ? vars[LEDGER] : []), change.id];
      }
    }
    vars[name] = value;
    return vars;
  }, { type: 'chat' });
  if (change && !record) collecting?.push(change);
  return change;
}

/** SillyTavern: keeps changes on a message, with its current swipe (the message variable 骇夜·改动). */
export async function keepOnMessage(changes: Change[], messageId: number): Promise<void> {
  if (!changes.length || messageId < 0) return;
  await g.updateVariablesWith(vars => {
    vars[RECORDS] = [...(Array.isArray(vars[RECORDS]) ? vars[RECORDS] : []), ...changes];
    return vars;
  }, { type: 'message', message_id: messageId });
}

export async function saveState(s: GameState): Promise<void> {
  await writeVar(VAR, s);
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
 * A change made outside a tool call (the interface's buttons), recorded on the chat's last message:
 * regenerating or deleting that message undoes it with the message's tool calls. myTavern records it
 * (recordChanges); in SillyTavern the change is kept on the message (history.ts).
 */
export async function saveRecorded(s: GameState): Promise<void> {
  const c = ctx(), last = c.chat.length - 1;
  if (c.recordChanges && last >= 0) { await c.recordChanges(last, () => saveState(s)); return; }
  if (last < 0) { await saveState(s); return; }
  const change = await writeVar(VAR, s, true);
  if (change) await keepOnMessage([change], last);
  void g.eventEmit(CHANGED);
}
