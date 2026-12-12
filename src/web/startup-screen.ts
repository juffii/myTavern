/**
 * The cover over the page while it starts (index.html #preloader, as SillyTavern's): it goes with the first screen.
 * When the server does not answer (it is still starting, or was stopped: the service worker opens the page
 * without it), the cover stays and says so, and the page starts again by itself once the server answers.
 */
import { loadLocale, t } from './i18n';

/** The first screen is in, or startup failed for good: the page shows. */
export function endStartupScreen(): void {
  document.getElementById('preloader')?.remove();
}

/** An answer of a tunnel or proxy in front of a server that is not running, not of the server. */
export const gatewayDown = (status: number): boolean => status === 502 || status === 503 || status === 504 || (status >= 520 && status <= 530);

let waiting = false;

/** Asks until the server answers, then loads the page again. */
export function waitForServer(): void {
  if (waiting) return;
  waiting = true;
  const started = Date.now();
  const show = () => {
    const note = document.getElementById('mt-startup-note');
    if (!note) return;
    const long = Date.now() - started > 15000;
    note.replaceChildren(
      Object.assign(document.createElement('div'), { textContent: t('Waiting for the myTavern server…') }),
      ...(long ? [Object.assign(document.createElement('small'), { textContent: t('The server is not answering. Make sure myTavern is running on its computer (Start.bat or npm start); this page continues by itself once it answers.') })] : []),
    );
  };
  // the texts are in files this browser keeps; without them they show in English
  void loadLocale().then(show, show);
  const ask = async () => {
    try {
      const res = await fetch('/version', { cache: 'no-store' });
      if (!gatewayDown(res.status)) {
        location.reload();
        return;
      }
    } catch { /* not there yet */ }
    show();
    setTimeout(ask, Date.now() - started < 30000 ? 1000 : 3000);
  };
  setTimeout(ask, 1000);
}
