/** SillyTavern Quick Reply v2 disk format. Unknown fields survive editing/export. */
export interface QuickReply {
  [key: string]: unknown;
  id: number;
  label: string;
  message: string;
  title?: string;
  icon?: string;
  showLabel?: boolean;
  isHidden?: boolean;
  preventAutoExecute?: boolean;
  executeOnStartup?: boolean;
  executeOnUser?: boolean;
  executeOnAi?: boolean;
  executeOnChatChange?: boolean;
  executeOnNewChat?: boolean;
  executeBeforeGeneration?: boolean;
  automationId?: string;
  contextList?: Array<{ set: string; isChained?: boolean }>;
}

export interface QuickReplySet {
  [key: string]: unknown;
  version: 2;
  name: string;
  disableSend: boolean;
  placeBeforeInput: boolean;
  injectInput: boolean;
  color: string;
  onlyBorderColor: boolean;
  idIndex: number;
  qrList: QuickReply[];
}

export interface SetLink { set: string; isVisible: boolean }
export interface QuickReplyConfig { setList: SetLink[] }
export interface QuickReplySettings {
  isEnabled: boolean;
  isCombined: boolean;
  isPopout: boolean;
  showPopoutButton: boolean;
  config: QuickReplyConfig;
  characterConfigs: Record<string, QuickReplyConfig>;
}

const object = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);

export function normalizeQuickReplySet(value: unknown, fallbackName = ''): QuickReplySet {
  if (!object(value)) throw new Error('A quick reply set must be a JSON object');
  let data = { ...value };
  if (Array.isArray(data.quickReplySlots) && !Array.isArray(data.qrList)) {
    data = { ...data, version: 2, disableSend: data.quickActionEnabled ?? false,
      placeBeforeInput: data.placeBeforeInputEnabled ?? false, injectInput: data.AutoInputInject ?? false,
      qrList: data.quickReplySlots.map((slot: any, i: number) => {
        if (!object(slot)) throw new Error('Invalid legacy quick reply');
        return { id: i + 1, label: slot.label ?? '', title: slot.title ?? '', message: slot.mes ?? '',
          isHidden: slot.hidden ?? false, executeOnStartup: slot.autoExecute_appStartup ?? false,
          executeOnUser: slot.autoExecute_userMessage ?? false, executeOnAi: slot.autoExecute_botMessage ?? false,
          executeOnChatChange: slot.autoExecute_chatLoad ?? false, executeOnNewChat: slot.autoExecute_newChat ?? false,
          executeOnGroupMemberDraft: slot.autoExecute_groupMemberDraft ?? false,
          executeBeforeGeneration: slot.autoExecute_beforeGeneration ?? false, automationId: slot.automationId ?? '',
          contextList: (slot.contextMenu ?? []).map((c: any) => ({ set: c.preset, isChained: c.chain })) };
      }) };
    delete data.quickReplySlots;
  }
  if (data.version !== undefined && data.version !== 2) throw new Error('This quick reply set version is not supported');
  const name = data.name ?? fallbackName;
  if (typeof name !== 'string' || !name.trim() || !Array.isArray(data.qrList)) throw new Error('A quick reply set needs a name and a qrList');
  const ids = new Set<number>();
  let next = Math.max(0, Number.isSafeInteger(data.idIndex) ? data.idIndex : 0,
    ...data.qrList.map((qr: any) => Number.isSafeInteger(qr?.id) && qr.id > 0 ? qr.id : 0));
  const qrList = data.qrList.map((qr: unknown): QuickReply => {
    if (!object(qr) || typeof qr.label !== 'string' || typeof qr.message !== 'string') throw new Error('Every quick reply needs a label and a message');
    let id = qr.id;
    if (!Number.isSafeInteger(id) || id < 1 || ids.has(id)) id = ++next;
    ids.add(id);
    const contextList = qr.contextList ?? [];
    if (!Array.isArray(contextList) || contextList.some(c => !object(c) || typeof c.set !== 'string')) throw new Error('Invalid quick reply context menu');
    return { preventAutoExecute: true, isHidden: false, ...qr, id, contextList } as QuickReply;
  });
  return { disableSend: false, placeBeforeInput: false, injectInput: false, color: 'transparent',
    onlyBorderColor: false, ...data, version: 2, name, idIndex: next, qrList } as QuickReplySet;
}

export function addQuickReply(set: QuickReplySet, data: Partial<QuickReply> = {}): QuickReply {
  const id = Math.max(set.idIndex, ...set.qrList.map(qr => qr.id), 0) + 1;
  set.idIndex = id;
  const qr: QuickReply = { label: '', message: '', preventAutoExecute: true, isHidden: false, contextList: [], ...data, id };
  set.qrList.push(qr);
  return qr;
}

/** ST accepts either one QR JSON object or plain text when pasting. Imported IDs are discarded. */
export function parseQuickReplyText(text: string, plainText = true): Partial<QuickReply> {
  let data: unknown;
  try { data = JSON.parse(text); }
  catch {
    if (!plainText) throw new Error('The quick reply file is not valid JSON');
    return { label: '', message: text };
  }
  const qr = normalizeQuickReplySet({ name: 'Import', qrList: [data] }).qrList[0];
  const { id: _id, ...props } = qr;
  return props;
}

/** Duplicate scopes execute independently in ST; visibility only controls their buttons. */
export function collectQuickReplyLinks(settings: QuickReplySettings, chat: QuickReplyConfig | undefined, avatar?: string): SetLink[] {
  return [...settings.config.setList, ...(chat?.setList ?? []), ...(avatar ? settings.characterConfigs[avatar]?.setList ?? [] : [])];
}

export function rewriteQuickReplyLinks(config: QuickReplyConfig | undefined, from: string, to?: string): void {
  if (!config) return;
  config.setList = config.setList.flatMap(link => link.set !== from ? [link] : to ? [{ ...link, set: to }] : []);
}
