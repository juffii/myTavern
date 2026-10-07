/** Script-facing ST models. JSON remains the canonical named-link disk format. */
import { parseQuickReplyText, type QuickReply, type QuickReplySet } from '@core/quick-reply';
import { getSet, quickReplyApi, executeQuickReply } from './quick-reply';

const sets = new WeakMap<QuickReplySet, any>();
const replies = new WeakMap<QuickReply, any>();
const owners = new WeakMap<object, QuickReplySet>();

function setModel(raw: QuickReplySet): any {
  if (sets.has(raw)) return sets.get(raw);
  const current = () => getSet(raw.name) ?? raw;
  const methods: Record<string, (...args: any[]) => any> = {
    toJSON: () => structuredClone(current()),
    save: () => { quickReplyApi.save(current()); return quickReplyApi.whenIdle(); },
    performSave: () => { quickReplyApi.save(current()); return quickReplyApi.whenIdle(); },
    delete: () => quickReplyApi.deleteSet(current().name),
    addQuickReply: (data: Partial<QuickReply> = {}) => replyModel(current(), quickReplyApi.createQuickReply(current().name, data.label ?? '', data)),
    addQuickReplyFromText: (text: string) => {
      try { return methods.addQuickReply(parseQuickReplyText(text)); }
      catch (error) { (window as any).toastr?.error((error as Error).message); return undefined; }
    },
    removeQuickReply: (qr: QuickReply) => quickReplyApi.deleteQuickReply(current().name, qr.id),
    execute: (qr: QuickReply, message?: string, isAutoExecute = false, scope?: any) => executeQuickReply(current(), quickReplyApi.requireQr(current().name, qr.id), {}, { message, isAutoExecute, scope }),
    executeWithOptions: (qr: QuickReply, options: any = {}) => executeQuickReply(current(), quickReplyApi.requireQr(current().name, qr.id), {}, { ...options.executionOptions, ...options }),
  };
  const proxy = new Proxy(raw, {
    get(_target, key) {
      if (typeof key === 'string' && methods[key]) return methods[key];
      if (key === 'qrList') return current().qrList.map(qr => replyModel(current(), qr));
      if (key === 'isDeleted') return !getSet(raw.name);
      return Reflect.get(current(), key);
    },
    set(_target, key, value) { return Reflect.set(current(), key, value); },
  });
  sets.set(raw, proxy); return proxy;
}

function replyModel(set: QuickReplySet, raw: QuickReply): any {
  if (replies.has(raw)) return replies.get(raw);
  const current = () => getSet(set.name)?.qrList.find(qr => qr.id === raw.id) ?? raw;
  const update = (props: any) => quickReplyApi.updateQuickReply(set.name, current().id, props);
  const methods: Record<string, (...args: any[]) => any> = {
    toJSON: () => structuredClone(current()),
    onUpdate: () => quickReplyApi.save(quickReplyApi.requireSet(set.name)),
    delete: () => quickReplyApi.deleteQuickReply(set.name, current().id),
    updateLabel: (newLabel: string) => update({ newLabel }),
    updateMessage: (message: string) => update({ message }),
    updateTitle: (title: string) => update({ title }),
    updateIcon: (icon: string) => update({ icon }),
    updateShowLabel: (showLabel: boolean) => update({ showLabel }),
    addContextLink: (link: any) => quickReplyApi.createContextItem(set.name, current().id, typeof link.set === 'string' ? link.set : link.set.name, !!link.isChained),
    removeContextLink: (name: string) => quickReplyApi.deleteContextItem(set.name, current().id, name),
    clearContextLinks: () => quickReplyApi.clearContextMenu(set.name, current().id),
    execute: (args: Record<string, any> = {}, isEditor = false, isRun = false, options: any = {}) => {
      const values = Object.fromEntries(Object.entries(args).filter(([key]) => !key.startsWith('_') && key !== 'isAutoExecute').map(([key, value]) => [key, String(value)]));
      return executeQuickReply(quickReplyApi.requireSet(set.name), current(), values, { ...options, isAutoExecute: !!args.isAutoExecute, isRun: isRun || isEditor });
    },
    onExecute: (_qr?: unknown, options: any = {}) => executeQuickReply(quickReplyApi.requireSet(set.name), current(), {}, { ...options.executionOptions, ...options }),
  };
  const proxy = new Proxy(raw, {
    get(_target, key) {
      if (typeof key === 'string' && methods[key]) return methods[key];
      if (key === 'contextList') return (current().contextList ?? []).map(link => new Proxy(link, {
        get(target, field) {
          if (field === 'toJSON') return () => ({ ...target });
          if (field === 'set') { const context = getSet(target.set); return context ? setModel(context) : undefined; }
          return Reflect.get(target, field);
        },
        set(target, field, value) { return Reflect.set(target, field, field === 'set' && typeof value === 'object' ? value.name : value); },
      }));
      return Reflect.get(current(), key);
    },
    set(_target, key, value) { return Reflect.set(current(), key, value); },
  });
  replies.set(raw, proxy); owners.set(proxy, set); return proxy;
}

export function installQuickReplyApi(): void {
  const overrides: Record<string, (...args: any[]) => any> = {
    getSetByName: (name: string) => { const set = quickReplyApi.getSetByName(name); return set && setModel(set); },
    getSetByQr: (qr: QuickReply) => {
      const set = owners.get(qr) ?? quickReplyApi.getSetByQr(qr);
      return set && getSet(set.name)?.qrList.some(item => item.id === qr.id) ? setModel(set) : undefined;
    },
    getQrByLabel: (name: string, label: string | number) => { const qr = quickReplyApi.getQrByLabel(name, label); return qr && replyModel(quickReplyApi.requireSet(name), qr); },
    createQuickReply: (name: string, label: string, props?: Partial<QuickReply>) => replyModel(quickReplyApi.requireSet(name), quickReplyApi.createQuickReply(name, label, props)),
    updateQuickReply: (name: string, label: string | number, props?: any) => replyModel(quickReplyApi.requireSet(name), quickReplyApi.updateQuickReply(name, label, props)),
    createSet: async (name: string, props?: any) => setModel(await quickReplyApi.createSet(name, props)),
    updateSet: async (name: string, props?: any) => setModel(await quickReplyApi.updateSet(name, props)),
    executeQuickReply: (name: string, label: string | number, args?: any, options?: any) => replyModel(quickReplyApi.requireSet(name), quickReplyApi.requireQr(name, label)).execute(args, false, false, options),
  };
  (window as any).quickReplyApi = new Proxy(quickReplyApi, {
    get(target, key) {
      if (typeof key === 'string' && overrides[key]) return overrides[key];
      const value = Reflect.get(target, key);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}
