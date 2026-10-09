/** Saving the context manager's settings: what depends on them follows at once. */
import { st, extensionSettings } from '../state';
import { normalizeSettings, type ContextManagerSettings } from '@core/context/settings';
import { changed, cmSettings, setCmSettings } from './core';
import { syncInjection } from './compress';
import { scheduleMark } from './marks';
import { schedulePreview } from './preview';

export async function saveCmSettings(change: (s: ContextManagerSettings) => void): Promise<void> {
  const draft = structuredClone(cmSettings());
  change(draft);
  setCmSettings(draft);
  if (st.session) syncInjection(st.session);
  scheduleMark();
  schedulePreview(300);
  changed();
  await st.saveSettings({ extensionSettings: extensionSettings() });
}

export async function resetCmSettings(section: 'compression' | 'occupancy'): Promise<void> {
  const defaults = normalizeSettings({});
  await saveCmSettings(s => { s[section] = defaults[section] as any; });
}
