import type { AgentTool, ToolHost } from './tools';

export interface FunctionTool {
  name: string;
  displayName?: string;
  description: string;
  parameters: Record<string, any>;
  action: (args: any, context?: ToolHost) => unknown | Promise<unknown>;
  formatMessage?: (args: any) => string | Promise<string>;
  shouldRegister?: () => boolean | Promise<boolean>;
  stealth?: boolean;
}

export class ToolRegistry {
  private entries = new Map<string, FunctionTool>();
  private owners = new Map<string, string>();
  registerFunctionTool = (tool: FunctionTool): void => {
    if (!tool?.name || typeof tool.action !== 'function') throw new Error('A tool requires a name and action');
    this.entries.set(tool.name, { ...tool });
    this.owners.delete(tool.name);
  };
  unregisterFunctionTool = (name: string): void => { this.entries.delete(name); this.owners.delete(name); };
  forOwner = (owner: string) => ({
    registerFunctionTool: (tool: FunctionTool) => { this.registerFunctionTool(tool); this.owners.set(tool.name, owner); },
    unregisterFunctionTool: (name: string) => { if (this.owners.get(name) === owner) this.unregisterFunctionTool(name); },
  });
  releaseOwner = (owner: string): void => {
    for (const [name, value] of this.owners) if (value === owner) this.unregisterFunctionTool(name);
  };
  get tools() {
    return [...this.entries.values()].map(t => ({
      ...t,
      shouldRegister: async () => t.shouldRegister ? !!(await t.shouldRegister()) : true,
      toFunctionOpenAI: () => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }),
      invoke: (args: any) => t.action(args),
    }));
  }
  agentTools(): AgentTool[] {
    return [...this.entries.values()].map(t => ({ ...t, run: (args, host) => t.action(args, host) }));
  }
  isStealthTool = (name: string): boolean => !!this.entries.get(name)?.stealth;
  getDisplayName = (name: string): string => this.entries.get(name)?.displayName || name;
  formatToolCallMessage = async (name: string, args: any): Promise<string> => {
    const t = this.entries.get(name);
    return t?.formatMessage ? await t.formatMessage(typeof args === 'string' ? JSON.parse(args || '{}') : args) : `Invoking tool: ${this.getDisplayName(name)}`;
  };
  invokeFunctionTool = async (name: string, args: any): Promise<string | Error> => {
    try {
      const t = this.entries.get(name);
      if (!t) throw new Error(`Unknown tool: ${name}`);
      const result = await t.action(typeof args === 'string' ? JSON.parse(args || '{}') : args);
      return typeof result === 'string' ? result : JSON.stringify(result ?? null);
    } catch (error) { return error instanceof Error ? error : new Error(String(error)); }
  };
  registerFunctionToolsOpenAI = async (data: Record<string, any>): Promise<void> => {
    const tools = [];
    for (const t of this.tools) if (await t.shouldRegister()) tools.push(t.toFunctionOpenAI());
    if (tools.length) { data.tools = tools; data.tool_choice = 'auto'; }
  };
}
