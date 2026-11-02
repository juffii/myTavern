/**
 * Retention for `<dataDir>/backups`: copies older than KEEP_DAYS go, deleted items' included. Files not
 * named `<name>.<YYYY-MM-DD-HH><ext>` (`before-key-migration` and anything put there by hand) are never touched.
 */
import fs from 'node:fs';
import path from 'node:path';

const DAY = 86400000;
const KEEP_DAYS = 7;

/** `<name>.<UTC hour stamp><ext>`, as written by `backupFile` and `writeChat` */
const STAMPED = /\.(\d{4})-(\d{2})-(\d{2})-(\d{2})(\.[^.]*)?$/;

/** Remove the backups past retention; returns the paths removed. Best effort: a file that cannot go stays. */
export function pruneBackups(root: string, now = Date.now()): string[] {
  const removed: string[] = [];
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (dir !== root || e.name !== 'before-key-migration') walk(full);
        continue;
      }
      const m = e.isFile() && dir !== root ? STAMPED.exec(e.name) : null;
      if (!m || !(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4]) < now - KEEP_DAYS * DAY)) continue;
      try {
        // not rmSync: on Windows, Node 24's rmSync aborts the whole process on a non-ASCII file name
        fs.unlinkSync(full);
        removed.push(full);
      } catch { /* best effort */ }
    }
  };
  walk(root);
  return removed;
}

/** Prune now and once a day. */
export function startBackupPruning(root: string): void {
  const run = () => void pruneBackups(root);
  setTimeout(run, 5000).unref?.();
  setInterval(run, DAY).unref?.();
}
