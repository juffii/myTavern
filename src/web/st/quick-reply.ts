/**
 * Quick Reply v2: sets from the ST data dir (QuickReplies/*.json), the button bar above the input
 * (#qr--bar, ST's markup and stylesheet), auto-execution hooks and `/qr`.
 * Which sets are shown comes from extension_settings.quickReplyV2 (global), the chat's
 * `quickReply` metadata and the character config, as in ST.
 */
import { api } from '../api';
import { st, chatMetadata, extensionSettings } from './state';
import { eventSource, event_types } from './bus';
import { executeSlashCommands, getInput, type Scope, type ScriptExecutionOptions } from './slash';

import { normalizeQuickReplySet, collectQuickReplyLinks, rewriteQuickReplyLinks, type QuickReplySettings, type QuickReplyConfig, type SetLink } from '@core/quick-reply';
import type { QuickReply, QuickReplySet } from '@core/quick-reply';
import { QuickReplyApi } from '@core/quick-reply-api';
import { transferQuickReply } from '@core/quick-reply-transfer';
import { installQuickReplyApi } from './quick-reply-api';
import { installQuickReplyCommands } from './quick-reply-commands';
import { t } from '../i18n';
export type { QuickReply, QuickReplySet } from '@core/quick-reply';

export const qrSets: QuickReplySet[] = [];

export function qrSettings(): QuickReplySettings {
  const ext = extensionSettings();
  ext.quickReplyV2 ??= { isEnabled: false, isCombined: false, isPopout: false, showPopoutButton: true, config: { setList: [] }, characterConfigs: {} };
  const q = ext.quickReplyV2;
  q.config ??= { setList: [] };
  q.config.setList ??= [];
  q.characterConfigs ??= {};
  q.showPopoutButton ??= true;
  q.isPopout ??= false;
  // ST hydrates `set` into objects in memory; keep the saved form (names)
  for (const list of [q.config.setList, ...Object.values<any>(q.characterConfigs).map(c => c?.setList ?? [])]) {
    for (const l of list) if (l && typeof l.set === 'object') l.set = l.set.name;
  }
  return q;
}

export async function loadQuickReplySets(): Promise<void> {
  const list = await api.quickReplies();
  const sets: QuickReplySet[] = [];
  for (const item of list) {
    try { sets.push(normalizeQuickReplySet(item.data, item.name)); }
    catch (err) { console.warn(`[myTavern] Invalid quick reply set: ${item.name}`, err); }
  }
  qrSets.splice(0, qrSets.length, ...sets.sort((a, b) => a.name.localeCompare(b.name)));
  renderQuickReplyBar();
  changed();
}

const subscribers = new Set<() => void>();
export const subscribeQuickReplies = (fn: () => void) => { subscribers.add(fn); return () => { subscribers.delete(fn); }; };
const changed = () => subscribers.forEach(fn => fn());
let fileWrites: Promise<unknown> = Promise.resolve();
const writeFile = <T,>(work: () => Promise<T>): Promise<T> => {
  const next = fileWrites.catch(() => {}).then(work); fileWrites = next; return next;
};
export const quickReplyApi = new QuickReplyApi({
  sets: qrSets,
  globalConfig: () => qrSettings().config,
  chatConfig: () => st.session ? (chatMetadata().quickReply ??= { setList: [] }) : undefined,
  // API mutations are already applied in memory. Older disk responses must not replace newer edits.
  saveSet: snapshot => writeFile(() => api.saveQuickReplySet(snapshot)),
  deleteSet: name => deleteQuickReplySet(name),
  saveConfig: () => saveQuickReplyConfig(),
  changed: () => { renderQuickReplyBar(); changed(); },
  failed: error => (window as any).toastr?.error(error.message, t('Could not save quick replies')),
  execute: (set, qr, args, options) => executeQuickReply(set, qr, args, options),
  executeIndex: index => executeQuickReplyByIndex(index),
});

export async function saveQuickReplySet(set: QuickReplySet, create = false): Promise<QuickReplySet> {
  const snapshot = structuredClone(set);
  const before = getSet(set.name);
  const version = before && JSON.stringify(before);
  const saved = await writeFile(() => api.saveQuickReplySet(snapshot, create));
  const existing = getSet(set.name);
  if (existing && (JSON.stringify(existing) === version || JSON.stringify(existing) === JSON.stringify(snapshot))) Object.assign(existing, saved);
  else if (!existing) qrSets.push(saved);
  renderQuickReplyBar();
  changed();
  return existing ?? saved;
}

export async function saveQuickReplyConfig(): Promise<void> {
  renderQuickReplyBar();
  changed();
  st.session?.touch();
  await Promise.all([st.saveSettings({ extensionSettings: extensionSettings() }), st.session?.flush()]);
}

export async function transferQuickReplyBetweenSets(from: string, to: string, id: number, copy = false): Promise<QuickReply> {
  await quickReplyApi.whenIdle();
  return transferQuickReply({ getSet, saveSet: saveQuickReplySet }, from, to, id, copy);
}

/** Settings links and the open chat use names, just like ST's serialized configs. */
async function rewriteReferences(from: string, to?: string): Promise<void> {
  const q = qrSettings();
  for (const config of [q.config, ...Object.values(q.characterConfigs), chatMetadata().quickReply as QuickReplyConfig | undefined]) {
    rewriteQuickReplyLinks(config, from, to);
  }
  for (const set of qrSets) {
    if (!set.qrList.some(qr => qr.contextList?.some(link => link.set === from))) continue;
    const draft = structuredClone(set);
    for (const qr of draft.qrList) qr.contextList = qr.contextList?.flatMap(link => link.set !== from ? [link] : to ? [{ ...link, set: to }] : []);
    await saveQuickReplySet(draft);
  }
  await saveQuickReplyConfig();
}

export async function renameQuickReplySet(from: string, to: string): Promise<void> {
  if (from === to) return;
  const saved = await writeFile(() => api.renameQuickReplySet(from, to));
  const existing = getSet(from);
  if (existing) Object.assign(existing, saved);
  else qrSets.push(saved);
  await rewriteReferences(from, to);
  renderQuickReplyBar();
  changed();
}

export async function deleteQuickReplySet(name: string): Promise<void> {
  await writeFile(() => api.deleteQuickReplySet(name));
  const index = qrSets.findIndex(set => set.name === name);
  if (index >= 0) qrSets.splice(index, 1);
  await rewriteReferences(name);
  renderQuickReplyBar();
  changed();
}

export function getSet(name: string | RegExp): QuickReplySet | undefined {
  return qrSets.find(s => s.name === name) ?? (name instanceof RegExp ? qrSets.find(s => name.test(s.name)) : undefined);
}

/** Sets in effect: global, then chat, then character (ST QuickReplyConfig order). */
export function activeLinks(): SetLink[] {
  return collectQuickReplyLinks(qrSettings(), chatMetadata().quickReply, st.character?.avatar)
    .map(l => ({ ...l, set: typeof l.set === 'object' ? (l.set as any).name : l.set, isVisible: l.isVisible !== false }));
}

/** ST QuickReplySet.execute: slash script, or text sent as the user. */
export async function executeQuickReply(set: QuickReplySet, qr: QuickReply, args: Record<string, string> = {}, options: ScriptExecutionOptions & { isAutoExecute?: boolean; isRun?: boolean; message?: string } = {}): Promise<string> {
  const ta = document.querySelector<HTMLTextAreaElement>('#send_textarea');
  const current = ta?.value ?? getInput();
  let message = options.message ?? qr.message;
  if (!options.isAutoExecute && !options.isRun && set.injectInput && current) message = set.placeBeforeInput ? `${message} ${current}` : `${current} ${message}`;
  if (message.trim().startsWith('/') && !set.disableSend) {
    const r = await executeSlashCommands(message, { ...options, args, source: options.source ?? `${set.name}.${qr.label}` });
    const controller = options.controller ?? options.scope?.getExecution()?.controller;
    if (controller) {
      if (r.isAborted) { controller.stop(); controller.check(); }
      if (r.isError) throw new Error(r.errorMessage);
    }
    if (r.isError) (window as any).toastr?.error(r.errorMessage, t`Quick reply failed: ${qr.label}`);
    return String(r.pipe);
  }
  message = message.replace(/\{\{arg::([^}]+)\}\}/gi, (_match, key: string) => args[key] ?? '');
  message = st.session?.substitute(message, { input: current }) ?? message;
  if (set.disableSend) {
    if (ta) {
      ta.value = message;
      ta.dispatchEvent(new Event('input', { bubbles: true }));
      ta.focus();
    }
    return '';
  }
  if (ta) {
    ta.value = message;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  document.querySelector<HTMLElement>('#send_but')?.click();
  return '';
}

export async function runQuickReply(setName: string, label: string, args: Record<string, string> = {}, options: ScriptExecutionOptions = {}): Promise<string> {
  let set: QuickReplySet | undefined;
  let qr: QuickReply | undefined;
  if (!setName) {
    for (const link of activeLinks()) {
      const candidate = getSet(link.set);
      const reply = candidate?.qrList.find(q => q.label === label);
      if (candidate && reply) return executeQuickReply(candidate, reply, args, { ...options, isRun: true });
    }
    if (label.includes('.')) [setName, label] = [label.slice(0, label.indexOf('.')), label.slice(label.indexOf('.') + 1)];
  }
  if (setName) {
    set = getSet(setName);
    qr = set?.qrList.find(q => q.label === label || String(q.id) === label);
  } else {
    for (const l of activeLinks()) {
      const s = getSet(l.set);
      const found = s?.qrList.find(q => q.label === label || String(q.id) === label);
      if (found) {
        set = s;
        qr = found;
        break;
      }
    }
  }
  if (!set || !qr) throw new Error(t`Quick reply not found: ${setName ? setName + '.' : ''}${label}`);
  return executeQuickReply(set, qr, args, { ...options, isRun: true });
}

/** ST /qr uses a zero-based index into global and chat sets, including hidden replies. */
export async function executeQuickReplyByIndex(index: number): Promise<string> {
  const q = qrSettings();
  const links: SetLink[] = [...q.config.setList, ...(chatMetadata().quickReply?.setList ?? [])];
  const replies = links.flatMap(link => { const set = getSet(link.set); return set ? set.qrList.map(qr => ({ set, qr })) : []; });
  const found = Number.isInteger(index) && index >= 0 ? replies[index] : undefined;
  if (!found) throw new Error(t`No quick reply at index ${index}`);
  return executeQuickReply(found.set, found.qr);
}

// ---- bar --------------------------------------------------------------------------------

function requestEdit(set: QuickReplySet, qr: QuickReply): void {
  window.dispatchEvent(new CustomEvent('mytavern:edit-quick-reply', { detail: { set: set.name, id: qr.id } }));
}

let closeContext: (() => void) | undefined;
function showContext(set: QuickReplySet, qr: QuickReply, anchor: HTMLElement): void {
  closeContext?.();
  if (!qr.contextList?.some(link => getSet(link.set))) return;
  const blocker = document.createElement('div');
  blocker.className = 'ctx-blocker';
  const menu = document.createElement('ul');
  menu.className = 'ctx-menu list-group mt-qr-context';
  menu.setAttribute('role', 'menu');
  const rect = anchor.getBoundingClientRect();
  menu.style.position = 'fixed';
  menu.style.left = `${Math.max(5, Math.min(rect.left, window.innerWidth - 260))}px`;
  menu.style.maxHeight = '60vh';
  menu.style.overflowY = 'auto';
  const close = () => { blocker.remove(); document.removeEventListener('keydown', onKey); closeContext = undefined; };
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  blocker.addEventListener('click', e => { if (e.target === blocker) close(); });
  const build = (parent: QuickReply, root: HTMLUListElement, message: string, hierarchy: string[], labels: string[]) => {
    for (const link of parent.contextList ?? []) {
      const target = getSet(link.set);
      if (!target || hierarchy.includes(target.name)) continue;
      const header = document.createElement('li');
      header.className = 'list-group-item ctx-header'; header.textContent = target.name; root.append(header);
      const ownSet = target.qrList.includes(parent);
      for (const item of target.qrList.filter(x => ownSet ? x.isHidden && !!x.icon : !x.isHidden)) {
        const li = document.createElement('li'); li.className = 'list-group-item ctx-item';
        const button = document.createElement('button'); button.type = 'button'; button.className = 'menu_button';
        if (item.icon) {
          const icon = document.createElement('i'); icon.className = `qr--button-icon fa-solid ${item.icon}`; button.append(icon);
        }
        if (!item.icon || item.showLabel) button.append(document.createTextNode(item.label));
        button.title = item.title || item.message; button.setAttribute('aria-label', item.label);
        button.setAttribute('role', 'menuitem');
        const chained = link.isChained && message && item.message ? `${message} | ${item.message}` : item.message;
        const parents = [...labels, parent.label];
        button.onclick = e => {
          e.stopPropagation(); close();
          const finalMessage = chained.replace(/%%parent(-\d+)?%%/g, (_match, index) => parents.slice(Number(index ?? -1))[0] ?? '');
          void executeQuickReply(target, item, {}, { message: finalMessage }).catch(reportError);
        };
        li.append(button);
        const sub = document.createElement('ul'); sub.className = 'ctx-sub-menu list-group'; sub.hidden = true;
        build(item, sub, chained, [...hierarchy, target.name], parents);
        if (sub.children.length) {
          li.classList.add('ctx-has-children');
          const expander = document.createElement('button'); expander.className = 'ctx-expander menu_button';
          expander.textContent = '⋮'; expander.setAttribute('aria-label', t`${item.label} submenu`); expander.setAttribute('aria-expanded', 'false');
          expander.onclick = e => { e.stopPropagation(); sub.hidden = !sub.hidden; expander.setAttribute('aria-expanded', String(!sub.hidden)); };
          li.append(expander, sub);
        }
        root.append(li);
      }
    }
  };
  build(qr, menu, qr.message, [], []);
  blocker.append(menu); document.body.append(blocker); closeContext = close;
  menu.style.top = `${Math.max(5, Math.min(rect.bottom, window.innerHeight - menu.offsetHeight - 5))}px`;
  menu.querySelector<HTMLButtonElement>('button')?.focus();
}

const reportError = (err: unknown) => (window as any).toastr?.error((err as Error).message, t('Quick reply failed'));
function renderSet(set: QuickReplySet): HTMLElement {
  const group = document.createElement('div'); group.className = 'qr--buttons';
  if (set.color && set.color !== 'transparent') {
    group.classList.add('qr--color');
    if (set.onlyBorderColor) group.classList.add('qr--borderColor');
    group.style.setProperty('--qr--color', set.color);
  }
  for (const qr of set.qrList.filter(x => !x.isHidden)) {
    const button = document.createElement('div');
    button.className = 'qr--button menu_button interactable'; button.tabIndex = 0; button.setAttribute('role', 'button');
    button.dataset.setName = set.name; button.dataset.qr = String(qr.id); button.title = qr.title || qr.message;
    if (qr.icon) {
      const icon = document.createElement('div'); icon.className = `qr--button-icon fa-solid ${qr.icon}`; button.append(icon);
    }
    if (!qr.icon || qr.showLabel) {
      const label = document.createElement('div'); label.className = 'qr--button-label'; label.textContent = qr.label; button.append(label);
    }
    button.onclick = e => {
      if (e.shiftKey) requestEdit(set, qr);
      else void executeQuickReply(set, qr).catch(reportError);
    };
    button.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); button.click(); } };
    button.oncontextmenu = e => { e.preventDefault(); showContext(set, qr, button); };
    if (qr.contextList?.some(link => getSet(link.set))) {
      button.classList.add('qr--hasCtx');
      const expander = document.createElement('div'); expander.className = 'qr--button-expander'; expander.textContent = '⋮'; expander.tabIndex = 0;
      expander.setAttribute('role', 'button'); expander.setAttribute('aria-label', t`${qr.label} context menu`);
      expander.onclick = e => { e.stopPropagation(); showContext(set, qr, button); };
      expander.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); expander.click(); } };
      button.append(expander);
    }
    group.append(button);
  }
  return group;
}

let popoutPosition = { left: 20, top: 100 };
export function renderQuickReplyBar(): void {
  closeContext?.();
  document.getElementById('qr--bar')?.remove();
  document.getElementById('qr--popout')?.remove();
  const form = document.querySelector<HTMLElement>('#send_form');
  if (!form) return;
  const q = qrSettings();
  const sets = q.isEnabled ? activeLinks().filter(l => l.isVisible).map(l => getSet(l.set)).filter((s): s is QuickReplySet => !!s) : [];
  if (!q.isEnabled) return;
  const root = document.createElement('div');
  let holder = root;
  if (q.isPopout) {
    root.id = 'qr--popout'; root.className = 'qr--popout draggable mt-qr-popout';
    root.style.left = `${popoutPosition.left}px`; root.style.top = `${popoutPosition.top}px`;
    const header = document.createElement('div'); header.className = 'qr--header';
    header.innerHTML = `<div class="qr--controls panelControlBar flex-container"><div id="qr--popoutheader" class="fa-solid fa-grip drag-grabber hoverglow"></div><div class="qr--close fa-solid fa-circle-xmark hoverglow" role="button" tabindex="0" title="${t('Pop the quick replies back in')}"></div></div>`;
    const close = header.querySelector<HTMLElement>('.qr--close')!;
    close.onclick = () => { q.isPopout = false; void saveQuickReplyConfig(); };
    close.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); close.click(); } };
    const grip = header.querySelector<HTMLElement>('.drag-grabber')!;
    grip.onpointerdown = e => {
      const rect = root.getBoundingClientRect(); const dx = e.clientX - rect.left, dy = e.clientY - rect.top;
      grip.setPointerCapture(e.pointerId);
      grip.onpointermove = ev => {
        popoutPosition = { left: Math.max(0, Math.min(ev.clientX - dx, window.innerWidth - root.offsetWidth)), top: Math.max(0, Math.min(ev.clientY - dy, window.innerHeight - 32)) };
        root.style.left = `${popoutPosition.left}px`; root.style.top = `${popoutPosition.top}px`;
      };
      grip.onpointerup = () => { grip.onpointermove = null; };
    };
    holder = document.createElement('div'); holder.className = 'qr--body'; root.append(header, holder); document.body.append(root);
  } else {
    root.id = 'qr--bar'; root.className = 'flex-container flexGap5'; form.insertBefore(root, form.firstChild);
    if (q.showPopoutButton) {
      root.classList.add('popoutVisible');
      const trigger = document.createElement('div'); trigger.id = 'qr--popoutTrigger'; trigger.className = 'menu_button fa-solid fa-window-restore';
      trigger.title = t('Pop out the quick replies'); trigger.tabIndex = 0; trigger.setAttribute('role', 'button');
      trigger.onclick = () => { q.isPopout = true; void saveQuickReplyConfig(); };
      trigger.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.stopPropagation(); e.preventDefault(); trigger.click(); } };
      root.append(trigger);
    }
  }
  if (q.isCombined) {
    const combined = document.createElement('div'); combined.className = 'qr--buttons'; holder.append(combined); holder = combined;
  }
  for (const set of sets) holder.append(renderSet(set));
}

// ---- auto execution -----------------------------------------------------------------------

const autoStack: boolean[] = [];
async function autoExecute(pick: (qr: QuickReply) => boolean | undefined): Promise<void> {
  if (!qrSettings().isEnabled || autoStack.at(-1)) return;
  const owner = st.session;
  for (const l of activeLinks()) {
    const set = getSet(l.set);
    if (!set) continue;
    for (const qr of set.qrList) {
      if (!pick(qr)) continue;
      if (owner !== st.session) return;
      autoStack.push(!!qr.preventAutoExecute);
      try {
        await executeQuickReply(set, qr, {}, { isAutoExecute: true });
      } catch (e) {
        console.warn('[myTavern] quick reply auto-execute failed', e);
      } finally { autoStack.pop(); }
    }
  }
}

let installed = false;
const renderedAutomation = new WeakMap<object, string>();
function newlyRendered(id: number): boolean {
  const message = st.session?.messages[id];
  if (!message) return false;
  const key = `${message.extra?.mytavern?.operationId ?? ''}:${message.swipe_id ?? 0}:${message.mes}`;
  if (renderedAutomation.get(message) === key) return false;
  renderedAutomation.set(message, key);
  return true;
}
export function installQuickReply(): void {
  if (installed) return;
  installed = true;
  eventSource.on(event_types.CHAT_CHANGED, async () => {
    renderQuickReplyBar();
    changed();
    if (st.session) await autoExecute(qr => qr.executeOnChatChange);
  });
  eventSource.on(event_types.CHAT_CREATED, () => autoExecute(qr => qr.executeOnNewChat));
  eventSource.on(event_types.USER_MESSAGE_RENDERED, (id: number) => newlyRendered(id) ? autoExecute(qr => qr.executeOnUser) : undefined);
  eventSource.on(event_types.GENERATION_AFTER_COMMANDS, () => autoExecute(qr => qr.executeBeforeGeneration));
  eventSource.on(event_types.WORLD_INFO_ACTIVATED, (entries: any[]) => {
    const ids = new Set(entries.map(e => e.automationId).filter(Boolean));
    return autoExecute(qr => !!qr.automationId && ids.has(qr.automationId));
  });
  eventSource.on(event_types.CHARACTER_MESSAGE_RENDERED, (id: number, type?: string) => {
    if (type !== 'first_message' && newlyRendered(id)) return autoExecute(qr => qr.executeOnAi);
  });
  installQuickReplyApi();
  installQuickReplyCommands();
  // Globals are installed before bootstrap supplies settings; load after APP_READY.
  eventSource.on(event_types.APP_READY, async () => {
    try { await loadQuickReplySets(); await autoExecute(qr => qr.executeOnStartup); }
    catch (err) { console.error('[myTavern] Quick reply load failed', err); }
  });
  eventSource.on(event_types.SETTINGS_UPDATED, () => { renderQuickReplyBar(); changed(); });
}
