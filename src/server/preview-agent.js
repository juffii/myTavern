/*
 * The preview agent: the first script of every HTML page the preview serves (src/server/preview.ts puts it
 * there). It keeps what the page logs, throws and fails to load in `window.__mtPreview.logs` (and passes
 * each to the myTavern page around the preview window, src/web/st/preview.ts), sends the page's requests
 * for this server's root or another port on this computer through the preview, and gives tools a few
 * helpers to drive the page: run, click, key, type, wait, waitFor.
 */
(() => {
  if (window.__mtPreview) return;
  const MAX_LOGS = 1000;
  const MAX_TEXT = 4000;
  const TIMEOUT = 'mt-preview-timeout';
  const at = /^\/preview\/(port\/(\d{1,5})|[0-9a-f]{12})\//.exec(location.pathname);
  /** the page's root under this server: /preview/<folder id> or /preview/port/<port> */
  const prefix = at ? `/preview/${at[1]}` : '';

  // ---- logs -------------------------------------------------------------------------------------

  const logs = [];
  let seq = 0;
  let taken = 0;
  const host = () => {
    try { return window.parent !== window ? window.parent.__mtPreviewHost ?? null : null; } catch { return null; }
  };

  /** A value as JSON, with what JSON cannot hold (cycles, DOM nodes, functions) as a short text. */
  function show(value) {
    if (typeof value === 'string') return value;
    if (value instanceof Error) return value.stack || String(value);
    const seen = new WeakSet();
    try {
      return JSON.stringify(value, (_key, v) => {
        if (typeof v === 'function') return `[function ${v.name || 'anonymous'}]`;
        if (typeof v === 'bigint') return `${v}n`;
        if (v instanceof Error) return v.stack || String(v);
        if (v && typeof v === 'object') {
          if (typeof v.nodeType === 'number' && typeof v.nodeName === 'string') return `[${v.nodeName.toLowerCase()}${v.id ? `#${v.id}` : ''} element]`;
          if (seen.has(v)) return '[circular]';
          seen.add(v);
        }
        return v;
      }, 2) ?? String(value);
    } catch {
      return String(value);
    }
  }

  function record(kind, text) {
    const entry = { seq: ++seq, at: Date.now(), kind, text: String(text).slice(0, MAX_TEXT) };
    logs.push(entry);
    if (logs.length > MAX_LOGS) logs.shift();
    try { host()?.log(entry, location.href); } catch { /* the host went away */ }
  }

  for (const kind of ['log', 'info', 'warn', 'error', 'debug']) {
    const original = console[kind];
    console[kind] = function (...args) {
      try { record(kind, args.map(a => (typeof a === 'string' ? a : show(a))).join(' ')); } catch { /* never break the page's logging */ }
      return original.apply(this, args);
    };
  }
  window.addEventListener('error', e => {
    const t = e.target;
    if (t && t !== window && t.nodeType === 1) {
      const url = t.currentSrc || t.src || t.href || '';
      record('network', `failed to load <${t.nodeName.toLowerCase()}> ${url}`);
      return;
    }
    const where = e.filename ? ` (${e.filename}:${e.lineno}:${e.colno})` : '';
    record('exception', e.error?.stack || `${e.message}${where}`);
  }, true);
  window.addEventListener('unhandledrejection', e => record('rejection', `Unhandled rejection: ${show(e.reason)}`));

  // ---- requests: this server's root and other ports on this computer go through the preview -------

  const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)$/;
  const portOf = u => u.port || (/^(https|wss):$/.test(u.protocol) ? '443' : '80');
  /** `input` as this server serves it: a URL of this computer is moved under the preview, others stay */
  function rewrite(input, socket) {
    let u;
    try { u = new URL(String(input), location.href); } catch { return input; }
    const here = u.hostname === location.hostname;
    if (!here && !LOCAL.test(u.hostname)) return input;
    const port = portOf(u);
    let path;
    if (port === portOf(location) && (here || LOCAL.test(location.hostname))) {
      if (!prefix || u.pathname.startsWith('/preview/')) return input;
      path = prefix + u.pathname;
    } else {
      path = `/preview/port/${port}${u.pathname}`;
    }
    const scheme = socket ? (location.protocol === 'https:' ? 'wss:' : 'ws:') : location.protocol;
    return `${scheme}//${location.host}${path}${u.search}${u.hash}`;
  }

  const fetch0 = window.fetch;
  /** the myTavern page's check of requests to its API, while an AI tool call runs (web/st/permissions.ts) */
  const guard = () => {
    try { return window.parent !== window && typeof window.parent.__mtGuardRequest === 'function' ? window.parent.__mtGuardRequest : null; } catch { return null; }
  };
  window.fetch = function (input, init) {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = rewrite(isRequest ? input.url : input, false);
    const method = (init?.method || (isRequest ? input.method : 'GET')).toUpperCase();
    const next = isRequest && url !== input.url ? new Request(url, input) : isRequest ? input : url;
    const check = guard();
    const checked = check ? Promise.resolve(check(method, url, init && init.body, 'preview')) : Promise.resolve();
    return checked.then(() => fetch0.call(this, next, init)).then(res => {
      if (res.status >= 400) record('network', `${res.status} ${res.statusText} ${method} ${res.url || url}`);
      return res;
    }, err => {
      if (err?.name !== 'AbortError') record('network', `${method} ${url} failed: ${err?.message || err}`);
      throw err;
    });
  };
  const open0 = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    const to = rewrite(url, false);
    this.addEventListener('loadend', () => {
      if (this.status >= 400) record('network', `${this.status} ${this.statusText} ${String(method).toUpperCase()} ${to}`);
      else if (this.status === 0 && this.readyState === 4) record('network', `${String(method).toUpperCase()} ${to} failed`);
    });
    return open0.call(this, method, to, ...rest);
  };
  const Socket0 = window.WebSocket;
  if (Socket0) {
    const Socket = function (url, protocols) {
      const socket = protocols === undefined ? new Socket0(rewrite(url, true)) : new Socket0(rewrite(url, true), protocols);
      socket.addEventListener('error', () => record('network', `WebSocket ${socket.url} failed`));
      return socket;
    };
    Socket.prototype = Socket0.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED']) Object.defineProperty(Socket, k, { value: Socket0[k] });
    window.WebSocket = Socket;
  }
  const Source0 = window.EventSource;
  if (Source0) {
    const Source = function (url, init) { return new Source0(rewrite(url, false), init); };
    Source.prototype = Source0.prototype;
    for (const k of ['CONNECTING', 'OPEN', 'CLOSED']) Object.defineProperty(Source, k, { value: Source0[k] });
    window.EventSource = Source;
  }

  // ---- helpers for tools --------------------------------------------------------------------------

  const wait = ms => new Promise(resolve => setTimeout(resolve, Math.max(0, Number(ms) || 0)));
  const find = target => {
    if (target && typeof target === 'object' && target.nodeType === 1) return target;
    const el = document.querySelector(String(target));
    if (!el) throw new Error(`no element matches ${target}`);
    return el;
  };

  /** the first truthy value of `what` (a CSS selector or a function), checked every 50 ms */
  async function waitFor(what, timeout = 5000) {
    const start = Date.now();
    for (;;) {
      const value = typeof what === 'function' ? await what() : document.querySelector(String(what));
      if (value) return value;
      if (Date.now() - start > timeout) throw new Error(`waitFor gave up after ${timeout} ms: ${typeof what === 'function' ? 'the function returned nothing' : `no element matches ${what}`}`);
      await wait(50);
    }
  }

  /**
   * Click an element (a selector or the element) at its middle, or at { x, y } inside it; with null, at
   * { x, y } in the window. Sends pointer and mouse events and the click, as a user's click does.
   */
  function click(target, point) {
    let x, y, el;
    if (target === null || target === undefined) {
      if (!point) throw new Error('click(null, { x, y }) needs the point');
      x = point.x; y = point.y;
      el = document.elementFromPoint(x, y) || document.body;
    } else {
      el = find(target);
      const r = el.getBoundingClientRect();
      x = r.left + (point ? point.x : r.width / 2);
      y = r.top + (point ? point.y : r.height / 2);
    }
    const base = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    const pointer = { ...base, pointerId: 1, pointerType: 'mouse', isPrimary: true };
    el.dispatchEvent(new PointerEvent('pointerdown', { ...pointer, buttons: 1 }));
    el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
    if (typeof el.focus === 'function') el.focus();
    el.dispatchEvent(new PointerEvent('pointerup', pointer));
    el.dispatchEvent(new MouseEvent('mouseup', base));
    el.dispatchEvent(new MouseEvent('click', base));
    return el;
  }

  const CODES = { ' ': 'Space', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Shift: 'ShiftLeft', Control: 'ControlLeft', Alt: 'AltLeft', Meta: 'MetaLeft' };
  const KEY_CODES = { Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 };
  function codeOf(key) {
    if (CODES[key]) return CODES[key];
    if (/^[a-z]$/i.test(key)) return `Key${key.toUpperCase()}`;
    if (/^[0-9]$/.test(key)) return `Digit${key}`;
    return key;
  }
  function keyCodeOf(key) {
    if (KEY_CODES[key]) return KEY_CODES[key];
    if (/^[a-z0-9]$/i.test(key)) return key.toUpperCase().charCodeAt(0);
    const f = /^F(\d{1,2})$/.exec(key);
    return f ? 111 + Number(f[1]) : 0;
  }

  /**
   * Press a key (KeyboardEvent.key: 'ArrowLeft', 'a', ' ', 'Enter'): keydown, then after `hold` ms keyup,
   * sent to `target` (default the focused element) and bubbling to the window. `type` 'down' or 'up' sends
   * only that one. keyCode and which are set for code that reads them.
   */
  async function key(name, opts = {}) {
    const el = opts.target ? find(opts.target) : document.activeElement || document.body;
    const send = type => {
      const e = new KeyboardEvent(type, { key: name, code: opts.code || codeOf(name), bubbles: true, cancelable: true, composed: true, shiftKey: !!opts.shift, ctrlKey: !!opts.ctrl, altKey: !!opts.alt, metaKey: !!opts.meta, repeat: false });
      const legacy = keyCodeOf(name);
      Object.defineProperty(e, 'keyCode', { get: () => legacy });
      Object.defineProperty(e, 'which', { get: () => legacy });
      el.dispatchEvent(e);
    };
    const type = opts.type || 'press';
    if (type !== 'up') send('keydown');
    if (type === 'press') await wait(opts.hold ?? 30);
    if (type !== 'down') send('keyup');
    return el;
  }

  /** Put `text` in an input or text area (as typed: input and change events), or append it with append: true. */
  function type(target, text, opts = {}) {
    const el = find(target);
    if (typeof el.focus === 'function') el.focus();
    if (el.isContentEditable) {
      el.textContent = opts.append ? el.textContent + text : text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
      return el;
    }
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    const value = opts.append ? el.value + text : text;
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return el;
  }

  /** the log entries since the last call */
  function take() {
    const out = logs.filter(l => l.seq > taken);
    taken = seq;
    return out;
  }

  const api = { logs, take, wait, waitFor, click, key, type, run: undefined, url: () => location.href };

  /**
   * Run `code` as the body of an async function with `preview` (these helpers) and `print` in scope;
   * what it prints and returns comes back as text.
   */
  api.run = async (code, timeout = 120000) => {
    const printed = [];
    const print = (...values) => { printed.push(values.map(show).join(' ')); };
    let fn;
    try {
      fn = new (Object.getPrototypeOf(async () => {}).constructor)('preview', 'print', String(code));
    } catch (err) {
      return { printed, error: `the code does not parse: ${err.message}` };
    }
    let timer;
    try {
      const value = await Promise.race([
        fn(api, print),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(TIMEOUT)), timeout); }),
      ]);
      return { printed, value: value === undefined ? undefined : show(value) };
    } catch (err) {
      if (err?.message === TIMEOUT) return { printed, error: `the code did not finish in ${timeout} ms; it may still be running in the page` };
      return { printed, error: `The code threw: ${err?.stack?.split('\n').slice(0, 6).join('\n') || show(err)}` };
    } finally {
      clearTimeout(timer);
    }
  };

  window.__mtPreview = api;
})();
