/**
 * ST's request compression (public/scripts/request-compression.js): the page gzips the large bodies it saves
 * when the server's configuration says so (config.json performance.requestCompression, which the bootstrap and
 * ST's /api/settings/get give). A body is sent as it is when compression is off, when it is not text, when
 * its size is outside the configured range, and when compressing fails, takes too long or gains nothing.
 */
import type { RequestCompression } from '@core/st/settings-wire';

const config: RequestCompression = { enabled: false, minPayloadSize: 0, maxPayloadSize: 0, timeout: 0 };

/** ST setRequestCompressionConfig: the server's configuration. */
export function setRequestCompressionConfig(value?: Partial<RequestCompression> | null): void {
  Object.assign(config, value ?? {});
}

async function gzipBytes(input: Uint8Array<ArrayBuffer>, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip'), { signal });
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** ST compressRequest: `request` with its body gzipped and `Content-Encoding: gzip`, or as it was. */
export async function compressRequest(request: RequestInit): Promise<RequestInit> {
  const plain = { ...request };
  const body = plain.body;
  if (!config.enabled || !body || typeof body !== 'string' || typeof CompressionStream === 'undefined') return plain;
  const encoded = new TextEncoder().encode(body);
  const min = Number(config.minPayloadSize) || 0, max = Number(config.maxPayloadSize) || 0;
  if (encoded.byteLength < min || (max > 0 && encoded.byteLength > max)) return plain;
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(new Error('compress_gzip_timeout')), Number(config.timeout) || 0);
  try {
    const compressed = await Promise.race([
      gzipBytes(encoded, timeout.signal),
      new Promise<never>((_, reject) => timeout.signal.addEventListener('abort', () => reject(timeout.signal.reason), { once: true })),
    ]);
    if (!compressed || compressed.byteLength >= encoded.byteLength) return plain;
    const headers = new Headers(plain.headers ?? {});
    headers.set('Content-Encoding', 'gzip');
    return { ...plain, headers, body: compressed };
  } catch (error) {
    console.warn('Failed to compress request body, using plain request.', error);
    return plain;
  } finally {
    clearTimeout(timer);
  }
}
