/** ST-Prompt-Template's FunctionSandbox (used by SPreset): an isolated JS realm, not a security boundary. */
export class FunctionSandbox {
  private iframe: HTMLIFrameElement | null;
  private win: (Window & Record<string, any>) | null;

  constructor() {
    const iframe = document.createElement('iframe');
    iframe.hidden = true;
    iframe.className = 'mt-template-sandbox';
    iframe.setAttribute('sandbox', 'allow-same-origin allow-scripts');
    document.body.appendChild(iframe);
    this.iframe = iframe;
    this.win = iframe.contentWindow as (Window & Record<string, any>) | null;
    if (!this.win) { this.destroyIframe(); throw new Error('Cannot initialize template environment'); }
    const nativeKeys = new Set(Reflect.ownKeys(this.win));
    for (const key of Reflect.ownKeys(window)) {
      if (nativeKeys.has(key) || (typeof key === 'string' && /^\d+$/.test(key))) continue;
      try { this.win[key as any] = (window as any)[key]; } catch { /* read-only named globals */ }
    }
    for (const key of ['parent', 'top', 'frameElement']) {
      try { Object.defineProperty(this.win, key, { get: () => null, set: () => {}, configurable: false }); } catch { /* browser-owned property */ }
    }
    this.win.fetch = undefined as any;
    this.win.XMLHttpRequest = undefined;
  }

  async run(fn: (...args: any[]) => any, args: any[], context: Record<string, unknown> = {}, thisData: unknown = null): Promise<any> {
    if (!this.win) throw new Error('Template environment has been disposed');
    Object.assign(this.win, context);
    const sandboxed = this.win.eval(`(${fn.toString()})`);
    return await sandboxed.apply(thisData, args);
  }

  destroy(immediately = false): void {
    if (immediately) this.destroyIframe(); else setTimeout(() => this.destroyIframe(), 100);
  }

  destroyIframe(): void { this.iframe?.remove(); this.iframe = null; this.win = null; }
}
