/**
 * What the scripts use from their Tavern Helper iframe: Tavern Helper's functions, SillyTavern's
 * context and the shared libraries. Everything is read through `g`, so nothing relies on ambient types.
 */

/** What myTavern hands a running tool call (ST hands nothing). */
export interface ToolHost { status?(text: string): void }

export interface ToolDef {
  name: string;
  displayName?: string;
  description: string;
  parameters: Record<string, unknown>;
  /** `host`: what myTavern hands a running call; `status` says what it is doing on its card (not in ST) */
  action: (args: any, host?: ToolHost) => unknown;
  formatMessage?: (args: any) => string;
  /** myTavern: the call only reads, so consecutive read-only calls run together */
  readOnly?: boolean | ((args: any) => boolean);
}

/** A message as the chat keeps it; `variables`: Tavern Helper's message variables, one object per swipe. */
export interface ChatMessage {
  is_user?: boolean;
  is_system?: boolean;
  mes: string;
  swipe_id?: number;
  variables?: Array<Record<string, unknown> | undefined> | Record<string, Record<string, unknown> | undefined>;
  extra?: { tool_invocations?: unknown[] };
}

interface Context {
  chat: ChatMessage[];
  chatId?: string;
  name1?: string;
  registerFunctionTool(tool: ToolDef): void;
  unregisterFunctionTool(name: string): void;
  /** myTavern: records on a message what `run` changes in the chat's variables, undone with the message */
  recordChanges?<T>(messageId: number, run: () => T | Promise<T>): Promise<T>;
  /** a request of its own on the current connection, outside the chat (SillyTavern's custom-request API) */
  ChatCompletionService?: {
    processRequest(data: Record<string, unknown>, options?: Record<string, unknown>, extractData?: boolean, signal?: AbortSignal | null): Promise<unknown>;
  };
  /** the connection profiles, and a request of its own through one of them (SillyTavern's Connection Manager) */
  ConnectionManagerRequestService?: {
    getSupportedProfiles(): Array<{ id: string; name: string }>;
    sendRequest(profileId: string, prompt: unknown[], maxTokens: number, options?: Record<string, unknown>, override?: Record<string, unknown>): Promise<unknown>;
  };
  extensionSettings?: { connectionManager?: { selectedProfile?: string | null; profiles?: Array<{ id: string; api?: string }> } };
  /** SillyTavern: the chat completion settings in use (the source, whether function calling is on) */
  chatCompletionSettings?: { chat_completion_source?: string; function_calling?: boolean };
  /** SillyTavern: whether the connection in use can call tools (function calling on, a source that can) */
  isToolCallingSupported?(): boolean;
  getPresetManager?(apiId?: string): { getAllPresets(): string[]; getPresetSettings(name: string): Promise<unknown> };
  substituteParams?(text: string): string;
  getTokenCountAsync?(text: string, padding?: number): Promise<number>;
}

type VariableOption = { type: 'chat' | 'global' } | { type: 'message'; message_id: number };

interface WorldbookEntry { name: string; content: string; enabled: boolean }

interface Globals {
  SillyTavern: { getContext(): Context };
  YAML: { parse(text: string): any; stringify(value: unknown, opts?: Record<string, unknown>): string };
  $: any;
  toastr: { info(msg: string, title?: string): void; warning(msg: string, title?: string): void; error(msg: string, title?: string): void };
  getVariables(option: VariableOption): Record<string, any>;
  updateVariablesWith(updater: (vars: Record<string, any>) => Record<string, any>, option: VariableOption): Promise<unknown>;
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
/**
 * Whether the card runs in myTavern, which records on a message what scripts and tool calls change and undoes
 * it with the message (recordChanges), and runs a reply's tool calls as one turn. Otherwise it runs in
 * SillyTavern, and the scripts do what myTavern would (history.ts, st.ts).
 */
export const inMyTavern = (): boolean => {
  try { return typeof ctx().recordChanges === 'function'; } catch { return false; }
};
