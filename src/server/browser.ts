/**
 * The server's headless browser (Chrome or Edge, or the Chromium MYTAVERN_BROWSER names): pages of it are
 * opened for screenshots of previews (preview.ts, Lyra's Eval). It starts with the first page and closes
 * with the last.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { BrowserContext, Page } from 'playwright-core';

/** the header of a user's internal token (user-context.ts): the server's own clients' requests carry it */
export const TOKEN_HEADER = 'x-mytavern-token';

const BROWSERS = [
  process.env.MYTAVERN_BROWSER,
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  'C:/Program Files/Microsoft/Edge/Application/msedge.exe',
  '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
];

export class HeadlessBrowser {
  private base = '';
  private context: Promise<BrowserContext> | null = null;
  private pages = new Set<Page>();
  readonly executable: string | undefined;

  constructor(private opts: { dataDir: string; auth?: { username: string; password: string } }) {
    this.executable = BROWSERS.find(p => !!p && fs.existsSync(p));
  }

  /** where this server listens, as the browser's pages open it */
  setBase(url: string): void { this.base = url.replace(/\/$/, ''); }

  get available(): boolean { return !!this.executable; }

  /** where the pages open this server */
  get baseUrl(): string { return this.base; }

  /**
   * The page's requests to this server carry a user's internal token (TOKEN_HEADER, user-context.ts), so they
   * are that user's; requests to any other site never see it (not extra headers, which every request gets).
   */
  async sendToken(page: Page, token: string): Promise<void> {
    const origin = new URL(this.base).origin;
    await page.route(url => url.origin === origin, route => route.continue({ headers: { ...route.request().headers(), [TOKEN_HEADER]: token } }));
  }

  /** A page of the browser; the browser closes after the last page. */
  async openPage(size?: { width: number; height: number }): Promise<Page> {
    const context = await this.browser();
    const page = await context.newPage();
    this.pages.add(page);
    page.on('close', () => {
      this.pages.delete(page);
      void this.closeIfIdle();
    });
    if (size) await page.setViewportSize(size);
    return page;
  }

  private async browser(): Promise<BrowserContext> {
    if (this.context) return this.context;
    if (!this.executable) throw new Error('no Chrome or Edge on this computer (set MYTAVERN_BROWSER to another Chromium)');
    this.context = (async () => {
      const { chromium } = await import('playwright-core');
      // its own profile, kept between starts: the local storage of the pages it opens
      const profile = path.join(this.opts.dataDir, 'browser');
      fs.mkdirSync(profile, { recursive: true });
      const context = await chromium.launchPersistentContext(profile, {
        executablePath: this.executable,
        headless: true,
        viewport: { width: 1280, height: 900 },
        ...(this.opts.auth ? { httpCredentials: this.opts.auth } : {}),
      });
      context.on('close', () => { this.context = null; this.pages.clear(); });
      return context;
    })();
    this.context.catch(() => { this.context = null; });
    return this.context;
  }

  /** the browser, once it has no pages */
  private async closeIfIdle(): Promise<void> {
    if (!this.pages.size && this.context) {
      const context = this.context;
      this.context = null;
      await (await context.catch(() => null))?.close().catch(() => {});
    }
  }

  async close(): Promise<void> {
    const context = this.context;
    this.context = null;
    this.pages.clear();
    await (await context?.catch(() => null))?.close().catch(() => {});
  }
}
