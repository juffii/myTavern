/**
 * The game's settings, set in the 设置 window: for now, the world's model (world.ts). Kept with the user's
 * own settings, as a Tavern Helper global variable, so every chat of the card shares them; not in the card,
 * since the connection profiles and the presets they name are the user's.
 */
import { g } from './env';

export const SETTINGS = '骇夜·设置';

export interface Settings {
  world: {
    /** off: the people away from the player only keep their routines, and the GM settles a death as before */
    on: boolean;
    /** a connection profile's id; none: the connection in use */
    profile?: string;
    /** its name when chosen, to say which one is gone if it is deleted */
    profileName?: string;
    /** a chat completion preset's name; none: no preset */
    preset?: string;
    /**
     * Its conversation's compression, as the chat's (the context manager's two thresholds), in thousands of
     * tokens: at `summarizeAt` it writes a summary; once `replaceAfter` more followed it, the summary replaces
     * the runs it covers, what followed staying as it is. summarizeAt 0: never; replaceAfter 0: at once.
     */
    summarizeAt: number;
    replaceAfter: number;
  };
}

/** the thresholds when none are set: a summary at 64k, put in 20k later, within a 128k context */
export const COMPRESS = { summarizeAt: 64, replaceAfter: 20 };

export function loadSettings(): Settings {
  let saved: Partial<Settings> | undefined;
  try { saved = g.getVariables({ type: 'global' })[SETTINGS]; } catch { /* no variables yet */ }
  return { world: { on: true, ...COMPRESS, ...(saved?.world ?? {}) } };
}

export async function saveSettings(change: (s: Settings) => void): Promise<void> {
  const s = loadSettings();
  change(s);
  await g.updateVariablesWith(vars => { vars[SETTINGS] = s; return vars; }, { type: 'global' });
}
