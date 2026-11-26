/**
 * Text of each file as the model last read or wrote it: editing a file it has not seen is refused. Each
 * conversation has its own: a subagent starts with none, and what it reads does not count for Lyra.
 */
let current = new Map<string, string>();

export const seen = {
  get: (key: string) => current.get(key),
  set: (key: string, text: string) => void current.set(key, text),
  has: (key: string) => current.has(key),
  delete: (key: string) => void current.delete(key),
  clear: () => current.clear(),
};

/** Run `fn` with a record of its own, then go back to the one before. */
export async function withOwnReads<T>(fn: () => Promise<T>): Promise<T> {
  const before = current;
  current = new Map();
  try {
    return await fn();
  } finally {
    current = before;
  }
}
