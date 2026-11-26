/**
 * Creating and deleting personas (the persona panel, "convert character to persona"): the list lives in
 * myTavern's settings, the avatar under User Avatars; ST's PERSONA_CREATED / PERSONA_DELETED are emitted.
 */
import { defaultsDeep, omit } from 'lodash-es';
import { st } from './state';
import { api } from '../api';
import { eventSource, event_types } from './bus';
import { t } from '../i18n';

/** A persona by avatar file, or by name when only one has it; `current` (or empty) is the selected one. */
export function findPersona(id: string) {
  const list = st.settings?.personas ?? [];
  if (!id || id === 'current') return list.find(p => p.avatar === st.settings?.personaAvatar) ?? null;
  const byName = list.filter(p => p.name.toLowerCase() === id.toLowerCase());
  return list.find(p => p.avatar === id) ?? (byName.length === 1 ? byName[0] : null);
}

async function writePersonas(personas: any[]): Promise<void> {
  await st.saveSettings({ personas }, { reload: true });
}

/** A new persona named `name`, with `persona`'s fields and avatar (a Blob; ST's default picture without one). Returns its avatar file. */
export async function createPersona(name: string, persona: any = {}): Promise<string> {
  const safe = name.replace(/[^a-zA-Z0-9]/g, '') || 'persona';
  let avatar = `${Date.now()}-${safe}.png`;
  const image = persona.avatar instanceof Blob ? persona.avatar : await fetch('/img/ai4.png').then(r => { if (!r.ok) throw new Error('Default persona avatar unavailable'); return r.blob(); });
  avatar = (await api.uploadUserAvatar(image, avatar)).file;
  const next = { avatar, name, description: persona.description ?? '', position: persona.position ?? 0, depth: persona.depth ?? 2, role: persona.role ?? 0, lorebook: persona.lorebook ?? '', title: persona.title ?? '', connections: persona.connections ?? [] };
  await writePersonas([...(st.settings?.personas ?? []), next]);
  await eventSource.emit(event_types.PERSONA_CREATED, avatar);
  return avatar;
}

/** ST /persona-update: `persona`'s fields over the persona's, and its avatar when given (a Blob). */
export async function replacePersona(id: string, persona: any): Promise<void> {
  const p = findPersona(id);
  if (!p) throw Error(t`Persona '${id}' not found`);
  const list = (st.settings?.personas ?? []).map(x => (x.avatar === p.avatar ? { ...x, ...defaultsDeep(omit(persona, ['avatar', 'avatar_id', 'is_default']), {}) } : x));
  if (persona.avatar instanceof Blob) await api.uploadUserAvatar(persona.avatar, p.avatar);
  await writePersonas(list);
  await eventSource.emit(event_types.PERSONA_UPDATED, p.avatar);
}

export async function deletePersona(id: string): Promise<boolean> {
  const p = findPersona(id);
  if (!p) return false;
  await writePersonas((st.settings?.personas ?? []).filter(x => x.avatar !== p.avatar));
  await eventSource.emit(event_types.PERSONA_DELETED, p.avatar);
  return true;
}
