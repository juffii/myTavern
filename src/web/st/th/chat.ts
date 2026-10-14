/** Tavern Helper chat message / displayed message / macro-like APIs. */
import { clamp, cloneDeep, get as lodashGet, groupBy, isPlainObject, range, sortBy, times, unescape as lodashUnescape } from 'lodash-es';
import YAML from 'yaml';
import { chat, st, name1, name2 } from '../state';
import { eventSource, event_types } from '../bus';
import { chatRenderer } from '../chat-dom';
import { messageFormatting, highlightCode, isFrontend } from '../format';
import { getVariablesWithoutClone } from './variables';
import { _getIframeName, registerFrameCleanup } from './frame';
import { disposeMessageFrames } from './iframe-lifecycle';
import { t } from '../../i18n';
import { checkAccess } from '../../api';
import { CHAT_MESSAGES } from '@core/agent/permissions';

type Win = Window & Record<string, any>;

const normalizeId = (id: number) => (id < 0 ? chat().length + id : id);
const inRangeId = (id: number) => id >= -chat().length && id < chat().length;

export function substitudeMacros(text: string): string {
  return st.session ? st.session.substitute(String(text)) : String(text);
}

export function getLastMessageId(): number {
  return chat().length - 1;
}

function stringToRange(input: string, min: number, max: number): { start: number; end: number } | null {
  const clampId = (v: number) => clamp(v < 0 ? max + v + 1 : v, min, max);
  let start: number;
  let end: number;
  if (/^(-?\d+)$/.test(input)) start = end = clampId(Number(input));
  else {
    const m = input.match(/^(-?\d+)-(-?\d+)$/);
    if (!m) return null;
    [start, end] = sortBy([m[1], m[2]].map(Number).map(clampId));
  }
  if (Number.isNaN(start) || Number.isNaN(end)) return null;
  return { start, end };
}

function roleOf(m: any): string {
  if (m.extra?.type === 'narrator') return m.is_user ? 'unknown' : 'system';
  return m.is_user ? 'user' : 'assistant';
}

export function getChatMessages(range_: string | number, { role = 'all', hide_state = 'all', include_swipes = false }: { role?: string; hide_state?: string; include_swipes?: boolean } = {}): any[] {
  const msgs = chat();
  const r = stringToRange(substitudeMacros(String(range_)), 0, msgs.length - 1);
  if (!r) return [];
  const out: any[] = [];
  for (let id = r.start; id <= r.end; id++) {
    const m = msgs[id];
    if (!m) continue;
    const mr = roleOf(m);
    if (role !== 'all' && mr !== role) continue;
    if (hide_state !== 'all' && (hide_state === 'hidden') !== !!m.is_system) continue;
    const swipeId = m.swipe_id ?? 0;
    let swipes: string[] = m.swipes ?? [m.mes];
    let swipesData: any[] = Array.isArray(m.variables) ? m.variables : m.variables ? Object.assign([], m.variables) : [{}];
    let swipesInfo: any[] = m.swipe_info ?? [m.extra ?? {}];
    const len = swipes.length;
    swipes = range(0, len).map(i => swipes[i] ?? '');
    swipesData = range(0, len).map(i => swipesData[i] ?? {});
    swipesInfo = range(0, len).map(i => swipesInfo[i] ?? {});
    if (include_swipes) {
      out.push({ message_id: id, name: m.name, role: mr, is_hidden: !!m.is_system, swipe_id: swipeId, swipes, swipes_data: swipesData, swipes_info: swipesInfo });
    } else {
      out.push({ message_id: id, name: m.name, role: mr, is_hidden: !!m.is_system, message: m.mes ?? '', data: swipesData[swipeId], extra: swipesInfo[swipeId], swipe_id: swipeId, swipes, swipes_data: swipesData });
    }
  }
  return cloneDeep(out);
}

async function refreshMessages(refresh: string | undefined, affected: () => Promise<void>): Promise<void> {
  if (refresh === 'all') {
    await st.session?.flush();
    await st.reloadChat();
  } else {
    st.session?.touch();
    if (refresh === 'affected' || refresh === undefined) await affected();
  }
}

export async function setChatMessages(messages: any[], { refresh = 'affected' }: { refresh?: string } = {}): Promise<void> {
  await checkAccess(CHAT_MESSAGES, 'write');
  const msgs = chat();
  const merged = Object.values(groupBy(sortBy(messages.map(m => ({ ...m, message_id: normalizeId(Number(m.message_id)) })), 'message_id'), 'message_id')).map(list => list.reduce((a, b) => ({ ...a, ...b }), {}));
  for (const cm of merged as any[]) {
    const data = msgs[cm.message_id];
    if (!data) continue;
    if (isPlainObject(data.variables)) data.variables = range(0, data.swipes?.length ?? 1).map(i => data.variables[i] ?? {});
    if (cm.name !== undefined) data.name = cm.name;
    if (cm.role !== undefined) {
      data.is_user = cm.role === 'user';
      if (cm.role === 'system') {
        data.extra ??= {};
        data.extra.type = 'narrator';
      } else if (data.extra) delete data.extra.type;
    }
    if (cm.is_hidden !== undefined) data.is_system = !!cm.is_hidden;
    if ('message' in cm || 'data' in cm) {
      if (cm.message !== undefined) {
        data.mes = cm.message;
        if (data.swipes !== undefined) data.swipes[data.swipe_id ?? 0] = cm.message;
      }
      if (cm.data !== undefined) {
        if (data.variables === undefined) data.variables = times(data.swipes?.length ?? 1, () => ({}));
        data.variables[data.swipe_id ?? 0] = cm.data;
      }
      if (cm.extra !== undefined) {
        if (data.swipe_info === undefined) data.swipe_info = times(data.swipes?.length ?? 1, () => ({}));
        data.extra = cm.extra;
        data.swipe_info[data.swipe_id ?? 0] = cm.extra;
      }
    } else if (cm.swipe_id !== undefined || cm.swipes !== undefined || cm.swipes_data !== undefined || cm.swipes_info !== undefined) {
      const maxLen = Math.max(cm.swipes?.length ?? 0, cm.swipes_data?.length ?? 0, cm.swipes_info?.length ?? 0) || data.swipes?.length || 1;
      const swipeId = clamp(cm.swipe_id ?? data.swipe_id ?? 0, 0, maxLen - 1);
      const swipes = cm.swipes ?? data.swipes ?? [data.mes];
      const swipesData = cm.swipes_data ?? data.variables ?? [{}];
      const swipesInfo = cm.swipes_info ?? data.swipe_info ?? [{}];
      data.swipes = range(0, maxLen).map(i => swipes[i] ?? '');
      data.variables = range(0, maxLen).map(i => swipesData[i] ?? {});
      data.swipe_info = range(0, maxLen).map(i => swipesInfo[i] ?? {});
      data.swipe_id = swipeId;
      data.mes = data.swipes[swipeId];
      data.extra = data.swipe_info[swipeId];
    }
  }
  await refreshMessages(refresh, async () => {
    for (const cm of merged as any[]) await refreshOneMessage(cm.message_id);
  });
}

export async function setChatMessage(fieldValues: any, messageId: number, { swipe_id = 'current', refresh = 'display_and_render_current' }: { swipe_id?: 'current' | number; refresh?: string } = {}): Promise<void> {
  await checkAccess(CHAT_MESSAGES, 'write');
  fieldValues = typeof fieldValues === 'string' ? { message: fieldValues } : fieldValues;
  const m = chat().at(messageId);
  if (!m) return;
  const id = normalizeId(messageId);
  let shouldUpdateSwipe = false;
  if (swipe_id !== 'current') {
    shouldUpdateSwipe = true;
    if (!(swipe_id == 0 || (m.swipes && swipe_id < m.swipes.length))) {
      if (!m.swipes) {
        m.swipe_id = 0;
        m.swipes = [m.mes];
        m.variables = [{}];
      }
      for (let i = m.swipes.length; i <= swipe_id; ++i) {
        m.swipes.push('');
        (m.variables ??= []).push({});
      }
    }
  }
  const prev = m.swipe_id ?? 0;
  const toSet = swipe_id === 'current' ? prev : swipe_id;
  const toUse = refresh !== 'none' ? toSet : prev;
  const message = fieldValues.message ?? (m.swipes ? m.swipes[toSet] : undefined) ?? m.mes;
  const demacroed = substitudeMacros(message);
  if (fieldValues.data) {
    if (!m.variables) m.variables = [];
    m.variables[toSet] = fieldValues.data;
  }
  if (m.swipes) {
    m.swipes[toSet] = demacroed;
    m.swipe_id = toUse;
  }
  if (toUse === toSet) m.mes = demacroed;
  await st.session?.flush();
  if (refresh === 'all') {
    await st.reloadChat();
    return;
  }
  void shouldUpdateSwipe;
  if (refresh !== 'none') {
    const el = chatRenderer.messageElement(id);
    if (el) {
      el.querySelector('.mes_text')!.innerHTML = messageFormatting(message, m.name, !!m.is_system, !!m.is_user, id);
      chatRenderer.refreshSwipeButtons();
    }
    if (refresh === 'display_and_render_current') await eventSource.emit(m.is_user ? event_types.USER_MESSAGE_RENDERED : event_types.CHARACTER_MESSAGE_RENDERED, id);
  }
}

export async function createChatMessages(messages: any[], { insert_at, insert_before = 'end', refresh = 'affected' }: { insert_at?: number | 'end'; insert_before?: number | 'end'; refresh?: string } = {}): Promise<void> {
  const s = st.session;
  if (!s) throw new Error(t('No chat is open'));
  const msgs = chat();
  let before: number | 'end' = insert_at ?? insert_before;
  before = before === 'end' ? msgs.length : clamp(before, -msgs.length, msgs.length);
  if (before < 0) before = msgs.length + before;
  const converted = messages.map(cm => {
    const out: any = {
      name: cm.name !== undefined ? cm.name : cm.role === 'system' ? 'system' : cm.role === 'user' ? name1() : name2(),
      is_user: cm.role === 'user',
      is_system: cm.is_hidden ?? false,
      send_date: new Date().toISOString(),
      mes: cm.message ?? '',
      extra: cm.extra ?? {},
    };
    if (cm.role === 'system') out.extra = { ...out.extra, type: 'narrator' };
    if (cm.data) out.variables = [cm.data];
    return out;
  });
  msgs.splice(before, 0, ...converted);
  s.touch();
  if (refresh === 'all') {
    await st.reloadChat();
    return;
  }
  for (let i = 0; i < converted.length; i++) {
    const id = before + i;
    if (refresh !== 'none') chatRenderer.inserted(id);
    await eventSource.emit(converted[i].is_user ? event_types.MESSAGE_SENT : event_types.MESSAGE_RECEIVED, id, 'extension');
    if (refresh !== 'none') await eventSource.emit(converted[i].is_user ? event_types.USER_MESSAGE_RENDERED : event_types.CHARACTER_MESSAGE_RENDERED, id);
  }
}

export async function deleteChatMessages(ids: number[], { refresh = 'affected' }: { refresh?: string } = {}): Promise<void> {
  await checkAccess(CHAT_MESSAGES, 'delete');
  const msgs = chat();
  const norm = [...new Set(ids.filter(inRangeId).map(normalizeId))].sort((a, b) => b - a);
  if (!norm.length) return;
  for (const i of norm) msgs.splice(i, 1);
  st.session?.touch();
  if (refresh === 'all') {
    await st.reloadChat();
  } else if (refresh !== 'none') {
    for (const i of norm) chatRenderer.removed(i, 1);
  }
  await eventSource.emit(event_types.MESSAGE_DELETED, msgs.length);
}

export async function rotateChatMessages(begin: number, middle: number, end: number, { refresh = 'affected' }: { refresh?: string } = {}): Promise<void> {
  await checkAccess(CHAT_MESSAGES, 'write');
  const msgs = chat();
  begin = clamp(normalizeId(begin), 0, msgs.length);
  end = clamp(normalizeId(end), 0, msgs.length);
  middle = clamp(normalizeId(middle), begin, end);
  const right = msgs.splice(middle, end - middle);
  msgs.splice(begin, 0, ...right);
  st.session?.touch();
  if (refresh === 'all') await st.reloadChat();
  else if (refresh !== 'none') {
    chatRenderer.reloaded();
    await eventSource.emit(event_types.CHAT_LOADED, { detail: {} });
  }
}

// ---- displayed messages -----------------------------------------------------------------

export function formatAsDisplayedMessage(text: string, { message_id = 'last' }: { message_id?: 'last' | 'last_user' | 'last_char' | number } = {}): string {
  const msgs = chat();
  if (!msgs.length) throw Error(t('No messages found'));
  let id: number;
  if (message_id === 'last') id = msgs.length - 1;
  else if (message_id === 'last_user') id = msgs.findLastIndex(m => m.is_user && !m.is_system);
  else if (message_id === 'last_char') id = msgs.findLastIndex(m => !m.is_user && !m.is_system);
  else if (typeof message_id === 'number') id = normalizeId(message_id);
  else throw Error(t`Invalid message_id: ${message_id}`);
  if (id < 0 || id >= msgs.length) throw Error(t`The message_id is not in [${-msgs.length}, ${msgs.length - 1}]; got: ${message_id}`);
  const m = msgs[id];
  const div = document.createElement('div');
  div.innerHTML = messageFormatting(text, m.name, !!m.is_system, !!m.is_user, id);
  for (const code of div.querySelectorAll<HTMLElement>('pre code')) if (!code.classList.contains('hljs') && !isFrontend(code.textContent ?? '')) highlightCode(code);
  return div.innerHTML;
}

export function retrieveDisplayedMessage(messageId: number): any {
  return (window as any).jQuery(`#chat > .mes[mesid = "${messageId}"]`).find('div.mes_text');
}

/** Re-render one message and fire its *_RENDERED event (TH refreshOneMessage). */
export async function refreshOneMessage(messageId: number, _$mes?: unknown): Promise<void> {
  const m = chat()[messageId];
  if (!m) return;
  chatRenderer.updated(messageId);
  await eventSource.emit(m.is_user ? event_types.USER_MESSAGE_RENDERED : event_types.CHARACTER_MESSAGE_RENDERED, messageId);
}

// ---- macro-likes ---------------------------------------------------------------------------

export interface MacroLikeContext {
  message_id?: number;
  role?: 'user' | 'assistant' | 'system';
}

export interface MacroLike {
  regex: RegExp;
  replace: (context: MacroLikeContext, substring: string, ...args: any[]) => string;
}

function variableOption(context: MacroLikeContext, type: string): any {
  if (type !== 'message') return { type };
  return { type, message_id: context.message_id ?? chat().findLastIndex(m => isPlainObject(Array.isArray(m.variables) ? m.variables[m.swipe_id ?? 0] : m.variables?.[m.swipe_id ?? 0])) };
}

function omitDollar(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(omitDollar);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([k]) => !k.startsWith('$')).map(([k, x]) => [k, omitDollar(x)]));
  return v;
}

function safeVariables(option: any): Record<string, any> {
  try {
    return getVariablesWithoutClone(option);
  } catch {
    return {};
  }
}

const FORMAT_RE = /^(.*)\{\{format_(message|chat|character|preset|global)_variable::(.*?)\}\}/im;
function applyFormat(context: MacroLikeContext, _s: string, prefix: string, type: string, path: string): string {
  const m = prefix.match(FORMAT_RE);
  if (m) prefix = applyFormat(context, '', m[1], m[2], m[3]) + prefix.slice(m[0].length);
  const value = omitDollar(lodashGet(safeVariables(variableOption(context, type)), lodashUnescape(path), null));
  return prefix + (typeof value === 'string' ? value : YAML.stringify(value, { blockQuote: 'literal' }).trimEnd()).replaceAll('\n', '\n' + ' '.repeat(prefix.length));
}

/** like format_*_variable, but string values inside the YAML are always double-quoted */
const FORMAT_QUOTED_RE = /^(.*)\{\{format_(message|chat|character|preset|global)_variable_quoted::(.*?)\}\}/im;
function applyFormatQuoted(context: MacroLikeContext, _s: string, prefix: string, type: string, path: string): string {
  const m = prefix.match(FORMAT_QUOTED_RE);
  if (m) prefix = applyFormatQuoted(context, '', m[1], m[2], m[3]) + prefix.slice(m[0].length);
  const value = omitDollar(lodashGet(safeVariables(variableOption(context, type)), lodashUnescape(path), null));
  const text = typeof value === 'string' ? value : YAML.stringify(value, { blockQuote: 'literal', defaultKeyType: 'PLAIN', defaultStringType: 'QUOTE_DOUBLE' }).trimEnd();
  return prefix + text.replaceAll('\n', '\n' + ' '.repeat(prefix.length));
}

export const macros: MacroLike[] = [
  {
    regex: /\{\{get_(message|chat|character|preset|global)_variable::(.*?)\}\}/gi,
    replace: (context, _s, type: string, path: string) => {
      const value = omitDollar(lodashGet(safeVariables(variableOption(context, type)), lodashUnescape(path), null));
      return typeof value === 'string' ? value : JSON.stringify(value);
    },
  },
  {
    regex: /^(.*)\{\{format_(message|chat|character|preset|global)_variable_quoted::(.*?)\}\}/gim,
    replace: applyFormatQuoted as MacroLike['replace'],
  },
  {
    regex: /^(.*)\{\{format_(message|chat|character|preset|global)_variable::(.*?)\}\}/gim,
    replace: applyFormat as MacroLike['replace'],
  },
];

export function registerMacroLike(regex: RegExp, replace: MacroLike['replace']): { unregister: () => void } {
  const macro = { regex, replace };
  if (!macros.some(m => m.regex.source === regex.source)) macros.push(macro);
  return { unregister: () => { const index = macros.indexOf(macro); if (index !== -1) macros.splice(index, 1); } };
}

export function _registerMacroLike(this: Win, regex: RegExp, replace: MacroLike['replace']) {
  const r = registerMacroLike(regex, replace);
  const unregisterCleanup = registerFrameCleanup(_getIframeName.call(this), r.unregister);
  const unregister = () => { unregisterCleanup(); r.unregister(); this.removeEventListener('pagehide', unregister); };
  this.addEventListener('pagehide', unregister);
  return { unregister };
}

export function unregisterMacroLike(regex: RegExp): void {
  const i = macros.findIndex(m => m.regex.source === regex.source);
  if (i !== -1) macros.splice(i, 1);
}

export function replaceMacroLike(text: string, context: MacroLikeContext): string {
  for (const macro of macros) {
    macro.regex.lastIndex = 0;
    text = text.replace(macro.regex, (sub: string, ...args: any[]) => {
      try {
        return macro.replace(context, sub, ...args);
      } catch {
        return sub;
      }
    });
  }
  return text;
}

const macroMatches = (text: string) =>
  macros.some(m => {
    m.regex.lastIndex = 0;
    return m.regex.test(text);
  });

/** TH demacroOnRender: apply macro-likes to a rendered message. */
export function demacroOnRender(messageId: number): void {
  if ((st.settings?.extensionSettings?.tavern_helper?.macro?.enabled ?? true) === false) return;
  const mes = chatRenderer.messageElement(messageId);
  const text = mes?.querySelector<HTMLElement>('.mes_text');
  if (!mes || !text || !macroMatches(text.textContent ?? '')) return;
  // as in TH, message variables come from the latest message that has them, not from this message
  const role = mes.getAttribute('is_user') === 'true' ? 'user' : 'assistant';
  disposeMessageFrames(text);
  text.innerHTML = replaceMacroLike(text.innerHTML, { role });
  for (const code of text.querySelectorAll<HTMLElement>('code')) {
    if (!macroMatches(code.textContent ?? '')) continue;
    code.textContent = replaceMacroLike(code.textContent ?? '', { role });
    code.classList.remove('hljs');
    highlightCode(code);
  }
}

/** TH demacroOnPrompt (GENERATE_AFTER_DATA) */
export function demacroOnPrompt(data: { prompt: any[] }, _dryRun: boolean): void {
  // macro-likes only read variables, so dry runs (prompt preview) get them too
  if ((st.settings?.extensionSettings?.tavern_helper?.macro?.enabled ?? true) === false) return;
  for (const message of data.prompt ?? []) {
    if (!message.content || message.frozen) continue;
    if (typeof message.content === 'string') message.content = replaceMacroLike(message.content, { role: message.role });
    else if (Array.isArray(message.content)) for (const item of message.content) if (item.type === 'text') item.text = replaceMacroLike(item.text, { role: message.role });
  }
}
