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

/** The app a tool belongs to (web/st/apps.ts): what it does is counted to it. */
export interface ToolOwner { id: string; name: string }

export class ToolRegistry {
  private entries = new Map<string, FunctionTool>();
  private owners = new Map<string, ToolOwner>();
  /** finds the app of a tool being registered without one given (set by the page) */
  resolveOwner: ((tool: FunctionTool) => ToolOwner | undefined) | null = null;
  /** Tools the user switched off; the switch lasts while the tool stays registered. */
  private disabled = new Set<string>();
  private listeners = new Set<() => void>();
  private changed = () => { for (const fn of this.listeners) fn(); };
  /** Called after any tool is registered or removed; returns the unsubscribe function. */
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => void this.listeners.delete(fn); };
  registerFunctionTool = (tool: FunctionTool, owner?: ToolOwner): void => {
    if (!tool?.name || typeof tool.action !== 'function') throw new Error('A tool requires a name and action');
    this.entries.set(tool.name, { ...tool });
    const app = owner ?? this.resolveOwner?.(tool);
    if (app) this.owners.set(tool.name, app);
    else this.owners.delete(tool.name);
    this.changed();
  };
  unregisterFunctionTool = (name: string): void => {
    const had = this.entries.delete(name);
    this.owners.delete(name);
    this.disabled.delete(name);
    if (had) this.changed();
  };
  /** Unregisters every tool `gone` picks (such as those whose script has unloaded), with one change notice. */
  prune = (gone: (tool: FunctionTool) => boolean): void => {
    let any = false;
    for (const [name, tool] of this.entries) {
      if (!gone(tool)) continue;
      this.entries.delete(name);
      this.owners.delete(name);
      this.disabled.delete(name);
      any = true;
    }
    if (any) this.changed();
  };
  isToolEnabled = (name: string): boolean => !this.disabled.has(name);
  setToolEnabled = (name: string, enabled: boolean): void => {
    if (!this.entries.has(name) || enabled === !this.disabled.has(name)) return;
    if (enabled) this.disabled.delete(name); else this.disabled.add(name);
    this.changed();
  };
  /** The app the tool belongs to, if known. */
  ownerOf = (name: string): ToolOwner | undefined => this.owners.get(name);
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
