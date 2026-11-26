import { get } from 'lodash-es';
import type { Register } from './slash-app';
import type { Ctx, Command } from './slash';
import { parseRange } from './slash';
import { promptState as st, currentPersona } from './state';
import { api } from '../api';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from './popup';
import { slashCommandReturnHelper } from './slash-return';
import { eventSource, event_types } from './bus';
import { installPresentationSlashCommands } from './slash-presentation';
import Fuse from 'fuse.js';
import { entityTags, setEntityTags } from './tags';
import { sourceOf } from '@core/llm/connections';
import { installExtensionSlashCommands } from './extensions';
import { installConnectionSlashCommands } from './connection-manager';
import { runRegexScript } from '@core/regex';
import { escapeRegexMacro } from '@core/macros/engine';
import { chatDepths } from '@core/st/history';
import { extensionEnabled } from './extensions';
import { worldNames, loadWorldInfo, saveWorldInfo, createNewWorldInfo, newWorldEntry, freeUid, getCharacterFull, saveCharacter } from './data';
import { t } from '../i18n';

const truth = (value: string) => /^(true|on|yes|1)$/i.test(value);
const falsity = (value: string) => /^(false|off|no|0)$/i.test(value);
const fold = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const session = () => { if (!st.session) throw new Error(t('No chat is open')); return st.session; };
const persona = (value?: string) => value ? st.settings?.personas.find(p => p.avatar === value || fold(p.name) === fold(value)) : currentPersona();
const stringify = (value: any) => typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
async function image(value: string): Promise<Blob | undefined> {
  if (!value) return undefined;
  if (value === 'prompt') { const { pickFile } = await import('./util'); return (await pickFile('image/*'))[0]; }
  const url = value.startsWith('data:') || /^https?:\/\//i.test(value) || value.startsWith('/') ? value : `/${value}`;
  const response = await fetch(url); if (!response.ok) throw new Error(`Avatar unavailable: ${value}`); return response.blob();
}
async function personaFields(ctx: Ctx, cmd: Command): Promise<Record<string, any>> {
  const fields: Record<string, any> = {};
  for (const field of ['name', 'description', 'title', 'lorebook']) if (cmd.named[field] !== undefined) fields[field] = ctx.arg(cmd, field);
  if (cmd.named.descriptionPosition !== undefined) fields.position = ({ inPrompt: 0, topAN: 1, bottomAN: 2, atDepth: 3, none: 9 } as Record<string, number>)[ctx.arg(cmd, 'descriptionPosition')] ?? Number(ctx.arg(cmd, 'descriptionPosition'));
  if (cmd.named.descriptionDepth !== undefined) fields.depth = Number(ctx.arg(cmd, 'descriptionDepth'));
  if (cmd.named.descriptionRole !== undefined) fields.role = ({ system: 0, user: 1, assistant: 2 } as Record<string, number>)[ctx.arg(cmd, 'descriptionRole')] ?? Number(ctx.arg(cmd, 'descriptionRole'));
  if (cmd.named.avatar !== undefined) fields.avatar = await image(ctx.arg(cmd, 'avatar'));
  return fields;
}

export function installBuiltinSlashCommands(register: Register): void {
  installPresentationSlashCommands(register);
  installExtensionSlashCommands(register);
  installConnectionSlashCommands(register);
  register('regex-preset', async (ctx, cmd) => {
    const { regexPresets, selectRegexPreset } = await import('./regex'), text = ctx.text(cmd).trim(), presets = regexPresets();
    if (!text) return presets.find(p => p.isSelected)?.id ?? '';
    const preset = presets.find(p => fold(p.id) === fold(text) || fold(p.name) === fold(text)); if (!preset) return ''; await selectRegexPreset(preset.id); return preset.id;
  });
  for (const action of ['regex', 'regex-state', 'regex-toggle']) register(action, async (ctx, cmd) => {
    if (!extensionEnabled('regex')) return action === 'regex' ? ctx.text(cmd) : '';
    const { regexLists, regexScopeAllowed, saveRegexLists, regexPreviewHooks } = await import('./regex'); const lists = regexLists();
    const name = action === 'regex' ? ctx.arg(cmd, 'name') : ctx.text(cmd);
    const found = (['global', 'character', 'preset'] as const).filter(scope => regexScopeAllowed(scope)).flatMap(scope => lists[scope].map(script => ({ scope, script }))).find(({ script }) => action === 'regex' ? script.scriptName.toLowerCase() === name.toLowerCase() : fold(script.scriptName) === fold(name));
    if (!found) return action === 'regex' ? ctx.text(cmd) : '';
    if (action === 'regex') {
      const s = st.session; const hooks = s ? { substitute: (v: string) => s.substitute(v), substituteEscaped: (v: string) => s.substitute(v, { sanitize: escapeRegexMacro }) } : regexPreviewHooks();
      return runRegexScript(found.script, ctx.text(cmd), hooks);
    }
    if (action === 'regex-state') return String(!found.script.disabled);
    const state = ctx.arg(cmd, 'state'); found.script.disabled = truth(state) ? false : falsity(state) ? true : !found.script.disabled;
    await saveRegexLists({ [found.scope]: lists[found.scope] }); return found.script.scriptName;
  });
  register('yt-script', async (ctx, cmd) => {
    try { const text = ctx.text(cmd).trim(); let id = text;
      if (!/^[a-zA-Z0-9_-]{11}$/.test(id)) { const url = new URL(text); if (!/(^|\.)(youtube\.com|youtu\.be)$/.test(url.hostname)) return ''; id = url.hostname === 'youtu.be' ? url.pathname.slice(1) : url.searchParams.get('v') || url.pathname.split('/').pop() || ''; }
      const response = await fetch('/api/search/transcript', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, lang: ctx.arg(cmd, 'lang') }) }); if (!response.ok) return ''; return response.text();
    } catch { return ''; }
  });
  for (const action of ['id', 'write', 'delete', 'rename', 'read']) register(`secret-${action}`, async (ctx, cmd) => {
    const { persistSettings } = await import('../store'); await persistSettings();
    const key = ctx.arg(cmd, 'key');
    const result = await api.scriptSecret({ action, key, value: ctx.text(cmd), id: ctx.arg(cmd, 'id'), label: ctx.arg(cmd, 'label'), empty: truth(ctx.arg(cmd, 'empty')) });
    if (action === 'write') await eventSource.emit(event_types.SECRET_WRITTEN, key);
    else if (action === 'delete') await eventSource.emit(event_types.SECRET_DELETED, key);
    else if (action === 'rename') await eventSource.emit(event_types.SECRET_EDITED, key);
    if (result.settings) { const { adoptSettings } = await import('../store'); await adoptSettings(result.settings); } return result.value;
  });
  register('preset', async (ctx, cmd) => {
    const text = ctx.text(cmd); if (!text) return st.presetName;
    const names = await api.presets(), name = names.find(n => fold(n.trim()) === fold(text.trim())) ?? new Fuse(names).search(text)[0]?.item; if (!name) return st.presetName;
    const { selectPreset } = await import('../store'); await selectPreset(name); return st.presetName;
  });
  register('proxy', async (ctx, cmd) => {
    const s = st.settings!, profile = s.profiles.find(p => p.id === s.activeProfile)!, text = ctx.text(cmd), proxies = s.proxyPresets ?? [];
    if (!text) return proxies.find(p => p.id === profile.proxyPresetId)?.name ?? '';
    const proxy = proxies.find(p => fold(p.name) === fold(text)) ?? new Fuse(proxies, { keys: ['name'] }).search(text)[0]?.item; if (!proxy) return '';
    await st.saveSettings({ profiles: s.profiles.map(p => p.id === profile.id ? { ...p, proxyPresetId: proxy.id, reverseProxy: proxy.url } : p) }, { reload: true }); return proxy.name;
  });
  register('newchat', async (ctx, cmd) => {
    const { newChat, deleteChat } = await import('../store'), file = st.session?.file; if (file && truth(ctx.arg(cmd, 'delete'))) await deleteChat(file); else await newChat(); return '';
  });
  register('random', async (ctx, cmd) => {
    const tag = ctx.text(cmd).trim(), choices = st.characters.filter(c => !tag || entityTags(c.avatar).some(t => fold(t) === fold(tag)));
    const choice = choices[Math.floor(Math.random() * choices.length)]; if (!choice) return '';
    const { selectCharacter } = await import('../store'); await selectCharacter(choice.avatar); return choice.name;
  });
  for (const action of ['add', 'remove', 'exists', 'list', 'import']) register(`tag-${action}`, async (ctx, cmd) => {
    const name = ctx.arg(cmd, 'name'), entity = name ? st.characters.find(c => c.avatar === name || fold(c.name) === fold(name)) ?? st.groups.find(g => g.id === name || fold(g.name) === fold(name)) : st.groupId ? st.groups.find(g => g.id === st.groupId) : st.character;
    const key = entity ? String('members' in entity ? entity.id : entity.avatar) : ''; if (!key) return action === 'list' ? '' : 'false';
    const tags = entityTags(key), value = ctx.text(cmd).trim(), existing = st.settings!.tags?.find(t => t.id === value || fold(t.name) === fold(value)), tag = existing?.name ?? value;
    if (action === 'list') return tags.join(', ');
    if (action === 'exists') return String(tags.some(t => fold(t) === fold(tag)));
    if (action === 'import') {
      if ('members' in entity!) return 'false'; const mode = ctx.arg(cmd, 'mode', 'ask'); if (!['all', 'existing', 'none', 'ask'].includes(mode) || mode === 'none') return 'false';
      const card = await getCharacterFull(key), imported = (card?.data.tags ?? []).filter(t => mode !== 'existing' || st.settings!.tags?.some(s => fold(s.name) === fold(t)));
      if (mode === 'ask' && imported.length && await callGenericPopup(t`Import these tags: ${imported.join(', ')}?`, POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return 'false';
      return String(await setEntityTags(key, [...new Set([...tags, ...imported])]));
    }
    if (!tag) return 'false'; const present = tags.some(t => fold(t) === fold(tag)); if (action === 'add' && present || action === 'remove' && !present) return 'false';
    return String(await setEntityTags(key, action === 'add' ? [...tags, tag] : tags.filter(t => fold(t) !== fold(tag))));
  });
  for (const [name, key, kind] of [['note', 'note_prompt', 'text'], ['note-depth', 'note_depth', 'number'], ['note-frequency', 'note_interval', 'number'], ['note-position', 'note_position', 'position'], ['note-role', 'note_role', 'role']]) register(name, async (ctx, cmd) => {
    const s = session(), text = ctx.text(cmd), meta = s.header.chat_metadata;
    const values: Record<string, number> | undefined = kind === 'position' ? { after: 0, scenario: 0, chat: 1, before_scenario: 2, before: 2 } : kind === 'role' ? { system: 0, user: 1, assistant: 2 } : undefined;
    if (text) {
      const value = kind === 'number' ? Math.abs(Number(text)) : values ? (values as Record<string, number>)[text.trim().toLowerCase()] : text;
      if (value === undefined || typeof value === 'number' && Number.isNaN(value)) return '';
      meta[key] = value; s.touch(); await s.flush();
    }
    return values ? Object.keys(values).find(value => (values as any)[value] === meta[key]) ?? '' : String(meta[key] ?? '');
  });
  register('persona-create', async (ctx, cmd) => {
    const name = ctx.arg(cmd, 'name').trim(); if (!name) return '';
    const { createPersona } = await import('./personas'); const id = await createPersona(name, await personaFields(ctx, cmd));
    if (!falsity(ctx.arg(cmd, 'select', 'true'))) { const { selectPersona } = await import('../store'); await selectPersona(id); } return id;
  });
  register('persona-update', async (ctx, cmd) => {
    const target = persona(ctx.arg(cmd, 'persona')); if (!target) return '';
    const { replacePersona } = await import('./personas'); await replacePersona(target.avatar, await personaFields(ctx, cmd)); return target.avatar;
  });
  register('persona-get', async (ctx, cmd) => {
    const target = persona(ctx.arg(cmd, 'persona')); if (!target) return '';
    const data = { ...target, position: target.position ?? 0, depth: target.depth ?? 2, role: target.role ?? 0, lorebook: target.lorebook ?? '', default: st.settings!.powerUser.default_persona === target.avatar, connections: target.connections ?? [] };
    const field = ctx.arg(cmd, 'field'), value = field ? get(data, field) : data;
    return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'pipe'), value, { objectToStringFunc: stringify });
  });
  register('persona-delete', async (ctx, cmd) => {
    const target = persona(ctx.arg(cmd, 'persona')); if (!target) return 'false';
    if (!truth(ctx.arg(cmd, 'silent')) && await callGenericPopup(t`Delete the persona "${target.name}"?`, POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return 'false';
    const { deletePersona } = await import('./personas'); await deletePersona(target.avatar);
    if (truth(ctx.arg(cmd, 'deleteAvatar'))) await api.deleteUserAvatar(target.avatar);
    if (st.settings!.powerUser.default_persona === target.avatar) { delete st.settings!.powerUser.default_persona; await st.saveSettings({ powerUser: st.settings!.powerUser }); }
    if (st.settings!.personaAvatar === target.avatar) { const { selectPersona } = await import('../store'); await selectPersona(st.settings!.personas[0]?.avatar ?? ''); } return 'true';
  });
  register('persona-duplicate', async (ctx, cmd) => {
    const target = persona(ctx.arg(cmd, 'persona')); if (!target) return '';
    const response = await fetch(api.userAvatarUrl(target.avatar, true)); const avatar = response.ok ? await response.blob() : undefined;
    const { createPersona } = await import('./personas'); const id = await createPersona(ctx.arg(cmd, 'name') || `${target.name} (copy)`, { ...target, avatar });
    if (truth(ctx.arg(cmd, 'select'))) { const { selectPersona } = await import('../store'); await selectPersona(id); } return id;
  });
  register('persona-set', async (ctx, cmd) => {
    const name = ctx.text(cmd).trim(), mode = ctx.arg(cmd, 'mode', 'all'); if (!name) return '';
    const target = mode !== 'temp' ? persona(name) : undefined;
    if (target) { const { selectPersona } = await import('../store'); await selectPersona(target.avatar); }
    else if (mode !== 'lookup') { if (st.session) { st.session.config.userName = name; st.session.notify(); } if (st.boot) st.boot.stUserName = name; }
    return '';
  });
  register('persona-lock', async (ctx, cmd) => {
    const target = currentPersona(); if (!target) return 'false';
    const type = ctx.arg(cmd, 'type', 'chat'), text = ctx.text(cmd).trim().toLowerCase(), s = st.session;
    const locked = type === 'default' ? st.settings!.powerUser.default_persona === target.avatar : type === 'character' ? !!target.connections?.some(c => c.type === 'character' && c.id === st.character?.avatar) : s?.header.chat_metadata.persona === target.avatar;
    if (!text) return String(locked);
    const next = text === 'toggle' || text === 't' ? !locked : truth(text);
    if (type === 'default') { st.settings!.powerUser.default_persona = next ? target.avatar : undefined; await st.saveSettings({ powerUser: st.settings!.powerUser }); }
    else if (type === 'character' && st.character && !st.groupId) { target.connections = (target.connections ?? []).filter(c => !(c.type === 'character' && c.id === st.character!.avatar)); if (next) target.connections.push({ type: 'character', id: st.character.avatar }); await st.saveSettings({ personas: st.settings!.personas }); }
    else if (type === 'chat' && s) { if (next) s.header.chat_metadata.persona = target.avatar; else delete s.header.chat_metadata.persona; s.touch(); await s.flush(); }
    return String(next);
  });
  register('persona-sync', async (ctx, cmd) => {
    const s = session(), range = parseRange(ctx.arg(cmd, 'range', `0-${s.messages.length - 1}`), s.messages.length); if (!range) return '';
    for (let index = range[0]; index <= range[1]; index++) if (s.messages[index].is_user) {
      const m = s.messages[index]; m.name = s.config.userName;
      if (!falsity(ctx.arg(cmd, 'avatar', 'true')) && currentPersona()) { m.original_avatar = currentPersona()!.avatar; m.force_avatar = api.userAvatarUrl(currentPersona()!.avatar); }
      s.ui?.updated(index);
    }
    s.touch(); await s.flush(); return '';
  });
  register('checkpoint-create', async (ctx, cmd) => { const s = session(); const index = Number(ctx.arg(cmd, 'mesId', String(s.messages.length - 1))); const { createCheckpoint } = await import('../store'); return createCheckpoint(index, ctx.text(cmd)); });
  register('checkpoint-get', (ctx, cmd) => { const s = session(), index = Number(ctx.arg(cmd, 'mesId', ctx.text(cmd) || String(s.messages.length - 1))); return s.messages[index]?.extra?.bookmark_link ?? ''; });
  register('checkpoint-list', (ctx, cmd) => JSON.stringify(session().messages.flatMap((m, index) => m.extra?.bookmark_link ? [truth(ctx.arg(cmd, 'links')) ? m.extra.bookmark_link : index] : [])));
  register('checkpoint-parent', () => session().header.chat_metadata.main_chat ?? '');
  register('checkpoint-go', async (ctx, cmd) => {
    const s = session(), index = Number(ctx.arg(cmd, 'mesId', ctx.text(cmd) || String(s.messages.length - 1))), name = s.messages[index]?.extra?.bookmark_link; if (!name) return '';
    const { openGroupChat } = await import('../store'); if (st.groupId) await openGroupChat(st.groupId, String(name)); else await st.openChat(s.character.avatar, String(name)); return name;
  });
  register('checkpoint-exit', async () => {
    const s = session(), name = s.header.chat_metadata.main_chat; if (!name) return '';
    const { openGroupChat } = await import('../store'); if (st.groupId) await openGroupChat(st.groupId, String(name)); else await st.openChat(s.character.avatar, String(name)); return name;
  });
  register('getglobalbooks', () => JSON.stringify(st.settings?.globalLorebooks ?? []));
  for (const kind of ['chat', 'persona', 'char']) register(`get${kind}book`, async (ctx, cmd) => {
    const text = ctx.text(cmd), s = st.session, p = currentPersona();
    if (kind === 'char' && st.groupId && !text) throw new Error('This command is not available in groups without providing a character name');
    const target = kind === 'char' ? text ? st.characters.find(c => c.avatar === text || fold(c.name) === fold(text)) ?? (/^\d+$/.test(text) ? st.characters[Number(text)] : undefined) : st.character ? st.characters.find(c => c.avatar === st.character!.avatar) : undefined : undefined;
    const card = target ? await getCharacterFull(target.avatar) : undefined;
    let name = kind === 'chat' ? s?.header.chat_metadata.world_info : kind === 'persona' ? p?.lorebook : card?.data.extensions?.world;
    const type = kind === 'char' ? ctx.arg(cmd, 'type', 'primary').toLowerCase() : 'primary';
    const filename = card?.avatar.replace(/\.[^.]+$/, '');
    const additional = kind === 'char' ? [...new Set(st.settings!.charLore.find(c => c.name === filename)?.extraBooks ?? [])].filter(Boolean) : [];
    if (type === 'additional') name = undefined;
    if (!name && !(type !== 'primary' && additional.length) && truth(ctx.arg(cmd, 'create'))) {
      if (kind === 'chat' && !s || kind === 'persona' && !p || kind === 'char' && !card) return '';
      const base = ctx.arg(cmd, 'name') || (kind === 'chat' ? s!.file : kind === 'persona' ? p!.name : card!.name); name = base; for (let i = 1; worldNames.includes(String(name)); i++) name = `${base} (${i})`;
      await createNewWorldInfo(String(name));
      if (kind === 'chat') { s!.header.chat_metadata.world_info = name; s!.touch(); await s!.flush(); }
      if (kind === 'persona') { p!.lorebook = String(name); await st.saveSettings({ personas: st.settings!.personas }, { reload: true }); }
      if (kind === 'char') {
        if (type === 'additional') { const links = st.settings!.charLore; let link = links.find(c => c.name === filename); if (!link) links.push(link = { name: filename!, extraBooks: [] }); link.extraBooks.push(String(name)); additional.push(String(name)); await st.saveSettings({ charLore: links }); }
        else { card!.data.extensions.world = name; await saveCharacter(card!); }
      }
      await st.refreshSession();
    }
    if (kind === 'char' && type !== 'primary') return JSON.stringify([...new Set([...(type === 'all' && name ? [String(name)] : []), ...additional])]);
    return String(name ?? '');
  });
  register('createentry', async (ctx, cmd) => {
    const file = ctx.arg(cmd, 'file'), book = await loadWorldInfo(file); if (!book) return '';
    const uid = freeUid(book.entries), key = ctx.arg(cmd, 'key');
    // ST: the key also becomes the entry's comment
    book.entries[uid] = newWorldEntry(uid, { key: key ? [key] : [], ...(key ? { comment: key, addMemo: true } : {}), content: ctx.text(cmd) }); await saveWorldInfo(file, book); return String(uid);
  });
  for (const kind of ['get', 'set']) register(`wi-${kind}-timed-effect`, async (ctx, cmd) => {
    const s = session(), file = ctx.arg(cmd, 'file'), uid = kind === 'get' ? ctx.text(cmd) : ctx.arg(cmd, 'uid'), effect = ctx.arg(cmd, 'effect');
    if (!['sticky', 'cooldown'].includes(effect)) return '';
    const book = await loadWorldInfo(file), entry = book?.entries[uid]; if (!entry) return '';
    const timed = s.header.chat_metadata.timedWorldInfo ??= { sticky: {}, cooldown: {} };
    const bucket = timed[effect as 'sticky' | 'cooldown'], key = `${file}.${uid}`, size = chatDepths(s.messages, { completed: true }).completed;
    if (kind === 'get') { const active = bucket[key] && Number(bucket[key].end) > size; return ctx.arg(cmd, 'format') === 'number' ? String(active ? Number(bucket[key].end) - size : 0) : String(!!active); }
    if (!entry[effect]) return '';
    const text = ctx.text(cmd), next = ['', 't', 'toggle'].includes(text.toLowerCase()) ? !bucket[key] : truth(text);
    if (next) bucket[key] = { hash: 0, start: size, end: size + Number(entry[effect]), protected: true }; else delete bucket[key];
    s.touch(); await s.flush(); return '';
  });
}
