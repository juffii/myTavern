/**
 * What the scripts use from their Tavern Helper iframe: Tavern Helper's functions, SillyTavern's
 * context and the shared libraries. Everything is read through `g`, so nothing relies on ambient types.
 */

export interface ToolDef {
  name: string;
  displayName?: string;
  description: string;
  parameters: Record<string, unknown>;
  action: (args: any) => unknown;
  formatMessage?: (args: any) => string;
  /** myTavern: the call only reads, so consecutive read-only calls run together */
  readOnly?: boolean | ((args: any) => boolean);
}

interface Context {
  chat: Array<{ is_user?: boolean; mes: string; swipe_id?: number }>;
  chatId?: string;
  name1?: string;
  registerFunctionTool(tool: ToolDef): void;
  unregisterFunctionTool(name: string): void;
  /** myTavern: records on a message what `run` changes in the chat's variables, undone with the message */
  recordChanges?<T>(messageId: number, run: () => T | Promise<T>): Promise<T>;
}

interface WorldbookEntry { name: string; content: string; enabled: boolean }

interface Globals {
  SillyTavern: { getContext(): Context };
  YAML: { parse(text: string): any; stringify(value: unknown, opts?: Record<string, unknown>): string };
  $: any;
  toastr: { info(msg: string, title?: string): void; warning(msg: string, title?: string): void; error(msg: string, title?: string): void };
  getVariables(option: { type: 'chat' }): Record<string, any>;
  updateVariablesWith(updater: (vars: Record<string, any>) => Record<string, any>, option: { type: 'chat' }): Promise<unknown>;
  registerMacroLike(regex: RegExp, replace: (context: unknown, substring: string, ...args: string[]) => string): void;
  eventOn(event: string, listener: (...args: any[]) => unknown): unknown;
  eventEmit(event: string, ...args: unknown[]): Promise<void>;
  tavern_events: Record<string, string>;
  getButtonEvent(name: string): string;
  getCharWorldbookNames(name: 'current'): { primary: string | null; additional: string[] };
  getWorldbook(name: string): Promise<WorldbookEntry[]>;
  triggerSlash(command: string): Promise<string>;
  getLastMessageId(): number;
  /** shares a value with the other scripts and the message pages, which wait for it with waitGlobalInitialized */
  initializeGlobal?(name: string, value: unknown): void;
}

export const g = globalThis as unknown as Globals;
export const ctx = (): Context => g.SillyTavern.getContext();
/** the main page's jQuery: scripts run in an iframe, the UI lives in the page */
export const $ = (...a: unknown[]) => g.$(...a);
/** the main page's window: its size, focus and media queries (the script's own iframe is hidden) */
export const win = (): Window => (window.parent ?? window) as Window;
