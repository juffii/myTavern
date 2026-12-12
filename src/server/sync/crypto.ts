/**
 * The encryption of a sync bucket. Everything that goes into the bucket is encrypted on the server before it
 * is uploaded, with keys derived from the user's passphrase; the bucket's owner sees object sizes and times,
 * nothing else.
 *
 * - The key: scrypt of the passphrase (NFC) with a random salt; the salt and scrypt's parameters are in the
 *   bucket's one unencrypted object, the header, with a check value encrypted under the key (a wrong passphrase
 *   fails to open the check; a right one that fails on another object means that object is damaged).
 * - Two keys are derived from it by HKDF-SHA256: one encrypts (AES-256-GCM), one names the objects
 *   (HMAC-SHA256 of a file's content hash: identical content gets one object, and a name says nothing).
 * - A sealed object: `MTS1`, a flags byte (1: deflated before encryption), a 12-byte random IV, the ciphertext,
 *   the 16-byte tag. The object's name inside the bucket is the authenticated data, so an object cannot be
 *   passed off as another.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';

export const KDF_DEFAULTS = { N: 32768, r: 8, p: 1 } as const;
const MAGIC = Buffer.from('MTS1');
const CHECK_TEXT = 'mytavern-sync-check';

export interface BucketHeader {
  format: 'mytavern-sync';
  version: 1;
  kdf: { name: 'scrypt'; salt: string; N: number; r: number; p: number };
  /** CHECK_TEXT sealed under the key (base64) */
  check: string;
}

export class WrongPassphraseError extends Error {
  constructor() {
    super('The passphrase is not the one this bucket was set up with. The data in it can only be read with that passphrase.');
  }
}

export class CorruptBucketError extends Error {
  constructor(what: string) {
    super(`The passphrase is right, but ${what} in the bucket does not decrypt: it is damaged or was changed by something other than myTavern.`);
  }
}

export interface BucketKeys {
  enc: Buffer;
  name: Buffer;
}

function scrypt(passphrase: string, salt: Buffer, kdf: { N: number; r: number; p: number }): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase.normalize('NFC'), salt, 32, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r + 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

function derive(master: Buffer): BucketKeys {
  const hkdf = (info: string) => Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(info), 32));
  return { enc: hkdf('mytavern-sync enc'), name: hkdf('mytavern-sync name') };
}

/** A new bucket's header and keys. */
export async function newHeader(passphrase: string, kdf: { N: number; r: number; p: number } = KDF_DEFAULTS): Promise<{ header: BucketHeader; keys: BucketKeys }> {
  const salt = crypto.randomBytes(16);
  const keys = derive(await scrypt(passphrase, salt, kdf));
  const header: BucketHeader = { format: 'mytavern-sync', version: 1, kdf: { name: 'scrypt', salt: salt.toString('base64'), ...kdf }, check: seal(keys, 'header', Buffer.from(CHECK_TEXT), false).toString('base64') };
  return { header, keys };
}

/** The keys a passphrase gives with this header; WrongPassphraseError when the check does not open. */
export async function openHeader(raw: unknown, passphrase: string): Promise<BucketKeys> {
  const h = raw as Partial<BucketHeader> | null;
  if (!h || h.format !== 'mytavern-sync' || h.version !== 1 || h.kdf?.name !== 'scrypt' || typeof h.kdf.salt !== 'string' || typeof h.check !== 'string') {
    throw new Error('The bucket has a header object that is not one myTavern wrote (or of a newer version).');
  }
  const { N, r, p } = h.kdf;
  if (![N, r, p].every(n => Number.isSafeInteger(n) && n > 0) || N > 1 << 20 || r > 32 || p > 16) throw new Error('The bucket\'s header asks for key parameters out of range.');
  const keys = derive(await scrypt(passphrase, Buffer.from(h.kdf.salt, 'base64'), { N, r, p }));
  let check: Buffer;
  try {
    check = open(keys, 'header', Buffer.from(h.check, 'base64'));
  } catch {
    throw new WrongPassphraseError();
  }
  if (check.toString() !== CHECK_TEXT) throw new WrongPassphraseError();
  return keys;
}

/** Encrypt `data` as the object named `name` (relative to the remote's prefix). */
export function seal(keys: BucketKeys, name: string, data: Buffer, deflate = true): Buffer {
  const packed = deflate ? zlib.deflateRawSync(data) : data;
  const useDeflate = deflate && packed.length < data.length;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keys.enc, iv);
  cipher.setAAD(Buffer.from(name));
  const body = Buffer.concat([cipher.update(useDeflate ? packed : data), cipher.final()]);
  return Buffer.concat([MAGIC, Buffer.from([useDeflate ? 1 : 0]), iv, body, cipher.getAuthTag()]);
}

/** Decrypt the object named `name`; throws when it is not what this key sealed under that name. */
export function open(keys: BucketKeys, name: string, sealed: Buffer): Buffer {
  if (sealed.length < 4 + 1 + 12 + 16 || !sealed.subarray(0, 4).equals(MAGIC)) throw new Error('not a sealed object');
  const flags = sealed[4];
  const iv = sealed.subarray(5, 17);
  const tag = sealed.subarray(sealed.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', keys.enc, iv);
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(sealed.subarray(17, sealed.length - 16)), decipher.final()]);
  return flags & 1 ? zlib.inflateRawSync(plain) : plain;
}

/** The object name of a content hash: `objects/<HMAC-SHA256(name key, hash), hex>`. */
export function objectName(keys: BucketKeys, hash: string): string {
  return `objects/${crypto.createHmac('sha256', keys.name).update(hash).digest('hex')}`;
}
