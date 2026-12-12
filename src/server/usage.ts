/**
 * Usage ledger: one JSON line per proxied LLM request in `data/default-user/usage/usage-YYYY-MM.jsonl`. Every
 * request through the proxy is recorded, whichever script or extension made it; the browser tags
 * its requests with a source, chat and character.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { UsageRecord } from '../core/context/usage';

const FILE = /^usage-(\d{4})-(\d{2})\.jsonl$/;

export class UsageLedger {
  private writing: Promise<void> = Promise.resolve();

  constructor(private dir: string) {
    fs.mkdirSync(dir, { recursive: true });
  }

  private fileFor(t: number): string {
    const d = new Date(t);
    return path.join(this.dir, `usage-${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}.jsonl`);
  }

  append(record: UsageRecord): Promise<void> {
    const write = this.writing.catch(() => {}).then(() => fsp.appendFile(this.fileFor(record.t), JSON.stringify(record) + '\n', 'utf8'));
    this.writing = write;
    return write.catch(err => console.error('[usage] write failed', err));
  }

  private async files(from = 0, to = Infinity): Promise<string[]> {
    const names = await fsp.readdir(this.dir).catch(() => [] as string[]);
    return names.filter(name => {
      const m = FILE.exec(name);
      if (!m) return false;
      const start = new Date(Number(m[1]), Number(m[2]) - 1, 1).getTime();
      const end = new Date(Number(m[1]), Number(m[2]), 1).getTime();
      return end > from && start <= to;
    }).sort().map(name => path.join(this.dir, name));
  }

  private async read(file: string): Promise<UsageRecord[]> {
    const text = await fsp.readFile(file, 'utf8').catch(() => '');
    const out: UsageRecord[] = [];
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch { /* torn line: skipped */ }
    }
    return out;
  }

  async list(from = 0, to = Infinity): Promise<UsageRecord[]> {
    await this.writing.catch(() => {});
    const out: UsageRecord[] = [];
    for (const file of await this.files(from, to)) for (const r of await this.read(file)) if (r.t >= from && r.t <= to) out.push(r);
    return out.sort((a, b) => a.t - b.t);
  }

  /** Delete records before `before` (all when omitted). */
  async clear(before?: number): Promise<number> {
    await this.writing.catch(() => {});
    let removed = 0;
    for (const file of await this.files(0, before ?? Infinity)) {
      const records = await this.read(file);
      const keep = before === undefined ? [] : records.filter(r => r.t >= before);
      removed += records.length - keep.length;
      if (!keep.length) await fsp.rm(file, { force: true });
      else if (keep.length !== records.length) await fsp.writeFile(file, keep.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');
    }
    return removed;
  }
}
