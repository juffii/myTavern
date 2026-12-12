/**
 * The few S3 requests a sync needs, signed with AWS Signature Version 4, written here rather than taken from
 * the AWS SDK (megabytes for five requests) or aws4fetch (it signs fetch() requests, and the sync's requests go
 * through node:http so the address a name resolves to can be checked: net.ts).
 *
 * Requests used: GetObject, PutObject (with If-Match / If-None-Match for the manifest),
 * DeleteObject, ListObjectsV2. Every request carries `x-amz-date`, `x-amz-content-sha256` (the payload's
 * SHA-256) and `Authorization: AWS4-HMAC-SHA256 Credential=…, SignedHeaders=…, Signature=…`.
 */
import crypto from 'node:crypto';
import { httpRequest, type HttpResponse } from './net';

export interface S3Settings {
  /** e.g. https://s3.eu-central-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com */
  endpoint: string;
  region: string;
  bucket: string;
  /** a key prefix inside the bucket (`mytavern/`), '' for none */
  prefix: string;
  /** path-style addressing (endpoint/bucket/key) rather than virtual-hosted (bucket.endpoint/key) */
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

const hmac = (key: Buffer | string, data: string) => crypto.createHmac('sha256', key).update(data).digest();
const hex = (data: Buffer | string) => crypto.createHash('sha256').update(data).digest('hex');
/** RFC 3986 encoding as SigV4 wants it (every byte but unreserved ones). */
const encode = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** The headers that sign a request (exported for the tests' mock, which checks their shape). */
export function signRequest(o: {
  method: string; url: URL; headers: Record<string, string>; payloadHash: string; region: string; accessKeyId: string; secretAccessKey: string; now?: Date;
}): Record<string, string> {
  const now = o.now ?? new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const date = amzDate.slice(0, 8);
  const headers: Record<string, string> = { ...Object.fromEntries(Object.entries(o.headers).map(([k, v]) => [k.toLowerCase(), v.trim()])), host: o.url.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': o.payloadHash };
  const names = Object.keys(headers).sort();
  const canonicalHeaders = names.map(n => `${n}:${headers[n].replace(/\s+/g, ' ')}\n`).join('');
  const signedHeaders = names.join(';');
  const query = [...o.url.searchParams].map(([k, v]) => [encode(k), encode(v)]).sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('&');
  const pathname = o.url.pathname.split('/').map(part => encode(decodeURIComponent(part))).join('/');
  const canonical = [o.method, pathname || '/', query, canonicalHeaders, signedHeaders, o.payloadHash].join('\n');
  const scope = `${date}/${o.region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, hex(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secretAccessKey}`, date), o.region), 's3'), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${o.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

export class S3Error extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

/** A bucket, under its prefix. Keys given to its methods are relative to the prefix. */
export class S3Bucket {
  constructor(readonly s: S3Settings, private allowPrivate: boolean) {}

  /** The URL of an object (`key` relative to the prefix), or of the bucket itself with `key` null (listing). */
  private url(key: string | null, query: Record<string, string> = {}): URL {
    const base = new URL(this.s.endpoint.replace(/\/+$/, ''));
    const basePath = base.pathname.replace(/\/+$/, '');
    const objectPath = key === null ? '' : `/${`${this.s.prefix}${key}`.split('/').map(encode).join('/')}`;
    const url = this.s.pathStyle
      ? new URL(`${base.origin}${basePath}/${encode(this.s.bucket)}${objectPath}`)
      : new URL(`${base.protocol}//${this.s.bucket}.${base.host}${basePath}${objectPath || '/'}`);
    // the query in the encoding the signature uses (URLSearchParams would write a space as `+`)
    const search = Object.entries(query).map(([k, v]) => `${encode(k)}=${encode(v)}`).join('&');
    if (search) url.search = `?${search}`;
    return url;
  }

  /** A signed request; `key` null: the bucket itself (listing). */
  async request(method: string, key: string | null, opts: { body?: Buffer; headers?: Record<string, string>; query?: Record<string, string> } = {}): Promise<HttpResponse> {
    const url = this.url(key, opts.query);
    const body = opts.body ?? Buffer.alloc(0);
    const headers = signRequest({ method, url, headers: opts.headers ?? {}, payloadHash: hex(body), region: this.s.region || 'us-east-1', accessKeyId: this.s.accessKeyId, secretAccessKey: this.s.secretAccessKey });
    delete headers.host;
    return httpRequest(url.toString(), { method, headers, body: method === 'PUT' || method === 'POST' ? body : undefined, allowPrivate: this.allowPrivate });
  }

  private fail(res: HttpResponse, what: string): never {
    const text = res.body.toString('utf8');
    const code = /<Code>([^<]+)<\/Code>/.exec(text)?.[1] ?? String(res.status);
    const message = /<Message>([^<]+)<\/Message>/.exec(text)?.[1] ?? '';
    throw new S3Error(res.status, code, `${what}: the storage service answered ${res.status} ${code}${message ? ` (${message})` : ''}`);
  }

  /** An object and its ETag; null when there is none. */
  async get(key: string): Promise<{ body: Buffer; etag: string; date: string } | null> {
    const res = await this.request('GET', key);
    if (res.status === 404) return null;
    if (res.status !== 200) this.fail(res, `Reading ${key}`);
    return { body: res.body, etag: res.headers.etag ?? '', date: res.headers.date ?? '' };
  }

  /**
   * Write an object. `ifMatch`: only over the version with that ETag; `ifNoneMatch`: only when there is none.
   * Returns the new ETag, or null when the condition failed (412, or 409 for a write that raced another).
   */
  async put(key: string, body: Buffer, cond: { ifMatch?: string; ifNoneMatch?: boolean } = {}): Promise<string | null> {
    const headers: Record<string, string> = { 'content-type': 'application/octet-stream' };
    if (cond.ifMatch) headers['if-match'] = cond.ifMatch;
    if (cond.ifNoneMatch) headers['if-none-match'] = '*';
    const res = await this.request('PUT', key, { body, headers });
    if (res.status === 412 || (res.status === 409 && (cond.ifMatch || cond.ifNoneMatch))) return null;
    if (res.status !== 200) this.fail(res, `Writing ${key}`);
    return res.headers.etag ?? '';
  }

  async delete(key: string): Promise<void> {
    const res = await this.request('DELETE', key);
    if (res.status !== 204 && res.status !== 200 && res.status !== 404) this.fail(res, `Deleting ${key}`);
  }

  /** Every object under `prefix` (relative), with its time. */
  async list(prefix: string): Promise<Array<{ key: string; lastModified: number }>> {
    const out: Array<{ key: string; lastModified: number }> = [];
    let token = '';
    for (;;) {
      const query: Record<string, string> = { 'list-type': '2', prefix: `${this.s.prefix}${prefix}` };
      if (token) query['continuation-token'] = token;
      const res = await this.request('GET', null, { query });
      if (res.status !== 200) this.fail(res, 'Listing the bucket');
      const text = res.body.toString('utf8');
      for (const m of text.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
        const key = unescapeXml(/<Key>([\s\S]*?)<\/Key>/.exec(m[1])?.[1] ?? '');
        const lastModified = Date.parse(/<LastModified>([^<]+)<\/LastModified>/.exec(m[1])?.[1] ?? '');
        if (key.startsWith(this.s.prefix)) out.push({ key: key.slice(this.s.prefix.length), lastModified });
      }
      const truncated = /<IsTruncated>true<\/IsTruncated>/.test(text);
      token = unescapeXml(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/.exec(text)?.[1] ?? '');
      if (!truncated || !token) return out;
    }
  }
}

const unescapeXml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&');
