/**
 * What this page takes in when a sync (or a backup import) changed the user's files on the server
 * (src/server/sync/manager.ts notifyChanges). Changed cards, world books, presets and settings come as the
 * events another page's writes come as (st/live.ts `write`, `settings`), and are taken in there; the `sync` event
 * brings the rest: cards that came or went, world books and presets that came or went, groups, and chats: the
 * open chat is read again, and the open character's (or group's) chat list.
 *
 * An import replaces the whole folder: `reload` says so before the server closes the user's context, and the page
 * reloads once its stream is back (`hello`), which is when the new files are there.
 */
import { api } from '../api';
import { onLiveEvent } from './live';
import { st } from './state';
import { refreshWorldNames, setPresetNames } from './data';

interface SyncChange { path: string; type: 'create' | 'save' | 'delete' }

export function watchSync(): void {
  let reloadWhenBack = false;
  onLiveEvent('reload', () => { reloadWhenBack = true; });
  onLiveEvent('hello', () => { if (reloadWhenBack) location.reload(); });
  onLiveEvent('sync', news => void takeIn(news).catch(err => console.warn('[myTavern] what a sync changed could not be taken in', err)));
}

async function takeIn(news: { changes?: SyncChange[]; truncated?: boolean } | null): Promise<void> {
  // the store is in the page already: this import costs no request
  const store = await import('../store');
  const changes = Array.isArray(news?.changes) ? news.changes : [];
  const all = !!news?.truncated;
  const some = (pattern: RegExp, test: (c: SyncChange) => boolean = () => true) => all || changes.some(c => pattern.test(c.path) && test(c));
  if (some(/^characters\/[^/]+\.png$/i, c => c.type !== 'save')) await store.refreshCharacters();
  if (some(/^worlds\/[^/]+\.json$/, c => c.type === 'create')) await refreshWorldNames();
  if (some(/^OpenAI Settings\/[^/]+\.json$/, c => c.type === 'create')) setPresetNames(await api.presets());
  if (some(/^groups\//)) await store.refreshGroups();
  const s = st.session;
  if (!s || store.isTemporaryChat(s)) return;
  const folder = st.groupId ? 'group chats/' : `chats/${s.character.avatar.replace(/\.png$/i, '')}/`;
  const open = `${folder}${s.file}.jsonl`;
  const openChange = changes.find(c => c.path === open);
  if ((openChange && openChange.type !== 'delete') || all) {
    if (!s.generating) await store.reloadChat();
  }
  if (some(new RegExp(`^${folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`))) {
    store.useApp.setState({ chats: st.groupId ? await api.groupChats(st.groupId) : await api.chats(s.character.avatar) });
  }
}
