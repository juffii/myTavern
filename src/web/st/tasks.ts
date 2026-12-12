/**
 * The end of a background task (st/shell.ts tasks), told to its chat. Every page that has the chat open
 * hears of it (the event mytavern_task_ended, with the task). When the app that started it gave a notice
 * (`tasks.start` notify), the chat is sent the notice as the user's message: a reply going on takes it
 * before its next step (queued); an idle chat gets a reply for it. The page that claims it first, of those
 * that have the chat open, delivers it; a chat no page had open gets it when it is next opened.
 */
import type { ChatSession } from '@core/session';
import { api } from '../api';
import { chatId } from './files';
import { onLiveTask } from './live';
import { st } from './state';
import { eventSource } from './bus';

async function deliver(session: ChatSession, notices: string[]): Promise<void> {
  if (!notices.length || st.session !== session) return;
  const text = notices.join('\n\n');
  const store = await import('../store');
  if (session.generating) await store.queueMessage(text);
  else await store.generate('normal', text);
}

/** Notices of tasks that ended while no page had the chat open. */
export async function deliverPendingTasks(session: ChatSession): Promise<void> {
  const list = await api.tasks(chatId(session)).catch(() => []);
  const notices: string[] = [];
  for (const t of list) if (t.status !== 'running' && !t.notified && t.notice && (await api.claimTask(t.id)).claimed) notices.push(t.notice);
  await deliver(session, notices);
}

/** emitted on the event bus when a background task of the open chat ends, with the task (st/shell.ts TaskInfo) */
export const TASK_ENDED = 'mytavern_task_ended';

export function watchTasks(): void {
  onLiveTask(task => void (async () => {
    const session = st.session;
    if (!session || task.chat !== chatId(session)) return;
    await eventSource.emit(TASK_ENDED, task);
    if (!task.notice) return;
    if (!(await api.claimTask(task.id)).claimed) return;
    await deliver(session, [task.notice]);
  })().catch(err => console.warn('[myTavern] a background task\'s end could not be told to its chat', err)));
}
