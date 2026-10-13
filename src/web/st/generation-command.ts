import type { ChatSession } from '@core/session';
import { t } from '../i18n';

/** Native generation commands return immediately unless await=true was supplied. */
export async function runGenerationCommand(session: ChatSession, wait: boolean, action: () => Promise<unknown>): Promise<string> {
  const operation = async () => {
    await new Promise(resolve => setTimeout(resolve, 1));
    const deadline = Date.now() + 10000;
    while (session.generating || session.groupBusy) {
      if (session.closed || Date.now() >= deadline) { (window as any).toastr?.warning(t('A reply is still being generated; try again later')); return; }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (!session.closed) await action();
  };
  if (wait) await operation(); else void operation().catch(error => (window as any).toastr?.error(String(error?.message ?? error)));
  return '';
}
