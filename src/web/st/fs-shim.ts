/**
 * `fs` for browser bundles (vite alias). @agnai/sentencepiece-js reads its .model with fs.readFileSync(path);
 * the page downloads the file and provides its bytes under that path first. Nothing else is a file here.
 * The files live on globalThis: the dependency pre-bundler inlines its own copy of this module.
 */
const files: Map<string, Uint8Array> = ((globalThis as any).__mtShimFiles ??= new Map());

export function provideFile(path: string, bytes: Uint8Array): void {
  files.set(path, bytes);
}
export function forgetFile(path: string): void {
  files.delete(path);
}
export function readFileSync(path: string): Uint8Array {
  const bytes = files.get(String(path));
  if (!bytes) throw new Error(`ENOENT: no such file in the browser, ${path}`);
  return bytes;
}
export function existsSync(path: string): boolean {
  return files.has(String(path));
}

export default { readFileSync, existsSync };
