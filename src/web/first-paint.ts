/**
 * Opening over a slow link. index.html starts the startup requests before this bundle runs and this module
 * ends that; it also installs the service worker that keeps the page and its scripts on this device.
 */
import { TAB } from './st/tab-page';

type Early = { done(): void };
const early = () => (window as unknown as { __mtEarly?: Early }).__mtEarly;

/** Startup is over: real requests from here on. */
export function finishStartup(): void {
  early()?.done();
}

/**
 * The extensions' files the last startup loaded (the server's list, from the bootstrap), asked for at once:
 * a browser opening the app for the first time has no list of its own for index.html to start them with.
 * Preloads only download; the extensions run when the app loads them.
 */
export function preloadModules(paths: readonly string[] = []): void {
  const have = new Set([...document.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"], link[rel="preload"][as="style"]')].map(link => new URL(link.href).pathname));
  for (const path of paths) {
    if (have.has(path) || !/^\/(lib\.js|script\.js|scripts\/[^?#]+\.(m?js|css))$/.test(path)) continue;
    const link = document.createElement('link');
    if (path.endsWith('.css')) Object.assign(link, { rel: 'preload', as: 'style' });
    else link.rel = 'modulepreload';
    link.href = path;
    document.head.appendChild(link);
  }
}

let touched = false;

/** Keeps the page and scripts on this device, and moves to a new build unless the user is already at work. */
export function installOfflineShell(): void {
  if (TAB) return;
  // earlier versions kept a picture of the last screen here, chat text included
  if ('caches' in window) void caches.delete('mytavern-first-paint').catch(() => {});
  for (const type of ['pointerdown', 'keydown']) addEventListener(type, () => { touched = true; }, { capture: true, once: true });
  // a chunk of a build the server no longer has: this page is out of date
  addEventListener('vite:preloadError', event => {
    const last = Number(sessionStorage.getItem('mytavern:chunkReload') ?? 0);
    if (Date.now() - last < 30000) return;
    sessionStorage.setItem('mytavern:chunkReload', String(Date.now()));
    event.preventDefault();
    location.reload();
  });
  // automated browsers keep talking to the server directly (tests intercept those requests)
  if (!import.meta.env.PROD || !('serviceWorker' in navigator) || navigator.webdriver) return;
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data?.type === 'mt-new-build' && !touched) location.reload();
  });
  void navigator.serviceWorker.register('/sw.js').catch(err => console.warn('[first paint] no service worker', err));
}
