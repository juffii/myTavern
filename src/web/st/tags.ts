import { st } from './state';

/** Personal tags are stored independently of tags embedded in exported cards. */
export function entityTags(avatar: string): string[] {
  const map = st.settings?.tagMap, tags = st.settings?.tags;
  if (map && Object.hasOwn(map, avatar)) return (tags ?? []).filter(t => map[avatar].includes(t.id)).map(t => t.name);
  return st.characters.find(c => c.avatar === avatar)?.tags ?? [];
}

export async function setEntityTags(avatar: string, names: string[], create = true): Promise<boolean> {
  if (!st.settings) return false;
  const tags = st.settings.tags ??= [], map = st.settings.tagMap ??= {};
  const ids = names.map(name => {
    let tag = tags.find(t => t.id === name || t.name.toLowerCase() === name.toLowerCase());
    if (!tag && create) { tag = { id: crypto.randomUUID(), name }; tags.push(tag); }
    return tag?.id;
  }).filter((id): id is string => !!id);
  const before = map[avatar] ?? []; const changed = before.length !== ids.length || before.some(id => !ids.includes(id)); map[avatar] = [...new Set(ids)];
  await st.saveSettings({ tags, tagMap: map }); return changed;
}
