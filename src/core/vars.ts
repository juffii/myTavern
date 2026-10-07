/**
 * Variable scopes with Tavern Helper semantics.
 *
 *  - global:    shared by every chat (ST: extension_settings.variables.global)
 *  - character: stored with the character (Tavern Helper: card extensions.tavern_helper.variables)
 *  - preset:    stored with the preset
 *  - chat:      chat_metadata.variables (ST {{setvar}} writes here too)
 *  - message:   chat[i].variables[swipe_id]
 *  - script:    per-script data
 */
import { get as lodashGet, has, merge, unset, cloneDeep } from 'lodash-es';
import type { ChatMessage, ChatMetadata } from './st/types';
import { getMessageVariables, lastMessageWithVariables, setMessageVariables } from './st/chat';
import type { MacroVariables } from './macros/engine';

export type VarScope = 'global' | 'character' | 'preset' | 'chat' | 'message' | 'script' | 'extension';

export interface VarOption {
  type: VarScope;
  message_id?: number | 'latest';
  script_id?: string;
  extension_id?: string;
}

export interface VarHost {
  chat: () => ChatMessage[];
  metadata: () => ChatMetadata;
  globals: () => Record<string, any>;
  characterVars: () => Record<string, any>;
  presetVars: () => Record<string, any>;
  scriptVars: (scriptId: string) => Record<string, any>;
  extensionVars?: (id: string) => Record<string, any>;
  /** called after any write so the host can persist / notify */
  changed: (scope: VarScope, opts: VarOption) => void;
}

export class VariableStore {
  constructor(private host: VarHost) {}

  /** Isolated request/preview data; writes never escape to the live compatibility store. */
  fork(chat: ChatMessage[], metadata: ChatMetadata): VariableStore {
    const globals = cloneDeep(this.host.globals());
    const character = cloneDeep(this.host.characterVars());
    const preset = cloneDeep(this.host.presetVars());
    const scripts = new Map<string, Record<string, any>>();
    const extensions = new Map<string, Record<string, any>>();
    return new VariableStore({ chat: () => chat, metadata: () => metadata, globals: () => globals,
      characterVars: () => character, presetVars: () => preset,
      scriptVars: id => { if (!scripts.has(id)) scripts.set(id, cloneDeep(this.host.scriptVars(id))); return scripts.get(id)!; },
      extensionVars: id => { if (!extensions.has(id)) extensions.set(id, cloneDeep(this.host.extensionVars?.(id) ?? {})); return extensions.get(id)!; },
      changed: () => {},
    });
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
      case 'character':
        return this.host.characterVars();
      case 'preset':
        return this.host.presetVars();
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
      case 'script':
        return this.host.scriptVars(opt.script_id ?? '');
      case 'extension':
        return this.host.extensionVars?.(opt.extension_id ?? '') ?? {};
    }
  }

  get(opt: VarOption): Record<string, any> {
    return cloneDeep(this.ref(opt));
  }

  replace(vars: Record<string, any>, opt: VarOption): void {
    const target = this.ref(opt);
    for (const k of Object.keys(target)) delete target[k];
    Object.assign(target, cloneDeep(vars));
    if (opt.type === 'message') {
      const chat = this.host.chat();
      if (chat.length) setMessageVariables(chat[this.resolveMessageId(opt.message_id)], target);
    }
    this.host.changed(opt.type, opt);
  }

  insertOrAssign(vars: Record<string, any>, opt: VarOption): Record<string, any> {
    const next = merge(this.get(opt), vars);
    this.replace(next, opt);
    return next;
  }

  insert(vars: Record<string, any>, opt: VarOption): Record<string, any> {
    const next = merge(cloneDeep(vars), this.get(opt));
    this.replace(next, opt);
    return next;
  }

  delete(path: string, opt: VarOption): { variables: Record<string, any>; delete_occurred: boolean } {
    const cur = this.get(opt);
    const occurred = has(cur, path);
    if (occurred) {
      unset(cur, path);
      this.replace(cur, opt);
    }
    return { variables: cur, delete_occurred: occurred };
  }

  /** Merged view: global → character → (script) → chat → messages 0..messageId */
  all(messageId?: number, scriptId?: string): Record<string, any> {
    const out: Record<string, any> = {};
    merge(out, this.host.globals());
    merge(out, this.host.characterVars());
    if (scriptId) merge(out, this.host.scriptVars(scriptId));
    merge(out, this.host.metadata().variables ?? {});
    const chat = this.host.chat();
    const last = messageId ?? chat.length - 1;
    for (let i = 0; i <= last && i < chat.length; i++) {
      const v = getMessageVariables(chat[i]);
      if (v) merge(out, v);
    }
    return cloneDeep(out);
  }

  /** Message variables used by `{{get_message_variable}}`: the latest message that has any. */
  latestMessageVars(): Record<string, any> {
    const chat = this.host.chat();
    const idx = lastMessageWithVariables(chat);
    return idx === -1 ? {} : getMessageVariables(chat[idx]) ?? {};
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
