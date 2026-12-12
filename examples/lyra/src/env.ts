/**
 * What the script uses from its Tavern Helper iframe: the Tavern Helper functions, SillyTavern's
 * context and the shared libraries. Read through one object so nothing relies on ambient types.
 */
import type { Character, PermissionAccess, PermissionTarget, PresetPrompt, RegexScript, WorldBook } from '@core/st/types';

interface ST {
  characters: Array<{ avatar: string; name: string; shallow?: boolean; data?: Character['data'] }>;
  characterId?: string;
  chat: Array<{ is_user?: boolean; is_system?: boolean; name?: string; mes: string; send_date?: string }>;
  chatMetadata: Record<string, any>;
  /** ST saveMetadata: the chat's metadata saved now */
  saveMetadata(): Promise<void>;
  /** connectionManager: ST's connection profiles (the selected one is what a chat sends with) */
  extensionSettings: {
    connectionManager?: { profiles: Array<{ id: string; name: string }>; selectedProfile: string | null };
    /** Prompt Template's settings */
    EjsTemplate?: { enabled?: boolean; generate_enabled?: boolean };
  };
  getCharacters(): Promise<void>;
  writeExtensionField(characterId: number | string, key: string, value: unknown): Promise<void>;
  unshallowCharacter(characterId: number | string | undefined): Promise<void>;
  loadWorldInfo(name: string): Promise<WorldBook | null>;
  saveWorldInfo(name: string, data: WorldBook): Promise<void>;
  worldNames: string[];
  getPresetManager(api?: string): {
    getAllPresets(): string[];
    getSelectedPresetName(): string;
    getPresetSettings(name: string): Promise<{ prompts: PresetPrompt[]; prompt_order: Array<{ character_id: number; order: Array<{ identifier: string; enabled: boolean }> }>; [key: string]: unknown } | null>;
    savePreset(name: string, data: unknown): Promise<unknown>;
  };
  executeSlashCommandsWithOptions(text: string, options?: Record<string, unknown>): Promise<{ pipe?: unknown; isError?: boolean; errorMessage?: string; isAborted?: boolean; abortReason?: string }>;
  /** myTavern: the tab a tool plays a character card in (src/web/st/tab.ts); missing in older versions */
  tab?: Tab;
  /**
   * myTavern: a command on this computer, from a tool call after the user allows it (src/web/st/shell.ts);
   * it starts where the chat's last one ended
   */
  shell?(command: string, opts?: { timeout?: number }): Promise<ShellResult & { note?: string }>;
  /** myTavern: commands left running; `notify` is sent to the chat when one ends (src/web/st/shell.ts tasks) */
  tasks?: {
    start(command: string, opts?: { description?: string; notify?: string }): Promise<TaskInfo>;
    list(): Promise<TaskInfo[]>;
    stop(id: string): Promise<boolean>;
  };
  /** myTavern: a subagent with its own conversation, from inside a tool call; missing in older versions */
  runSubagent?(opts: { system: string; prompt: string; exclude?: string[]; maxSteps?: number; onCall?: (call: SubagentCall) => void }): Promise<{ text: string; steps: SubagentStep[]; usage: { input?: number; output?: number; cached?: number }; stopped: boolean }>;
  /**
   * myTavern: files on this computer by absolute path, and the chat's folders (src/web/st/files.ts): its
   * working directory and extra directories, its scratch folder, and the tools' own storage
   */
  files?: {
    folders(): Promise<{ cwd: string | null; dirs: string[]; scratch: string | null }>;
    storage(name: string): Promise<string>;
    stat(path: string): Promise<FileStat | null>;
    read(path: string): Promise<string | null>;
    dataUrl(path: string): Promise<string | null>;
    list(path: string): Promise<Array<{ name: string; type: 'file' | 'dir'; size: number; mtime: number }>>;
    glob(opts: { path: string; pattern: string; limit?: number; details?: boolean }): Promise<{ files: string[]; truncated: boolean; details?: Array<{ path: string; size: number; mtime: number }> }>;
    grep(opts: GrepOptions): Promise<GrepResult>;
    git(path: string): Promise<GitInfo | null>;
    write(path: string, text: string): Promise<{ created: boolean }>;
    /** several files, asked about together; the paths written (missing in older versions) */
    writeMany?(files: Array<{ path: string; text: string }>): Promise<string[]>;
    remove(path: string): Promise<boolean>;
    move(from: string, to: string): Promise<void>;
    /** a copy of a file (missing in older versions) */
    copy?(from: string, to: string): Promise<void>;
  };
  /** myTavern: what apps are allowed, and an app's own policy for its tools (src/web/st/permissions.ts); missing in older versions */
  permissions?: {
    setPolicy(policy: (request: AccessRequest) => Verdict | Promise<Verdict>): { id: string; name: string; remove(): void };
    has(target: PermissionTarget, access: PermissionAccess): boolean;
    describe(target: PermissionTarget, access: PermissionAccess): { model: string; user: string };
  };
  /** myTavern: undo what tools changed on messages; with ask, the user is asked first (false: they cancelled) */
  rollbackChanges?(messageIds: number[], opts?: { ask?: boolean; swipes?: boolean; action?: string }): Promise<boolean>;
  /** ST i18n: the page's text, as a template tag or for a plain string */
  t?(strings: TemplateStringsArray | string, ...values: unknown[]): string;
  addLocaleData?(locale: string, data: Record<string, string>): void;
  Popup: new (content: string, type: number, inputValue?: string, opts?: Record<string, unknown>) => PopupInstance;
  POPUP_TYPE: { TEXT: number; CONFIRM: number; INPUT: number };
  POPUP_RESULT: { AFFIRMATIVE: number; NEGATIVE: number; CANCELLED: number; CUSTOM1: number; CUSTOM2: number; CUSTOM3: number; CUSTOM4: number };
  /** myTavern: the preview (a workbench tab) and screenshots of previews (src/web/st/preview.ts); missing in older versions */
  preview?: Preview;
  /** ST setExtensionPrompt: position 0 is after the main prompts, 1 in the chat at `depth`, 2 before them */
  setExtensionPrompt(key: string, value: string, position: number, depth: number, scan?: boolean, role?: number): unknown;
  /** ST registerSlashCommand: a slash command (no way to take it back) */
  registerSlashCommand?(name: string, fn: (named: Record<string, string>, unnamed: string) => unknown, aliases?: string[]): void;
  registerFunctionTool(tool: {
    name: string;
    displayName?: string;
    description: string;
    parameters: Record<string, unknown>;
    action: (args: any) => unknown;
    formatMessage?: (args: any) => string;
    /** myTavern: the call only reads, so several in one step run together (older versions ignore it) */
    readOnly?: boolean | ((args: any) => boolean);
    /** offered to the model only while it says so */
    shouldRegister?: () => boolean;
  }): void;
  unregisterFunctionTool(name: string): void;
}

export interface PopupInstance {
  show(): Promise<number | string | boolean | null>;
  complete(result: number): Promise<void>;
  inputResults?: Map<string, string | boolean>;
  content: HTMLElement;
  dlg: HTMLDialogElement;
}
export interface AppChoice { id: string; label: string; hint?: string }
export interface AppAnswer { choice: string | null; reason?: string; approved: string[] }
export interface ChangeItem { id: string; label: string; group: string; change: 'add' | 'edit' | 'remove'; before: string; after: string }
/** an access of one of Lyra's tools, put to her policy (src/web/st/permissions.ts AccessRequest) */
export interface AccessRequest {
  app: { id: string; name: string };
  tool: { name: string; args: unknown };
  target: PermissionTarget;
  access: PermissionAccess;
  detail?: string;
  changes?: { items: ChangeItem[]; whole: boolean };
  granted: boolean;
  description: string;
  ask(choices: AppChoice[]): Promise<AppAnswer>;
  deny(reason?: string): Verdict;
}
export type Verdict = { allow: true; approved?: string[] } | { allow: false; message: string };
export type { PermissionAccess, PermissionTarget };
export interface SubagentCall { id: string; name: string; args: unknown; result?: string; error?: string; status?: string }
export interface SubagentStep { text?: string; reasoning?: string; toolCalls?: SubagentCall[] }
export interface ShellResult { shell: string; code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; ms: number; cwd?: string }
export interface TaskInfo {
  id: string; command: string; description?: string; cwd: string; output: string; started: number;
  status: 'running' | 'completed' | 'failed' | 'killed'; code?: number | null; ended?: number;
}
export interface FileStat { path: string; type: 'file' | 'dir'; size: number; mtime: number }
export interface GitInfo { root: string; branch: string; main?: string; status: string; commits: string }
export interface GrepOptions {
  pattern: string; path: string; glob?: string; type?: string; output?: 'files_with_matches' | 'content' | 'count';
  ignoreCase?: boolean; multiline?: boolean; before?: number; after?: number; limit?: number; offset?: number;
}
export interface GrepResult {
  mode: NonNullable<GrepOptions['output']>;
  files?: string[];
  counts?: Array<{ path: string; count: number }>;
  lines?: Array<{ path: string; line: number; text: string; match: boolean } | { gap: true }>;
  truncated: boolean;
}
export interface PreviewLog { seq: number; at: number; kind: string; text: string; url: string }
export interface PreviewRun { printed: string[]; value?: string; error?: string }
export interface PreviewShot extends PreviewRun { path: string; url: string; logs: Array<{ kind: string; text: string }> }
interface Preview {
  urlOf(target: string): Promise<string>;
  open(target: string, opts?: { reload?: boolean }): Promise<{ url: string; loaded: boolean }>;
  url(): string | null;
  window(): Window | null;
  run(code: string, timeout?: number): Promise<PreviewRun>;
  take(): PreviewLog[];
  screenshot(o: { url?: string; code?: string; width?: number; height?: number; restart?: boolean; fullPage?: boolean; timeout?: number }): Promise<PreviewShot>;
}
/** what the tab plays: connection is a connection profile's id, worldbooks the global books added */
export interface TabOptions { avatar: string; preset: string; connection: string; worldbooks: string[] }
interface Tab {
  open(o: Partial<TabOptions> & { avatar: string; preset: string; restart?: boolean }): Promise<{ window: Window; fresh: boolean }>;
  window(): Window | null;
  options(): TabOptions | null;
  close(): void;
}

interface Globals {
  SillyTavern: { getContext(): ST };
  YAML: typeof import('yaml');
  z: any;
  EjsTemplate?: {
    compileTemplate(content: string, opts?: unknown): Promise<unknown>;
    evalTemplate(content: string, context?: Record<string, unknown> | null): Promise<string>;
    prepareContext(context?: Record<string, unknown>): Promise<Record<string, any>>;
    getSyntaxErrorInfo(code: string, count?: number): string;
  };
  $: (fn: () => void) => void;
  getVariables(option: { type: 'chat' }): Record<string, any>;
  updateVariablesWith(updater: (vars: Record<string, any>) => Record<string, any>, option: { type: 'chat' }): Promise<unknown>;
  injectPrompts(prompts: Array<{ id: string; position: 'in_chat' | 'none'; depth: number; role: 'system' | 'user' | 'assistant'; content: string; should_scan?: boolean }>): unknown;
  uninjectPrompts(ids: string[]): void;
  eventOn(event: string, listener: (...args: any[]) => unknown): unknown;
  eventMakeFirst(event: string, listener: (...args: any[]) => unknown): unknown;
  tavern_events: Record<string, string>;
  createCharacter(name: string, character?: Record<string, unknown>): Promise<boolean>;
  replaceCharacter(name: string, character: Record<string, unknown>): Promise<void>;
  getScriptTrees(option: { type: 'character' }): unknown[];
  replaceScriptTrees(trees: unknown[], option: { type: 'character' }): void;
  substitudeMacros(text: string): string;
}

export const g = globalThis as unknown as Globals;
export const ctx = (): ST => g.SillyTavern.getContext();
export type { RegexScript };
