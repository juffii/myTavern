/**
 * ST's `streamingProcessor` (script.js / streaming-processor.js): the live state of the stream being
 * generated and a generator extensions can tap. myTavern generates through its own session, so this
 * mirrors the session's stream from the ST events it already emits: started, token, ended/stopped.
 *
 * `generator` is a generator function, as in ST (script.js iterates `this.generator()`); the iterator
 * it returns yields ST-shaped chunks `{ text, swipes, state, logprobs }` where `text` is the reply so
 * far. Extensions reading the state (`isStreaming`, `messageId`, `abortController`) get the same
 * values they would in SillyTavern.
 */
import { tavern_events } from '@core/events';
import { eventSource } from './bus';
import { st } from './state';

export interface StreamChunk {
  text: string;
  swipes: string[];
  state: Record<string, any>;
  logprobs: null;
}

function channel(): { iterator: AsyncGenerator<StreamChunk>; push: (chunk: StreamChunk) => void; close: () => void } {
  const queue: StreamChunk[] = [];
  const waiters: Array<(result: IteratorResult<StreamChunk>) => void> = [];
  let closed = false;
  const finishWaiters = () => { for (const wake of waiters.splice(0)) wake({ value: undefined as any, done: true }); };
  const iterator: AsyncGenerator<StreamChunk> = {
    next: () => {
      if (queue.length) return Promise.resolve({ value: queue.shift()!, done: false });
      if (closed) return Promise.resolve({ value: undefined as any, done: true });
      return new Promise(resolve => waiters.push(resolve));
    },
    return: async () => { closed = true; queue.length = 0; finishWaiters(); return { value: undefined as any, done: true }; },
    throw: async (err: unknown) => { closed = true; finishWaiters(); throw err; },
    [Symbol.asyncIterator]() { return this; },
  };
  return {
    iterator,
    push: chunk => {
      if (closed) return;
      const wake = waiters.shift();
      if (wake) wake({ value: chunk, done: false });
      else queue.push(chunk);
    },
    close: () => { closed = true; finishWaiters(); },
  };
}

const empty = channel();

class StreamingProcessor {
  generator: () => AsyncGenerator<StreamChunk> = () => empty.iterator;
  abortController: AbortController | null = null;
  messageId: number | null = null;
  isStreaming = false;
  isFinished = true;
  isStopped = false;
  timeStarted = 0;
  timeEnded = 0;
  firstMessageText = '';
  text = '';
  private sink: ReturnType<typeof channel> = empty;

  start(): void {
    this.sink.close();
    const sink = this.sink = channel();
    this.generator = () => sink.iterator;
    this.text = '';
    this.firstMessageText = '';
    this.isStreaming = true;
    this.isFinished = false;
    this.isStopped = false;
    this.timeStarted = Date.now();
    this.timeEnded = 0;
    this.messageId = st.session ? st.session.messages.length : null;
    const controller = new AbortController();
    controller.signal.addEventListener('abort', () => st.session?.stop(), { once: true });
    this.abortController = controller;
  }

  token(text: string): void {
    if (!this.isStreaming) return;
    this.text = text;
    this.sink.push({ text, swipes: [], state: {}, logprobs: null });
  }

  finish(stopped: boolean): void {
    if (!this.isStreaming) return;
    this.isStopped = stopped;
    this.isStreaming = false;
    this.isFinished = true;
    this.timeEnded = Date.now();
    this.sink.close();
  }
}

export const streamingProcessor = new StreamingProcessor();

let installed = false;
/** Follow the session's generation events. Called once from installGlobals. */
export function installStreamingProcessor(): void {
  if (installed) return;
  installed = true;
  eventSource.on(tavern_events.GENERATION_STARTED, () => streamingProcessor.start());
  eventSource.on(tavern_events.STREAM_TOKEN_RECEIVED, (text: string) => streamingProcessor.token(String(text ?? '')));
  eventSource.on(tavern_events.MESSAGE_RECEIVED, (id: number) => {
    if (typeof id === 'number') streamingProcessor.messageId = id;
  });
  eventSource.on(tavern_events.GENERATION_STOPPED, () => streamingProcessor.finish(true));
  eventSource.on(tavern_events.GENERATION_ENDED, () => streamingProcessor.finish(false));
}
