import Fuse from 'fuse.js';
import type { Ctx, Command } from './slash';
import { setInput } from './slash';
import type { SlashCommand } from '@core/stscript-command';
import type { Character, ChatMessage } from '@core/st/types';
import { RegexPlacement } from '@core/st/types';
import { normalizeCard } from '@core/st/card';
import { ensureSwipes, syncSwipe, swipeIndex } from '@core/st/chat';
import { COMPLETION_SOURCES, sourceOf, sourcePatch, connectionSettings, normalizeEndpoint } from '@core/llm/connections';
import { tokenizers } from '@core/tokens';
import { promptState as st } from './state';
import { api } from '../api';
import type { Profile } from '../api';
import { getCharacterFull, saveCharacter } from './data';
import { eventSource, event_types } from './bus';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from './popup';
import { slashCommandReturnHelper } from './slash-return';
import { currentGroup } from './groups';
import { setOpenCharacter } from './state';
import { runGenerationCommand } from './generation-command';
import { t } from '../i18n';

export type Register = (names: string | string[], handler: (ctx: Ctx, cmd: Command) => unknown, props?: Partial<SlashCommand>) => void;
const truth = (value: string) => /^(true|on|yes|1)$/i.test(value);
const falsity = (value: string) => /^(false|off|no|0)$/i.test(value);
const current = () => { if (!st.session) throw new Error(t('No chat is open')); return st.session; };
const fold = (value: string) => value.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const find = (name?: string) => name ? st.characters.find(c => fold(c.avatar) === fold(name) || fold(c.name) === fold(name)) : st.characters[st.thisChid ?? -1];
const profile = () => { const s = st.settings; const p = s?.profiles.find(p => p.id === s.activeProfile) ?? s?.profiles[0]; if (!p) throw new Error('No connection profile'); return p; };
const indexOf = (text: string, length: number, fallback = length - 1) => {
  if (!text) return fallback;
  const n = Number(text); return n < 0 || Object.is(n, -0) ? length + n : n;
};
const at = (ctx: Ctx, cmd: Command) => cmd.named.at === undefined ? undefined : indexOf(ctx.arg(cmd, 'at'), current().messages.length);
async function updated(index: number): Promise<void> {
  const s = current(); syncSwipe(s.messages[index]); s.touch();
  await eventSource.emit(event_types.MESSAGE_EDITED, index);
  s.ui?.updated(index);
  await eventSource.emit(event_types.MESSAGE_UPDATED, index);
  await s.flush();
}
async function updateProfile(patch: Partial<Profile>, id = profile().id): Promise<void> {
  const { recordConnection } = await import('@core/llm/connections');
  const s = st.settings!;
  await st.saveSettings({ profiles: s.profiles.map(p => p.id === id ? { ...p, saved: p.draft ? undefined : p.saved ?? recordConnection(p, s.presetName), ...patch } : p) }, { reload: true });
}
async function connect(): Promise<void> {
  const { persistSettings } = await import('../store'); await persistSettings();
  // The panel owns cancellation, key drafts, model lists and the visible connection status.
  const button = document.getElementById('api_button_openai') as HTMLButtonElement | null;
  if (button) { button.click(); return; }
  const p = profile();
  await api.models(p.id);
  st.onlineStatus = 'Valid'; await eventSource.emit(event_types.ONLINE_STATUS_CHANGED, st.onlineStatus);
}
const fields: Record<string, string> = { name: 'name', description: 'description', firstMessage: 'first_mes', personality: 'personality', scenario: 'scenario', messageExamples: 'mes_example', creatorNotes: 'creator_notes', systemPrompt: 'system_prompt', postHistoryInstructions: 'post_history_instructions', creator: 'creator', characterVersion: 'character_version', tags: 'tags' };
function editCard(card: Character, ctx: Ctx, cmd: Command, creating = false): void {
  for (const [arg, field] of Object.entries(fields)) if (cmd.named[arg] !== undefined) {
    const value = ctx.arg(cmd, arg); (card.data as any)[field] = field === 'tags' ? value.split(',').map(t => t.trim()).filter(Boolean) : value;
  }
  card.name = card.data.name;
  const ex = card.data.extensions ??= {};
  if (creating || cmd.named.world !== undefined) ex.world = ctx.arg(cmd, 'world');
  if (creating || cmd.named.favorite !== undefined) ex.fav = truth(ctx.arg(cmd, 'favorite'));
  if (creating || cmd.named.talkativeness !== undefined) { const n = Number(ctx.arg(cmd, 'talkativeness', '0.5')); if (Number.isFinite(n)) ex.talkativeness = n; }
  if (creating || ['depthPrompt', 'depthPromptDepth', 'depthPromptRole'].some(name => cmd.named[name] !== undefined)) {
    const depth = ex.depth_prompt ??= { prompt: '', depth: 4, role: 'system' };
    if (creating || cmd.named.depthPrompt !== undefined) depth.prompt = ctx.arg(cmd, 'depthPrompt');
    if (creating || cmd.named.depthPromptDepth !== undefined) depth.depth = Number(ctx.arg(cmd, 'depthPromptDepth', '4'));
    if (creating || cmd.named.depthPromptRole !== undefined) depth.role = ctx.arg(cmd, 'depthPromptRole', 'system');
  }
}
async function avatarImage(value: string): Promise<Blob | undefined> {
  if (!value) return undefined;
  const url = value.startsWith('data:') || /^https?:\/\//i.test(value) ? value : `data:image/png;base64,${value}`;
  const res = await fetch(url); if (!res.ok) throw new Error(`Avatar download failed: ${res.status}`);
  const blob = await res.blob(); if (!blob.type.startsWith('image/')) throw new Error('Avatar must be an image');
  return blob;
}

export function installAppSlashCommands(register: Register): void {
  for (const kind of ['instruct', 'context'] as const) register(kind, async (ctx, cmd) => {
    const text = ctx.text(cmd).trim(), pu = st.settings!.powerUser;
    if (!text) return kind === 'instruct' && !pu.instruct?.enabled && !truth(ctx.arg(cmd, 'forceGet')) ? '' : pu[kind]?.preset ?? '';
    const templates = await api.templates(kind);
    const target = templates.find(t => fold(t.name) === fold(text)) ?? new Fuse(templates, { keys: ['name'] }).search(text)[0]?.item;
    if (!target) return '';
    pu[kind] = { ...pu[kind], ...target.data, preset: target.name };
    await st.saveSettings({ powerUser: pu }, { reload: true }); return target.name;
  });
  for (const name of ['instruct-on', 'instruct-off', 'instruct-state']) register(name === 'instruct-state' ? [name, 'instruct-toggle'] : name, async (ctx, cmd) => {
    const pu = st.settings!.powerUser; pu.instruct ??= { enabled: false };
    if (name === 'instruct-state' && !ctx.text(cmd)) return String(!!pu.instruct.enabled);
    pu.instruct.enabled = name === 'instruct-on' || name === 'instruct-state' && truth(ctx.text(cmd));
    await st.saveSettings({ powerUser: pu }, { reload: true }); return name === 'instruct-state' ? String(pu.instruct.enabled) : '';
  });
  const member = (text: string) => {
    const group = currentGroup(); if (!group || !text.trim()) return undefined;
    const members = group.members.map((avatar, index) => ({ avatar, index, id: st.characters.findIndex(c => c.avatar === avatar), name: st.characters.find(c => c.avatar === avatar)?.name ?? avatar }));
    const index = parseInt(text, 10); return Number.isNaN(index) ? new Fuse(members, { keys: ['avatar', 'name'] }).search(text)[0]?.item : members[index];
  };
  register(['go', 'char'], async (ctx, cmd) => {
    const text = ctx.text(cmd).trim(); if (!text) return currentGroup()?.name ?? st.character?.name ?? '';
    const target = find(text); if (target) { await st.openChat(target.avatar); return target.name; }
    const group = st.groups.find(g => g.id === text || fold(g.name) === fold(text)); if (!group) return '';
    const { openGroupChat } = await import('../store'); await openGroupChat(group.id); return group.name;
  });
  register(['member-get', 'getmember', 'memberget'], (ctx, cmd) => {
    const found = member(ctx.text(cmd)), field = ctx.arg(cmd, 'field', 'name'); return found && ['name', 'index', 'id', 'avatar'].includes(field) ? String(found[field as keyof typeof found]) : '';
  });
  register(['member-count', 'countmember', 'membercount'], () => currentGroup() ? String(currentGroup()!.members.filter(a => st.characters.some(c => c.avatar === a)).length) : '');
  register(['member-add', 'addmember', 'memberadd'], async (ctx, cmd) => {
    const group = currentGroup(), card = find(ctx.text(cmd)); if (!group || !card || group.members.includes(card.avatar)) return '';
    group.members.push(card.avatar); await api.saveGroup(group); const { refreshGroups } = await import('../store'); await refreshGroups();
    await eventSource.emit(event_types.GROUP_UPDATED, group); return card.name;
  });
  for (const [action, aliases] of Object.entries({ disable: ['disable', 'disablemember', 'memberdisable'], enable: ['enable', 'enablemember', 'memberenable'], remove: ['removemember', 'memberremove'], up: ['upmember', 'memberup'], down: ['downmember', 'memberdown'] })) register([`member-${action}`, ...aliases], async (ctx, cmd) => {
    const group = currentGroup(), found = member(ctx.text(cmd)); if (!group || !found) return '';
    if (action === 'disable' && !group.disabled_members.includes(found.avatar)) group.disabled_members.push(found.avatar);
    if (action === 'enable' || action === 'remove') group.disabled_members = group.disabled_members.filter(a => a !== found.avatar);
    if (action === 'remove') group.members.splice(found.index, 1);
    if (action === 'up' || action === 'down') { const next = found.index + (action === 'up' ? -1 : 1); if (next >= 0 && next < group.members.length) [group.members[found.index], group.members[next]] = [group.members[next], group.members[found.index]]; }
    await api.saveGroup(group); const { refreshGroups } = await import('../store'); await refreshGroups(); await eventSource.emit(event_types.GROUP_UPDATED, group); return '';
  });
  register(['member-peek', 'peek', 'memberpeek', 'peekmember'], async (ctx, cmd) => {
    const found = member(ctx.text(cmd)); if (!found || st.session?.groupBusy) return '';
    const card = await getCharacterFull(found.avatar); setOpenCharacter(card, st.session?.file);
    const { useApp } = await import('../store'); useApp.setState(s => ({ editing: card.avatar, version: s.version + 1 }));
    const { openDrawerById } = await import('../ui/shell'); openDrawerById('right-nav-panel'); return '';
  });
  register('trigger', async (ctx, cmd) => {
    const s = current();
    const found = st.groupId && ctx.text(cmd) ? member(ctx.text(cmd)) : undefined;
    return runGenerationCommand(s, truth(ctx.arg(cmd, 'await')), async () => { setInput(''); await s.generate('normal', { forceChid: found?.id }); });
  });
  register(['?', 'help'], async (ctx, cmd) => {
    const { SlashCommandParser } = await import('./slash');
    const topic = ctx.text(cmd).trim().replace(/^\//, '');
    const command = SlashCommandParser.commands[topic];
    const box = document.createElement('div');
    if (command instanceof (await import('@core/stscript-command')).SlashCommand) box.append(command.renderHelpDetails(topic));
    else box.innerHTML = new SlashCommandParser().getHelpString();
    await callGenericPopup(box, POPUP_TYPE.TEXT, '', { wide: true, allowVerticalScrolling: true, leftAlign: true }); return '';
  });
  register('pick-icon', async () => { const { showFontAwesomePicker } = await import('./icon-picker'); return (await showFontAwesomePicker()) ?? 'false'; });
  register('char-create', async (ctx, cmd) => {
    const name = ctx.arg(cmd, 'name').trim(); if (!name) return '';
    const card = normalizeCard({ data: { name } }, ''); editCard(card, ctx, cmd, true);
    const image = await avatarImage(ctx.arg(cmd, 'avatar'));
    const { avatar } = await api.createCharacter(card, image); await st.refreshCharacters();
    if (!falsity(ctx.arg(cmd, 'select', 'true'))) await st.openChat(avatar);
    return avatar;
  });
  register('char-update', async (ctx, cmd) => {
    const target = find(ctx.arg(cmd, 'char')); if (!target) return '';
    const card = structuredClone(await getCharacterFull(target.avatar)); editCard(card, ctx, cmd);
    await saveCharacter(card);
    const image = await avatarImage(ctx.arg(cmd, 'avatar')); if (image) await api.replaceCharacterImage(card.avatar, image);
    await st.refreshCharacters(); await st.refreshSession(); return card.avatar;
  });
  register(['char-duplicate', 'dupe'], async (ctx, cmd) => {
    const target = find(ctx.arg(cmd, 'char')); if (!target) return '';
    const { avatar } = await api.duplicateCharacter(target.avatar); await st.refreshCharacters();
    if (truth(ctx.arg(cmd, 'select'))) await st.openChat(avatar); return avatar;
  });
  register('char-delete', async (ctx, cmd) => {
    const target = find(ctx.arg(cmd, 'char')); if (!target) return 'false';
    const deleteChats = truth(ctx.arg(cmd, 'deleteChats'));
    if (!truth(ctx.arg(cmd, 'silent')) && await callGenericPopup(deleteChats ? t`Delete the character "${target.name}" and all its chats?` : t`Delete the character "${target.name}"?`, POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return 'false';
    const { closeChat } = await import('../store'); if (st.character?.avatar === target.avatar) await closeChat();
    await api.deleteCharacter(target.avatar, deleteChats); await st.refreshCharacters();
    await eventSource.emit(event_types.CHARACTER_DELETED, { id: target.avatar, character: target }); return 'true';
  });
  register('rename-char', async (ctx, cmd) => {
    if (!st.character || st.groupId) return 'false';
    let name = ctx.text(cmd).trim();
    if (!name && falsity(ctx.arg(cmd, 'silent', 'true'))) { const input = await callGenericPopup(t('Character name'), POPUP_TYPE.INPUT, st.character.name); if (typeof input === 'string') name = input.trim(); }
    if (!name) return 'false';
    const avatar = st.character.avatar, file = st.session?.file;
    const { cancelCharacterSave } = await import('./data'); cancelCharacterSave(avatar); await saveCharacter(st.character); await st.session?.flush();
    const { persistSettings, closeChat, adoptSettings } = await import('../store'); await persistSettings(); await closeChat();
    const result = await api.renameCharacter(avatar, name, truth(ctx.arg(cmd, 'chats')));
    await adoptSettings(result.settings); await st.refreshCharacters(); await st.openChat(result.avatar, file); return 'true';
  });
  register('swipe', async (ctx, cmd) => {
    const s = current();
    const direction = ctx.arg(cmd, 'direction', 'right'); if (direction !== 'left' && direction !== 'right') throw new Error(`Invalid swipe direction: ${direction}`);
    return runGenerationCommand(s, truth(ctx.arg(cmd, 'await')), () => s.swipe(s.messages.length - 1, direction));
  });
  register('renamechat', async (ctx, cmd) => { const name = ctx.text(cmd).trim(); if (name && st.session) { const { renameChat } = await import('../store'); await renameChat(st.session.file, name); } return ''; });
  register('closechat', async () => { const { closeChat } = await import('../store'); await closeChat(); return ''; });
  register('tempchat', async () => { const { openTemporaryChat } = await import('../store'); await openTemporaryChat(); return ''; });
  register('delchat', async () => {
    const s = current(); if (await callGenericPopup(t`Delete the chat "${s.file}"?`, POPUP_TYPE.CONFIRM) === POPUP_RESULT.AFFIRMATIVE) {
      const { deleteChat } = await import('../store'); await deleteChat(s.file);
    } return '';
  });
  register(['chat-manager', 'chat-history', 'manage-chats'], () => { window.dispatchEvent(new CustomEvent('mt-open', { detail: 'chats' })); return ''; });
  register(['panels', 'togglepanels'], () => {
    const panels = ['left-nav-panel', 'right-nav-panel'].map(id => document.getElementById(id)).filter((e): e is HTMLElement => !!e);
    const hide = panels.some(p => !p.classList.contains('displayNone'));
    for (const p of panels) p.classList.toggle('displayNone', hide); return '';
  });
  for (const [names, style] of [[['single', 'story'], 2], [['bubble', 'bubbles'], 1], [['flat', 'default'], 0]] as const) register([...names], async () => {
    st.settings!.powerUser.chat_display = style; await st.saveSettings({ powerUser: st.settings!.powerUser });
    const { applyTheme } = await import('./theme'); applyTheme(); return '';
  });
  register(['bg', 'background'], async (ctx, cmd) => {
    const text = ctx.text(cmd).trim(); if (!text) return st.settings?.background.name ?? '';
    const list = await api.backgrounds(); const found = list.find(n => fold(n) === fold(text)) ?? new Fuse(list).search(text)[0]?.item;
    if (!found) return '';
    await st.saveSettings({ background: { ...st.settings!.background, name: found } });
    const { applyBackground, bgUrl } = await import('./theme'); applyBackground();
    await eventSource.emit(event_types.FORCE_SET_BACKGROUND, { url: bgUrl(found), path: found }); return found;
  });
  register('message-role', async (ctx, cmd) => {
    const s = current(), index = indexOf(ctx.arg(cmd, 'at'), s.messages.length), m = s.messages[index]; if (!m) return '';
    const role = ctx.text(cmd).trim().toLowerCase(); if (!['user', 'assistant', 'system'].includes(role)) return m.extra?.type === 'narrator' ? 'system' : m.is_user ? 'user' : 'assistant';
    m.extra ??= {}; if (role === 'system') m.extra.type = 'narrator'; else delete m.extra.type;
    m.is_user = role === 'user'; await updated(index); return role;
  });
  register('message-name', async (ctx, cmd) => {
    const s = current(), index = indexOf(ctx.arg(cmd, 'at'), s.messages.length), m = s.messages[index]; if (!m) return '';
    const text = ctx.text(cmd).trim(); if (!text) return m.name;
    const target = m.is_user ? st.settings?.personas.find(p => fold(p.name) === fold(text) || p.avatar === text) : find(text);
    m.name = target?.name ?? text; m.original_avatar = target?.avatar ?? 'img/ai4.png';
    m.force_avatar = target ? m.is_user ? api.userAvatarUrl(target.avatar) : api.avatarUrl(target.avatar) : 'img/ai4.png';
    await updated(index); return m.name;
  });
  register('sysname', async (ctx, cmd) => { const s = current(); s.header.chat_metadata.narrator_name = ctx.text(cmd) || 'System'; s.touch(); await s.flush(); return ''; });
  for (const names of [['send'], ['sendas'], ['sys', 'nar', 'narrate'], ['comment']]) register(names, async (ctx, cmd) => {
    const s = current(), kind = names[0];
    const text = s.regexed(ctx.text(cmd), RegexPlacement.SLASH_COMMAND); const position = at(ctx, cmd);
    let id: number;
    if (kind === 'send') id = await s.sendUserMessage(text, { insertAt: position, name: ctx.arg(cmd, 'name') || undefined, compact: truth(ctx.arg(cmd, 'compact')) });
    else {
      const name = ctx.arg(cmd, 'name') || (kind === 'sys' ? String(s.header.chat_metadata.narrator_name || 'System') : kind === 'comment' ? 'Note' : s.charName);
      const avatar = kind === 'sendas' ? find(ctx.arg(cmd, 'avatar') || name) : undefined;
      const msg: ChatMessage = { name, is_user: false, is_system: kind === 'comment', send_date: new Date().toISOString(), mes: text,
        extra: { ...(kind === 'sys' ? { type: 'narrator' } : kind === 'comment' ? { type: 'comment' } : {}), isSmallSys: truth(ctx.arg(cmd, 'compact')) },
        ...(avatar ? { original_avatar: avatar.avatar, force_avatar: api.avatarUrl(avatar.avatar) } : {}),
      };
      id = await s.addMessage(msg, { type: 'command', insertBefore: position });
    }
    await s.flush(); return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'none'), s.messages[id], { objectToStringFunc: x => x.mes });
  }, { rawQuotes: true });
  register(['delname', 'cancel'], async (ctx, cmd) => {
    const name = ctx.text(cmd); if (!name) return '';
    const s = current(); for (let i = s.messages.length - 1; i >= 0; i--) if (s.messages[i].name === name) await s.deleteMessages(i);
    await s.flush(); return '';
  });
  register(['addswipe', 'swipeadd'], async (ctx, cmd) => {
    const s = current(), m = s.messages.at(-1), text = ctx.text(cmd); if (!m || m.is_user || m.is_system || !text) return '';
    ensureSwipes(m); syncSwipe(m); m.swipes!.push(text);
    m.swipe_info!.push({ send_date: new Date().toISOString(), extra: { gen_id: Date.now(), api: 'manual', model: 'slash command' } });
    const id = m.swipes!.length - 1; s.touch();
    if (truth(ctx.arg(cmd, 'switch'))) await s.setSwipe(s.messages.length - 1, id); else s.ui?.updated(s.messages.length - 1);
    await s.flush(); return String(id);
  });
  register(['delswipe', 'swipedel'], async (ctx, cmd) => {
    const s = current(), m = s.messages.at(-1); if (!m || m.is_user || m.is_system) return '';
    ensureSwipes(m); const value = ctx.text(cmd), id = value ? Number(value) - 1 : swipeIndex(m);
    if (!Number.isInteger(id) || id < 0 || id >= m.swipes!.length) return '';
    s.deleteSwipe(s.messages.length - 1, id); await s.flush(); return String(swipeIndex(m));
  });
  register('ask', async (ctx, cmd) => {
    if (st.groupId) return '';
    const target = find(ctx.arg(cmd, 'name')); if (!target) return '';
    const { generateAsCharacter } = await import('../store');
    const message = await generateAsCharacter(target.avatar, ctx.text(cmd));
    return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'pipe'), message, { objectToStringFunc: x => x?.mes ?? '' });
  });
  register('sysgen', async (ctx, cmd) => {
    const text = ctx.text(cmd); if (!text) return '';
    const { generateQuietPrompt } = await import('./quiet-prompt');
    setInput(''); const reply = await generateQuietPrompt({ quietPrompt: text, trimToSentence: truth(ctx.arg(cmd, 'trim')) });
    const s = current(); const id = await s.addMessage({ name: ctx.arg(cmd, 'name') || String(s.header.chat_metadata.narrator_name || 'System'), is_user: false, is_system: false, mes: s.regexed(reply, RegexPlacement.SLASH_COMMAND), send_date: new Date().toISOString(), extra: { type: 'narrator', isSmallSys: truth(ctx.arg(cmd, 'compact')) } }, { type: 'command', insertBefore: at(ctx, cmd) });
    await s.flush(); return slashCommandReturnHelper.doReturn(ctx.arg(cmd, 'return', 'none'), s.messages[id], { objectToStringFunc: x => x.mes });
  });
  register('api', async (ctx, cmd) => {
    const text = ctx.text(cmd).trim().toLowerCase(); if (!text) return sourceOf(profile()).id;
    const name = ({ anthropic: 'claude', google: 'makersuite', chatcompletion: 'openai' } as Record<string, string>)[text] ?? text;
    if (!COMPLETION_SOURCES.some(s => s.id === name)) throw new Error(`Invalid API: ${text}`);
    if (sourceOf(profile()).id !== name) { await updateProfile(sourcePatch(profile(), name)); await connect(); }
    return text;
  });
  register('model', async (ctx, cmd) => {
    const text = ctx.text(cmd).trim(); if (!text) return profile().model;
    const picker = document.querySelector<HTMLSelectElement>('select.model_custom_select');
    const options = picker ? Array.from(picker.options).filter(o => o.value) : [];
    const match = options.find(o => fold(o.value) === fold(text) || fold(o.text) === fold(text))
      ?? new Fuse(options, { keys: ['value', 'text'] }).search(text)[0]?.item;
    const model = match?.value ?? text; await updateProfile({ model }); return model;
  });
  register(['api-url', 'server'], async (ctx, cmd) => {
    const requested = ctx.arg(cmd, 'api'); const name = requested || sourceOf(profile()).id;
    if (!COMPLETION_SOURCES.some(s => s.id === name)) throw new Error(`Invalid API: ${name}`);
    const p = profile(), active = sourceOf(p).id === name;
    const text = ctx.text(cmd).trim(); if (!text) return active ? p.baseUrl : p.sourceSettings?.[name]?.baseUrl ?? COMPLETION_SOURCES.find(s => s.id === name)!.url;
    const url = new URL(text); if (!['http:', 'https:'].includes(url.protocol)) throw new Error('API URL must use HTTP or HTTPS');
    if (active) await updateProfile({ baseUrl: normalizeEndpoint(text) });
    else await updateProfile({ sourceSettings: { ...p.sourceSettings, [name]: connectionSettings({ ...p, ...sourcePatch(p, name), baseUrl: normalizeEndpoint(text) }) } });
    if (active && !falsity(ctx.arg(cmd, 'connect', 'true'))) await connect(); return normalizeEndpoint(text);
  });
  register(['prompt-post-processing', 'ppp'], async (ctx, cmd) => {
    const value = ctx.text(cmd).trim().toLowerCase(); if (!value) return profile().postProcessing || 'none';
    if (!['none', 'merge', 'semi', 'strict', 'single', 'merge_tools', 'semi_tools', 'strict_tools'].includes(value)) throw new Error(`Invalid prompt post-processing: ${value}`);
    await updateProfile({ postProcessing: value === 'none' ? '' : value }); return value === 'none' ? '' : value;
  });
  register('tokenizer', async (ctx, cmd) => {
    const text = ctx.text(cmd).trim().toUpperCase().replace(/-/g, '_'), pu = st.settings!.powerUser;
    if (text) { const id = tokenizers[text as keyof typeof tokenizers]; if (id === undefined) throw new Error(`Invalid tokenizer: ${text}`); pu.tokenizer = id; await st.saveSettings({ powerUser: pu }, { reload: true }); }
    return Object.entries(tokenizers).find(([, id]) => id === (pu.tokenizer ?? tokenizers.BEST_MATCH))?.[0] ?? 'BEST_MATCH';
  });
  register('fuzzy', (ctx, cmd) => {
    const text = ctx.text(cmd), raw = ctx.arg(cmd, 'list'); if (!text || !raw) return '';
    const variables = st.session?.vars.macroVariables();
    let list: unknown; try { list = JSON.parse(String(ctx.scope.has(raw) ? ctx.scope.getVariable(raw) : variables?.getLocal(raw) ?? variables?.getGlobal(raw) ?? raw)); } catch { return ''; }
    if (!Array.isArray(list)) return '';
    const n = Number(ctx.arg(cmd, 'threshold', '0.4')); if (Number.isNaN(n)) return '';
    const opts = { includeScore: true, findAllMatches: true, ignoreLocation: true, threshold: Math.max(0, Math.min(1, n)) };
    if (ctx.arg(cmd, 'mode', 'first').trim().toLowerCase() === 'best') return new Fuse(list, opts).search(text)[0]?.item ?? '';
    const fuse = new Fuse([text], opts); return list.find(item => fuse.search(String(item)).length) ?? '';
  });
  register('reroll-pick', async (ctx, cmd) => {
    const s = current(), meta = s.header.chat_metadata, raw = ctx.text(cmd), n = raw ? parseInt(raw, 10) : NaN;
    meta.pick_reroll_seed = Number.isNaN(n) ? Number(meta.pick_reroll_seed ?? 0) + 1 : n; s.touch(); await s.flush(); return String(meta.pick_reroll_seed);
  });
  register(['chat-jump', 'chat-scrollto', 'floor-teleport'], async (ctx, cmd) => {
    const index = Number(ctx.text(cmd)), s = current(); if (!Number.isInteger(index) || index < 0 || index >= s.messages.length) return '';
    const { chatRenderer } = await import('./chat-dom'); chatRenderer.showMoreMessages(s.messages.length);
    const message = document.querySelector<HTMLElement>(`#chat .mes[mesid="${index}"]`); message?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    message?.animate([{ backgroundColor: 'var(--SmartThemeQuoteColor)' }, { backgroundColor: 'transparent' }], { duration: 2000 }); return '';
  });
  register('pm-render', async (ctx, cmd) => {
    if (!falsity(ctx.arg(cmd, 'refresh', 'true')) && st.session) await st.session.buildPrompt('normal', st.session.messages, { isDryRun: true });
    st.session?.notify(); const { openDrawerById } = await import('../ui/shell'); openDrawerById('left-nav-panel'); return '';
  });
  register(['beep', 'ding'], async () => {
    const sound = new Audio('/sounds/message.mp3'); await sound.play().catch(() => {}); return '';
  });
}
