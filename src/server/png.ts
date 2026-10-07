/**
 * Read / write the `chara` (V2) and `ccv3` (V3) tEXt chunks of character card PNGs.
 */
import { inflateSync } from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface Chunk {
  type: string;
  data: Buffer;
}

function readChunks(buf: Buffer): Chunk[] {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('not a PNG file');
  const chunks: Chunk[] = [];
  let i = 8;
  while (i + 8 <= buf.length) {
    const len = buf.readUInt32BE(i);
    const type = buf.toString('latin1', i + 4, i + 8);
    const data = buf.subarray(i + 8, i + 8 + len);
    chunks.push({ type, data });
    i += 12 + len;
    if (type === 'IEND') break;
  }
  return chunks;
}

/** Text chunks (tEXt / iTXt / zTXt) as keyword → string. */
export function readTextChunks(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of readChunks(buf)) {
    if (c.type === 'tEXt') {
      const nul = c.data.indexOf(0);
      if (nul < 0) continue;
      out[c.data.toString('latin1', 0, nul)] = c.data.toString('latin1', nul + 1);
    } else if (c.type === 'zTXt') {
      const nul = c.data.indexOf(0);
      if (nul < 0) continue;
      try {
        out[c.data.toString('latin1', 0, nul)] = inflateSync(c.data.subarray(nul + 2)).toString('latin1');
      } catch { /* ignore */ }
    } else if (c.type === 'iTXt') {
      const nul = c.data.indexOf(0);
      if (nul < 0) continue;
      const keyword = c.data.toString('latin1', 0, nul);
      const compressed = c.data[nul + 1] === 1;
      let p = nul + 3;
      p = c.data.indexOf(0, p) + 1; // language tag
      p = c.data.indexOf(0, p) + 1; // translated keyword
      const body = c.data.subarray(p);
      try {
        out[keyword] = (compressed ? inflateSync(body) : body).toString('utf8');
      } catch { /* ignore */ }
    }
  }
  return out;
}

/** Card JSON embedded in a PNG; prefers V3 (`ccv3`) over V2 (`chara`). */
export function readCardFromPng(buf: Buffer): any {
  const chunks = readTextChunks(buf);
  const raw = chunks.ccv3 ?? chunks.chara ?? chunks.Chara;
  if (!raw) throw new Error('PNG has no character data');
  return JSON.parse(Buffer.from(raw, 'base64').toString('utf8'));
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function encodeChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const typeBuf = Buffer.from(type, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])));
  return Buffer.concat([len, typeBuf, data, crc]);
}

/** Write card JSON into a PNG as both `chara` and `ccv3`, like ST does (`chara` keeps the card as given). */
export function writeCardToPng(image: Buffer, card: any): Buffer {
  const chunks = readChunks(image).filter(c => !(c.type === 'tEXt' && /^(chara|ccv3)\0/i.test(c.data.toString('latin1', 0, 6))));
  const v2 = JSON.stringify(card);
  const json = JSON.stringify({ ...card, spec: 'chara_card_v3', spec_version: '3.0' });
  const text = (key: string, value: string) => encodeChunk('tEXt', Buffer.concat([Buffer.from(key + '\0', 'latin1'), Buffer.from(Buffer.from(value, 'utf8').toString('base64'), 'latin1')]));
  const out: Buffer[] = [SIGNATURE];
  for (const c of chunks) {
    if (c.type === 'IEND') {
      out.push(text('chara', v2));
      out.push(text('ccv3', json));
    }
    out.push(encodeChunk(c.type, c.data));
  }
  return Buffer.concat(out);
}
