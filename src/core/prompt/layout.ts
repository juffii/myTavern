/** Compile the preset around history, with shared in-chat lifecycle snapshots. */
import type { LLMMessage, LLMRole } from '../llm/types';
import { countMessagesTokens, countTokens } from '../tokens';
import type { PlanInjection, PlanMessage, PromptPlan, RenderedBlock, SectionKind } from './plan';
import type { HistoryEntry, InjectedLore, Role } from '../st/types';
import { WIPosition } from '../st/types';
import type { ScannedEntry } from '../worldinfo/scan';
import { lifecycleOf, roleFromNumber, type Lifecycle } from './lifecycle';

/** Old values remain readable; both now use the same ST-compatible non-WI layout. */
export type LayoutMode = 'tail' | 'classic' | 'conversation';
export interface LayoutOptions {
  mode?: LayoutMode; sendIfEmpty?: string; continuePrefill?: boolean; toolGuide?: string;
  /**
   * The tool definitions the request carries beside its messages, as the JSON they are counted as: their tokens
   * come off what the history may fill. Left out, a long chat fills the whole budget and the request, tools
   * added, is over it.
   */
  toolDefinitions?: string;
}
export interface LoreDecision {
  id: string; title: string; blue: boolean; position: number;
  status: 'prompt' | 'history' | 'new';
}
export interface LayoutResult {
  messages: LLMMessage[]; blocks: RenderedBlock[]; includedHistory: number; totalHistory: number;
  /** chat indices of the history messages left out to fit the context budget, oldest first */
  omittedHistory: number[];
  tokens: number; newLore: InjectedLore[]; historyLoreIds: string[]; lore: LoreDecision[];
  /** In-chat snapshots to save on the latest input before sending. */
  newHistoryEntries: HistoryEntry[];
}
/** `entry`: an in-chat prompt order or world info entry, its own message (never squashed) like a saved one. */
interface Msg extends LLMMessage { identifier: string; label: string; kind: SectionKind; injected?: boolean; lore?: InjectedLore[]; entry?: boolean; lifecycle?: Lifecycle }
export const loreId = (e: { world: string; uid: number }) => `${e.world}#${e.uid}`;
export const loreTitle = (e: ScannedEntry) => e.comment || e.key?.[0] || `#${e.uid}`;
export const isBlue = (e: ScannedEntry) => !!e.constant;
export const isDynamicEntry = (e: ScannedEntry) => /\{\{|<%/.test(e.rawContent ?? e.content);
/** Top-to-bottom role order of in-chat messages at one depth and order (ST). */
const DEPTH_ROLES: Role[] = ['assistant', 'user', 'system'];
/**
 * Puts the injections into `reversed` (newest first) at their depths. Prompt order and world info entries
 * (`entry`) are one message each, as when a turn saves them with its input; ST's extension prompts (Author's Note,
 * character notes, scripts) are merged per role, sorted by key, at order 100. Top to bottom: order, role, entries
 * before the extension message.
 */
export function injectIntoHistory<T>(
  reversed: T[],
  injections: PlanInjection[],
  make: (inj: { role: Role; content: string; label: string; kind: SectionKind; key: string; entry: boolean }) => T,
): T[] {
  const messages = [...reversed];
  let inserted = 0;
  const maxDepth = Math.max(-1, ...injections.map(i => i.depth));
  for (let depth = 0; depth <= maxDepth; depth++) {
    const atDepth = injections.filter(i => i.depth === depth && i.content.trim());
    if (!atDepth.length) continue;
    const items: Array<{ order: number; role: Role; extension: boolean; message: T }> = atDepth
      .filter(i => !i.extension)
      .map(i => ({ order: i.order ?? 100, role: i.role, extension: false, message: make({ role: i.role, content: i.content.trim(), label: i.label, kind: i.kind, key: i.key, entry: true }) }));
    for (const role of DEPTH_ROLES) {
      const ext = atDepth.filter(i => i.extension && i.role === role).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      if (ext.length) items.push({ order: 100, role, extension: true, message: make({ role, content: ext.map(i => i.content).join('\n').trim(), label: ext.map(i => i.label).join(' + '), kind: ext[0].kind, key: `depth-${depth}-100-${role}`, entry: false }) });
    }
    // stable: entries of the same order and role keep their plan order (world info, then the prompt order)
    items.sort((a, b) => a.order - b.order || DEPTH_ROLES.indexOf(a.role) - DEPTH_ROLES.indexOf(b.role) || Number(a.extension) - Number(b.extension));
    messages.splice(depth + inserted, 0, ...items.reverse().map(x => x.message));
    inserted += items.length;
  }
  return messages.reverse();
}


function loreMessages(items: InjectedLore[], images: PromptPlan['loreImages']): Msg[] {
  return items.map(l => ({ role: images[l.id] ? 'user' : l.role ?? 'system', content: l.content, frozen: true,
    ...(images[l.id] ? { images: [images[l.id]] } : {}),
    identifier: `lore-${l.id}`, sourceId: l.sourceId ?? `lore-${l.id}`, label: l.title, kind: 'lore', injected: true, lore: [l] }));
}
function historyMessages(h: PlanMessage, names: number, images: PromptPlan['loreImages']): Msg[] {
  const out: Msg[] = [...loreMessages(h.injectedLore ?? [], images)];
  // Legacy traces precede their merged final prose. ST tool records have no separate prose.
  out.push(...(h.toolMessages ?? []).map(m => ({ ...m, identifier: `chatHistory-${h.index}`, sourceId: h.sourceId,
    label: m.role === 'tool' ? 'Tool result' : 'Tool call', kind: 'tools' as const, frozen: true })));
  if (h.content || h.isUser) out.push({ role: h.role, content: names === 2 && h.role !== 'system' ? `${h.name}: ${h.content}` : h.content,
    ...(names === 1 && h.name ? { name: h.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) } : {}),
    ...(h.reasoning ? { reasoning: h.reasoning } : {}), ...(h.reasoningSignature ? { reasoningSignature: h.reasoningSignature } : {}),
    identifier: `chatHistory-${h.index}`, sourceId: h.sourceId,
    ...(h.images?.length ? { images: h.images } : {}), ...(h.frozen ? { frozen: true } : {}),
    label: h.isUser ? 'User message' : 'Character message', kind: 'history' });
  out.push(...loreMessages(h.attachedLore ?? [], images));
  return out;
}

export function layoutPrompt(plan: PromptPlan, opts: LayoutOptions = {}): LayoutResult {
  const cost = (messages: LLMMessage[]) => countMessagesTokens(messages, plan.tokenizerModel) - 3;
  const latestInput = plan.history.findLast(h => h.isUser);
  const retained = (l: InjectedLore, owner: number) => l.via === 'tool' || l.lifecycle !== 'turn' || owner === latestInput?.index;
  const history = plan.history.map(h => ({ ...h,
    attachedLore: (h.attachedLore ?? []).filter(l => retained(l, h.index)),
    injectedLore: (h.injectedLore ?? []).filter(l => retained(l, h.index)),
  }));
  const hasHistory = plan.sections.some(s => s.marker && s.kind === 'history');
  // an entry the history still holds (this turn's, a tool's, or a persistent one of an earlier turn) is not added again
  const previous = new Map(history.flatMap(h => [...(h.injectedLore ?? []), ...(h.attachedLore ?? [])]).map(l => [l.id, l]));
  const newLore: InjectedLore[] = [];
  const pending: InjectedLore[] = [];
  const latest = history.findLast(h => h.isUser);
  for (const e of plan.lore.conditional) {
    const id = loreId(e);
    if (previous.has(id)) continue;
    const l: InjectedLore = { id, title: loreTitle(e), content: e.promptContent ?? e.content, role: plan.loreImages[id] ? 'user' : roleFromNumber(e.role), via: 'scan',
      lifecycle: lifecycleOf(e), sourceId: `lore-${id}:${latest?.sourceId ?? latest?.index ?? 'pending'}` };
    previous.set(id, l);
    if (latest) { latest.attachedLore!.push(l); newLore.push(l); }
    else pending.push(l);
  }
  const msg = (role: LLMRole, content: string, identifier: string, kind: SectionKind, label = identifier): Msg => ({ role, content, identifier, kind, label, injected: true });
  let after = loreMessages(pending, plan.loreImages).map(m => ({ ...m, frozen: false }));
  const controls: Msg[] = [];
  if (plan.impersonatePrompt) controls.push(msg('system', plan.impersonatePrompt, 'impersonate', 'control'));
  if (plan.quietPrompt) controls.push(msg('system', plan.quietPrompt, 'quiet', 'control'));
  if (plan.groupNudge) controls.push(msg('system', plan.groupNudge, 'groupNudge', 'control'));
  if (plan.type !== 'continue' && plan.assistantPrefill) controls.push(msg('assistant', plan.assistantPrefill, 'prefill', 'control'));
  const perMessage = history.map(h => historyMessages(h, plan.namesBehavior, plan.loreImages));
  if (plan.type === 'continue' && perMessage.length) {
    const last = perMessage[perMessage.length - 1];
    const at = last.findLastIndex(m => m.role === 'assistant' && !m.tool_calls);
    if (at >= 0) {
      const [target] = last.splice(at, 1);
      if (opts.continuePrefill) { target.content = [plan.assistantPrefill, target.content].filter(Boolean).join('\n\n'); controls.push(target); }
      else controls.push(target, msg('system', plan.continueNudge ?? '', 'continue', 'control'));
    }
  }
  // Saved boundaries refer to actual chat messages, never rounds or other injected entries.
  // Tool call/result bundles remain indivisible.
  const required = new Set<Msg>();
  const orderedEntries = [...plan.historyEntries].sort((a, b) => a.owner - b.owner || a.entry.order - b.entry.order
    || ['assistant', 'user', 'system'].indexOf(a.entry.messages[0]?.role ?? 'system') - ['assistant', 'user', 'system'].indexOf(b.entry.messages[0]?.role ?? 'system'));
  const boundaries = new Map<number, Msg[]>();
  for (const { entry, fresh, owner } of orderedEntries) {
    let at = history.findIndex(h => entry.target.id ? h.sourceId === entry.target.id : h.index === entry.target.index);
    if (at < 0) at = history.findIndex(h => h.index >= entry.target.index);
    if (at < 0) at = history.length - 1;
    if (at < 0) continue;
    const boundary = at * 2 + (entry.target.side === 'after' ? 1 : 0);
    const image = entry.key.startsWith('lore:') ? plan.loreImages[entry.key.slice(5)] : undefined;
    const rendered = entry.messages.map((m, i): Msg => ({ ...structuredClone(m), frozen: !fresh, ...(image && !i ? { role: 'user' as const, images: [image] } : {}),
      identifier: m.sourceId ?? `history-entry:${owner}:${entry.key}:${i}`, label: entry.label, kind: entry.kind, injected: true, lifecycle: entry.lifecycle }));
    if (owner === latest?.index) for (const m of rendered) required.add(m);
    boundaries.set(boundary, [...(boundaries.get(boundary) ?? []), ...rendered]);
  }
  // One bundle per depth unit: a whole model response (its steps and tool records) is one unit.
  let base: Msg[][] = [];
  // the bundle of each history message: one that renders nothing (emptied by a regex) still has one
  const bundleOf: Msg[][] = [];
  perMessage.forEach((unit, i) => {
    const out = [...(boundaries.get(i * 2) ?? []), ...unit, ...(boundaries.get(i * 2 + 1) ?? [])];
    if (i && history[i].unit === history[i - 1].unit) base[base.length - 1].push(...out);
    else base.push(out);
    bundleOf.push(base[base.length - 1]);
  });
  // Depth is counted from the end of the completed history; the response being generated follows.
  const inFlight = history.length && history[history.length - 1].depth < 0 ? 1 : 0;
  // With no input yet, this request's lore ends the completed history, where an input would carry it, so in-chat
  // entries land after it as they do after an input's lore; with no history at all it stays after the history marker
  const lastDone = base.length - inFlight - 1;
  if (lastDone >= 0 && after.length) {
    base[lastDone].push(...after);
    after = [];
  }
  base = [...injectIntoHistory<Msg[]>(base.slice(0, base.length - inFlight).reverse(), plan.injections,
    i => [{ ...msg(i.role, i.content, i.key, i.kind, i.label), ...(i.entry ? { entry: true } : {}) }]), ...base.slice(base.length - inFlight)];
  if (opts.sendIfEmpty && base.at(-1)?.at(-1)?.role === 'assistant') base.push([msg('user', opts.sendIfEmpty, 'emptyUser', 'control')]);
  const sections = plan.sections.map(s => {
    const out: Msg[] = [];
    if (s.identifier === 'main') out.push(...plan.aroundMain.filter(a => a.position === 'before').map(a => msg(a.role, a.content, a.key ?? 'note', 'note', a.label)));
    if (!s.marker || !['history', 'examples'].includes(s.kind)) out.push(msg(s.role, s.content, s.identifier, s.kind, s.name));
    if (s.identifier === 'main') out.push(...plan.aroundMain.filter(a => a.position === 'after').map(a => msg(a.role, a.content, a.key ?? 'note', 'note', a.label)));
    return out;
  });
  const guide = opts.toolGuide ? [msg('system', opts.toolGuide, 'toolGuide', 'tools')] : [];
  const separator = plan.newChatPrompt ? [msg('system', plan.newChatPrompt, 'newChat', 'control')] : [];
  const limit = Math.max(0, plan.budget.maxContext - plan.budget.maxTokens - (opts.toolDefinitions ? countTokens(opts.toolDefinitions, plan.tokenizerModel) : 0));
  let used = 3 + cost(sections.flat()) + cost(controls) + cost(guide) + (hasHistory ? cost([...after, ...separator]) : 0);
  if (used > limit) throw new Error('Preset and required context exceed the context budget');
  const selected = new Set<number>();
  const take = (i: number) => {
    if (selected.has(i)) return true;
    const n = cost(base[i]);
    if (used + n > limit) return false;
    used += n; selected.add(i); return true;
  };
  if (hasHistory && base.length) {
    if (!take(base.length - 1)) throw new Error('The latest message/tool group exceeds the context budget');
    const latestHistory = base.findLastIndex(unit => unit.some(m => m.kind === 'history' || m.kind === 'tools'));
    const latestUser = base.findLastIndex(unit => unit.some(m => m.kind === 'history' && m.role === 'user'));
    for (const i of new Set([latestHistory, latestUser])) if (i >= 0 && !take(i)) throw new Error('The latest message/tool group exceeds the context budget');
    for (let i = 0; i < base.length; i++) if ((base[i].some(m => required.has(m)) || base[i].every(m => m.injected && !m.lore)) && !take(i)) throw new Error('Required prompt injections exceed the context budget');
    const active = new Set(plan.lore.conditional.map(loreId));
    // Recall original owner bundles, without inserting new events or changing their order.
    base.forEach((unit, i) => { if (unit.some(m => m.lore?.some(l => active.has(l.id)))) take(i); });
    for (let i = base.length - 2; i >= 0; i--) if (!take(i)) break;
  }
  const included = [...selected].sort((a, b) => a - b).flatMap(i => base[i]);
  const chosen = new Set([...selected].map(i => base[i]));
  const omittedHistory = hasHistory ? history.filter((_, i) => !chosen.has(bundleOf[i])).map(h => h.index) : [];
  const examples: Msg[] = [];
  if (plan.sections.some(s => s.marker && s.kind === 'examples')) for (const ex of plan.examples) {
    const block = [msg('system', plan.newExampleChatPrompt, 'exampleStart', 'examples'), ...ex.messages.map(m => ({ ...msg(m.role, m.content, 'example', 'examples'), name: m.name }))];
    const n = cost(block); if (used + n > limit) break; used += n; examples.push(...block);
  }
  let flat: Msg[] = [];
  plan.sections.forEach((s, i) => {
    if (s.marker && s.kind === 'history') flat.push(...guide, ...separator, ...included, ...after);
    else if (s.marker && s.kind === 'examples') flat.push(...examples);
    else flat.push(...sections[i]);
  });
  if (!hasHistory) flat.push(...guide);
  flat.push(...controls);
  flat = flat.filter(m => m.content || m.tool_calls?.length || m.role === 'tool');
  // Cache breakpoints at the ends of stable prefixes: the preset before history (stable across
  // turns), the latest user input with its lore (prefix of later turns), its attachments (prefix of
  // swipes, continues and tool steps), the end of history (extended by each tool step, while the
  // request-scoped sections after it change), plus the request end. Providers keep the last few;
  // Gemini via OpenRouter honours only the last and bills even a cache write at about the cached rate.
  for (const m of flat) {
    delete m.cache;
    delete m.cacheShort;
  }
  if (flat.length) flat[flat.length - 1].cache = true;
  if (hasHistory) {
    const historyStart = flat.findIndex(m => included.includes(m));
    const historyEnd = flat.findLastIndex(m => included.includes(m));
    if (historyStart > 0) flat[historyStart - 1].cache = true;
    if (historyEnd >= 0) flat[historyEnd].cache = true;
    if (latest) {
      const unit = new Set(base.find(u => u.some(m => m.identifier === `chatHistory-${latest.index}`)));
      // in-chat entries and scanned lore after the input; turn-scoped lore is gone next turn, so the
      // input itself needs a breakpoint for the next turn to read the history from cache
      const isAttached = (m: Msg) => unit.has(m) && (!!m.sourceId?.startsWith('history-entry:') || m.kind === 'lore');
      const input = flat.findLastIndex(m => unit.has(m) && !isAttached(m));
      const attachments = flat.findLastIndex(isAttached);
      // the attachments the next turn still sends, up to the first that expires with this turn: what they
      // end is the longest prefix of the next turn (an explicit cache reads only up to a breakpoint)
      const staysNextTurn = (m: Msg) => (m.lore ? m.lore.every(l => l.via === 'tool' || l.lifecycle !== 'turn') : m.lifecycle === 'persistent');
      let kept = -1;
      for (let i = input + 1; i < flat.length && isAttached(flat[i]) && staysNextTurn(flat[i]); i++) kept = i;
      for (const i of [input, kept, attachments]) if (i >= 0) flat[i].cache = true;
      // the next turn reads up to the input or the kept attachments; the breakpoints after them serve only
      // this turn's swipes and tool steps, which a short-lived cache covers at a lower write price
      const persistEnd = Math.max(input, kept);
      if (persistEnd >= 0) for (let i = persistEnd + 1; i < flat.length; i++) if (flat[i].cache) flat[i].cacheShort = true;
    }
  }
  if (plan.squashSystem) {
    const merged: Msg[] = [];
    for (const m of flat) {
      const last = merged.at(-1);
      // in-chat entries stay apart, as their saved snapshots do (which carry a sourceId)
      const squashable = (x: Msg) => x.role === 'system' && !x.name && !x.frozen && !x.sourceId && !x.entry;
      if (squashable(m) && last && !last.cache && squashable(last)) {
        last.content += '\n' + m.content;
        last.cache ||= m.cache;
        last.cacheShort ||= m.cacheShort;
      } else merged.push({ ...m });
    }
    flat = merged;
  }
  const present = new Set(flat.flatMap(m => m.lore?.map(l => l.id) ?? []));
  const messages = flat.map(({ identifier, label, kind, injected, lore, entry, lifecycle, ...m }) => m);
  for (const m of messages) if (newLore.some(l => m.sourceId === l.sourceId)) m.frozen = false;
  return { messages, tokens: countMessagesTokens(messages, plan.tokenizerModel),
    newHistoryEntries: hasHistory ? plan.historyEntries.filter(e => e.fresh).map(e => e.entry) : [],
    blocks: flat.map((m, i) => ({ label: m.label, kind: m.kind, role: m.role, tokens: cost([m]), message: i, source: m.identifier })),
    includedHistory: hasHistory ? history.length - omittedHistory.length : 0, totalHistory: history.length, omittedHistory, newLore: newLore.filter(l => present.has(l.id)), historyLoreIds: [...present],
    lore: plan.lore.activated.map(e => ({ id: loreId(e), title: loreTitle(e), blue: isBlue(e), position: e.position,
      status: !e.constant && e.position !== WIPosition.outlet ? (newLore.some(l => l.id === loreId(e)) ? 'new' : 'history') : 'prompt' })),
  };
}
