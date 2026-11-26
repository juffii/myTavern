/**
 * Token counts kept per chat in IndexedDB, as ST keeps its tokenCache (localforage, by chat): loaded when a
 * chat opens and saved after each generation, so a reload does not count the chat again. Keys are core's
 * `<tokenizer>\0<ST getStringHash of the text>`.
 */
import localforage from 'localforage';
import { takeFreshCounts, useStoredCounts } from '@core/tokens';
import { eventSource, event_types } from './bus';
import { promptState as st } from './state';

const storage = localforage.createInstance({ name: 'myTavern_TokenCounts' });
/** counts kept per chat at most; the oldest go first */
const MAX_ENTRIES = 50_000;

let chatId: string | null = null;
let counts = new Map<string, number>();

/** Adds the counts made since the last save to the open chat's and stores them. */
async function save(): Promise<void> {
  const made = takeFreshCounts();
  if (!chatId || !made.length) return;
  for (const [key, n] of made) {
    counts.delete(key);
    counts.set(key, n);
  }
  for (const key of counts.keys()) {
    if (counts.size <= MAX_ENTRIES) break;
    counts.delete(key);
  }
  try {
    await storage.setItem(chatId, [...counts]);
  } catch (err) {
    console.warn('[tokenizer] could not keep the token counts', err);
  }
}

/** The open chat's kept counts, for core's countTokens. */
async function load(): Promise<void> {
  chatId = st.session?.file ?? null;
  counts = new Map();
  if (chatId) {
    try {
      counts = new Map((await storage.getItem<Array<[string, number]>>(chatId)) ?? []);
    } catch (err) {
      console.warn('[tokenizer] could not read the kept token counts', err);
    }
  }
  useStoredCounts(counts);
}

export function initTokenStore(): void {
  eventSource.on(event_types.CHAT_CHANGED, async () => {
    await save();
    await load();
  });
  // ST saves its cache after a reply is saved
  eventSource.on(event_types.GENERATION_ENDED, save);
  eventSource.on(event_types.GENERATION_STOPPED, save);
  const forget = async (name: string) => { await storage.removeItem(String(name)).catch(() => {}); };
  eventSource.on(event_types.CHAT_DELETED, forget);
  eventSource.on(event_types.GROUP_CHAT_DELETED, forget);
}
