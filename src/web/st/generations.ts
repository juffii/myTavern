/**
 * Chat replies the server receives to the end (src/server/generations.ts, core/generation-job.ts). Each
 * step of a reply in this page asks as a job of the server; once the step is in the chat on disk, this
 * page removes the job. A page that opens a chat with a job left there (its page closed while the answer
 * came) takes the reply up at that step: the session re-enters it with the answer the server received
 * (ChatSession.generate's `resume`), and goes on as the page that left would have. A page that has the chat
 * open hears when another page's job ends: it reads the chat again, to take the reply up or to show it.
 */
import type { ChatSession, ResumedReply } from '@core/session';
import { jobKey, type JobInfo, type JobSpec, type ReplyStep } from '@core/generation-job';
import type { LLMStreamEvent } from '@core/llm/types';
import { swipeIndex } from '@core/st/chat';
import { api } from '../api';
import { t } from '../i18n';
import { PAGE_ID, onLiveGeneration } from './live';
import { st } from './state';

/** the chat file each session saves to: a character's chat, or a group's */
const owners = new WeakMap<ChatSession, { avatar?: string; group?: string }>();
/** by chat key: the job of this page's reply step under way, not yet in the chat on disk */
const ownJobs = new Map<string, string>();
/** every job this page had: what the live channel says of them is not news here */
const mine = new Set<string>();
/** chats whose save was refused (another page's reply is written into them): read again when it is done */
const refused = new Set<string>();
/** chats whose job this page is looking at (opening the chat): a save refused meanwhile is made again after */
const checking = new Set<string>();
const resave = new Set<string>();

/** The chat `session` saves to: jobs of its replies are kept by the server. */
export function ownChat(session: ChatSession, owner: { avatar: string } | { group: string }): void {
  owners.set(session, owner);
}

function keyOf(session: ChatSession): string | null {
  // a save is given a copy of the session made over it (ChatSession.flush)
  const owner = owners.get(session) ?? owners.get(Object.getPrototypeOf(session));
  return owner && session.file ? jobKey({ ...owner, file: session.file }) : null;
}

/** The job a reply step's request of the open chat asks as; undefined for a chat without a file. */
export function replyJob(reply: ReplyStep): JobSpec | undefined {
  const session = st.session;
  const key = session && keyOf(session);
  if (!key) return undefined;
  const job: JobSpec = { id: crypto.randomUUID(), chat: key, page: PAGE_ID, resume: reply };
  ownJobs.set(key, job.id);
  mine.add(job.id);
  return job;
}

/** The session's reply step is in the chat on disk: the server's copy of its answer goes. */
export function replySaved(session: ChatSession): void {
  const key = keyOf(session);
  const id = key && ownJobs.get(key);
  if (!key || !id) return;
  ownJobs.delete(key);
  void api.deleteGeneration(id).catch(() => {});
}

/** A save of the chat was refused: another page's reply is being written into it. Said once. */
export function chatBusy(session: ChatSession): void {
  const key = keyOf(session);
  if (key && checking.has(key)) resave.add(key);
  if (!key || checking.has(key) || refused.has(key)) return;
  refused.add(key);
  void import('../store').then(m => m.notify('warning', t('Another page is writing a reply in this chat: this page reads the chat again when it is done.')));
}

/** Whether the chat as this page has it is where the job's step left it: its message, last and waiting for the answer. */
function matches(session: ChatSession, r: ReplyStep): boolean {
  const message = session.messages[r.index];
  return !!message && r.index === session.messages.length - 1 && !message.is_user
    && message.extra?.mytavern?.id === r.message && swipeIndex(message) === r.swipe
    && message.mes === (r.type === 'continue' && r.step === 0 ? r.original : '');
}

/**
 * A reply left in the chat `session` just opened: taken up at its step when the chat on disk is where the
 * step left it, dropped when not (the chat was changed since). One another page has is left to it.
 */
export async function takeUpReply(session: ChatSession, events: (source: AsyncIterable<LLMStreamEvent>) => AsyncIterable<LLMStreamEvent>): Promise<void> {
  const key = keyOf(session);
  if (!key || session.generating || session.groupBusy || session.closed) return;
  let job: JobInfo | null;
  checking.add(key);
  try {
    job = await api.generationOf(key).catch(() => null);
    if (!job || job.held || session.closed || session.generating) return;
    if (!matches(session, job.resume)) {
      await api.deleteGeneration(job.id).catch(() => {});
      return;
    }
    if (!(await api.claimGeneration(job.id).catch(() => false))) return;
  } finally {
    checking.delete(key);
    // what this page could not save while it looked goes now (the job is its own, or gone)
    if (resave.delete(key) && !session.closed) session.touch();
  }
  ownJobs.set(key, job.id);
  mine.add(job.id);
  refused.delete(key);
  const id = job.id;
  const resume: ResumedReply = { reply: job.resume, events: signal => events(api.followGeneration(id, signal)) };
  const store = await import('../store');
  try {
    const group = owners.get(session)?.group;
    if (group) await (await import('./groups')).resumeGroupReply(session, group, resume);
    else await session.generate(job.resume.type, { resume });
    await store.sendQueued(session);
  } catch (err) {
    store.notify('error', (err as Error).message, t('Generation failed'));
  }
  if (session.lastError) store.notify('error', session.lastError, t('Generation failed'));
}

/**
 * Another page's job of the open chat ended (or its page closed after it did): one left for this page to
 * take up, or the chat this page could not save, is read again from disk. The chat as this page has it is
 * not saved first: another page wrote the reply into it.
 */
export function watchGenerations(): void {
  onLiveGeneration(news => void (async () => {
    if (news.state !== 'ended' && news.state !== 'waiting' && news.state !== 'removed') return;
    const session = st.session;
    if (!session || keyOf(session) !== news.chat || mine.has(news.id)) return;
    if (session.generating || session.groupBusy) return;
    const job = await api.generationOf(news.chat).catch(() => null);
    if (job ? job.held : !refused.has(news.chat)) return;
    if (st.session !== session || session.generating) return;
    refused.delete(news.chat);
    session.cancelPendingSave();
    session.closed = true;
    await (await import('../store')).reloadChat();
  })().catch(err => console.warn('[myTavern] a reply written in another page could not be taken in', err)));
}
