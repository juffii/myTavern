import { describe, expect, it } from 'vitest';
import { launchesBrowser, launchUrl, localHost } from '../src/server/browser-launch';

const config = (host: string, browserLaunch: Partial<{ enabled: boolean; browser: string; hostname: string; port: number }> = {}) => ({ host, browserLaunch: { enabled: true, browser: 'default', hostname: 'auto', port: -1, ...browserLaunch } });

describe('browser launch', () => {
  it('opens the address the server listens on, loopback for a wildcard', () => {
    expect(launchUrl(config('127.0.0.1'), 8100)).toBe('http://127.0.0.1:8100/');
    expect(launchUrl(config('0.0.0.0'), 8100)).toBe('http://127.0.0.1:8100/');
    expect(launchUrl(config('::'), 8100)).toBe('http://[::1]:8100/');
    expect(launchUrl(config('::1'), 9000)).toBe('http://[::1]:9000/');
    expect(localHost('192.168.1.5')).toBe('192.168.1.5');
  });
  it("takes ST's hostname and port overrides", () => {
    expect(launchUrl(config('0.0.0.0', { hostname: 'tavern.example', port: 80 }), 8100)).toBe('http://tavern.example:80/');
    expect(launchUrl(config('127.0.0.1', { hostname: 'localhost' }), 8100)).toBe('http://localhost:8100/');
  });
  it('only for a server a start script started, when not turned off, on a computer with a screen', () => {
    expect(launchesBrowser(config('127.0.0.1'), {}, 'win32')).toBe(false);
    expect(launchesBrowser(config('127.0.0.1'), { MYTAVERN_LAUNCHER: '1' }, 'win32')).toBe(true);
    expect(launchesBrowser(config('127.0.0.1', { enabled: false }), { MYTAVERN_LAUNCHER: '1' }, 'win32')).toBe(false);
    expect(launchesBrowser(config('127.0.0.1'), { MYTAVERN_LAUNCHER: '1' }, 'linux')).toBe(false);
    expect(launchesBrowser(config('127.0.0.1'), { MYTAVERN_LAUNCHER: '1', DISPLAY: ':0' }, 'linux')).toBe(true);
    expect(launchesBrowser(config('127.0.0.1'), { MYTAVERN_LAUNCHER: '1' }, 'darwin')).toBe(true);
  });
});
