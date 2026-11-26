/** Binding lorebooks: the open character's primary and additional books, and the chat's book. */
import { cloneDeep } from 'lodash-es';
import { promptState as st, chatMetadata, charaFileName } from './state';
import { worldNames } from './data';
import { t } from '../i18n';

/** Set the open character's primary lorebook (in the card) and/or its additional ones (in the settings). */
export async function setCurrentCharLorebooks(books: { primary?: string | null; additional?: string[] }): Promise<void> {
  const c = st.character;
  if (!c) throw Error(t('No character card is open'));
  const missing = [...(books.primary ? [books.primary] : []), ...(books.additional ?? [])].filter(b => !worldNames.includes(b));
  if (missing.length) throw Error(t`Tried to change the lorebooks bound to '${charaFileName()}', but these lorebooks were not found: ${missing}`);
  if (books.primary !== undefined) {
    c.data.extensions ??= {};
    if (books.primary) c.data.extensions.world = books.primary;
    else {
      delete c.data.extensions.world;
      delete c.data.character_book;
    }
    const { saveCharacter } = await import('./data');
    await saveCharacter(c);
    await st.refreshSession();
  }
  if (books.additional !== undefined) {
    const file = charaFileName();
    const charLore = cloneDeep(st.settings?.charLore ?? []);
    const idx = charLore.findIndex(e => e.name === file);
    if (idx === -1) {
      if (books.additional.length) charLore.push({ name: file, extraBooks: books.additional });
    } else if (!books.additional.length) charLore.splice(idx, 1);
    else charLore[idx].extraBooks = books.additional;
    await st.saveSettings({ charLore }, { reload: true });
  }
}

/** Bind `book` to the open chat (chat metadata `world_info`), or unbind with null. */
export async function setChatLorebook(book: string | null): Promise<void> {
  const md = chatMetadata();
  if (book === null) delete md.world_info;
  else {
    if (!worldNames.includes(book)) throw new Error(t`Tried to bind a chat lorebook, but the lorebook '${book}' does not exist`);
    md.world_info = book;
  }
  await st.session?.flush();
  await st.refreshSession();
}

/** The book bound to the open chat (a binding to a book that no longer exists is dropped). */
export function getChatLorebook(): string | null {
  if (!st.session) throw Error(t('No chat is open, so there is no chat lorebook'));
  const md = chatMetadata();
  const book = md.world_info as string;
  if (book && worldNames.includes(book)) return book;
  delete md.world_info;
  return null;
}

/** ST /getchatbook: the chat's book, or a new one bound to the chat (named `book`, which must be free). */
export async function getOrCreateChatLorebook(book?: string): Promise<string> {
  const existing = getChatLorebook();
  if (existing) return existing;
  let name = book;
  if (name) {
    if (worldNames.includes(name)) throw new Error(t`Tried to create a chat lorebook, but the name '${name}' already exists`);
  } else {
    name = `Chat Book ${st.session?.file ?? ''}`.replace(/[^a-z0-9]/gi, '_').replace(/_{2,}/g, '_').substring(0, 64);
  }
  const { createNewWorldInfo } = await import('./data');
  await createNewWorldInfo(name);
  await setChatLorebook(name);
  return name;
}
