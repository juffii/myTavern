/**
 * The world: everyone away from the player, run by a second model that knows the whole module, secrets
 * and truths included. Each time a tool call moves the clock, it reads what the GM has just recorded and
 * written, and decides what the others did in those minutes; the engine carries that out (applyWorld) and
 * tells the GM only what the player perceives of it. After the player's death it runs the rest alone,
 * round by round, until the loop starts over or the story ends. What it knows never reaches the GM, so
 * none of it can leak into the story.
 *
 * It is an agent with a conversation of its own, kept in the chat (WorldLog): each run is a user message
 * (the time, the story since, the GM's step, the state), its answer a call of the tool world with its
 * thinking, and the tool's reply what of it was not done. A new module starts a new conversation. When the
 * conversation has grown past the size the settings give, the world writes a summary of it; once enough
 * followed, the summary takes the place of the runs it covers (summarize, applySummary).
 */
import { asList, type GameData, type Module } from './data';
import { Engine, WOUNDS, YOU, type WorldChange } from './engine';
import type { GameState } from './state';

/** the one tool the world answers with (an OpenAI-style function tool) */
export type WorldTool = { type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } };

/** A message of the world's conversation, as the OpenAI API writes it. */
export interface WireMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  tool_calls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
  reasoning_content?: string;
}

/** What the world's model is asked: its instructions, its conversation, the tool; `summary`: to write the summary instead. */
export interface WorldAsk {
  system: string;
  history: WireMessage[];
  tool: WorldTool;
  summary?: boolean;
}
/** Its reply, as a connection profile's request gives it. */
export interface WorldReply {
  content?: string;
  reasoning?: string;
  tool_calls?: Array<{ id?: string; function?: { name?: string; arguments?: unknown } }>;
}
/** Runs the world's model; null when it could not (the step goes on without it). */
export type WorldRunner = (ask: WorldAsk) => Promise<WorldReply | null>;

/** One run of the world, as its conversation keeps it. */
export interface WorldTurn {
  /** the call's id */
  id: string;
  /** what it was told: the time, the story since the run before, the GM's step */
  told: string;
  /** what it was asked to do */
  asked: string;
  /** the state as it was shown: kept on the latest run only, each run shows the state of its own time */
  state?: string;
  stateTokens?: number;
  reasoning?: string;
  content?: string;
  args: string;
  /** the tool's reply: what was not done */
  result: string;
  /** its size in tokens, the state included while it is kept */
  tokens: number;
}

/** The world's conversation in a chat (the chat variable 骇夜·世界). */
export interface WorldLog {
  /** the module it is about: another module begins another conversation */
  module: string;
  loop?: number;
  /** the module's data, as it was given at the start */
  head: string;
  /** the size of the instructions and the data */
  headTokens: number;
  /** its own summary of the runs taken out */
  summary?: string;
  summaryTokens?: number;
  /** a summary written and waiting: it covers the runs up to `upTo`, and replaces them once enough followed */
  pending?: { text: string; upTo: string; tokens: number };
  /** how far it has read the chat: the message, and how much of its text */
  read?: { i: number; len: number };
  turns: WorldTurn[];
}

export const LOG_VAR = '骇夜·世界';

const LOUD = { type: 'string', enum: ['轻', '中', '响'], description: '声音传多远：轻只在同一间屋，中传到隔壁（默认），响隔两间也听得到' };
export const TOOL: WorldTool = {
  type: 'function',
  function: {
    name: 'world',
    description: '交回这段时间里不在玩家眼前的人做了什么。字段都可选；什么都没变就交回空对象。',
    parameters: {
      type: 'object',
      properties: {
        people: {
          type: 'array',
          description: '有变化的人，一人一条',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '名字，照资料' },
              place: { type: 'string', description: '现在在哪个地点；离开这里写“不在场”' },
              doing: { type: 'string', description: '现在在做什么，一句话' },
              sound: { type: 'string', description: '他此刻一直在发出的、附近听得到的声音，几个字；安静了写空字符串' },
              loud: LOUD,
              wound: { type: 'integer', description: '加几级伤' },
              alive: { type: 'boolean', description: 'false：死了' },
              lived: { type: 'string', description: '他自己这段时间看到、听到、做了什么，一两句，只写他知道的事实。叙述者会在他回到玩家身边时读到' },
              plan: { type: 'string', description: '他接下来打算做什么。只有你下次会看到' },
              cancel: { type: 'array', items: { type: 'string' }, description: '取消他还没到点的作息步骤：写作息里的时刻，如 ["21:30"]，或 ["全部"]。人还在作息的位置上、却不会照它走了时用；用 place 把他挪去别处的，工具就不再照作息挪他，不用取消' },
            },
            required: ['id'],
          },
        },
        sounds: {
          type: 'array',
          description: '只响了一下的声音：门响、尖叫、东西摔碎、脚步声',
          items: { type: 'object', properties: { at: { type: 'string', description: '弄出声音的人所在的地点：站在门外敲门，写门外那一边' }, text: { type: 'string', description: '什么声音，几个字，不写是谁' }, loud: LOUD }, required: ['at', 'text'] },
        },
        flags: { type: 'object', description: '标记的新值，如 {"后门": "反锁", "台灯": "开"}。门：开、关、锁、反锁、堵死' },
        acts: {
          type: 'array',
          description: '谁做了资料里东西上 acts 列着的事：东西在他所在的地方，或在他身上。会引出什么由工具照资料执行',
          items: { type: 'object', properties: { act: { type: 'string', description: '照资料里的字样' }, on: { type: 'string', description: '在哪样东西上' }, who: { type: 'string' } }, required: ['act', 'who'] },
        },
        take: {
          type: 'array',
          description: '谁拿到了什么：从他所在的地方捡起，或者从别人手里接过来（from）',
          items: { type: 'object', properties: { item: { type: 'string' }, qty: { type: 'integer' }, who: { type: 'string' }, from: { type: 'string' } }, required: ['item', 'who'] },
        },
        drop: {
          type: 'array',
          description: '谁用掉、丢下了什么',
          items: { type: 'object', properties: { item: { type: 'string' }, qty: { type: 'integer' }, who: { type: 'string' } }, required: ['item', 'who'] },
        },
        minutes: { type: 'integer', description: '只在玩家死后用：这一段推进多少分钟（1到120）' },
      },
    },
  },
};



// what only a map's drawing needs: left out of the data the world reads
const DRAWING = new Set(['box', 'pos', 'size', 'turn', 'shape', 'ground', 'rail', 'icon', 'terrain', 'style', 'look', 'gate']);

/** The data as indented "key: value" lines, without what only the map's drawing uses. */
export function dataText(v: unknown, indent = '', inMap = false): string {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v !== 'object') return String(v).trim();
  if (Array.isArray(v)) return v.map(x => `\n${indent}- ${dataText(x, `${indent}  `, inMap).replace(/^\n\s*/, '')}`).join('');
  return Object.entries(v as Record<string, unknown>)
    .filter(([k]) => !(inMap && (DRAWING.has(k) || k === 'at')))
    .map(([k, x]) => {
      const t = dataText(x, `${indent}  `, inMap || k === 'map');
      return t ? `\n${indent}${k}: ${t}` : '';
    }).join('');
}

/** The module as the world reads it: all of it, the companions' profiles with it. */
function moduleText(data: GameData, m: Module, s: GameState): string {
  // what the GM is told at a loop's turns is the GM's
  const { memories: _m, loop, ...rest } = m;
  if (loop) Object.assign(rest, { loop: { lives: loop.lives } });
  const companions = data.roles.companions.filter(c => s.carry[c.id] && s.people[c.id]);
  return [`# 副本资料${dataText(rest)}`, companions.length ? `# 同伴（玩家这边的人）${dataText(companions)}` : ''].filter(Boolean).join('\n\n');
}

/** The state, as the world reads it: everyone where they are now, what they hear, carry and know. */
function stateText(e: Engine, s: GameState, from: number): string {
  const m = e.mod, here = e.where(), me = s.people[YOU];
  const clueName = (k: string) => (k.startsWith('规则:') ? `规则${k.slice(3)}` : k.startsWith('·') ? k.slice(1) : (m.clues ?? []).find(c => c.id === k)?.name ?? k);
  const held = (id: string) => (s.carry[id]?.items ?? s.people[id]?.items ?? []).map(h => `${h.id}${h.qty > 1 ? `×${h.qty}` : ''}`);
  const person = (id: string) => {
    const st = s.people[id], role = e.def(id)?.role;
    const sounds = st.alive ? e.heardAt(st.place, id).map(h => `${h.place}传来${h.text}`) : [];
    return [
      `- ${id}${role ? `（${role === 'player' ? '另一名玩家' : role === 'companion' ? '同伴' : role === 'monster' ? '怪物' : role === 'group' ? '群体' : '人物'}）` : ''}：`,
      st.alive ? `在${st.place ?? '不在场'}` : `死了（尸体在${st.place ?? '不在场'}）`,
      st.alive && st.place === here && me?.alive ? '，和玩家在一起' : '',
      st.alive && e.offRoutine(id) ? '；作息停了：他不在作息的位置上，工具不再照作息挪他' : '',
      st.alive && st.doing ? `；在做：${st.doing}` : '',
      st.alive && st.wound ? `；${WOUNDS[Math.min(st.wound, 3)]}` : '',
      st.sound && st.alive ? `；发出：${st.sound.text}` : '',
      held(id).length ? `；身上：${held(id).join('、')}` : '',
      st.knows?.length ? `；知道：${st.knows.map(clueName).join('、')}` : '',
      st.alive && sounds.length ? `；听得到：${sounds.join('，')}` : '',
      s.plans?.[id] ? `；打算：${s.plans[id]}` : '',
      st.cancelled?.length ? `；取消了的作息：${st.cancelled.join('、')}` : '',
      st.lived?.length ? `；最近经历：${e.livedText(st.lived.slice(-3))}` : '',
    ].join('');
  };
  const flags = Object.entries(s.flags).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join('；') || '无' : String(v)}`);
  return [
    '# 此刻',
    `时间：${e.now()}（这一段：${e.now(from)} → ${e.now()}）${s.loop ? `；第${s.loop.n}次循环` : ''}`,
    me?.alive ? `玩家（${[e.label(YOU), s.player?.gender, s.player?.age && (/^\d+$/.test(s.player.age) ? `${s.player.age}岁` : s.player.age)].filter(Boolean).join('，')}）在${here ?? '不明'}${me.doing ? `：${me.doing}` : ''}${me.wound ? `，${WOUNDS[Math.min(me.wound, 3)]}` : ''}；身上：${held(YOU).join('、') || '什么都没有'}` : `玩家（${e.label(YOU)}）已经死了`,
    me?.alive && e.inView().length > 1 ? `玩家看得到的地方：${e.inView().join('、')}（这些地方发生的事，工具会告诉叙述者）` : '',
    '## 每个人',
    ...Object.keys(s.people).filter(id => id !== YOU).map(person),
    flags.length ? `## 标记\n${flags.join('，')}` : '',
    s.sounds?.length ? `## 刚响过的声音\n${s.sounds.map(x => `${e.now(x.t)} ${x.place}：${x.text}${x.loud ? `（${x.loud}）` : ''}`).join('；')}` : '',
  ].filter(Boolean).join('\n');
}

/** A new conversation for the module the player is in. */
export function newLog(data: GameData, s: GameState, headTokens: number): WorldLog {
  const e = new Engine(data, s);
  return { module: s.module, loop: s.loop?.n, head: moduleText(data, e.mod, s), headTokens, turns: [] };
}

/** What one run is told and asked. `from` is when its minutes began, `step` the GM's call, `story` the chat since the run before. */
export interface TurnInput {
  told: string;
  asked: string;
  state: string;
}
export function turnInput(data: GameData, s: GameState, o: { from: number; step?: string; story?: string; after?: boolean; again?: number }): TurnInput {
  const e = new Engine(data, s);
  return {
    told: [
      `【${e.now(o.from)} → ${e.now()}】${o.again ? `循环重新开始了，这是第${o.again}次。` : ''}`,
      o.story ? `# 刚才的故事\n${o.story}` : '',
      o.step ? `# 叙述者这一步记下的\n${o.step}` : '',
    ].filter(Boolean).join('\n\n'),
    state: stateText(e, s, o.from),
    asked: o.after ? `# 现在\n${data.world?.after ?? ''}` : '# 现在\n决定这一段里不在玩家眼前的人做了什么，用 world 交回。',
  };
}

const userText = (t: { told: string; state?: string; asked: string }) => [t.told, t.state, t.asked].filter(Boolean).join('\n\n');

/** The conversation as it goes to the model: the data, the summary, the runs, and the run being asked, if any. */
export function worldChat(data: GameData, log: WorldLog, current?: TurnInput): { system: string; history: WireMessage[] } {
  return {
    system: data.world?.system ?? '',
    history: [
      { role: 'system', content: log.head },
      ...(log.summary ? [{ role: 'system' as const, content: `# 之前的经过（你自己写的摘要）\n${log.summary}` }] : []),
      ...log.turns.flatMap((t): WireMessage[] => [
        { role: 'user', content: userText(t) },
        {
          role: 'assistant', content: t.content ?? '',
          tool_calls: [{ id: t.id, type: 'function', function: { name: TOOL.function.name, arguments: t.args } }],
          ...(t.reasoning ? { reasoning_content: t.reasoning } : {}),
        },
        { role: 'tool', tool_call_id: t.id, content: t.result },
      ]),
      ...(current ? [{ role: 'user' as const, content: userText(current) }] : []),
    ],
  };
}

/** The conversation's size: the data, the summary and the runs. */
export const logTokens = (log: WorldLog) => log.headTokens + (log.summaryTokens ?? 0) + log.turns.reduce((n, t) => n + t.tokens, 0);

/** The tool's reply to a run: what of it was not done. */
export const resultText = (refused: string[]) => (refused.length ? `没有照办：\n${refused.map(r => `- ${r}`).join('\n')}` : '已照办。');

/**
 * A summary written, laid by until enough followed: once the runs after the last one it covers reach `after`
 * tokens, it replaces the summary before it and the runs it covers. A summary whose runs are gone (a
 * regenerated reply undid them) is dropped.
 */
export function applySummary(log: WorldLog, after: number): boolean {
  const p = log.pending;
  if (!p) return false;
  const k = log.turns.findIndex(t => t.id === p.upTo);
  if (k < 0) { delete log.pending; return false; }
  if (log.turns.slice(k + 1).reduce((n, t) => n + t.tokens, 0) < after) return false;
  log.summary = p.text;
  log.summaryTokens = p.tokens;
  log.turns = log.turns.slice(k + 1);
  delete log.pending;
  return true;
}

/** Whether the world has anyone to run: a module with data, someone alive away from the player. */
export function worldHas(e: Engine): boolean {
  return !!e.data.world?.system && e.s.phase === 'play' && !!e.data.modules[e.s.module] && e.away().length > 0;
}

// ———————————————————————————— a preset for the world (the game's settings)

/** A chat completion preset as SillyTavern keeps it: its prompts, their order, its parameters. */
export interface PresetData {
  prompts?: Array<{ identifier: string; content?: string; role?: string; marker?: boolean; injection_position?: number }>;
  prompt_order?: Array<{ character_id: number; order: Array<{ identifier: string; enabled: boolean }> }>;
  [key: string]: unknown;
}
type Message = WireMessage;

/**
 * The world's messages with a preset: its instructions first, then the preset's enabled prompts in the
 * preset's order (macros filled by `fill`), its conversation where the chat history goes (at the end when the
 * preset has none). The other markers stay empty: what they hold (the worldbook, the character, the persona)
 * is the story's, written for the GM. A prompt the preset puts into the chat goes after the conversation.
 */
export function presetMessages(chat: { system: string; history: WireMessage[] }, preset: PresetData, fill: (text: string) => string): Message[] {
  const orders = preset.prompt_order ?? [];
  const order = (orders.find(o => o.character_id === 100001) ?? orders.find(o => o.character_id === 100000) ?? orders[0])?.order ?? [];
  const role = (r: string | undefined): Message['role'] => (r === 'user' || r === 'assistant' ? r : 'system');
  const before: Message[] = [], after: Message[] = [];
  let placed = false;
  for (const { identifier, enabled } of order) {
    if (!enabled) continue;
    if (identifier === 'chatHistory') { placed = true; continue; }
    const p = (preset.prompts ?? []).find(x => x.identifier === identifier);
    if (!p || p.marker) continue;
    const content = fill(String(p.content ?? '')).trim();
    if (!content) continue;
    (placed || p.injection_position === 1 ? after : before).push({ role: role(p.role), content });
  }
  return [{ role: 'system', content: chat.system }, ...before, ...chat.history, ...after];
}

/** A preset's parameters for the world's request, as a connection profile's request takes them. */
export function presetParams(preset: PresetData | null | undefined): Record<string, unknown> {
  if (!preset) return {};
  const pick = (k: string) => (typeof preset[k] === 'number' || typeof preset[k] === 'string' ? preset[k] : undefined);
  const out: Record<string, unknown> = {
    temperature: pick('temperature'), top_p: pick('top_p'), top_k: pick('top_k'),
    frequency_penalty: pick('frequency_penalty'), presence_penalty: pick('presence_penalty'),
    reasoning_effort: pick('reasoning_effort'), verbosity: pick('verbosity'),
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined && v !== ''));
}

/** The world's answer, from a tool call's arguments or a JSON object in text; null when there is none. */
export function readWorld(result: unknown): WorldChange | null {
  const parse = (t: string): WorldChange | null => {
    try {
      const v = JSON.parse(t);
      return v && typeof v === 'object' && !Array.isArray(v) ? (v as WorldChange) : null;
    } catch {
      const m = t.match(/\{[\s\S]*\}/);
      if (!m || m[0] === t) return null;
      return parse(m[0]);
    }
  };
  if (typeof result === 'string') return parse(result.trim());
  const calls = asList((result as { tool_calls?: Array<{ function?: { name?: string; arguments?: unknown } }> })?.tool_calls);
  const call = calls.find(c => c.function?.name === 'world') ?? calls[0];
  const args = call?.function?.arguments;
  if (args && typeof args === 'object') return args as WorldChange;
  if (typeof args === 'string') return parse(args);
  const text = (result as { content?: unknown })?.content;
  return typeof text === 'string' ? parse(text.trim()) : null;
}
