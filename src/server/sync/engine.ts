/**
 * One sync run of a user's folder against one remote, whichever kind it is (another myTavern, a bucket): the
 * three-way plan (merge.ts), the conflicts settled, the files moved, the base kept.
 *
 * How an interrupted run stays safe (the server stopped half way):
 * - Every file written here, and on another myTavern, is written whole to a temporary file and renamed into
 *   place; temporary files are never listed or sent, and the next run removes them. So no side ever has a
 *   half-written file that a later run could take for a change.
 * - The base only records what both sides really have. A file brought here is recorded as soon as it is in
 *   place (and the base is saved every so often during a run); a change sent there is recorded once the remote
 *   has it for good (another myTavern: its answer; a bucket: the manifest written).
 * - Whatever a run did before it stopped, the next run finds both sides with the same content for those paths
 *   and only records it ("changed on both sides to the same content"): nothing is taken for a change or a
 *   deletion that was not one, and the rest of the work is done then.
 * - A bucket's new objects are uploaded before the manifest that names them is written in one conditional
 *   write; a run that stops before it leaves the manifest as it was, and the unused objects are swept later.
 */
import { isChatPath, inSyncSet, removeTempFiles, type SyncOptions } from './paths';
import { compareChats, forkPath, newer, planSync, type Action, type BaseEntry, type FileEntry } from './merge';
import { LocalFolder, newRunId, sha256, type LocalChange } from './local';
import type { RunResult, SyncStore } from './state';

/** What a remote is for one run: opened once (its files listed), then read from and written to. */
export interface RemoteSession {
  /** the remote clock minus the local one (ms); remote times in `files` are already corrected */
  offset: number;
  /** what this run covers: the options both sides (another myTavern) or this side (a bucket) have ticked */
  options: SyncOptions;
  files: Map<string, FileEntry>;
  /** paths the remote is busy with (a chat a reply is being written into) */
  busy: Set<string>;
  /** bytes the remote side may still take (its user's quota), null without one */
  room: number | null;
  /** whether the remote keeps the versions it overwrites itself (another myTavern does; a bucket does not) */
  keepsOwnBackups: boolean;
  /** the other device's name, for the name of a forked chat's copy */
  deviceOf(path: string): string;
  /** contents by path; a file whose content is not the listed one any more is left out */
  read(paths: Array<{ path: string; entry: FileEntry }>): Promise<Map<string, Buffer>>;
  /** write files there; `expect`: the hash the remote must still have (null: it must not exist). The paths written */
  write(items: Array<{ path: string; data: Buffer; entry: FileEntry; expect: string | null }>): Promise<Set<string>>;
  remove(items: Array<{ path: string; expect: string }>): Promise<Set<string>>;
  /** make the writes final (a bucket's manifest); false when another device changed the remote meanwhile */
  commit(): Promise<boolean>;
  /** tell the remote how the run went (another myTavern records it) */
  finish(result: RunResult): Promise<void>;
}

export interface RemoteDriver {
  id: string;
  open(): Promise<RemoteSession>;
}

export class QuotaError extends Error {}

export interface RunContext {
  root: string;
  store: SyncStore;
  driver: RemoteDriver;
  /** this user's options */
  options: SyncOptions;
  /** chats with a reply being written here now */
  busy(): Set<string>;
  /** bytes this user may still add, null without a quota */
  room(): Promise<number | null>;
  now?: () => Date;
}

const MB = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
const baseOf = (e: FileEntry): BaseEntry => ({ hash: e.hash, size: e.size });

/** Run a sync. Never throws: a failure is the result's `error`, with what was done kept. */
export async function runSync(ctx: RunContext): Promise<{ result: RunResult; changes: LocalChange[] }> {
  const runId = newRunId();
  const state = ctx.store.state(ctx.driver.id);
  const base = new Map(Object.entries(state.base));
  const result: RunResult = { time: 0, ok: false, received: 0, sent: 0, deletedHere: 0, deletedThere: 0, conflicts: 0, skipped: 0 };
  let local: LocalFolder | null = null;
  let session: RemoteSession | null = null;
  let localActions = 0;
  /** paths whose versions conflicted (each counted once, however many attempts the run takes) */
  const conflicted = new Set<string>();
  /** chats already forked this run, by path, with the other side's hash they were forked from */
  const forked = new Map<string, string>();
  // read again for what the remote keeps beside the base (the bucket's last sweep, written during the run)
  const saveBase = () => ctx.store.saveState(ctx.driver.id, { ...ctx.store.state(ctx.driver.id), base: Object.fromEntries(base) });
  try {
    await removeTempFiles(ctx.root, { secrets: true, extensions: true });
    for (let attempt = 0; ; attempt++) {
      session = await ctx.driver.open();
      const options = session.options;
      local ??= new LocalFolder(ctx.root, ctx.store, options, runId);
      const localFiles = await local.scan();
      const remoteFiles = new Map([...session.files].filter(([p]) => inSyncSet(p, options)));
      const inSet = new Map([...base].filter(([p]) => inSyncSet(p, options)));
      const busy = new Set([...ctx.busy(), ...session.busy]);
      const plan = planSync(inSet, localFiles, remoteFiles, busy);
      result.skipped = plan.skipped.length;

      // ---- the quotas, before anything is written --------------------------------------------------
      const incoming = plan.actions.reduce((n, a) => n + (a.kind === 'pull' ? a.remote.size : a.kind === 'conflict' ? a.remote.size : 0), 0);
      const outgoing = plan.actions.reduce((n, a) => n + (a.kind === 'push' ? a.local.size : a.kind === 'conflict' ? a.local.size + a.remote.size : 0), 0);
      const room = await ctx.room();
      if (room !== null && incoming > room) throw new QuotaError(`This sync would bring ${MB(incoming)} here, more than the ${MB(Math.max(0, room))} left of your storage quota. Nothing was changed. Free some space, or ask the admin for a larger quota.`);
      if (session.room !== null && outgoing > session.room) throw new QuotaError(`This sync would send ${MB(outgoing)} to the other side, more than the ${MB(Math.max(0, session.room))} left of the storage quota there. Nothing was changed.`);

      // remote-side changes count once the remote has them for good (commit)
      const pending: Array<() => void> = [];
      const sends: Array<{ path: string; data: Buffer; entry: FileEntry; expect: string | null; after?: () => void }> = [];
      const removals: Array<{ path: string; expect: string }> = [];
      const now = (ctx.now ?? (() => new Date()))();

      const recordLocal = async (path: string, entry: BaseEntry | null) => {
        if (entry) base.set(path, entry);
        else base.delete(path);
        if (++localActions % 50 === 0) await saveBase();
      };
      const send = async (path: string, entry: FileEntry, expect: string | null, data?: Buffer) => {
        const content = data ?? await local!.read(path).catch(() => null);
        if (!content || sha256(content) !== entry.hash) {
          result.skipped++;
          return;
        }
        sends.push({ path, data: content, entry, expect });
      };

      // ---- conflicts: settled first, as a forked group chat changes its group's file ----------------
      const actions = [...plan.actions].sort((a, b) => Number(b.kind === 'conflict' && isChatPath(b.path)) - Number(a.kind === 'conflict' && isChatPath(a.path)));
      const conflicts = actions.filter((a): a is Extract<Action, { kind: 'conflict' }> => a.kind === 'conflict');
      const conflictData = conflicts.length ? await session.read(conflicts.map(a => ({ path: a.path, entry: a.remote }))) : new Map<string, Buffer>();
      /** group files a forked chat was added to here: sent whatever the plan said of them */
      const groupsTouched = new Set<string>();
      const handled = new Set<string>();

      for (const a of conflicts) {
        // a group file a fork changed above is settled with the other groups below
        if (groupsTouched.has(a.path)) continue;
        const theirs = conflictData.get(a.path);
        const mine = await local.read(a.path).catch(() => null);
        if (!theirs || !mine || sha256(mine) !== a.local.hash) {
          result.skipped++;
          handled.add(a.path);
          continue;
        }
        handled.add(a.path);
        if (isChatPath(a.path)) {
          const relation = compareChats(mine.toString('utf8'), theirs.toString('utf8'));
          if (relation === 'local-longer') await send(a.path, a.local, a.remote.hash, mine);
          else if (relation === 'remote-longer') {
            if (await local.write(a.path, theirs, a.remote.mtime)) {
              result.received++;
              await recordLocal(a.path, baseOf(a.remote));
            } else result.skipped++;
          } else if (relation === 'same-messages') {
            await settleByTime(a, mine, theirs);
          } else if (forked.get(a.path) === a.remote.hash) {
            // forked in an earlier attempt of this run: the copy is here already
            await send(a.path, a.local, a.remote.hash, mine);
          } else {
            // a fork: the chat here stays, the other side's is saved beside it and travels like any new file
            const fork = forkPath(a.path, session.deviceOf(a.path), now, p => local!.exists(p) || remoteFiles.has(p));
            if (!(await local.write(fork, theirs, a.remote.mtime))) {
              result.skipped++;
              continue;
            }
            conflicted.add(a.path);
            forked.set(a.path, a.remote.hash);
            await send(fork, { hash: a.remote.hash, size: a.remote.size, mtime: a.remote.mtime }, null, theirs);
            await send(a.path, a.local, a.remote.hash, mine);
            if (a.path.startsWith('group chats/')) {
              const group = await addForkToGroup(local, localFiles, a.path, fork);
              if (group) groupsTouched.add(group);
            }
          }
        } else if (/^groups\/[^/]+\.json$/.test(a.path)) {
          await settleGroup(a.path, mine, theirs, a.local, a.remote);
        } else {
          await settleByTime(a, mine, theirs);
        }
      }

      /** A file changed on both sides: the newer wins, the losing version is kept. */
      async function settleByTime(a: Extract<Action, { kind: 'conflict' }>, mine: Buffer, theirs: Buffer): Promise<void> {
        conflicted.add(a.path);
        if (newer(a.local, a.remote) === 'remote') {
          // the version here goes into the run's folder as any overwritten file does
          if (await local!.write(a.path, theirs, a.remote.mtime)) {
            result.received++;
            await recordLocal(a.path, baseOf(a.remote));
          } else result.skipped++;
        } else {
          if (!session!.keepsOwnBackups) await local!.keepOtherSide(a.path, theirs);
          await send(a.path, a.local, a.remote.hash, mine);
        }
      }

      /** A group's file changed on both sides: the newer wins, but neither side's chats leave its list. */
      async function settleGroup(path: string, mine: Buffer, theirs: Buffer, l: FileEntry, r: FileEntry): Promise<void> {
        let merged: Buffer | null = null;
        try {
          const a = JSON.parse(mine.toString('utf8')), b = JSON.parse(theirs.toString('utf8'));
          const [win, lose] = newer(l, r) === 'remote' ? [b, a] : [a, b];
          const chats = [...new Set([...(Array.isArray(win.chats) ? win.chats : []), ...(Array.isArray(lose.chats) ? lose.chats : [])].map(String))];
          merged = Buffer.from(JSON.stringify({ ...win, chats }, null, 4));
        } catch { /* not JSON: settled by time */ }
        if (!merged) return settleByTime({ kind: 'conflict', path, local: l, remote: r }, mine, theirs);
        conflicted.add(path);
        if (!session!.keepsOwnBackups) await local!.keepOtherSide(path, theirs);
        if (!(await local!.write(path, merged, Date.now()))) {
          result.skipped++;
          return;
        }
        await send(path, { hash: sha256(merged), size: merged.length, mtime: Date.now() }, r.hash, merged);
      }

      // ---- everything else ---------------------------------------------------------------------------
      const pulls = actions.filter((a): a is Extract<Action, { kind: 'pull' }> => a.kind === 'pull' && !groupsTouched.has(a.path));
      const pulled = pulls.length ? await session.read(pulls.map(a => ({ path: a.path, entry: a.remote }))) : new Map<string, Buffer>();
      for (const a of actions) {
        if (handled.has(a.path)) continue;
        if (groupsTouched.has(a.path)) continue;
        switch (a.kind) {
          case 'agree':
            await recordLocal(a.path, a.entry);
            break;
          case 'pull': {
            const data = pulled.get(a.path);
            if (data && await local.write(a.path, data, a.remote.mtime)) {
              result.received++;
              await recordLocal(a.path, baseOf(a.remote));
            } else result.skipped++;
            break;
          }
          case 'delete-local':
            if (await local.remove(a.path)) {
              result.deletedHere++;
              await recordLocal(a.path, null);
            } else result.skipped++;
            break;
          case 'push':
            await send(a.path, a.local, remoteFiles.get(a.path)?.hash ?? null);
            break;
          case 'delete-remote':
            removals.push({ path: a.path, expect: remoteFiles.get(a.path)!.hash });
            break;
        }
      }
      // a group file a fork added a chat to: merged with the other side's version when that changed too
      for (const group of groupsTouched) {
        const mine = await local.read(group).catch(() => null);
        if (!mine) continue;
        const r = remoteFiles.get(group);
        const b = base.get(group);
        if (r && r.hash !== b?.hash && r.hash !== sha256(mine)) {
          const theirs = (await session.read([{ path: group, entry: r }])).get(group);
          if (theirs) {
            const stat = local.stats.get(group);
            await settleGroup(group, mine, theirs, { hash: sha256(mine), size: mine.length, mtime: stat?.mtimeMs ?? Date.now() }, r);
            continue;
          }
        }
        await send(group, { hash: sha256(mine), size: mine.length, mtime: local.stats.get(group)?.mtimeMs ?? Date.now() }, r?.hash ?? null, mine);
      }

      // ---- the remote side -----------------------------------------------------------------------------
      if (sends.length) {
        const written = await session.write(sends);
        for (const s of sends) {
          if (written.has(s.path)) {
            result.sent++;
            pending.push(() => base.set(s.path, baseOf(s.entry)));
          } else result.skipped++;
        }
      }
      if (removals.length) {
        const removed = await session.remove(removals);
        for (const r of removals) {
          if (removed.has(r.path)) {
            result.deletedThere++;
            pending.push(() => base.delete(r.path));
          } else result.skipped++;
        }
      }
      if (await session.commit()) {
        for (const apply of pending) apply();
        // paths no longer in the set leave the base: turning an option off and on again starts them afresh
        for (const p of [...base.keys()]) if (!inSyncSet(p, options)) base.delete(p);
        break;
      }
      // another device changed the remote meanwhile: read it again and settle what is left (what was done
      // here is in the base already, so it is not done twice)
      if (attempt >= 5) throw new Error('The remote kept changing while this sync ran; try again later.');
      result.sent = 0;
      result.deletedThere = 0;
    }
    result.ok = true;
  } catch (err) {
    result.ok = false;
    result.error = (err as Error).message || String(err);
  }
  result.time = Date.now();
  result.conflicts = conflicted.size;
  if (local?.touched) result.run = runId;
  await saveBase().catch(() => {});
  await local?.saveHashes().catch(() => {});
  if (session) await session.finish(result).catch(() => {});
  return { result, changes: local?.changes ?? [] };
}

/**
 * Add a forked group chat to the group its chat belongs to (the group's `chats` list names the chats it shows),
 * here. Returns the group's path when one was changed.
 */
async function addForkToGroup(local: LocalFolder, files: Map<string, FileEntry>, chatPath: string, forkRel: string): Promise<string | null> {
  const chat = chatPath.slice('group chats/'.length).replace(/\.jsonl$/, '');
  const fork = forkRel.slice('group chats/'.length).replace(/\.jsonl$/, '');
  for (const rel of files.keys()) {
    if (!/^groups\/[^/]+\.json$/.test(rel)) continue;
    let group: { chats?: unknown };
    try {
      group = JSON.parse((await local.read(rel)).toString('utf8'));
    } catch {
      continue;
    }
    if (!Array.isArray(group.chats) || !group.chats.map(String).includes(chat)) continue;
    if (!group.chats.map(String).includes(fork)) group.chats.push(fork);
    const data = Buffer.from(JSON.stringify(group, null, 4));
    if (await local.write(rel, data, Date.now(), { force: true })) return rel;
  }
  return null;
}
