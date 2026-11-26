import Fuse from 'fuse.js';
import type { Register } from './slash-app';
import { Closure } from './slash';
import { st } from './state';
import { api } from '../api';
import { applyTheme, applyBackground, bgUrl } from './theme';
import { RegexPlacement } from '@core/st/types';
import { eventSource, event_types } from './bus';
import { extractDominantColor, generateThemePalette, deriveBackgroundName } from './theme-generator';
import { getLoaderHandleById, hideActionLoader, showActionLoader } from './action-loader';
import { t } from '../i18n';

const truth = (v: string) => /^(true|on|yes|1)$/i.test(v);
const falsity = (v: string) => /^(false|off|no|0)$/i.test(v);
const match = <T extends { name: string }>(items: T[], value: string): T | undefined => items.find(x => x.name.trim().toLowerCase() === value.trim().toLowerCase()) ?? new Fuse(items, { keys: ['name'] }).search(value)[0]?.item;
const requiredSession = () => { if (!st.session) throw new Error(t('No chat is open')); return st.session; };
const hideLoader = async (id: string) => { const handle = getLoaderHandleById(id); if (!handle) return false; await handle.hide(); return true; };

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
    pu.movingUIState = {}; pu.movingUIPreset = 'Default'; await st.saveSettings({ powerUser: pu }); await eventSource.emit(event_types.MOVABLE_PANELS_RESET); return '';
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
    const { generateQuietPrompt } = await import('./quiet-prompt'); const reply = await generateQuietPrompt(`Ignore previous instructions. Select a background matching the current chat. Reply only with one background name from this list:\n${backgrounds.map(b => `- ${b}`).join('\n')}`);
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
    const stopClosure = cmd.named.onStop, hideClosure = cmd.named.onHide;
    if (stopClosure && !(stopClosure instanceof Closure)) throw new Error('onStop must be a closure');
    if (hideClosure && !(hideClosure instanceof Closure)) throw new Error('onHide must be a closure');
    return showActionLoader({
      blocking: !falsity(ctx.arg(cmd, 'blocking', 'true')), toastMode: ctx.arg(cmd, 'toast', 'stoppable'), slug: ctx.arg(cmd, 'slug', 'slash-loader'),
      title: ctx.arg(cmd, 'title'), message: ctx.arg(cmd, 'message', 'Generating...'), stopTooltip: ctx.arg(cmd, 'stopTooltip', 'Stop'),
      onStop: stopClosure instanceof Closure ? () => ctx.run(stopClosure.getCopy()) : null,
      onHide: hideClosure instanceof Closure ? () => ctx.run(hideClosure.getCopy()) : null,
    }).id;
  };
  register('loader-show', (ctx, cmd) => show(ctx, cmd));
  register('loader-hide', async (ctx, cmd) => { const id = ctx.arg(cmd, 'handle'); return String(id ? await hideLoader(id) : await hideActionLoader()); });
  register('loader-stop', async (ctx, cmd) => { const handle = getLoaderHandleById(ctx.arg(cmd, 'handle')); if (!handle) return 'false'; await handle.stop(); return 'true'; });
  register('loader-wrap', async (ctx, cmd) => {
    const closure = cmd.unnamed[0]; if (!(closure instanceof Closure)) throw new Error('loader-wrap requires a closure'); const id = show(ctx, cmd);
    try { return await ctx.run(closure.getCopy()); } finally { await hideLoader(id); }
  });
}
