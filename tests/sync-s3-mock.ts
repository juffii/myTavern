/**
 * A small S3 service in this process, for the sync's tests (no outside host is ever reached): path-style
 * buckets, GetObject, PutObject with If-Match / If-None-Match, DeleteObject, ListObjectsV2 with paging. Every
 * request must be signed in SigV4's shape (Authorization, x-amz-date, x-amz-content-sha256 matching the body).
 */
import http from 'node:http';
import crypto from 'node:crypto';

export interface MockObject { body: Buffer; etag: string; lastModified: number }

export interface MockS3 {
  url: string;
  objects: Map<string, MockObject>;
  /** requests seen: method and key */
  log: Array<{ method: string; key: string; status: number }>;
  /** refused for a bad signature */
  unsigned: number;
  /** the service honours If-Match / If-None-Match (a service that ignores them: false) */
  conditional: boolean;
  /** objects listed per page */
  pageSize: number;
  /** the service's clock minus the real one (its Date header) */
  skew: number;
  /** called before a PUT is applied; may wait */
  beforePut?: (key: string) => Promise<void> | void;
  close(): Promise<void>;
}

const AUTH = /^AWS4-HMAC-SHA256 Credential=[^/\s]+\/\d{8}\/[^/\s]+\/s3\/aws4_request, SignedHeaders=([a-z0-9;-]+), Signature=[0-9a-f]{64}$/;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export async function startMockS3(bucket = 'test-bucket'): Promise<MockS3> {
  const mock: MockS3 = {
    url: '', objects: new Map(), log: [], unsigned: 0, conditional: true, pageSize: 1000, skew: 0,
    close: () => new Promise(resolve => server.close(() => resolve())),
  };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://x');
    const parts = url.pathname.split('/').slice(1);
    const key = parts.slice(1).map(decodeURIComponent).join('/');
    const send = (status: number, text = '', headers: Record<string, string> = {}) => {
      mock.log.push({ method: req.method ?? '', key, status });
      res.writeHead(status, { Date: new Date(Date.now() + mock.skew).toUTCString(), ...headers });
      res.end(text);
    };
    const error = (status: number, code: string) => send(status, `<?xml version="1.0"?><Error><Code>${code}</Code><Message>${code}</Message></Error>`, { 'Content-Type': 'application/xml' });
    // the signature's shape: every signed header present, the payload hash the body's
    const auth = String(req.headers.authorization ?? '');
    const signed = AUTH.exec(auth)?.[1]?.split(';') ?? [];
    const payload = String(req.headers['x-amz-content-sha256'] ?? '');
    if (!signed.length || !['host', 'x-amz-date', 'x-amz-content-sha256'].every(h => signed.includes(h)) || !signed.every(h => req.headers[h] !== undefined)
      || !/^\d{8}T\d{6}Z$/.test(String(req.headers['x-amz-date'] ?? '')) || payload !== crypto.createHash('sha256').update(body).digest('hex')) {
      mock.unsigned++;
      return error(403, 'SignatureDoesNotMatch');
    }
    if (decodeURIComponent(parts[0] ?? '') !== bucket) return error(404, 'NoSuchBucket');
    const existing = mock.objects.get(key);
    if (req.method === 'GET' && !key) {
      if (url.searchParams.get('list-type') !== '2') return error(400, 'InvalidRequest');
      const prefix = url.searchParams.get('prefix') ?? '';
      const after = url.searchParams.get('continuation-token') ?? '';
      const keys = [...mock.objects.keys()].filter(k => k.startsWith(prefix) && k > after).sort();
      const page = keys.slice(0, mock.pageSize);
      const truncated = keys.length > page.length;
      const items = page.map(k => `<Contents><Key>${xml(k)}</Key><LastModified>${new Date(mock.objects.get(k)!.lastModified).toISOString()}</LastModified><Size>${mock.objects.get(k)!.body.length}</Size></Contents>`).join('');
      return send(200, `<?xml version="1.0"?><ListBucketResult><IsTruncated>${truncated}</IsTruncated>${items}${truncated ? `<NextContinuationToken>${xml(page.at(-1)!)}</NextContinuationToken>` : ''}</ListBucketResult>`, { 'Content-Type': 'application/xml' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (!existing) return error(404, 'NoSuchKey');
      mock.log.push({ method: req.method, key, status: 200 });
      res.writeHead(200, { Date: new Date(Date.now() + mock.skew).toUTCString(), ETag: existing.etag, 'Content-Length': String(existing.body.length) });
      return res.end(req.method === 'GET' ? existing.body : undefined);
    }
    if (req.method === 'PUT') {
      await mock.beforePut?.(key);
      const current = mock.objects.get(key);
      if (mock.conditional) {
        if (req.headers['if-none-match'] === '*' && current) return error(412, 'PreconditionFailed');
        if (req.headers['if-match'] !== undefined && (!current || current.etag !== req.headers['if-match'])) return error(412, 'PreconditionFailed');
      }
      const etag = `"${crypto.createHash('md5').update(body).digest('hex')}"`;
      mock.objects.set(key, { body, etag, lastModified: Date.now() });
      return send(200, '', { ETag: etag });
    }
    if (req.method === 'DELETE') {
      mock.objects.delete(key);
      return send(204);
    }
    return error(405, 'MethodNotAllowed');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as import('node:net').AddressInfo;
  mock.url = `http://127.0.0.1:${address.port}`;
  return mock;
}
