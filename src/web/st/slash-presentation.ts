import Fuse from 'fuse.js';
import type { Register } from './slash-app';
import { Closure } from './slash';
import { st } from './state';
import { api } from '../api';
import { applyTheme, applyBackground, bgUrl } from './theme';
import { RegexPlacement } from '@core/st/types';
import { eventSource, event_types } from './bus';
import { extractDominantColor, generateThemePalette, deriveBackgroundName } from './theme-generator';

const truth = (v: string) => /^(true|on|yes|1)$/i.test(v);
const falsity = (v: string) => /^(false|off|no|0)$/i.test(v);
const match = <T extends { name: string }>(items: T[], value: string): T | undefined => items.find(x => x.name.trim().toLowerCase() === value.trim().toLowerCase()) ?? new Fuse(items, { keys: ['name'] }).search(value)[0]?.item;
const requiredSession = () => { if (!st.session) throw new Error('未打开聊天'); return st.session; };
const loaders = new Map<string, { id: string; element: HTMLElement; blocking: boolean; stop: () => Promise<void>; onHide?: () => Promise<unknown> }>();
async function hideLoader(id: string): Promise<boolean> {
  const handle = loaders.get(id); if (!handle) return false;
  handle.element.remove(); loaders.delete(id);
  document.getElementById('action-loader-overlay')?.classList.toggle('active', [...loaders.values()].some(h => h.blocking));
  await handle.onHide?.(); return true;
}

export function installPresentationSlashCommands(register: Register): void {
  register('reasoning-get', (ctx, cmd) => { const s = requiredSession(), number = parseInt(ctx.text(cmd), 10); return String(s.messages[Number.isNaN(number) ? s.messages.length - 1 : number]?.extra?.reasoning ?? ''); });
  register('reasoning-set', async (ctx, cmd) => {
    const s = requiredSession(), index = Number(ctx.arg(cmd, 'at', String(s.messages.length - 1))), m = s.messages[index]; if (!m) return '';
    const value = ctx.text(cmd); (m.extra ??= {}).reasoning = value; m.extra.reasoning_type = 'manual';
    s.touch(); s.ui?.updated(index); await s.flush();
    const details = document.querySelector<HTMLDetailsElement>(`#chat .mes[mesid="${index}"] .mes_reasoning_details`);
    if (details && cmd.named.collapse !== undefined) details.open = falsity(ctx.arg(cmd, 'collapse')); return value;
  });
  register('reasoning-parse', (ctx, cmd) => {
    const text = ctx.text(cmd), p = st.settings!.powerUser.reasoning ?? {}; if (!text || !p.prefix || !p.suffix) return text;
    const esc = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    let reasoning = '', found = false; let content = text.replace(new RegExp(`${falsity(ctx.arg(cmd, 'strict')) ? '' : '^\\s*?'}${esc(p.prefix)}(.*?)${esc(p.suffix)}`, 's'), (_, inner) => { found = true; reasoning = inner; return ''; });
    if (found) { reasoning = reasoning.trim(); content = content.trim(); }
    if (ctx.arg(cmd, 'return') === 'content') return content;
    return !falsity(ctx.arg(cmd, 'regex', 'true')) && st.session ? st.session.regexed(reasoning, RegexPlacement.REASONING) : reasoning;
  });
  register('reasoning-format', (ctx, cmd) => {
    const p = st.settings!.powerUser.reasoning ?? {}, reasoning = ctx.arg(cmd, 'reasoning'); if (!p.prefix || !p.suffix || !reasoning) return '';
    return `${ctx.sub(p.prefix)}${reasoning}${ctx.sub(p.suffix)}${ctx.sub(p.separator ?? '')}${ctx.text(cmd)}`;
  });
  for (const name of ['reasoning-template', 'sysprompt']) register(name, async (ctx, cmd) => {
    const pu = st.settings!.powerUser, kind = name === 'sysprompt' ? 'sysprompt' : 'reasoning', text = ctx.text(cmd); pu[kind] ??= {};
    if (kind === 'sysprompt' && !pu[kind].enabled && !truth(ctx.arg(cmd, 'forceGet'))) return '';
    if (!text) return pu[kind].name ?? '';
    const template = match(await api.templates(kind), text); if (!template) return '';
    Object.assign(pu[kind], template.data, { name: template.name }); await st.saveSettings({ powerUser: pu }, { reload: true }); return template.name;
  });
  for (const name of ['sysprompt-on', 'sysprompt-off', 'sysprompt-state']) register(name, async (ctx, cmd) => {
    const pu = st.settings!.powerUser, p = pu.sysprompt ??= {}, text = ctx.text(cmd);
    if (name !== 'sysprompt-state' || text) { p.enabled = name === 'sysprompt-on' || name === 'sysprompt-state' && truth(text); await st.saveSettings({ powerUser: pu }, { reload: true }); }
    return name === 'sysprompt-state' ? String(!!p.enabled) : '';
  });
  for (const action of ['collapse', 'expand', 'toggle']) register(`reasoning-${action}`, async (ctx, cmd) => {
    const { parseRange } = await import('./slash'), s = requiredSession(), value = ctx.text(cmd), range = value ? parseRange(value, s.messages.length) : [0, s.messages.length - 1]; if (!range) return '';
    for (let index = range[0]; index <= range[1]; index++) for (const details of document.querySelectorAll<HTMLDetailsElement>(`#chat .mes[mesid="${index}"] .mes_reasoning_details`)) details.open = action === 'expand' || action === 'toggle' && !details.open;
    return '';
  });
  register('theme', async (ctx, cmd) => {
    const pu = st.settings!.powerUser, text = ctx.text(cmd); if (!text) return pu.theme ?? '';
    const theme = match(await api.themes(), text); if (!theme) return '';
    Object.assign(pu, theme.data, { theme: theme.name }); applyTheme(); await st.saveSettings({ powerUser: pu });
    const { reloadMarkdownProcessor } = await import('./format'); reloadMarkdownProcessor(); const { chatRenderer } = await import('./chat-dom'); chatRenderer.reloaded(); return '';
  });
  register('css-var', (ctx, cmd) => {
    const target = ({ chat: '#chat', background: '#bg1', gallery: '#gallery', zoomedAvatar: 'div.zoomed_avatar' } as Record<string, string>)[ctx.arg(cmd, 'to', 'chat')], name = ctx.arg(cmd, 'varname');
    if (!target || !name.startsWith('--')) throw new Error('Invalid CSS variable or target');
    for (const el of document.querySelectorAll<HTMLElement>(target)) el.style.setProperty(name, ctx.text(cmd)); return '';
  });
  register('vn', async () => { const pu = st.settings!.powerUser; pu.waifuMode = !pu.waifuMode; applyTheme(); await st.saveSettings({ powerUser: pu }); return ''; });
  register('movingui', async (ctx, cmd) => {
    const preset = match(await api.templates('movingUI'), ctx.text(cmd)); if (!preset) return '';
    const pu = st.settings!.powerUser; pu.movingUIPreset = preset.name; pu.movingUIState = preset.data.movingUIState ?? {}; applyTheme(); await st.saveSettings({ powerUser: pu }); return '';
  });
  register('resetpanels', async () => {
    const pu = st.settings!.powerUser; for (const id of Object.keys(pu.movingUIState ?? {})) { const el = document.getElementById(id); if (el) for (const key of Object.keys(pu.movingUIState[id])) el.style.removeProperty(key); }
    pu.movingUIState = {}; pu.movingUIPreset = 'Default'; await st.saveSettings({ powerUser: pu }); return '';
  });
  register('bgcol', async (ctx, cmd) => {
    const bg = ctx.arg(cmd, 'bg'); const url = bg ? /^https?:\/\//.test(bg) ? bg : `/backgrounds/${encodeURIComponent(bg)}` : getComputedStyle(document.getElementById('bg1')!).backgroundImage.replace(/^url\(['"]?/, '').replace(/['"]?\)$/, ''); if (!url || url === 'none') return '';
    const name = ctx.arg(cmd, 'name') || `bgcol - ${deriveBackgroundName(url)}`; if (!truth(ctx.arg(cmd, 'force')) && (await api.themes()).some(t => t.name === name)) return '';
    const img = new Image(); img.crossOrigin = 'anonymous'; const loaded = new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error('Failed to load background image')); }); img.src = url; await loaded;
    const pu = st.settings!.powerUser, colors = generateThemePalette(extractDominantColor(img)); await api.saveTheme(name, { ...pu, ...colors, name }); Object.assign(pu, colors, { theme: name }); applyTheme(); await st.saveSettings({ powerUser: pu }); return '';
  });
  register('lockbg', async () => { const s = requiredSession(), bg = document.getElementById('bg1'); if (bg) s.header.chat_metadata.custom_background = getComputedStyle(bg).backgroundImage; s.touch(); await s.flush(); applyBackground(); return ''; });
  register('unlockbg', async () => { const s = requiredSession(); delete s.header.chat_metadata.custom_background; s.touch(); await s.flush(); applyBackground(); return ''; });
  register('autobg', async () => {
    const backgrounds = await api.backgrounds(); if (!backgrounds.length) return '';
    const { generateQuietPrompt } = await import('./th/generate'); const reply = await generateQuietPrompt(`Ignore previous instructions. Select a background matching the current chat. Reply only with one background name from this list:\n${backgrounds.map(b => `- ${b}`).join('\n')}`);
    const name = new Fuse(backgrounds).search(reply)[0]?.item ?? backgrounds.find(b => reply.toLowerCase().includes(b.toLowerCase())); if (!name) return '';
    await st.saveSettings({ background: { ...st.settings!.background, name } }); applyBackground(); await eventSource.emit(event_types.FORCE_SET_BACKGROUND, { url: bgUrl(name), path: name }); return '';
  });
  for (const name of ['stop-strings', 'start-reply-with']) register(name, async (ctx, cmd) => {
    const pu = st.settings!.powerUser, key = name === 'stop-strings' ? 'custom_stopping_strings' : 'user_prompt_bias', value = ctx.text(cmd), force = truth(ctx.arg(cmd, 'force'));
    if (!value && !force) return pu[key] ?? '';
    if (name === 'stop-strings') { const list = JSON.parse(value.trim() || '[]'); if (!Array.isArray(list)) throw new Error('Invalid list format'); pu[key] = JSON.stringify(list.map(String)); } else pu[key] = value;
    await st.saveSettings({ powerUser: pu }, { reload: true }); return pu[key];
  });
  const show = (ctx: Parameters<Parameters<Register>[1]>[0], cmd: Parameters<Parameters<Register>[1]>[1]) => {
    const id = crypto.randomUUID(), blocking = !falsity(ctx.arg(cmd, 'blocking', 'true')), toast = ctx.arg(cmd, 'toast', 'stoppable');
    const stopClosure = cmd.named.onStop, hideClosure = cmd.named.onHide;
    if (stopClosure && !(stopClosure instanceof Closure)) throw new Error('onStop must be a closure');
    if (hideClosure && !(hideClosure instanceof Closure)) throw new Error('onHide must be a closure');
    let overlay = document.getElementById('action-loader-overlay'); if (!overlay) { overlay = document.createElement('div'); overlay.id = 'action-loader-overlay'; overlay.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>'; document.body.append(overlay); }
    const el = document.createElement('div'); el.className = 'action-loader-toast'; el.dataset.slug = ctx.arg(cmd, 'slug', 'slash-loader'); el.dataset.loaderId = id;
    if (toast !== 'none') { const text = document.createElement('span'); text.textContent = [ctx.arg(cmd, 'title'), ctx.arg(cmd, 'message', 'Generating...')].filter(Boolean).join(' · '); el.append(text); }
    const stop = async () => { try { if (stopClosure instanceof Closure) await ctx.run(stopClosure.getCopy()); else st.session?.stop(); } finally { await hideLoader(id); } };
    if (toast === 'stoppable') { const button = document.createElement('button'); button.className = 'action-loader-stop fa-solid fa-stop-circle menu_button'; button.title = ctx.arg(cmd, 'stopTooltip', 'Stop'); button.onclick = () => void stop(); el.append(button); }
    if (toast === 'none') el.hidden = true; document.body.append(el); loaders.set(id, { id, element: el, blocking, stop, onHide: hideClosure instanceof Closure ? () => ctx.run(hideClosure.getCopy()) : undefined }); overlay.classList.toggle('active', [...loaders.values()].some(h => h.blocking)); return id;
  };
  register('loader-show', (ctx, cmd) => show(ctx, cmd));
  register('loader-hide', async (ctx, cmd) => { const id = ctx.arg(cmd, 'handle'); if (id) return String(await hideLoader(id)); const ids = [...loaders.keys()]; for (const id of ids) await hideLoader(id); return String(ids.length > 0); });
  register('loader-stop', async (ctx, cmd) => { const handle = loaders.get(ctx.arg(cmd, 'handle')); if (!handle) return 'false'; await handle.stop(); return 'true'; });
  register('loader-wrap', async (ctx, cmd) => {
    const closure = cmd.unnamed[0]; if (!(closure instanceof Closure)) throw new Error('loader-wrap requires a closure'); const id = show(ctx, cmd);
    try { return await ctx.run(closure.getCopy()); } finally { await hideLoader(id); }
  });
}
