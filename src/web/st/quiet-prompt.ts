/** ST script.js generateQuietPrompt: a background ('quiet') generation on the open chat, its text returned. */
import { promptState as st } from './state';

/** ST takes an options object (`{ quietPrompt, quietToLoud, skipWIAN, quietName, responseLength, forceChId, … }`); older callers pass the prompt and flags. */
export async function generateQuietPrompt(arg: any, quietToLoud = false, skipWIAN = false): Promise<string> {
  const s = st.session;
  if (!s) throw new Error('no chat is open');
  const prompt = typeof arg === 'string' ? arg : arg?.quietPrompt ?? '';
  return s.generate('quiet', { quietPrompt: prompt, quietToLoud: typeof arg === 'object' ? !!arg?.quietToLoud : quietToLoud, skipWIAN: typeof arg === 'object' ? !!arg?.skipWIAN : skipWIAN,
    quietName: arg?.quietName, forceChid: typeof arg?.forceChId === 'number' ? arg.forceChId : undefined, responseLength: arg?.responseLength,
    stoppingStrings: arg?.stop, prefill: arg?.prefill, trimToSentence: !!arg?.trimToSentence,
  });
}
