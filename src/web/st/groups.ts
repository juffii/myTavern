import type { ChatGroup, Character, ChatMessage } from '@core/st/types';
import type { GenerationType } from '@core/prompt/plan';
import type { ChatSession, GenerateOptions, ResumedReply } from '@core/session';
import { substituteMacros } from '@core/macros/engine';
import { st } from './state';
import { getCharacterFull } from './data';
import { api } from '../api';
import { eventSource, event_types } from './bus';

export const currentGroup = () => st.groups.find(group => group.id === st.groupId);
const shuffle = <T>(list: T[]): T[] => list.map(value => ({ value, weight: Math.random() })).sort((a, b) => a.weight - b.weight).map(x => x.value);
const choose = <T>(list: T[]) => list[Math.floor(Math.random() * list.length)];
const words = (text: string): string[] => text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];

/** Activation and joined card fields follow SillyTavern group-chats.js (AGPL-3.0). */
export function activatedGroupMembers(group: ChatGroup, messages: ChatMessage[], type: GenerationType, opts: GenerateOptions): string[] {
  const exists = (avatar: string) => st.characters.some(c => c.avatar === avatar);
  const members = group.members.filter(exists), enabled = members.filter(a => !group.disabled_members.includes(a));
  if (opts.forceChid !== undefined) { const avatar = st.characters[opts.forceChid]?.avatar; return avatar && members.includes(avatar) ? [avatar] : []; }
  if (type === 'swipe' || type === 'continue' || type === 'quiet') {
    const last = [...messages].reverse().find(m => !m.is_user && !m.is_system && m.extra?.type !== 'narrator');
    const avatar = last?.original_avatar ? String(last.original_avatar) : members.find(a => st.characters.find(c => c.avatar === a)?.name === last?.name);
    return avatar && members.includes(avatar) ? [avatar] : members.slice(0, 1);
  }
  if (type === 'impersonate') return shuffle(members).slice(0, 1);
  const last = messages.at(-1), userInput = !!opts.userInput?.trim();
  if (group.activation_strategy === 1) return enabled;
  if (group.activation_strategy === 2) return userInput ? [] : shuffle(enabled).slice(0, 1);
  if (group.activation_strategy === 3) {
    const spoken: string[] = [];
    if (!userInput) for (const m of [...messages].reverse()) { if (m.is_user) break; if (m.original_avatar) spoken.push(String(m.original_avatar)); }
    const waiting = enabled.filter(a => !spoken.includes(a));
    const pool = waiting.length ? waiting : enabled.length > 1 && last?.original_avatar ? enabled.filter(a => a !== last.original_avatar) : enabled;
    return pool.length ? [choose(pool)] : [];
  }
  const banned = !userInput && !group.allow_self_responses && !last?.is_user ? last?.name : undefined;
  const text = opts.userInput || last?.mes || '', activated: string[] = [], chatty: string[] = [];
  for (const word of words(text)) {
    const mentioned = enabled.find(a => { const c = st.characters.find(c => c.avatar === a)!; return c.name !== banned && words(c.name).includes(word); }); if (mentioned) activated.push(mentioned);
  }
  for (const avatar of shuffle(enabled)) {
    const c = st.characters.find(c => c.avatar === avatar)!; if (c.name === banned) continue;
    const value = Number(c.talkativeness), talk = Number.isNaN(value) ? 0.5 : value;
    if (talk >= Math.random()) activated.push(avatar); if (talk > 0) chatty.push(avatar);
  }
  if (!activated.length) { const pool = chatty.length ? chatty : enabled; if (pool.length) activated.push(choose(pool)); }
  return [...new Set(activated)];
}

async function joinedCard(group: ChatGroup, active: Character, session: ChatSession): Promise<Character> {
  if (!group.generation_mode) return active;
  const joined = structuredClone(active);
  const cards = await Promise.all(group.members.filter(a => a === active.avatar || group.generation_mode === 2 || !group.disabled_members.includes(a)).filter(a => st.characters.some(c => c.avatar === a)).map(getCharacterFull));
  for (const [field, label] of [['description', 'Description'], ['personality', 'Personality'], ['scenario', 'Scenario'], ['mes_example', 'MesExamples'], ['creator_notes', 'CreatorNotes']] as const) {
    (joined.data as any)[field] = cards.map(card => {
      const text = card.data[field]?.trim(); if (!text) return '';
      const transform = (value: string) => substituteMacros(value.replace(/<FIELDNAME>/gi, label), session.macroEnv({ char: card.name, description: card.data.description, personality: card.data.personality, scenario: card.data.scenario }));
      return `${transform(group.generation_mode_join_prefix ?? '')}${transform(text)}${transform(group.generation_mode_join_suffix ?? '')}`;
    }).filter(Boolean).join('\n');
  }
  joined.data.extensions.__groupDepthPrompts = cards.filter(card => card.avatar === active.avatar || !group.disabled_members.includes(card.avatar)).flatMap(card => {
    const note = card.data.extensions?.depth_prompt as any; if (!note?.prompt?.trim()) return [];
    return [{ prompt: substituteMacros(note.prompt.trim(), session.macroEnv({ char: card.name })), depth: Number(note.depth ?? 4), role: note.role ?? 'system' }];
  });
  return joined;
}

export async function generateGroup(session: ChatSession, id: string, type: GenerationType, opts: GenerateOptions): Promise<string> {
  if (session.groupBusy || session.closed) return '';
  if (type === 'normal' && opts.userInput?.trim().startsWith('/')) {
    const { executeSlashCommands } = await import('./slash'); const result = await executeSlashCommands(opts.userInput); if (result.isError) throw new Error(result.errorMessage); return '';
  }
  const group = st.groups.find(g => g.id === id); if (!group) throw new Error(`Group ${id} not found`);
  const controller = new AbortController(); session.groupBusy = true; session.groupStop = () => controller.abort(); session.notify();
  const run = async () => {
    const { configureSessionCharacter } = await import('../store');
    const original = { character: st.character, chid: st.thisChid, sessionCharacter: session.character, config: session.config, books: session.books };
    let out = ''; const batch = Date.now();
    const externalAbort = () => controller.abort(); opts.signal?.addEventListener('abort', externalAbort); if (opts.signal?.aborted) controller.abort();
    try {
      if (type === 'regenerate') {
        const last = session.messages.at(-1), genId = last?.extra?.gen_id;
        while (session.messages.at(-1) && !session.messages.at(-1)!.is_user && (!genId || session.messages.at(-1)!.extra?.gen_id === genId)) {
          await session.deleteMessages(session.messages.length - 1); if (!genId) break;
        }
      }
      const members = activatedGroupMembers(group, session.messages, type, opts);
      if (opts.userInput?.trim() && type === 'normal') await session.sendUserMessage(opts.userInput);
      await eventSource.emit(event_types.GROUP_WRAPPER_STARTED, { selected_group: id, type });
      for (const avatar of members) {
        if (controller.signal.aborted || session.closed) break;
        const card = await getCharacterFull(avatar); st.character = card; st.thisChid = st.characters.findIndex(c => c.avatar === avatar);
        await configureSessionCharacter(session, await joinedCard(group, card, session));
        session.config.messageAvatar = avatar; session.config.generationId = batch;
        await eventSource.emit(event_types.GROUP_MEMBER_DRAFTED, st.thisChid);
        const start = session.messages.length;
        out = await session.generate(type === 'regenerate' ? 'normal' : type, { ...opts, groupSingle: true, userInput: '', signal: controller.signal });
        const index = session.messages.length > start ? session.messages.length - 1 : type === 'swipe' || type === 'continue' ? session.messages.length - 1 : -1;
        if (index >= 0 && type !== 'impersonate' && type !== 'quiet') {
          const message = session.messages[index]; message.original_avatar = avatar; message.force_avatar = api.avatarUrl(avatar); message.extra ??= {}; message.extra.gen_id = batch;
          session.touch(); session.ui?.updated(index); await session.flush();
        }
        if (session.lastError) break;
      }
      return out;
    } finally {
      session.character = original.sessionCharacter; session.config = original.config; session.books = original.books;
      if (st.session === session) { st.character = original.character; st.thisChid = original.chid; }
      opts.signal?.removeEventListener('abort', externalAbort); session.groupBusy = false; session.groupStop = undefined; session.notify();
      await eventSource.emit(event_types.GROUP_WRAPPER_FINISHED, { selected_group: id, type });
    }
  };
  const operation = run(); session.groupOperation = operation;
  try { return await operation; } finally { if (session.groupOperation === operation) session.groupOperation = undefined; }
}

/**
 * A member's reply left in the group chat by a page that closed (st/generations.ts), taken up at its step
 * with the member it was drafted as. The members after it in that round are not drafted.
 */
export async function resumeGroupReply(session: ChatSession, id: string, resume: ResumedReply): Promise<void> {
  const group = st.groups.find(g => g.id === id);
  const message = session.messages[resume.reply.index];
  const avatar = typeof message?.original_avatar === 'string' ? message.original_avatar : '';
  if (!group || !avatar || session.groupBusy || session.closed || !st.characters.some(c => c.avatar === avatar)) return;
  const controller = new AbortController(); session.groupBusy = true; session.groupStop = () => controller.abort(); session.notify();
  const { configureSessionCharacter } = await import('../store');
  const original = { character: st.character, chid: st.thisChid, sessionCharacter: session.character, config: session.config, books: session.books };
  const batch = typeof message.extra?.gen_id === 'number' ? message.extra.gen_id : undefined;
  try {
    await eventSource.emit(event_types.GROUP_WRAPPER_STARTED, { selected_group: id, type: resume.reply.type });
    const card = await getCharacterFull(avatar); st.character = card; st.thisChid = st.characters.findIndex(c => c.avatar === avatar);
    await configureSessionCharacter(session, await joinedCard(group, card, session));
    session.config.messageAvatar = avatar; session.config.generationId = batch;
    await session.generate(resume.reply.type, { groupSingle: true, resume, signal: controller.signal });
    const last = session.messages.at(-1);
    if (last && !last.is_user) {
      last.original_avatar = avatar; last.force_avatar = api.avatarUrl(avatar); last.extra ??= {}; if (batch) last.extra.gen_id = batch;
      session.touch(); session.ui?.updated(session.messages.length - 1); await session.flush();
    }
  } finally {
    session.character = original.sessionCharacter; session.config = original.config; session.books = original.books;
    if (st.session === session) { st.character = original.character; st.thisChid = original.chid; }
    session.groupBusy = false; session.groupStop = undefined; session.notify();
    await eventSource.emit(event_types.GROUP_WRAPPER_FINISHED, { selected_group: id, type: resume.reply.type });
  }
}
