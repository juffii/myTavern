/**
 * What tool calls change in character cards, world books, presets and the chat's variables: recorded
 * on the call as it writes (api.ts shows every write here), and undone when the messages holding the
 * calls are regenerated, swiped away, deleted or left out of a branch (see core/agent/changes.ts).
 */
import type { AgentToolCall, Character, ChatMessage, Preset, ResourceChange, ResourceRef, WorldBook } from '@core/st/types';
import { CHAT_VARS, changesOf, diffValues, planRevert, recordChange, resourceKey, resourcesOf, valueHash, type ResourceDoc, type RevertIssue, type RevertPlan, type RevertStep } from '@core/agent/changes';
import { api, trackWrites, type AppSettings, type ResourceWrite } from '../api';
import { deletePresetData, deleteWorldInfo, renameWorldInfo, saveCharacter, savePresetData, saveWorldInfo } from './data';
import { Popup, POPUP_RESULT, POPUP_TYPE } from './popup';
import { st } from './state';
import { escapeHtml } from './util';
import { t } from '../i18n';
import { asWriteOwner, writeOwner } from './write-owner';
import { messageContext } from '@core/st/history';
import { syncSwipe } from '@core/st/chat';

export const ROLLBACK_MODES: Array<[NonNullable<AppSettings['rollback']>, string]> = [
  ['ask', 'Always ask'],
  ['always', 'Always undo'],
  ['never', 'Never undo'],
];

// ---- recording ---------------------------------------------------------------------------------

/** A card (by avatar file), book or preset as it is now. */
export async function loadResource(ref: ResourceRef): Promise<ResourceDoc> {
  try {
    const value = ref.kind === 'world' ? await api.world(ref.name)
      : ref.kind === 'preset' ? await api.preset(ref.name)
      : ref.kind === 'character' ? await api.character(ref.name)
      : null;
    return value ? { exists: true, value } : { exists: false };
  } catch {
    return { exists: false };
  }
}

async function track<T>(write: ResourceWrite, run: () => Promise<T>): Promise<T> {
  const call = writeOwner();
  if (!call) return run();
  const note = (change: Omit<ResourceChange, 'id' | 'at'>) => {
    recordChange(call, change);
    st.session?.touch();
  };
  if (write.type === 'create') {
    const result = await run();
    const avatar = (result as { avatar?: string } | undefined)?.avatar;
    const after = avatar ? await loadResource({ kind: 'character', name: avatar }) : { exists: false };
    if (avatar && after.exists) note({ resource: { kind: 'character', name: avatar }, type: 'create', after: valueHash(after.value) });
    return result;
  }
  const resource: ResourceRef = { kind: write.kind, name: write.name };
  if (write.type === 'image' || write.type === 'rename') {
    const result = await run();
    const to = (result as { name?: string; avatar?: string } | undefined);
    if (write.type === 'image') note({ resource, type: 'image' });
    else if ((to?.name ?? to?.avatar) && (to?.name ?? to?.avatar) !== write.name) note({ resource, type: 'rename', to: to?.name ?? to?.avatar });
    return result;
  }
  const before = await loadResource(resource);
  const result = await run();
  if (write.type === 'delete') {
    // a card is not kept: it could not come back as it was (picture, chats), so it is only noted
    if (before.exists) note({ resource, type: 'delete', ...(write.kind === 'character' ? {} : { content: before.value }) });
    return result;
  }
  // a preset may be saved under another name than asked
  const savedAs = write.kind === 'preset' ? (result as { name?: string } | undefined)?.name ?? write.name : write.name;
  const after = await loadResource({ kind: write.kind, name: savedAs });
  if (!after.exists) return result;
  if (!before.exists || savedAs !== write.name) note({ resource: { kind: write.kind, name: savedAs }, type: 'create', after: valueHash(after.value) });
  else {
    const values = diffValues(before.value, after.value);
    if (values.length) note({ resource, type: 'edit', values });
  }
  return result;
}

trackWrites(track);

// ---- undoing -----------------------------------------------------------------------------------

/** The variables a rollback undoes: the open chat's (`live`), or those of a branch being made. */
export interface ChatVars {
  get(): Record<string, any>;
  set(vars: Record<string, any>): void;
  live: boolean;
}

function openChatVars(): ChatVars | undefined {
  const s = st.session;
  if (!s) return undefined;
  return {
    get: () => s.header.chat_metadata.variables ?? {},
    set: vars => { s.header.chat_metadata.variables = vars; s.touch(); },
    live: true,
  };
}

async function loadDocs(changes: ResourceChange[], vars: ChatVars | undefined): Promise<Map<string, ResourceDoc>> {
  const docs = new Map<string, ResourceDoc>();
  await Promise.all(resourcesOf(changes).map(async ref => {
    docs.set(resourceKey(ref), ref.kind === 'chatvars' ? (vars ? { exists: true, value: vars.get() } : { exists: false }) : await loadResource(ref));
  }));
  return docs;
}

async function carryOut(step: RevertStep, vars: ChatVars | undefined): Promise<void> {
  const { kind, name } = step.resource;
  if (kind === 'chatvars') {
    if (step.type === 'write') vars?.set(step.value as Record<string, any>);
    return;
  }
  if (step.type === 'write') {
    if (kind === 'world') await saveWorldInfo(name, step.value as WorldBook);
    else if (kind === 'preset') await savePresetData(name, step.value as Preset);
    else await saveCharacter(step.value as Character);
  } else if (step.type === 'remove') {
    if (kind === 'world') { if (!(await deleteWorldInfo(name))) await api.deleteWorld(name); }
    else if (kind === 'preset') await deletePresetData(name);
    else {
      await api.deleteCharacter(name, false);
      await st.refreshCharacters();
    }
  } else if (kind === 'world') await renameWorldInfo(name, step.to);
  else if (kind === 'preset') {
    const { renamePreset } = await import('./th/preset');
    if (!(await renamePreset(name, step.to))) await api.renamePreset(name, step.to);
  }
}

/** Undo `changes`. What the rollback writes is recorded in turn, so it can be undone itself. */
async function applyRollback(changes: ResourceChange[], vars: ChatVars | undefined, force: boolean): Promise<{ plan: RevertPlan; undo: ResourceChange[] }> {
  const plan = planRevert(changes, await loadDocs(changes, vars), force);
  const undoCall: AgentToolCall = { id: 'rollback', name: 'rollback', args: {} };
  const varsBefore = vars?.live ? structuredClone(vars.get()) : undefined;
  try {
    await asWriteOwner(undoCall, async () => {
      for (const step of plan.steps) await carryOut(step, vars);
    });
  } finally {
    if (vars?.live) {
      const values = diffValues(varsBefore, vars.get());
      if (values.length) recordChange(undoCall, { resource: CHAT_VARS, type: 'edit', values });
    }
  }
  return { plan, undo: undoCall.changes ?? [] };
}

const KIND_LABELS: Record<ResourceRef['kind'], string> = { world: 'Lorebook', preset: 'Preset', character: 'Character card', chatvars: 'Chat variables' };

function resourceLabel(ref: ResourceRef): string {
  if (ref.kind === 'chatvars') return t(KIND_LABELS.chatvars);
  const name = ref.kind === 'character' ? st.characters.find(c => c.avatar === ref.name)?.name ?? ref.name.replace(/\.png$/i, '') : ref.name;
  return t`${t(KIND_LABELS[ref.kind])} "${name}"`;
}

const pathLabel = (ref: ResourceRef, path: Array<string | number>) =>
  ref.kind === 'world' && path[0] === 'entries' ? (path.length > 2 ? t`${path.slice(2).join('.')} of entry #${path[1]}` : t`entry #${path[1]}`) : path.join('.');

/** One line per resource: what undoing does to it. */
function undoneLines(plan: RevertPlan): string[] {
  const order = Object.keys(KIND_LABELS);
  return [...plan.undone.values()].sort((a, b) => order.indexOf(a.resource.kind) - order.indexOf(b.resource.kind)).map(u => {
    const what = [
      u.created ? t('delete (created by these messages)') : '',
      u.deleted ? t('restore (deleted by these messages)') : '',
      u.renamed ? t`rename back (now "${u.renamed}")` : '',
      u.values ? t`restore ${u.values} values` : '',
    ].filter(Boolean).join(t(', '));
    return t`${resourceLabel(u.resource)}: ${what}`;
  });
}

const REASONS: Record<RevertIssue['reason'], string> = { changed: 'changed again since', missing: 'no longer exists', exists: 'one with the same name exists', unsupported: '' };

function issueLine(issue: RevertIssue): string {
  const { change } = issue;
  if (issue.reason === 'unsupported') {
    const what = change.type === 'image' ? t('changed the avatar image') : change.type === 'delete' ? t('deleted this card') : t('renamed this card');
    return t`${resourceLabel(change.resource)}: ${what}`;
  }
  return t`${`${resourceLabel(change.resource)}${issue.path?.length ? ` ${pathLabel(change.resource, issue.path)}` : ''}`}: ${t(REASONS[issue.reason])}`;
}

const list = (lines: string[], max = 10) =>
  `<ul>${lines.slice(0, max).map(l => `<li>${escapeHtml(l)}</li>`).join('')}${lines.length > max ? `<li>${t`… ${lines.length} in all`}</li>` : ''}</ul>`;

async function askRollback(action: string, plan: RevertPlan): Promise<'revert' | 'force' | 'keep' | 'cancel'> {
  const changed = plan.conflicts.filter(c => c.reason !== 'unsupported');
  const unsupported = plan.conflicts.filter(c => c.reason === 'unsupported');
  const lines = undoneLines(plan);
  const html = `<h3>${t('Undo changes made by tools and scripts?')}</h3><div class="mt-rollback">
    ${lines.length ? `<p>${t('Tools or scripts changed the following in the messages about to be dropped; it can be restored to how it was before those messages:')}</p>${list(lines)}` : `<p>${t('Nothing tools or scripts changed in the messages about to be dropped is still the way they left it.')}</p>`}
    ${changed.length ? `<p>${t`These ${changed.length} were changed again since (by hand or in another chat) and are kept as they are by default:`}</p>${list(changed.map(issueLine))}` : ''}
    ${unsupported.length ? `<p>${t('Cannot be undone automatically:')}</p>${list(unsupported.map(issueLine))}` : ''}
  </div>`;
  const popup = new Popup(html, POPUP_TYPE.CONFIRM, '', {
    okButton: t`Undo and ${action}`,
    cancelButton: t('Cancel'),
    customButtons: [{ text: t`Keep changes and ${action}`, result: POPUP_RESULT.CUSTOM1 }],
    customInputs: changed.length ? [{ id: 'mt_rollback_force', label: t`Also restore these ${changed.length} (overwriting the later changes)`, type: 'checkbox' }] : null,
  });
  const result = await popup.show();
  if (result === POPUP_RESULT.CUSTOM1) return 'keep';
  if (result !== POPUP_RESULT.AFFIRMATIVE) return 'cancel';
  return popup.inputResults?.get('mt_rollback_force') ? 'force' : 'revert';
}

const toastr = () => (window as any).toastr as undefined | Record<'success' | 'info' | 'error', (text: string, title?: string, opts?: Record<string, unknown>) => void>;

async function undoRollback(undo: ResourceChange[], vars: ChatVars | undefined): Promise<void> {
  try {
    const { plan } = await applyRollback(undo, vars, false);
    const kept = plan.conflicts.length;
    toastr()?.info(kept ? t`Undo reverted; ${kept} changed again since and were kept as they are` : t('Undo reverted'));
  } catch (err) {
    toastr()?.error(t`Could not revert the undo: ${(err as Error).message}`);
  }
}

function report(plan: RevertPlan, undo: ResourceChange[], vars: ChatVars | undefined): void {
  const values = [...plan.undone.values()].reduce((n, u) => n + u.values + (u.created || u.deleted || u.renamed ? 1 : 0), 0);
  const kept = plan.conflicts.filter(c => c.reason !== 'unsupported').length;
  const text = kept ? t`Undid ${values} changes; ${kept} changed again since were kept as they are. Click to revert` : t`Undid ${values} changes. Click to revert`;
  toastr()?.success(text, '', { timeOut: 15000, extendedTimeOut: 5000, onclick: () => void undoRollback(undo, vars?.live ? vars : undefined) });
}

export interface RollbackOptions {
  /** what is about to happen, for the dialog's buttons, translated (regenerate, delete, branch …) */
  action: string;
  /** the messages' replies go whole: every swipe's tool calls count, not only the shown one's */
  swipes?: boolean;
  /** whose variables to undo (default: the open chat's) */
  vars?: ChatVars;
}

/**
 * Before messages go (regenerated, swiped away, deleted) or stay behind (a branch made before them):
 * undo what their tool calls changed, asking first unless the agent settings say otherwise.
 * False when the user cancels, or the rollback failed: the operation should not go on.
 */
export async function offerRollback(messages: ChatMessage[], opts: RollbackOptions): Promise<boolean> {
  const mode = st.settings?.rollback ?? 'ask';
  // during a generation the calls are still writing
  if (mode === 'never' || st.session?.generating) return true;
  const changes = changesOf(messages, { swipes: opts.swipes });
  if (!changes.length) return true;
  const vars = opts.vars ?? openChatVars();
  try {
    const plan = planRevert(changes, await loadDocs(changes, vars));
    // undone already, or nothing that could be
    if (!plan.undone.size && !plan.conflicts.some(c => c.reason !== 'unsupported')) return true;
    let force = false;
    if (mode === 'ask') {
      const answer = await askRollback(opts.action, plan);
      if (answer === 'cancel') return false;
      if (answer === 'keep') return true;
      force = answer === 'force';
    }
    const { plan: done, undo } = await applyRollback(changes, vars, force);
    report(done, undo, vars);
    return true;
  } catch (err) {
    toastr()?.error(t`Could not undo the changes: ${(err as Error).message}`);
    return false;
  }
}

// ---- scripts -----------------------------------------------------------------------------------

const messageAt = (index: number) => {
  const s = st.session!;
  return s.messages[index < 0 ? s.messages.length + index : index];
};

/**
 * Tavern Helper (myTavern): run `run` and record on a message (its shown swipe) what it changed in the
 * chat's variables, character cards, world books and presets, so that regenerating, swiping or
 * deleting the message undoes it like the changes of its tool calls. The variables are compared
 * before and after, so changes others make to them meanwhile count too: keep `run` to the writes.
 */
export async function recordChanges<T>(messageId: number, run: () => T | Promise<T>): Promise<T> {
  const s = st.session;
  if (!s) throw new Error(t('No chat is open'));
  if (!messageAt(messageId)) throw new RangeError(`There is no message ${messageId}`);
  const call: AgentToolCall = { id: crypto.randomUUID(), name: 'script', args: {} };
  const vars = () => s.header.chat_metadata.variables ?? {};
  const before = structuredClone(vars());
  try {
    return await asWriteOwner(call, async () => run());
  } finally {
    const values = diffValues(before, vars());
    if (values.length) recordChange(call, { resource: CHAT_VARS, type: 'edit', values });
    const message = st.session === s ? messageAt(messageId) : undefined;
    if (message && call.changes?.length) {
      (messageContext(message).changes ??= []).push(...call.changes);
      syncSwipe(message);
      s.touch();
    }
  }
}

/**
 * Tavern Helper (myTavern): undo what the tool calls of these messages changed and what scripts
 * recorded on them, as myTavern does before it regenerates, swipes or deletes messages. With `ask`
 * (the default) as the agent settings say (ask, always or never undo); without, undone at once.
 * `swipes`: every swipe's changes, not only the shown one's. False when the user cancels.
 */
export async function rollbackChanges(messageIds: number[], { ask = true, swipes = false, action }: { ask?: boolean; swipes?: boolean; action?: string } = {}): Promise<boolean> {
  if (!st.session) throw new Error(t('No chat is open'));
  const messages = messageIds.map(messageAt).filter((m): m is ChatMessage => !!m);
  if (ask) return offerRollback(messages, { action: action ?? t('continue'), swipes });
  const changes = changesOf(messages, { swipes });
  if (!changes.length) return true;
  await applyRollback(changes, openChatVars(), false);
  return true;
}
