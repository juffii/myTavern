/**
 * ST's character form, `#form_create` (index.html): the card that ST's select_selected_character last put in
 * it, in the fields /api/characters/edit reads. Extensions change a field and post the whole form (Tavern
 * Helper's setCurrentCharLorebooks, ST's charUpdatePrimaryWorld), so it follows the open card and every
 * change to the card it holds. myTavern's visible editor is a form of its own.
 */
import { st, onCharactersChanged } from './state';

/** The open card the form last followed. */
let followed: string | null = null;

const form = (): HTMLFormElement | null => (typeof document === 'undefined' ? null : (document.getElementById('form_create') as HTMLFormElement | null));
const field = (name: string) => form()?.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(`[name="${name}"]`) ?? null;
const setField = (name: string, value: unknown) => {
  const el = field(name);
  if (el) el.value = value === undefined || value === null ? '' : String(value);
};
const jq = (): any => (globalThis as any).jQuery ?? (globalThis as any).$;

/** ST timestampToMoment(create_date).toISOString(): the card's creation date, as ST's form holds it. */
function isoDate(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  const d = new Date(typeof value === 'number' ? value : String(value));
  // a date Date cannot read (ST's humanized one) is kept as the card has it
  return Number.isNaN(d.getTime()) ? String(value) : d.toISOString();
}

/** ST select_selected_character's fields: the form describes `characters[chid]`. */
export function fillCharacterForm(chid: number): boolean {
  const f = form();
  const c = st.characters[chid];
  // a list entry without its card would post an empty card
  if (!f || !c || c.shallow) return false;
  const d = c.data ?? {};
  setField('ch_name', c.name);
  setField('description', c.description);
  setField('world', d.extensions?.world || '');
  setField('creator_notes', d.creator_notes || c.creatorcomment);
  setField('character_version', d.character_version || '');
  setField('system_prompt', d.system_prompt || '');
  setField('post_history_instructions', d.post_history_instructions || '');
  setField('tags', Array.isArray(d.tags) ? d.tags.join(', ') : '');
  setField('creator', d.creator);
  setField('personality', c.personality);
  setField('first_mes', c.first_mes);
  setField('scenario', c.scenario);
  setField('depth_prompt_prompt', d.extensions?.depth_prompt?.prompt ?? '');
  setField('depth_prompt_depth', d.extensions?.depth_prompt?.depth ?? 4);
  setField('depth_prompt_role', d.extensions?.depth_prompt?.role ?? 'system');
  setField('talkativeness', c.talkativeness || 0.5);
  setField('mes_example', c.mes_example);
  setField('chat', c.chat);
  setField('create_date', isoDate(c.create_date));
  setField('avatar_url', c.avatar);
  setField('json_data', c.json_data);
  setField('fav', String(c.fav === true || (c.fav as unknown) === 'true'));
  setField('avatar', '');
  const $ = jq();
  if ($) {
    $('.open_alternate_greetings').data('chid', chid);
    $('#set_character_world').data('chid', chid);
  }
  f.setAttribute('actiontype', 'editcharacter');
  return true;
}

/** The form after the cards changed: it follows the open card, as selecting a card does in ST, and stays current. */
export function syncCharacterForm(): void {
  if (!form()) return;
  const open = st.character?.avatar ?? null;
  // the card the form holds is the one in it, which an extension may have put back itself
  let held = field('avatar_url')?.value || null;
  if (open !== followed) {
    followed = open;
    if (open) held = open;
  }
  const idx = held ? st.characters.findIndex(c => c.avatar === held) : -1;
  if (idx !== -1) fillCharacterForm(idx);
  else if (open) {
    const openIdx = st.characters.findIndex(c => c.avatar === open);
    if (openIdx !== -1) fillCharacterForm(openIdx);
  }
}
onCharactersChanged(syncCharacterForm);

/** ST createOrEditCharacter, for a card being edited: the form posted to /api/characters/edit. */
export async function submitCharacterForm(): Promise<boolean> {
  const f = form();
  if (!f) return false;
  const formData = new FormData(f);
  const headers = (window as any).SillyTavern.getContext().getRequestHeaders({ omitContentType: true });
  formData.delete('alternate_greetings');
  const chid = jq()?.('.open_alternate_greetings').data('chid');
  const greetings = st.characters[chid]?.data?.alternate_greetings;
  if (Array.isArray(greetings)) for (const value of greetings) formData.append('alternate_greetings', value);
  const res = await fetch('/api/characters/edit', { method: 'POST', headers, body: formData, cache: 'no-cache' });
  if (!res.ok) {
    console.error('Error saving character', res.status);
    (window as any).toastr?.error('Something went wrong while saving the character, or the image file provided was in an invalid format. Double check that the image is not a webp.', 'Could not save character');
    return false;
  }
  const { getOneCharacter } = await import('./data');
  await getOneCharacter(String(formData.get('avatar_url')));
  setField('avatar', '');
  return true;
}

/** ST charUpdatePrimaryWorld: binds the form's card to a main book ('' unbinds it and drops its embedded book). */
export async function charUpdatePrimaryWorld(name: string): Promise<void> {
  const world = field('world');
  const previous = world?.value ?? '';
  setField('world', name);
  if (previous && !name) {
    try {
      const json = field('json_data');
      const data = JSON.parse(String(json?.value));
      if (data?.data?.character_book) data.data.character_book = undefined;
      if (json) json.value = JSON.stringify(data);
      (window as any).toastr?.info('Embedded lorebook will be removed from this character.');
    } catch {
      console.error('Failed to parse character JSON data.');
    }
  }
  await submitCharacterForm();
}
