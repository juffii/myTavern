/** Provider-independent tool contracts. Concrete tools belong to scripts/extensions. */
import type { LLMTool } from '../llm/types';

export interface ToolHost { signal?: AbortSignal }
export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  displayName?: string;
  guide?: string;
  stealth?: boolean;
  shouldRegister?: () => boolean | Promise<boolean>;
  formatMessage?: (args: any) => string | Promise<string>;
  run(args: any, host: ToolHost): unknown | Promise<unknown>;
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
