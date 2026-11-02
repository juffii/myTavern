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
  extensionSettings: { connectionManager?: { profiles: Array<{ id: string; name: string }>; selectedProfile: string | null } };
  getCharacters(): Promise<void>;
  writeExtensionField(characterId: number | string, key: string, value: unknown): Promise<void>;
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
  /** myTavern's play-test (src/web/st/playtest.ts); missing in older versions */
  playtest?: Playtest;
  /** myTavern: a command on this computer, from a tool call after the user allows it (src/web/st/shell.ts) */
  shell?(command: string, opts?: { timeout?: number }): Promise<ShellResult>;
  /** myTavern: the tools' own folder on this computer */
  workspace?: {
    list(): Promise<{ dir: string; files: Array<{ path: string; size: number; mtime: number }> }>;
    read(path: string): Promise<string | null>;
    /** missing in older versions */
    dataUrl?(path: string): Promise<string | null>;
    write(path: string, text: string): Promise<void>;
    remove(path: string): Promise<boolean>;
    move(from: string, to: string): Promise<void>;
  };
  registerFunctionTool(tool: {
    name: string;
    displayName?: string;
    description: string;
    parameters: Record<string, unknown>;
    action: (args: any) => unknown;
    formatMessage?: (args: any) => string;
  }): void;
}

export interface ShellResult { shell: string; code: number | null; stdout: string; stderr: string; timedOut: boolean; aborted: boolean; ms: number }
/** connection is a connection profile's id (default the one in use); worldbooks are global books to add (older versions ignore both) */
export interface PlaytestOptions { avatar: string; preset: string; connection?: string; worldbooks?: string[]; greeting?: number; variables?: Record<string, unknown>; restart?: boolean }
export interface PlaytestStart { greeting: string; greetings: number; variables: unknown; problems: string[]; fresh: boolean; turns: number }
export interface PlaytestTurn {
  reply: string; reasoning: string; error: string | null; variablesBefore: unknown; variablesAfter: unknown;
  lore: string[]; frames: number; promptTokens: number | null; problems: string[]; blocked: string[]; fresh: boolean; turn: number;
  /** the messages sent to the AI; missing in older versions */
  request?: Array<{ role: string; content: string }>;
  cache: PlaytestCache | null;
}
export interface PlaytestCache {
  matchedTokens: number; totalTokens: number; complete: boolean | null;
  at: { message: number; role: string; context: string; previous: string; current: string; previousSource: string | null; currentSource: string | null } | null;
}
export interface PlaytestPreview {
  messages: Array<{ role: string; content: string }>;
  blocks: Array<{ message: number; role: string; kind: string; tokens: number; label: string }>;
  lore: string[]; problems: string[]; fresh: boolean; turns: number;
}
interface Playtest {
  start(o: PlaytestOptions): Promise<PlaytestStart>;
  send(o: PlaytestOptions, text: string): Promise<PlaytestTurn>;
  preview(o: PlaytestOptions, text: string): Promise<PlaytestPreview>;
  close(): void;
  status(): { key: [string, string, number, string?, string[]?]; turns: number } | null;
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
