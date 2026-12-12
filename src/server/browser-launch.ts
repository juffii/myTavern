/**
 * SillyTavern's browser launch (server-main.js postSetupTasks, config.yaml browserLaunch): once the server
 * listens, the app opens in a browser. Only for a server a start script started (Start.bat and start.sh set
 * MYTAVERN_LAUNCHER=1): a test's or a developer's own server opens nothing. The scripts used to open the browser
 * themselves, before the server was there to answer it.
 */
import type { ServerConfig } from './config';

type LaunchConfig = Pick<ServerConfig, 'host' | 'browserLaunch'>;

/** A host as it goes into an address: an IPv6 address in brackets. */
const inUrl = (host: string) => (host.includes(':') && !host.startsWith('[') ? `[${host}]` : host);

/** The address on this computer of a server listening on `host`: loopback for a wildcard. */
export function localHost(host: string): string {
  if (['0.0.0.0', ''].includes(host)) return '127.0.0.1';
  if (['::', '[::]'].includes(host)) return '[::1]';
  return inUrl(host);
}

/** ST's getBrowserLaunchUrl: `hostname` 'auto' is the server's own address, `port` below 0 its own port. */
export function launchUrl(config: LaunchConfig, port: number): string {
  const host = config.browserLaunch.hostname === 'auto' ? localHost(config.host) : inUrl(config.browserLaunch.hostname);
  return `http://${host}:${config.browserLaunch.port >= 0 ? config.browserLaunch.port : port}/`;
}

/** Whether this start opens a browser: asked for by a start script, not turned off, and on a computer with a screen. */
export function launchesBrowser(config: LaunchConfig, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): boolean {
  if (env.MYTAVERN_LAUNCHER !== '1' || !config.browserLaunch.enabled) return false;
  // a Linux server or container without a desktop has nothing to open it with
  return platform !== 'linux' || !!(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export async function launchBrowser(config: LaunchConfig, port: number): Promise<void> {
  if (!launchesBrowser(config)) return;
  const url = launchUrl(config, port);
  try {
    const { default: open, apps } = await import('open');
    const name = config.browserLaunch.browser.trim().toLowerCase();
    // ST: no choice of browser on Android
    const app = process.platform === 'android' ? undefined : (apps as Record<string, string | readonly string[] | undefined>)[['firefox', 'chrome', 'edge', 'brave'].includes(name) ? name : ''];
    console.log(`Launching in a browser: ${config.browserLaunch.browser}...`);
    const child = await open(url, app ? { app: { name: app } } : {});
    // a browser that is not there fails after open() returned
    child.on('error', () => console.error(`Failed to launch the browser. Open ${url} manually.`));
  } catch (error) {
    console.error(`Failed to launch the browser. Open ${url} manually.`, error);
  }
}
