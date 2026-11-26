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
  /** myTavern: the call only reads, so it may run alongside other read-only calls (AgentTool.readOnly) */
  readOnly?: boolean | ((args: any) => boolean);
}

export class ToolRegistry {
  private entries = new Map<string, FunctionTool>();
  private owners = new Map<string, string>();
  /** Tools the user switched off; the switch lasts while the tool stays registered. */
  private disabled = new Set<string>();
  private listeners = new Set<() => void>();
  private changed = () => { for (const fn of this.listeners) fn(); };
  /** Called after any tool is registered or removed; returns the unsubscribe function. */
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => void this.listeners.delete(fn); };
  registerFunctionTool = (tool: FunctionTool): void => {
    if (!tool?.name || typeof tool.action !== 'function') throw new Error('A tool requires a name and action');
    this.entries.set(tool.name, { ...tool });
    this.owners.delete(tool.name);
    this.changed();
  };
  unregisterFunctionTool = (name: string): void => {
    const had = this.entries.delete(name);
    this.owners.delete(name);
    this.disabled.delete(name);
    if (had) this.changed();
  };
  isToolEnabled = (name: string): boolean => !this.disabled.has(name);
  setToolEnabled = (name: string, enabled: boolean): void => {
    if (!this.entries.has(name) || enabled === !this.disabled.has(name)) return;
    if (enabled) this.disabled.delete(name); else this.disabled.add(name);
    this.changed();
  };
  /** The script frame that registered the tool, if any. */
  ownerOf = (name: string): string | undefined => this.owners.get(name);
  forOwner = (owner: string) => ({
    registerFunctionTool: (tool: FunctionTool) => { this.registerFunctionTool(tool); this.owners.set(tool.name, owner); this.changed(); },
    unregisterFunctionTool: (name: string) => { if (this.owners.get(name) === owner) this.unregisterFunctionTool(name); },
  });
  releaseOwner = (owner: string): void => {
    for (const [name, value] of this.owners) if (value === owner) this.unregisterFunctionTool(name);
  };
  get tools() {
    return [...this.entries.values()].map(t => ({
      ...t,
      shouldRegister: async () => !this.disabled.has(t.name) && (t.shouldRegister ? !!(await t.shouldRegister()) : true),
      toFunctionOpenAI: () => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }),
      invoke: (args: any) => t.action(args),
    }));
  }
  agentTools(): AgentTool[] {
    return [...this.entries.values()].filter(t => !this.disabled.has(t.name)).map(t => ({ ...t, run: (args, host) => t.action(args, host) }));
  }
  isStealthTool = (name: string): boolean => !!this.entries.get(name)?.stealth;
  getDisplayName = (name: string): string => this.entries.get(name)?.displayName || name;
  /** Parameter names in the order the tool's schema declares them. */
  getParameterOrder = (name: string): string[] => Object.keys(this.entries.get(name)?.parameters?.properties ?? {});
  formatToolCallMessage = async (name: string, args: any): Promise<string> => {
    const t = this.entries.get(name);
    return t?.formatMessage ? await t.formatMessage(typeof args === 'string' ? JSON.parse(args || '{}') : args) : `Invoking tool: ${name}`;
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
