/**
 * Reading a zip file from disk, entry by entry, without holding it in memory (a backup is often hundreds of
 * MB): its central directory gives every entry's name, sizes and place, and each entry is inflated as a stream.
 * Stored and deflated entries, ZIP64 sizes and offsets, UTF-8 names; what a backup zip uses. archiver and
 * SillyTavern's backup (archiver too) write nothing else.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import zlib from 'node:zlib';
import { Transform, type TransformCallback } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  size: number;
  crc: number;
  offset: number;
  directory: boolean;
  symlink: boolean;
}

export class ZipError extends Error {}

async function readAt(fd: fsp.FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fd.read(buf, 0, length, position);
  return buf.subarray(0, bytesRead);
}

/** The entries of the zip at `file`. */
export async function readZipEntries(file: string): Promise<ZipEntry[]> {
  const fd = await fsp.open(file, 'r');
  try {
    const { size } = await fd.stat();
    if (size < 22) throw new ZipError('Not a zip file');
    const tailLength = Math.min(size, 65557);
    const tail = await readAt(fd, size - tailLength, tailLength);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
    if (eocd < 0) throw new ZipError('Not a zip file (no end of central directory)');
    let count = tail.readUInt16LE(eocd + 10);
    let dirSize = tail.readUInt32LE(eocd + 12);
    let dirOffset = tail.readUInt32LE(eocd + 16);
    // ZIP64: the locator sits right before the end record
    const locator = eocd - 20;
    if (locator >= 0 && tail.readUInt32LE(locator) === 0x07064b50) {
      const recordOffset = Number(tail.readBigUInt64LE(locator + 8));
      const record = await readAt(fd, recordOffset, 56);
      if (record.readUInt32LE(0) !== 0x06064b50) throw new ZipError('Damaged zip (ZIP64 record)');
      count = Number(record.readBigUInt64LE(32));
      dirSize = Number(record.readBigUInt64LE(40));
      dirOffset = Number(record.readBigUInt64LE(48));
    }
    if (dirOffset + dirSize > size) throw new ZipError('Damaged zip (central directory out of the file)');
    const dir = await readAt(fd, dirOffset, dirSize);
    const entries: ZipEntry[] = [];
    let at = 0;
    for (let i = 0; i < count; i++) {
      if (at + 46 > dir.length || dir.readUInt32LE(at) !== 0x02014b50) throw new ZipError('Damaged zip (central directory)');
      const versionMadeBy = dir.readUInt16LE(at + 4);
      const method = dir.readUInt16LE(at + 10);
      const crc = dir.readUInt32LE(at + 16);
      let compressedSize = dir.readUInt32LE(at + 20);
      let entrySize = dir.readUInt32LE(at + 24);
      const nameLength = dir.readUInt16LE(at + 28);
      const extraLength = dir.readUInt16LE(at + 30);
      const commentLength = dir.readUInt16LE(at + 32);
      const external = dir.readUInt32LE(at + 38);
      let offset = dir.readUInt32LE(at + 42);
      const nameBytes = dir.subarray(at + 46, at + 46 + nameLength);
      // flag bit 11 says UTF-8; archiver sets it for every name that is not ASCII, and a name without it is
      // read as UTF-8 too (ASCII is the same in both)
      const name = nameBytes.toString('utf8');
      const extra = dir.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength);
      for (let e = 0; e + 4 <= extra.length;) {
        const id = extra.readUInt16LE(e), len = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let p = e + 4;
          if (entrySize === 0xffffffff) { entrySize = Number(extra.readBigUInt64LE(p)); p += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(extra.readBigUInt64LE(p)); p += 8; }
          if (offset === 0xffffffff) { offset = Number(extra.readBigUInt64LE(p)); p += 8; }
        }
        e += 4 + len;
      }
      const unix = versionMadeBy >> 8 === 3;
      const mode = unix ? external >>> 16 : 0;
      entries.push({
        name, method, compressedSize, size: entrySize, crc, offset,
        directory: name.endsWith('/') || (mode & 0o170000) === 0o040000,
        symlink: (mode & 0o170000) === 0o120000,
      });
      at += 46 + nameLength + extraLength + commentLength;
    }
    return entries;
  } finally {
    await fd.close();
  }
}

/** CRC-32 (zlib.crc32 is Node 22's; myTavern runs on Node 20 too). */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
export function crc32(data: Buffer, previous = 0): number {
  const native = (zlib as unknown as { crc32?: (d: Buffer, v: number) => number }).crc32;
  if (native) return native(data, previous);
  let crc = ~previous;
  for (let i = 0; i < data.length; i++) crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Counts what passes, refusing more than an entry said it holds (a zip bomb), and checks its CRC at the end. */
class Guard extends Transform {
  private seen = 0;
  private crc = 0;
  constructor(private entry: ZipEntry) { super(); }
  override _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void {
    this.seen += chunk.length;
    if (this.seen > this.entry.size) return done(new ZipError(`${this.entry.name} holds more than the zip says`));
    this.crc = crc32(chunk, this.crc);
    done(null, chunk);
  }
  override _flush(done: TransformCallback): void {
    if (this.seen !== this.entry.size || (this.crc >>> 0) !== (this.entry.crc >>> 0)) return done(new ZipError(`${this.entry.name} is damaged in the zip`));
    done();
  }
}

/** Write an entry's content to `target`. */
export async function extractEntry(file: string, entry: ZipEntry, target: string): Promise<void> {
  const fd = await fsp.open(file, 'r');
  let start: number;
  try {
    const header = await readAt(fd, entry.offset, 30);
    if (header.length < 30 || header.readUInt32LE(0) !== 0x04034b50) throw new ZipError(`Damaged zip (${entry.name})`);
    start = entry.offset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  } finally {
    await fd.close();
  }
  if (entry.method !== 0 && entry.method !== 8) throw new ZipError(`${entry.name} is compressed in a way this import cannot read (method ${entry.method})`);
  const source = entry.compressedSize ? fs.createReadStream(file, { start, end: start + entry.compressedSize - 1 }) : null;
  const out = fs.createWriteStream(target);
  if (!source) {
    if (entry.size) throw new ZipError(`Damaged zip (${entry.name})`);
    await new Promise<void>((resolve, reject) => { out.on('error', reject); out.end(resolve); });
    return;
  }
  if (entry.method === 0) await pipeline(source, new Guard(entry), out);
  else await pipeline(source, zlib.createInflateRaw(), new Guard(entry), out);
}
