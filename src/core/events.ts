/**
 * Async event bus with SillyTavern/Tavern Helper semantics: listeners run sequentially,
 * `emit` awaits each one, and listeners may mutate the arguments they receive.
 */
export type Listener = (...args: any[]) => unknown;

export class EventBus {
  private listeners = new Map<string, Listener[]>();
  private onceSet = new WeakSet<Listener>();

  on(event: string, fn: Listener): () => void {
    const list = this.listeners.get(event) ?? [];
    if (!list.includes(fn)) list.push(fn);
    this.listeners.set(event, list);
    return () => this.off(event, fn);
  }

  once(event: string, fn: Listener): () => void {
    this.onceSet.add(fn);
    return this.on(event, fn);
  }

  makeFirst(event: string, fn: Listener): () => void {
    const list = (this.listeners.get(event) ?? []).filter(x => x !== fn);
    list.unshift(fn);
    this.listeners.set(event, list);
    return () => this.off(event, fn);
  }

  makeLast(event: string, fn: Listener): () => void {
    const list = (this.listeners.get(event) ?? []).filter(x => x !== fn);
    list.push(fn);
    this.listeners.set(event, list);
    return () => this.off(event, fn);
  }

  off(event: string, fn: Listener): void {
    const list = this.listeners.get(event);
    if (!list) return;
    const i = list.indexOf(fn);
    if (i !== -1) list.splice(i, 1);
  }

  removeAll(predicate: (event: string, fn: Listener) => boolean): void {
    for (const [event, list] of this.listeners) {
      this.listeners.set(
        event,
        list.filter(fn => !predicate(event, fn)),
      );
    }
  }

  has(event: string): boolean {
    return (this.listeners.get(event)?.length ?? 0) > 0;
  }

  async emit(event: string, ...args: any[]): Promise<void> {
    const list = [...(this.listeners.get(event) ?? [])];
    for (const fn of list) {
      if (this.onceSet.has(fn)) this.off(event, fn);
      try {
        await fn(...args);
      } catch (err) {
        console.error(`[events] listener for "${event}" failed`, err);
      }
    }
  }

  /** Synchronous emit; async listeners are started but not awaited. */
  emitSync(event: string, ...args: any[]): void {
    const list = [...(this.listeners.get(event) ?? [])];
    for (const fn of list) {
      if (this.onceSet.has(fn)) this.off(event, fn);
      try {
        void fn(...args);
      } catch (err) {
        console.error(`[events] listener for "${event}" failed`, err);
      }
    }
  }
}

/** Event names, kept identical to SillyTavern's `event_types` so card scripts work unchanged. */
export const tavern_events = {
  APP_READY: 'app_ready',
  MESSAGE_SWIPED: 'message_swiped',
  MESSAGE_SENT: 'message_sent',
  MESSAGE_RECEIVED: 'message_received',
  MESSAGE_EDITED: 'message_edited',
  MESSAGE_DELETED: 'message_deleted',
  MESSAGE_UPDATED: 'message_updated',
  MESSAGE_SWIPE_DELETED: 'message_swipe_deleted',
  CHAT_CHANGED: 'chat_id_changed',
  CHAT_CREATED: 'chat_created',
  GENERATION_AFTER_COMMANDS: 'GENERATION_AFTER_COMMANDS',
  GENERATION_STARTED: 'generation_started',
  GENERATION_STOPPED: 'generation_stopped',
  GENERATION_ENDED: 'generation_ended',
  SETTINGS_UPDATED: 'settings_updated',
  WORLDINFO_UPDATED: 'worldinfo_updated',
  WORLD_INFO_ACTIVATED: 'world_info_activated',
  WORLDINFO_SCAN_DONE: 'worldinfo_scan_done',
  CHARACTER_MESSAGE_RENDERED: 'character_message_rendered',
  USER_MESSAGE_RENDERED: 'user_message_rendered',
  CHAT_COMPLETION_SETTINGS_READY: 'chat_completion_settings_ready',
  CHAT_COMPLETION_PROMPT_READY: 'chat_completion_prompt_ready',
  GENERATE_AFTER_DATA: 'generate_after_data',
  STREAM_TOKEN_RECEIVED: 'stream_token_received',
  TOOL_CALLS_PERFORMED: 'tool_calls_performed',
  TOOL_CALLS_RENDERED: 'tool_calls_rendered',
  CHARACTER_FIRST_MESSAGE_SELECTED: 'character_first_message_selected',
  PRESET_CHANGED: 'preset_changed',
  OAI_PRESET_CHANGED_AFTER: 'oai_preset_changed_after',
  CHARACTER_EDITED: 'character_edited',
  WORLDINFO_ENTRIES_LOADED: 'worldinfo_entries_loaded',
  IMPERSONATE_READY: 'impersonate_ready',
  MESSAGE_REASONING_EDITED: 'message_reasoning_edited',
  MESSAGE_REASONING_DELETED: 'message_reasoning_deleted',
} as const;

export const iframe_events = {
  MESSAGE_IFRAME_RENDER_STARTED: 'message_iframe_render_started',
  MESSAGE_IFRAME_RENDER_ENDED: 'message_iframe_render_ended',
  GENERATION_REQUESTED: 'js_generation_requested',
  GENERATION_STARTED: 'js_generation_started',
  STREAM_TOKEN_RECEIVED_FULLY: 'js_stream_token_received_fully',
  STREAM_TOKEN_RECEIVED_INCREMENTALLY: 'js_stream_token_received_incrementally',
  REASONING_TOKEN_RECEIVED_FULLY: 'js_reasoning_token_received_fully',
  REASONING_TOKEN_RECEIVED_INCREMENTALLY: 'js_reasoning_token_received_incrementally',
  GENERATION_ENDED: 'js_generation_ended',
} as const;
