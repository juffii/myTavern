/** Small helpers with SillyTavern's semantics (utils.js). */
export { getStringHash } from '@core/worldinfo/scan';

export function uuidv4(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

export const delay = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

export function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

export function escapeRegex(s: string): string {
  return s.replace(/[/\-\\^$*+?.()|[\]{}]/g, '\\$&');
}

/** ST's humanizedDateTime: 2026-08-28@10h56m11s */
export function humanizedDateTime(date = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}@${p(date.getHours())}h${p(date.getMinutes())}m${p(date.getSeconds())}s`;
}

/** Timestamp shown under a message name (ST's timestampToMoment + 'LL LT'). */
export function formatTimestamp(value: unknown): string {
  if (!value) return '';
  let d: Date | null = null;
  if (typeof value === 'number') d = new Date(value);
  else if (typeof value === 'string') {
    // "July 25, 2026 9:41pm" / ISO / humanized
    const iso = new Date(value);
    if (!Number.isNaN(iso.getTime())) d = iso;
    else {
      const m = value.match(/^(\d{4})-(\d{1,2})-(\d{1,2})@(\d{1,2})h(\d{1,2})m(\d{1,2})s/);
      if (m) d = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      else {
        const m2 = value.match(/^(\w+ \d{1,2}, \d{4}) (\d{1,2}):(\d{2}) ?(am|pm)$/i);
        if (m2) {
          const base = new Date(m2[1]);
          let h = Number(m2[2]) % 12;
          if (m2[4].toLowerCase() === 'pm') h += 12;
          base.setHours(h, Number(m2[3]));
          d = base;
        }
      }
    }
  }
  if (!d || Number.isNaN(d.getTime())) return String(value);
  return d.toLocaleString(undefined, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export function isPromiseLike(v: any): v is PromiseLike<any> {
  return !!v && (typeof v === 'object' || typeof v === 'function') && typeof v.then === 'function';
}

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
}

/** Download a blob/string as a file in the browser. */
export function download(content: Blob | string, fileName: string, mime = 'text/plain'): void {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function getFileText(file: File): Promise<string> {
  return file.text();
}

export function getBase64Async(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** Pick a file with a temporary <input type=file>. */
export function pickFile(accept: string, multiple = false): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    input.addEventListener('change', () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    });
    input.addEventListener('cancel', () => {
      resolve([]);
      input.remove();
    });
    document.body.appendChild(input);
    input.click();
  });
}

/** ST `parseRegexFromString`: "/pattern/flags" → RegExp, otherwise null. */
export function parseRegexFromString(input: string): RegExp | null {
  const m = String(input).match(/^\/([\w\W]+?)\/([gimsuy]*)$/);
  if (!m) return null;
  try {
    return new RegExp(m[1].replace(/\\\//g, '/'), m[2]);
  } catch {
    return null;
  }
}

export function sortMoments<T>(list: T[], key: (x: T) => number): T[] {
  return [...list].sort((a, b) => key(b) - key(a));
}
