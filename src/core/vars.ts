/**
 * The variables ST keeps:
 *
 *  - global:    shared by every chat (extension_settings.variables.global, {{setglobalvar}})
 *  - chat:      chat_metadata.variables ({{setvar}})
 *  - message:   chat[i].variables[swipe_id] (written by extensions such as Tavern Helper and MVU)
 */
import { get as lodashGet, cloneDeep } from 'lodash-es';
import type { ChatMessage, ChatMetadata } from './st/types';
import { getMessageVariables, setMessageVariables } from './st/chat';
import type { MacroVariables } from './macros/engine';

export type VarScope = 'global' | 'chat' | 'message';

export interface VarOption {
  type: VarScope;
  message_id?: number | 'latest';
}

export interface VarHost {
  chat: () => ChatMessage[];
  metadata: () => ChatMetadata;
  globals: () => Record<string, any>;
  /** called after any write so the host can persist / notify */
  changed: (scope: VarScope, opts: VarOption) => void;
}

export class VariableStore {
  constructor(private host: VarHost) {}

  /** Isolated request/preview data; writes never escape to the live compatibility store. */
  fork(chat: ChatMessage[], metadata: ChatMetadata): VariableStore {
    const globals = cloneDeep(this.host.globals());
    return new VariableStore({ chat: () => chat, metadata: () => metadata, globals: () => globals, changed: () => {} });
  }

  resolveMessageId(id: number | 'latest' | undefined): number {
    const chat = this.host.chat();
    if (id === undefined || id === 'latest') return chat.length - 1;
    if (id < 0) id = chat.length + id;
    if (id < 0 || id >= chat.length) throw new RangeError(`message_id ${id} out of range [0, ${chat.length})`);
    return id;
  }

  /** Live (mutable) reference to a scope's variables. */
  ref(opt: VarOption): Record<string, any> {
    switch (opt.type) {
      case 'global':
        return this.host.globals();
      case 'chat': {
        const md = this.host.metadata();
        if (!md.variables || typeof md.variables !== 'object') md.variables = {};
        return md.variables;
      }
      case 'message': {
        const chat = this.host.chat();
        if (!chat.length) return {};
        const idx = this.resolveMessageId(opt.message_id);
        const msg = chat[idx];
        let vars = getMessageVariables(msg);
        if (!vars) {
          vars = {};
          setMessageVariables(msg, vars);
        }
        return vars;
      }
    }
  }

  /** Adapter for the macro engine's {{getvar}}/{{setvar}} family. */
  macroVariables(): MacroVariables {
    const chatVars = () => this.ref({ type: 'chat' });
    const globals = () => this.host.globals();
    const read = (obj: Record<string, any>, name: string) => (name in obj ? obj[name] : name.includes('.') ? lodashGet(obj, name) : undefined);
    return {
      getLocal: name => read(chatVars(), name),
      setLocal: (name, value) => {
        chatVars()[name] = value;
        this.host.changed('chat', { type: 'chat' });
      },
      deleteLocal: name => {
        delete chatVars()[name];
        this.host.changed('chat', { type: 'chat' });
      },
      getGlobal: name => read(globals(), name),
      setGlobal: (name, value) => {
        globals()[name] = value;
        this.host.changed('global', { type: 'global' });
      },
      deleteGlobal: name => {
        delete globals()[name];
        this.host.changed('global', { type: 'global' });
      },
    };
  }
}
