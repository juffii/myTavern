/**
 * The 骇夜·引擎 script: registers the four tools and the three macros, and answers the worldbook's
 * changes. It keeps nothing of its own: the state is the chat variable 骇夜, the data the worldbook.
 * In SillyTavern it also does what myTavern does for it (st.ts): undoing, a reply's last round of tools.
 */
import { askChoice, closeAsk } from './ask';
import { CALLING, callLine } from './calls';
import { $, ctx, g, inMyTavern, type ToolHost } from './env';
import { CHANGED, gameData, loadState, reloadData, saveState, writeVar } from './store';
import { nowOnce, setupST, stTools, warnNoTools, worldReply, worldToolChoice } from './st';
import { directorMacro, rolesMacro, stateMacro } from './text';
import { makeTools } from './tools';
import { loadSettings } from './settings';
import { LOG_VAR, presetMessages, presetParams, type PresetData, type WorldAsk, type WorldLog, type WorldReply } from './world';
import type { GameData } from './data';

let data: GameData | undefined;
const pending = '（骇夜：资料还在载入）';

/** how long the world may take before the step goes on without it */
const WORLD_WAIT = 180_000;

/**
 * The world's model, as the 设置 window says: a request of its own outside the chat, through the chosen
 * connection profile (the one in use when none is chosen, or the chosen one is gone), with the chosen
 * preset's prompts and parameters, answered with one forced tool call (or, for its summary, in text). It
 * goes straight to the backend: no worldbook scan, nothing added to the chat, the send and stop buttons left
 * to the reply being written.
 */
async function askWorld(ask: WorldAsk): Promise<WorldReply | null> {
  const c = ctx(), set = loadSettings().world, st = !inMyTavern();
  // the copy read as the reply began (a read during the tool call would be put to the user as a permission)
  const preset = set.preset && worldPreset?.name === set.preset ? await worldPreset.data : null;
  const messages = preset ? presetMessages(ask, preset, t => c.substituteParams?.(t) ?? t) : [{ role: 'system', content: ask.system }, ...ask.history];
  // room for a thinking model to think and still make its call; a preset's own limit wins
  const maxTokens = Number(preset?.openai_max_tokens) > 0 ? Number(preset!.openai_max_tokens) : 64000;
  const cm = c.ConnectionManagerRequestService;
  let profiles: Array<{ id: string; api?: string }> = [];
  try { profiles = cm?.getSupportedProfiles() ?? []; } catch { /* the Connection Manager is off */ }
  const profile = profiles.find(p => p.id === set.profile) ?? profiles.find(p => p.id === c.extensionSettings?.connectionManager?.selectedProfile);
  // the tool goes with the summary's request too, as it went with the runs: the same prefix, read from the cache
  const name = ask.tool.function.name;
  const source = profile ? profile.api : c.chatCompletionSettings?.chat_completion_source;
  const tools = { tools: [ask.tool], tool_choice: ask.summary ? 'none' : st ? worldToolChoice(source, name) : { type: 'function', function: { name } } };
  const stop = new AbortController(), timer = setTimeout(() => stop.abort(), WORLD_WAIT);
  // SillyTavern hands back only the text of a reply when asked to extract it: the call is read from the reply itself
  const reply = (r: unknown): WorldReply | null => (st ? worldReply(r) : typeof r === 'string' ? { content: r } : r && typeof r === 'object' ? (r as WorldReply) : null);
  try {
    if (cm && profile) {
      return reply(await cm.sendRequest(profile.id, messages, maxTokens, { includePreset: false, extractData: !st, signal: stop.signal }, { ...presetParams(preset), ...tools }));
    }
    const service = c.ChatCompletionService;
    if (!service) return null;
    return reply(await service.processRequest({ messages, max_tokens: maxTokens, ...presetParams(preset), ...tools }, {}, !st, stop.signal));
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The preset the settings name for the world, read as each reply begins: outside the tool calls, so reading
 * the preset the user chose is not put to them as a permission in the middle of the story.
 */
let worldPreset: { name: string; data: Promise<PresetData | null> } | undefined;
function readWorldPreset() {
  const name = loadSettings().world.preset;
  if (!name) { worldPreset = undefined; return; }
  const read = Promise.resolve(ctx().getPresetManager?.('openai')?.getPresetSettings(name)).then(p => (p ?? null) as PresetData | null)
    .catch(err => { console.warn('[骇夜] 世界的预设读不到', err); return null; });
  worldPreset = { name, data: read };
}

/**
 * The chat for the world since where it had read to (the message, how much of its text): what the player
 * said and what the GM wrote, without markup; the latest few messages when it has read nothing yet, or the
 * chat no longer reaches that far. With where it has read to now.
 */
function story(read?: WorldLog['read']): { text: string; read?: WorldLog['read'] } {
  const chat = ctx().chat;
  const clip = (t: string) => (t.length > 4000 ? `……${t.slice(-4000)}` : t);
  const shown = chat.map((m, i) => ({ m, i })).filter(({ m }) => !m.is_system && m.mes?.trim());
  const from = read && read.i < chat.length ? shown.filter(({ i }) => i >= read.i) : shown.slice(-6);
  const lines = from.map(({ m, i }) => {
    const text = (read && i === read.i ? m.mes.slice(read.len) : m.mes).replace(/<[^>]+>/g, '').trim();
    return text ? `${m.is_user ? '玩家' : '叙事引擎'}：${clip(text)}` : '';
  }).filter(Boolean);
  const last = chat.length - 1;
  return { text: lines.join('\n\n'), read: last >= 0 ? { i: last, len: chat[last].mes?.length ?? 0 } : undefined };
}

/** The world's conversation in this chat, a copy to change. */
function worldLog(): WorldLog | undefined {
  try {
    const v = g.getVariables({ type: 'chat' })[LOG_VAR];
    return v && typeof v === 'object' ? structuredClone(v) : undefined;
  } catch {
    return undefined;
  }
}

$(async () => {
  try {
    data = await gameData();
  } catch (err) {
    console.error('[骇夜]', err);
    g.toastr.error(String((err as Error)?.message ?? err), '骇夜：资料载入失败');
  }
  const tools = makeTools({
    data: async () => (data ??= await gameData()),
    load: loadState,
    save: saveState,
    ask: askChoice,
    world: askWorld,
    worldOn: () => loadSettings().world.on,
    worldLog,
    saveWorldLog: async log => { await writeVar(LOG_VAR, log); },
    story,
    count: async text => {
      const n = await ctx().getTokenCountAsync?.(text);
      if (typeof n !== 'number') throw new Error('no tokenizer');
      return n;
    },
    compress: () => { const w = loadSettings().world; return { at: w.summarizeAt * 1000, after: w.replaceAfter * 1000 }; },
  });
  const st = !inMyTavern();
  // each call says what it does while it runs, for its line in the chat (ui/chat.ts)
  const registered = (st ? stTools(tools) : tools).map(t => ({
    ...t,
    action: async (args: unknown, host?: ToolHost) => {
      const line = callLine(t.name, args as Record<string, any>) ?? t.name;
      void g.eventEmit(CALLING, line, true);
      // what the call says it is doing goes on its line too: the card's lines stand in for myTavern's boxes
      const status = (text: string) => { host?.status?.(text); void g.eventEmit(CALLING, line, true, text); };
      try { return await t.action(args, { ...host, status }); } finally { void g.eventEmit(CALLING, line, false); }
    },
  }));
  for (const t of registered) ctx().registerFunctionTool(t);
  g.registerMacroLike(/\{\{骇夜角色\}\}/g, () => (data ? rolesMacro(data, loadState()) : pending));
  g.registerMacroLike(/\{\{骇夜导演\}\}/g, () => (data ? directorMacro(data, loadState()) : ''));
  const now = () => (data ? stateMacro(data, loadState(), loadSettings().world.on) : pending);
  g.registerMacroLike(/\{\{骇夜状态\}\}/g, () => (st ? nowOnce(now) : now()));
  if (st) {
    setupST();
    warnNoTools();
    if (g.tavern_events.CHAT_CHANGED) g.eventOn(g.tavern_events.CHAT_CHANGED, () => warnNoTools());
  }

  // a box left open when the reply is stopped answers "closed"
  g.eventOn(g.tavern_events.GENERATION_STOPPED, () => closeAsk(null));
  readWorldPreset();
  g.eventOn(g.tavern_events.GENERATION_STARTED, () => readWorldPreset());
  if (g.tavern_events.WORLDINFO_UPDATED) {
    g.eventOn(g.tavern_events.WORLDINFO_UPDATED, async () => {
      reloadData();
      try { data = await gameData(); void g.eventEmit(CHANGED); } catch (err) { console.error('[骇夜]', err); }
    });
  }
  window.addEventListener('pagehide', () => {
    closeAsk(null);
    $('#hy-ask,#hy-ask-style').remove();
    for (const t of tools) ctx().unregisterFunctionTool(t.name);
  });
});
