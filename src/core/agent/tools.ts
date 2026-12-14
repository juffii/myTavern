/** Provider-independent tool contracts. Concrete tools belong to scripts/extensions. */
import type { LLMTool } from '../llm/types';

export interface ToolHost {
  signal?: AbortSignal;
  /** Says what the call is doing while it runs: its card shows the text until the call ends. */
  status?(text: string): void;
}
export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  displayName?: string;
  guide?: string;
  stealth?: boolean;
  /**
   * The call only reads (writes nothing, runs nothing for the user to undo): consecutive read-only calls of
   * one step run at the same time. A function decides by the call's arguments.
   */
  readOnly?: boolean | ((args: any) => boolean);
  shouldRegister?: () => boolean | Promise<boolean>;
  formatMessage?: (args: any) => string | Promise<string>;
  run(args: any, host: ToolHost): unknown | Promise<unknown>;
}
/**
 * A tool's return value as text and pictures. Content parts — [{ type: 'text', text }, { type: 'image_url',
 * image_url: { url } }], what ST messages with pictures have — carry pictures; any other value is text
 * (objects as JSON).
 */
export function toolResultOf(value: unknown): { text: string; images: string[] } {
  const part = (p: any) => p && typeof p === 'object' && (p.type === 'text' || p.type === 'image_url');
  if (Array.isArray(value) && value.length && value.every(part)) {
    return {
      text: value.filter(p => p.type === 'text').map(p => String(p.text ?? '')).join('\n'),
      images: value.filter(p => p.type === 'image_url').map(p => String(p.image_url?.url ?? '')).filter(Boolean),
    };
  }
  return { text: typeof value === 'string' ? value : JSON.stringify(value ?? null), images: [] };
}

/** The `blocks` of a tool message with pictures: its text, then the pictures. */
export function toolResultBlocks(text: string, images?: string[]): Array<Record<string, any>> | undefined {
  return images?.length ? [{ type: 'text', text }, ...images.map(url => ({ type: 'image_url', image_url: { url } }))] : undefined;
}

export function toLLMTools(tools: AgentTool[]): LLMTool[] {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }));
}
export function toolGuide(tools: AgentTool[], _userName?: string): string {
  return [
    'To call a tool, output one <tool_call>{"name":"tool_name","arguments":{}}</tool_call> block.',
    'Stop after the call. Its result will be provided in a <tool_result> block.',
    'Available tools:',
    ...tools.map(t => `${t.name}: ${t.description} Parameters: ${JSON.stringify(t.parameters)}`),
  ].join('\n');
}
