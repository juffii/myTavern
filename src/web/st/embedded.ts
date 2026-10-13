/**
 * ST's embedded world book (`character_book`): offered right after a card is imported, from every
 * import path through the same dialog; "导入角色卡的世界书" in the character panel's "More..." menu
 * imports it later.
 */
import { convertCharacterBook } from '@core/st/card';
import type { Character } from '@core/st/types';
import { api } from '../api';
import { st, powerUser } from './state';
import { saveCharacter, saveWorldInfo, worldNames } from './data';
import { callGenericPopup, POPUP_TYPE } from './popup';
import { escapeHtml } from './util';
import { notify, refreshSession } from '../store';
import { t } from '../i18n';

const LATER = () => t('Import Card Lore');

const embeddedWorldName = (character: Character): string => (character.data.character_book?.name as string | undefined) || `${character.name}'s Lorebook`;

/**
 * ST importEmbeddedWorldInfo: import the card's world book and link it to the character. `ask`:
 * offered right after importing the card (skip = import later from the "More..." menu); otherwise
 * the user picked the menu item and is confirming it.
 */
export async function importEmbeddedWorld(character: Character, ask = true): Promise<void> {
  const book = character.data.character_book;
  if (!book?.entries?.length) {
    if (!ask) notify('info', t('This character card has no embedded lorebook'));
    return;
  }
  const name = embeddedWorldName(character);
  if (ask && powerUser().world_import_dialog === false) {
    notify('info', t`To import and use it, choose "${LATER()}" in the character panel's "More…" menu.`, t`"${character.name}" has an embedded lorebook`);
    return;
  }
  const exists = worldNames.includes(name);
  const html =
    `<h3>${t`The character card "${escapeHtml(character.name)}" has the embedded lorebook "${escapeHtml(name)}"`}</h3>` +
    `<div class="m-b-1">${t('Import it?')} ${exists ? t('A lorebook with this name exists, and importing overwrites it.') : ''} ${t('Once imported, it is linked to this character.')}</div>` +
    (ask ? `<small>${t`You can also choose "${LATER()}" in the character panel's "More…" menu later.`}</small>` : '');
  if (!(await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', { okButton: exists ? t('Overwrite') : t('Import'), cancelButton: ask ? t('Skip') : t('Cancel') }))) return;
  const world = convertCharacterBook(book, name);
  await saveWorldInfo(name, { entries: world.entries });
  character.data.extensions ??= {} as any;
  character.data.extensions.world = name;
  await saveCharacter(character);
  if (st.character?.avatar === character.avatar) await refreshSession();
  notify('success', t`Imported the lorebook "${name}" and linked it to the character`, t('World/Lorebook imported'));
}

/** After a card import: offer its world book. */
export async function offerEmbeddedImports(result: { avatar: string; hasBook: boolean }): Promise<void> {
  if (result.hasBook) await importEmbeddedWorld(await api.character(result.avatar));
}
