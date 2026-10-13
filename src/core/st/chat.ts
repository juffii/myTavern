import type { ChatHeader, ChatMessage, ChatMessageExtra } from './types';

/** ST's humanized timestamp used in chat file names: 2026-08-28@10h56m11s227ms */
export function humanizedDateTime(date = new Date()): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}@${p(date.getHours())}h${p(date.getMinutes())}m${p(date.getSeconds())}s${p(date.getMilliseconds(), 3)}ms`;
}

export function newChatFileName(characterName: string, date = new Date()): string {
  return `${characterName} - ${humanizedDateTime(date)}`;
}

export function newChatHeader(userName: string, characterName: string): ChatHeader {
  return {
    user_name: userName,
    character_name: characterName,
    create_date: humanizedDateTime(),
    chat_metadata: { integrity: crypto.randomUUID(), variables: {} },
  };
}

export function swipeIndex(msg: ChatMessage): number {
  return typeof msg.swipe_id === 'number' ? msg.swipe_id : 0;
}

/** Tavern Helper message variables for the active (or given) swipe. */
export function getMessageVariables(msg: ChatMessage | undefined, swipeId?: number): Record<string, any> | undefined {
  if (!msg?.variables) return undefined;
  const id = swipeId ?? swipeIndex(msg);
  const v = Array.isArray(msg.variables) ? msg.variables[id] : (msg.variables as Record<string, any>)[String(id)];
  return v && typeof v === 'object' ? v : undefined;
}

export function setMessageVariables(msg: ChatMessage, vars: Record<string, any>, swipeId?: number): void {
  const id = swipeId ?? swipeIndex(msg);
  if (!Array.isArray(msg.variables)) {
    const old = (msg.variables ?? {}) as Record<string, any>;
    const list: Record<string, any>[] = [];
    for (const [k, v] of Object.entries(old)) if (/^\d+$/.test(k)) list[Number(k)] = v;
    msg.variables = list;
  }
  const list = msg.variables as Record<string, any>[];
  const swipeCount = Math.max(msg.swipes?.length ?? 1, id + 1);
  for (let i = 0; i < swipeCount; i++) if (list[i] === undefined) list[i] = {};
  list[id] = vars;
}

/** Index of the last message that carries variables for its active swipe (Tavern Helper semantics). */
export function lastMessageWithVariables(chat: ChatMessage[]): number {
  for (let i = chat.length - 1; i >= 0; i--) {
    const v = getMessageVariables(chat[i]);
    if (v && typeof v === 'object') return i;
  }
  return -1;
}

export function ensureSwipes(msg: ChatMessage): void {
  if (!Array.isArray(msg.swipes) || msg.swipes.length === 0) {
    msg.swipes = [msg.mes];
    msg.swipe_id = 0;
  }
  if (!Array.isArray(msg.swipe_info)) msg.swipe_info = [];
  while (msg.swipe_info.length < msg.swipes.length) {
    msg.swipe_info.push({ send_date: msg.send_date, extra: structuredClone(msg.extra ?? {}) });
  }
}

/** Switch the visible swipe, syncing `mes`/`extra` like ST does. */
export function selectSwipe(msg: ChatMessage, id: number): void {
  ensureSwipes(msg);
  const swipes = msg.swipes!;
  if (id < 0 || id >= swipes.length) return;
  // persist current edits into the current swipe slot first
  const cur = swipeIndex(msg);
  swipes[cur] = msg.mes;
  msg.swipe_info![cur] = { ...(msg.swipe_info![cur] ?? {}), extra: structuredClone(msg.extra ?? {}) };
  msg.swipe_id = id;
  msg.mes = swipes[id];
  const info = msg.swipe_info![id];
  if (info?.extra) msg.extra = structuredClone(info.extra);
  if (info?.send_date) msg.send_date = info.send_date;
}

/** Append a new (empty) swipe and select it. Returns its index. */
export function addSwipe(msg: ChatMessage, text = '', extra: ChatMessageExtra = {}): number {
  ensureSwipes(msg);
  const cur = swipeIndex(msg);
  msg.swipes![cur] = msg.mes;
  msg.swipe_info![cur] = { ...(msg.swipe_info![cur] ?? {}), extra: structuredClone(msg.extra ?? {}) };
  msg.swipes!.push(text);
  const now = new Date().toISOString();
  msg.swipe_info!.push({ send_date: now, extra: structuredClone(extra) });
  const id = msg.swipes!.length - 1;
  msg.swipe_id = id;
  msg.mes = text;
  msg.extra = structuredClone(extra);
  msg.send_date = now;
  if (Array.isArray(msg.variables)) {
    while (msg.variables.length < id) msg.variables.push({});
  }
  return id;
}

/** Write the current `mes`/`extra` back into the swipe arrays. */
export function syncSwipe(msg: ChatMessage): void {
  if (!Array.isArray(msg.swipes) || msg.swipes.length === 0) return;
  ensureSwipes(msg);
  const cur = swipeIndex(msg);
  msg.swipes![cur] = msg.mes;
  msg.swipe_info![cur] = { ...(msg.swipe_info![cur] ?? {}), extra: structuredClone(msg.extra ?? {}) };
}

/** Reduce a message to its shown swipe (and that swipe's variables), when its other swipes move to another message. */
export function keepCurrentSwipe(msg: ChatMessage): void {
  const cur = swipeIndex(msg);
  const vars = getMessageVariables(msg, cur);
  msg.swipes = [msg.mes];
  msg.swipe_info = [{ ...(msg.swipe_info?.[cur] ?? {}), extra: structuredClone(msg.extra ?? {}) }];
  msg.swipe_id = 0;
  if (msg.variables) msg.variables = vars ? [vars] : [];
}

export function messageRole(msg: ChatMessage): 'user' | 'assistant' | 'system' {
  if (msg.is_user) return 'user';
  if (msg.is_system || msg.extra?.type === 'narrator') return 'system';
  return 'assistant';
}

export function parseChatJsonl(text: string): { header: ChatHeader; messages: ChatMessage[] } {
  const lines = text.split('\n').filter(l => l.trim());
  if (lines.length === 0) throw new Error('empty chat file');
  const first = JSON.parse(lines[0]);
  const isHeader = first && typeof first === 'object' && 'chat_metadata' in first || ('user_name' in first && !('mes' in first));
  const header: ChatHeader = isHeader
    ? { ...first, chat_metadata: first.chat_metadata ?? {} }
    : { user_name: 'unused', character_name: 'unused', chat_metadata: {} };
  const messages = (isHeader ? lines.slice(1) : lines).map(l => JSON.parse(l) as ChatMessage);
  return { header, messages };
}

export function serializeChatJsonl(header: ChatHeader, messages: ChatMessage[]): string {
  return [header, ...messages].map(x => JSON.stringify(x)).join('\n');
}
