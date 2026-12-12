/**
 * Rewinding, as Claude Code's checkpoints and /rewind: before Lyra's file tools change a file on disk
 * (Write, Edit, Delete, Move), its text is copied to the chat's scratch folder and the change recorded in
 * the chat (file-changes.ts), with the user message it came after. /rewind picks one of the user's messages
 * and puts back the conversation (the messages from there on go, and its text returns to the input box),
 * the files changed from there on, or both. Cards, worldbooks and presets are undone as when deleting
 * messages (myTavern's rollback). Changes made by commands are not kept, and so not rewound.
 */
import { ctx, g } from './env';
import { disk, home, normalize, scratch, within } from './disk';
import { hashText } from './copies';
import { ABSENT, changesFrom, currentTurn, newFileChange, planFileRewind, type FileChange, type FileRestore } from './file-changes';
import { escapeHtml, t } from './ui';

const KEY = 'lyra_checkpoints';

const records = (): FileChange[] => {
  const v = ctx().chatMetadata?.[KEY];
  return Array.isArray(v) ? v : [];
};

/** Lyra's own folders: their files are her bookkeeping, not the user's work. */
async function isOwn(path: string): Promise<boolean> {
  const [h, s] = await Promise.all([home().catch(() => null), scratch().catch(() => null)]);
  return [h, s].some(d => !!d && within(path, d));
}

/**
 * Keep a change made now, for rewinding: `before` the file's text before it (null: it did not exist),
 * `after` what it becomes (null: deleted). A folder moved is `type` move with `to`.
 */
export async function keepChange(change: { path: string; type: FileChange['type']; before: string | null; after: string | null; to?: string }): Promise<void> {
  const meta = ctx().chatMetadata;
  if (!meta) return;
  const path = normalize(change.path);
  if (await isOwn(path)) return;
  let copy: string | null = null;
  if (change.before !== null) {
    copy = `${await scratch()}/checkpoints/${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    await disk().write(copy, change.before);
  }
  const record = newFileChange({
    ...currentTurn(ctx().chat), path, type: change.type, before: copy,
    beforeHash: change.before === null ? ABSENT : hashText(change.before),
    after: change.after === null ? ABSENT : hashText(change.after),
    ...(change.to ? { to: normalize(change.to) } : {}),
  });
  meta[KEY] = [...records(), record];
  await ctx().saveMetadata();
}

/** A file's hash as the records have it: ABSENT, its text's hash, or '?' when it cannot be read. */
async function hashOf(path: string): Promise<string> {
  const f = disk();
  const s = await f.stat(path).catch(() => null);
  if (!s) return ABSENT;
  const text = await f.read(path).catch(() => null);
  return text === null ? '?' : hashText(text);
}

/** Put the files back; what failed, by path. */
async function restore(files: FileRestore[], folders: Array<{ from: string; to: string }>): Promise<string[]> {
  const f = disk();
  const failed: string[] = [];
  for (const r of files) {
    try {
      if (r.from) {
        const text = await f.read(r.from);
        if (text === null) throw new Error('its copy is gone');
        await f.write(r.path, text);
      } else if (r.current !== ABSENT) await f.remove(r.path);
    } catch (err) {
      failed.push(`${r.path}: ${(err as Error).message}`);
    }
  }
  for (const m of folders) {
    try {
      if ((await f.stat(m.from).catch(() => null)) && !(await f.stat(m.to).catch(() => null))) await f.move(m.from, m.to);
      else failed.push(`${m.from}: ${t`not moved back to ${m.to}`}`);
    } catch (err) {
      failed.push(`${m.from}: ${(err as Error).message}`);
    }
  }
  return failed;
}

const describe = (f: FileRestore) => (f.conflict ? t('changed since: left as it is unless you check the box below')
  : !f.from ? t('made by Lyra: deleted')
  : f.current === ABSENT ? t('deleted by Lyra: brought back')
  : t('put back as it was'));

const toast = (kind: 'info' | 'error' | 'success' | 'warning', text: string) => (window.parent as any).toastr?.[kind](text);

/** Ask what to rewind from message `index` (a user message), and do it. */
async function rewindTo(index: number): Promise<void> {
  const c = ctx();
  const messages = c.chat;
  const message = messages[index];
  if (!message?.is_user) return;
  const later = messages.length - index;
  const changes = changesFrom(records(), messages, index);
  const hashes = new Map<string, string>();
  await Promise.all([...new Set(changes.map(x => x.path))].map(async p => hashes.set(p, await hashOf(p))));
  const plan = planFileRewind(changes, p => hashes.get(p) ?? '?');
  const files = plan.files.filter(f => !f.done);
  const conflicts = files.filter(f => f.conflict);
  const code = files.length + plan.folders.length > 0;

  const CODE_AND_CHAT = c.POPUP_RESULT.CUSTOM1, CHAT = c.POPUP_RESULT.CUSTOM2, CODE = c.POPUP_RESULT.CUSTOM3;
  const html = [
    `<h3>${escapeHtml(t('Rewind to this message'))}</h3>`,
    `<p class="justifyLeft">${escapeHtml(t`Conversation: the ${later} messages from this one on are deleted, and its text goes back into the input box.`)}</p>`,
    code
      ? `<p class="justifyLeft">${escapeHtml(t('Code: the files Lyra changed from here on go back to how they were before:'))}</p><ul class="justifyLeft" style="max-height:40vh;overflow-y:auto;word-break:break-all">${[
        ...files.map(f => `<li><code>${escapeHtml(f.path)}</code> — ${escapeHtml(describe(f))}</li>`),
        ...plan.folders.map(m => `<li><code>${escapeHtml(m.from)}</code> — ${escapeHtml(t`moved back to ${m.to}`)}</li>`),
      ].join('')}</ul><small class="justifyLeft">${escapeHtml(t('Changes made by commands are not kept and are not rewound.'))}</small>`
      : `<p class="justifyLeft">${escapeHtml(t('Lyra changed no files on this computer from here on.'))}</p>`,
  ].join('');
  const popup = new c.Popup(html, c.POPUP_TYPE.TEXT, '', {
    okButton: false, cancelButton: t('Cancel'), wide: true, leftAlign: true,
    customButtons: [
      ...(code ? [{ text: t('Code and conversation'), result: CODE_AND_CHAT }] : []),
      { text: t('Conversation only'), result: CHAT },
      ...(code ? [{ text: t('Code only'), result: CODE }] : []),
    ],
    customInputs: conflicts.length ? [{ id: 'force', label: t('Also put back the files changed since'), defaultState: false }] : null,
  });
  const result = await popup.show();
  if (result !== CODE_AND_CHAT && result !== CHAT && result !== CODE) return;
  const force = !!popup.inputResults?.get('force');

  if (result !== CODE && c.rollbackChanges) {
    // what tools changed in cards, books and presets is undone as when deleting these messages
    const ids = Array.from({ length: later }, (_, i) => index + i);
    if (!(await c.rollbackChanges(ids, { ask: true, swipes: true, action: t('rewind') }))) return;
  }
  if (result !== CHAT) {
    const failed = await restore(files.filter(f => force || !f.conflict), plan.folders);
    const left = force ? 0 : conflicts.length;
    if (failed.length) toast('error', `${t('Some files could not be put back:')}\n${failed.join('\n')}`);
    else toast('success', left ? t`Files put back; ${left} changed since were left as they are.` : t('Files put back.'));
  }
  if (result !== CODE) {
    const text = message.mes;
    await c.executeSlashCommandsWithOptions(`/cut ${index}-${messages.length - 1}`);
    const box = window.parent.document.querySelector<HTMLTextAreaElement>('#send_textarea');
    if (box) {
      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
      box.focus();
    }
  }
}

/** /rewind: pick one of the user's messages (the latest first), then what to rewind. */
async function openRewind(): Promise<void> {
  const c = ctx();
  if (replying) {
    toast('warning', t('Stop the reply first.'));
    return;
  }
  const mine = c.chat.map((m, i) => ({ m, i })).filter(x => x.m.is_user && !x.m.is_system).reverse();
  if (!mine.length) { toast('info', t('No message of yours to rewind to.')); return; }
  let picked = -1;
  const list = mine.map(x => `<div class="menu_button justifyLeft" role="button" tabindex="0" data-index="${x.i}" style="width:100%;white-space:normal;text-align:left">`
    + `<small class="mt-faint">#${x.i}</small> ${escapeHtml(x.m.mes.length > 200 ? `${x.m.mes.slice(0, 200)}…` : x.m.mes)}</div>`).join('');
  const popup = new c.Popup(`<h3>${escapeHtml(t('Rewind to which message?'))}</h3><div class="flex-container flexFlowColumn" data-lyra-rewind>${list}</div>`, c.POPUP_TYPE.TEXT, '', {
    okButton: false, cancelButton: t('Cancel'), wide: true, leftAlign: true, allowVerticalScrolling: true,
  });
  for (const el of popup.content.querySelectorAll<HTMLElement>('[data-index]')) {
    const pick = () => { picked = Number(el.dataset.index); void popup.complete(c.POPUP_RESULT.AFFIRMATIVE); };
    el.addEventListener('click', pick);
    el.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } });
  }
  await popup.show();
  if (picked >= 0) await rewindTo(picked);
}

/** whether a reply is being generated */
let replying = false;

export function installRewind(): void {
  g.eventOn(g.tavern_events.GENERATION_STARTED, () => { replying = true; });
  for (const e of [g.tavern_events.GENERATION_ENDED, g.tavern_events.GENERATION_STOPPED]) g.eventOn(e, () => { replying = false; });
  ctx().registerSlashCommand?.('rewind', () => { void openRewind().catch(err => toast('error', (err as Error).message)); return ''; }, ['checkpoint']);
}
