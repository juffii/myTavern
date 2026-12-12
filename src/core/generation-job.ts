/**
 * A chat reply's model request as a job of the server (src/server/generations.ts): the server receives the
 * answer to the end even when the page that asked is gone, and the next page that opens the chat carries
 * the reply on from that step (ChatSession.generate's `resume`). Shared by the page and the server.
 */
import type { GenerationType } from './prompt/plan';

/**
 * What a page needs to recognise a reply step in the chat and re-enter it: stored with the step's request,
 * given back with its answer.
 */
export interface ReplyStep {
  type: GenerationType;
  /** the step of the reply's tool loop (0: its first request) */
  step: number;
  /** the reply's message the step writes to: its id (`extra.mytavern.id`) and index (the chat's last message) */
  message: string;
  index: number;
  /** its swipe the step writes */
  swipe: number;
  /** what the reply's first step follows (a continued message and its postfix, the reply prefix) */
  base: string;
  /** a continued message's text before the reply */
  original: string;
  /** when the reply started (ISO) */
  started: string;
  /** the world info the reply's first prompt activated */
  lore: string[];
  /** usage of the reply's steps before this one */
  usage: { input?: number; output?: number; cached?: number; cacheWrite?: number };
  /** how its tools were offered */
  toolMode: 'native' | 'text' | 'off';
  /** the tools the step's request offered */
  tools: string[];
}

/** What a chat reply step's request carries (`mytavern.job` of the generate request's body). */
export interface JobSpec {
  /** made by the page */
  id: string;
  /** the chat (jobKey) */
  chat: string;
  /** the page that asked (`x-mytavern-page`) */
  page: string;
  resume: ReplyStep;
}

/** A job as the server reports it. */
export interface JobInfo {
  id: string;
  chat: string;
  /** the answer is complete: how it ended */
  done: boolean;
  outcome?: 'done' | 'stopped' | 'interrupted';
  /** chunks received so far */
  chunks: number;
  resume: ReplyStep;
  /** the page that owns it */
  page: string;
  /** another page has it (it receives the answer, or is open and will apply it): not for the asking page to take */
  held: boolean;
}

/** The key of a chat file a job belongs to: a character's chat, or a group's. */
export function jobKey(chat: { avatar?: string; group?: string; file: string }): string {
  return chat.group !== undefined ? `group:${chat.group}/${chat.file}` : `char:${chat.avatar ?? ''}/${chat.file}`;
}

/** what a chat save refused while another page's reply is written into the chat answers (409) */
export const CHAT_BUSY = 'reply-in-progress';
