import type { Register } from './slash-app';
import { st, extensionSettings } from './state';
import { api } from '../api';

const fold = (v: string) => v.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
const short = (v: string) => v.replace(/^third-party\//, '');
let loadedDisabled: string[] | undefined;
/** ST applies enable/disable changes when the page is reloaded. */
export function captureLoadedExtensions(): void { loadedDisabled = [...(extensionSettings().disabledExtensions ?? [])]; }
export function extensionEnabled(name: string): boolean { return !(loadedDisabled ?? extensionSettings().disabledExtensions ?? []).some((v: string) => fold(short(v)) === fold(short(name))); }
export function extensionConfigured(name: string): boolean { return !(extensionSettings().disabledExtensions ?? []).some((v: string) => fold(short(v)) === fold(short(name))); }
export async function setExtensionEnabled(name: string, enabled: boolean, reload = true): Promise<void> {
  const ext = extensionSettings(); ext.disabledExtensions ??= [];
  ext.disabledExtensions = ext.disabledExtensions.filter((v: string) => fold(short(v)) !== fold(short(name)));
  if (!enabled) ext.disabledExtensions.push(name);
  await st.saveSettings({ extensionSettings: ext }); if (reload) { const { persistSettings } = await import('../store'); await persistSettings(); location.reload(); }
}
export function installExtensionSlashCommands(register: Register): void {
  for (const action of ['enable', 'disable', 'toggle', 'state', 'exists']) register(`extension-${action}`, async (ctx, cmd) => {
    const name = ctx.text(cmd); const list = await api.extensions();
    const item = list.find(e => fold(short(e.folder)) === fold(short(name))); if (!item) return action === 'exists' ? 'false' : '';
    const internalName = item.type === 'system' ? item.folder : `third-party/${item.folder}`;
    if (action === 'exists') return 'true'; const enabled = extensionConfigured(internalName);
    if (action === 'state') return String(enabled);
    const next = action === 'enable' || action === 'toggle' && (cmd.named.state === undefined ? !enabled : /^(true|on|yes|1)$/i.test(ctx.arg(cmd, 'state')));
    if (next !== enabled) await setExtensionEnabled(internalName, next, !/^(false|off|no|0)$/i.test(ctx.arg(cmd, 'reload')));
    return internalName;
  });
  register('reload-page', async (ctx, cmd) => {
    const { persistSettings } = await import('../store'); await st.session?.flush(); await persistSettings();
    const timeout = Number(ctx.arg(cmd, 'delay', '100')); if (timeout > 0) await new Promise(resolve => setTimeout(resolve, timeout)); location.reload(); return '';
  });
}
