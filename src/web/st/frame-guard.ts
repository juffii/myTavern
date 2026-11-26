/**
 * Every same-origin HTML frame a script makes (Tavern Helper's message frontends and script frames, or
 * any extension's) gets a prelude before its own code: its `fetch` goes through the page's guard (while
 * an AI tool call runs, reading or changing cards, world books and presets asks the user first; shell
 * requests are refused outside tool calls), in a tool's tab it keeps the page's settings and storage
 * as the page does, and its errors reach the tab's problem list. The prelude goes into `srcdoc` documents
 * and `text/html` Blobs (frames loaded from blob URLs), the two ways such frames are made.
 */

/** The prelude, run inside the frame (no references outside the function: it is sent as its source). */
function framePrelude(): void {
  const parent = window.parent as any;
  if (!parent || parent === window) return;
  const frameId = () => (window.frameElement && window.frameElement.id) || window.name || '';
  let frameFetch = window.fetch;
  const tabPage = parent.__mtTabPage;
  if (tabPage) {
    frameFetch = tabPage.fetch;
    for (const key of ['localStorage', 'sessionStorage']) {
      try { Object.defineProperty(window, key, { configurable: true, value: tabPage[key] }); } catch { /* read-only here */ }
    }
  }
  window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
    const guard = parent.__mtGuardRequest;
    if (typeof guard !== 'function') return frameFetch.call(window, input, init);
    const isRequest = typeof Request === 'function' && input instanceof Request;
    const url = isRequest ? (input as Request).url : String(input);
    const method = (init && init.method) || (isRequest ? (input as Request).method : 'GET');
    return guard(method, url, init && init.body, frameId()).then(() => frameFetch.call(window, input, init));
  };
  const report = parent.__mtFrameProblem;
  if (typeof report === 'function') {
    for (const level of ['error', 'warn'] as const) {
      const original = console[level];
      console[level] = function (...args: unknown[]) {
        try { report(level, args, frameId()); } catch { /* the page went away */ }
        return original.apply(console, args);
      };
    }
    window.addEventListener('error', e => { try { report('error', [e.error || e.message], frameId()); } catch { /* ignore */ } });
    window.addEventListener('unhandledrejection', e => { try { report('error', ['Unhandled rejection:', e.reason], frameId()); } catch { /* ignore */ } });
  }
}

const PRELUDE = `<script>(${framePrelude.toString()})();</script>`;

/** `html` with the prelude as the first thing that runs (inside <head>, keeping the doctype first). */
export function withFramePrelude(html: string): string {
  if (html.includes(PRELUDE)) return html;
  const at = (re: RegExp) => { const m = re.exec(html); return m ? m.index + m[0].length : -1; };
  let index = at(/<head(?:\s[^>]*)?>/i);
  if (index < 0) index = at(/<html(?:\s[^>]*)?>/i);
  if (index < 0) index = at(/^\s*<!doctype[^>]*>/i);
  if (index < 0) index = 0;
  return html.slice(0, index) + PRELUDE + html.slice(index);
}

let installed = false;
export function installFrameGuard(): void {
  if (installed) return;
  installed = true;
  const srcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
  if (srcdoc?.set) {
    Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', {
      ...srcdoc,
      set(this: HTMLIFrameElement, value: string) { srcdoc.set!.call(this, withFramePrelude(String(value))); },
    });
  }
  const setAttribute = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (this: Element, name: string, value: string) {
    if (this instanceof HTMLIFrameElement && String(name).toLowerCase() === 'srcdoc') value = withFramePrelude(String(value));
    return setAttribute.call(this, name, value);
  };
  const NativeBlob = window.Blob;
  window.Blob = new Proxy(NativeBlob, {
    construct(target, args: [BlobPart[]?, BlobPropertyBag?]) {
      const [parts, options] = args;
      if (/^text\/html\b/i.test(String(options?.type ?? '')) && Array.isArray(parts) && parts.every(p => typeof p === 'string')) {
        return new target([withFramePrelude((parts as string[]).join(''))], options);
      }
      return new target(...args);
    },
  });
}
