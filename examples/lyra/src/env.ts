/**
 * What the script uses from its Tavern Helper iframe: the Tavern Helper functions, SillyTavern's
 * context and the shared libraries. Read through one object so nothing relies on ambient types.
 */
import type { Character, PresetPrompt, RegexScript, WorldBook } from '@core/st/types';

interface ST {
  characters: Array<{ avatar: string; name: string; shallow?: boolean; data?: Character['data'] }>;
  characterId?: string;
  chatMetadata: Record<string, any>;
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
  /** myTavern: a command on this computer, from a tool call after the user allows it (src/web/st/shell.ts) */
  shell?(command: string, opts?: { timeout?: number }): Promise<ShellResult>;
  /** myTavern: a subagent with its own conversation, from inside a tool call; missing in older versions */
  runSubagent?(opts: { system: string; prompt: string; exclude?: string[]; maxSteps?: number; onCall?: (call: SubagentCall) => void }): Promise<{ text: string; steps: SubagentStep[]; usage: { input?: number; output?: number; cached?: number }; stopped: boolean }>;
  /** myTavern: the tools' own folder on this computer */
  workspace?: {
    /** every file, or those under `dir`; `skip` leaves folders out by path */
    list(opts?: { dir?: string; skip?: string[] }): Promise<{ dir: string; files: Array<{ path: string; size: number; mtime: number }> }>;
    read(path: string): Promise<string | null>;
    /** missing in older versions */
    dataUrl?(path: string): Promise<string | null>;
    write(path: string, text: string): Promise<void>;
    remove(path: string): Promise<boolean>;
    move(from: string, to: string): Promise<void>;
  };
  /** ST setExtensionPrompt: position 0 is after the main prompts, 1 in the chat at `depth`, 2 before them */
  setExtensionPrompt(key: string, value: string, position: number, depth: number, scan?: boolean, role?: number): unknown;
  registerFunctionTool(tool: {
    name: string;
    displayName?: string;
    description: string;
    parameters: Record<string, unknown>;
    action: (args: any) => unknown;
    formatMessage?: (args: any) => string;
    /** myTavern: the call only reads, so several in one step run together (older versions ignore it) */
    readOnly?: boolean | ((args: any) => boolean);
  }): void;
}

export interface SubagentCall { id: string; name: string; args: unknown; result?: string; error?: string; status?: string }
export interface SubagentStep { text?: string; reasoning?: string; toolCalls?: SubagentCall[] }
export interface ShellResult { shell: string; code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; ms: number }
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
