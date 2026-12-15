/**
 * The GM's data as text: what the tools hand the model when a piece comes into play (engine.ts decides
 * when), and what the lookup tool shows again of what was handed over. Every block starts with
 * 【资料·…】: the worldbook's entries tell the model these are for it alone.
 */
import type { Clue, Ending, GameEvent, Later, Memory, Module, Person, Track, Truth } from './data';

export const NAMES: Record<string, string> = {
  name: '全名', called: '玩家对他的称呼（知道名字以前）', faction: '阵营', who: '身份', look: '外貌', voice: '说话', goal: '想要', secret: '秘密', means: '手段',
  strength: '能力', weakness: '弱点', senses: '感官', kills: '杀人', targets: '目标', appears: '出现', summoner: '召唤者',
  count: '数量', summon: '召唤', control: '控制', behavior: '行为', cost: '代价', car: '车', room: '房间', partner: '搭档',
  state: '状态', note: '备注', gm: '提示',
  sight: '视觉', hearing: '听觉', smell: '嗅觉', touch: '触觉',
};
// what someone carries is in <此刻> as it is now, not as the data had it at the start
// nor the numbers and the trees the engine counts with (attributes, life, actions): of the actions, the GM gets the names
const SKIP = new Set(['id', 'role', 'start', 'routine', 'routine_unless', 'reacts', 'arrives_after', 'reveal', 'later', 'sets', 'items', 'attributes', 'life', 'actions']);
// 玩家 is the one at the keyboard everywhere else: the module's other players are named so they are not taken for them
export const ROLES: Record<string, string> = { player: '另一名玩家，由你扮演', npc: '人物', monster: '怪物', group: '群体', companion: '同伴，由你扮演' };

/** A value of the data as text: lists one per line, maps as "名：值". */
export function fmt(v: unknown, indent = '  '): string {
  if (v === undefined || v === null || v === '') return '';
  if (Array.isArray(v)) return v.map(x => `\n${indent}· ${fmt(x, indent + '  ')}`).join('');
  if (typeof v === 'object') {
    return Object.entries(v as Record<string, unknown>).map(([k, x]) => `\n${indent}${NAMES[k] ?? k}：${fmt(x, indent + '  ')}`).join('');
  }
  return String(v);
}
export const line = (label: string, v: unknown): string => {
  const t = fmt(v);
  return t ? `${label}：${t}` : '';
};
export const join = (parts: Array<string | false | undefined | null | 0>): string => parts.filter(Boolean).join('\n');

/** The clues a person knows from the start, with the GM's notes on them. */
function knownClues(m: Module, id: string): Clue[] {
  return (m.clues ?? []).filter(c => c.known_by?.includes(id));
}
const quote = (t: string) => (/^「[\s\S]*」$/.test(t.trim()) ? t.trim() : `「${t.trim()}」`);
const clueText = (c: Clue) => `${c.name ?? c.id}${quote(c.text)}${c.gm ? `（提示：${c.gm}）` : ''}`;

/** The fields of a person or of a later part: the plain ones, the routine, the reactions, the flags. */
function fields(c: Partial<Person>): string[] {
  const plain = Object.entries(c).filter(([k]) => !SKIP.has(k)).map(([k, v]) => line(NAMES[k] ?? k, v));
  const routine = c.routine?.length
    ? `作息：${c.routine.map(r => `${r.at} ${r.place}：${r.doing}`).join('；')}${c.routine_unless?.length ? `（${c.routine_unless.join('、')}时不按作息走）` : ''}`
    : '';
  const reacts = c.reacts?.length ? `反应：${c.reacts.map(r => `\n  · ${r.when} → ${r.then}`).join('')}` : '';
  const sets = c.sets && Object.keys(c.sets).length
    ? `标记：${Object.entries(c.sets).map(([f, when]) => `\n  · 「${f}」：${when}`).join('')}`
    : '';
  const actions = Object.keys(c.actions ?? {});
  const can = actions.length ? `能对人做：${actions.join('、')}（做了用变动的 acts 记下，on 写对谁；结果由工具算出）` : '';
  return [...plain, routine, reacts, sets, can];
}

/** A person's card, as handed over when they come into play; empty when the data has nothing on them (a companion here). */
export function personCard(m: Module, c: Person): string {
  const known = knownClues(m, c.id);
  const body = [...fields(c), known.length > 0 && `知道的线索：${known.map(x => `\n  · ${clueText(x)}`).join('')}`].filter(Boolean);
  return body.length ? join([`【资料·人物·${c.id}】（${ROLES[c.role] ?? c.role}）`, ...body]) : '';
}

/** A later part of a person. */
export function laterCard(c: Person, part: Later): string {
  const { reveal: _, ...rest } = part;
  return join([`【资料·人物·${c.id}·补充】`, ...fields(rest)]);
}

export const truthCard = (t: Truth) => `【资料·真相·${t.id}】${t.text.trim()}`;

export const endingCard = (e: Ending) =>
  `【资料·结局·${e.name}】${e.when} → ${e.result.trim()}${e.gm ? `\n（提示：${e.gm.trim()}）` : ''}\n达成时用变动的 end 写「${e.id}」，工具结算。`;

export function trackCard(t: Track): string {
  return join([
    `【资料·计量·${t.id}】每个人身上各记一份，数值只有工具知道。`,
    !!t.sources?.length && `会积累的：${t.sources.map(x => `${x.from}${x.note ? `（${x.note}）` : ''}`).join('；')}。有人接触这些时，用变动的 expose 记下谁、什么，工具会算。`,
    t.grow && `到了一定程度以后，不再接触也会自己慢慢加重。`,
    t.immune && `不受影响：${t.immune}。`,
    `由轻到重的样子：${t.steps.map((x, i) => `\n  ${i + 1}. ${x.effect}`).join('')}`,
    '有人到了某一步，工具会报出那一步的样子。',
    t.gm && `（提示：${t.gm.trim()}）`,
  ]);
}

export const eventCard = (e: GameEvent) =>
  `【资料·事件·${e.id}】${e.when ? `${e.when}` : ''}${e.place ? `（${e.place}）` : ''}：${(e.text ?? '').trim()}${e.gm ? `\n（提示：${e.gm.trim()}）` : ''}`;

export const memoryCard = (x: Memory) =>
  `【资料·${x.name.includes('回忆') ? x.name : `回忆·${x.name}`}】${x.grade}，${x.kind}。${x.ability.trim()}${x.limits ? `\n限制：${x.limits.trim()}` : ''}${x.look ? `\n样子：${x.look}` : ''}${x.gm ? `\n（提示：${x.gm}）` : ''}`;
