/**
 * The model's four tools. Three go through the engine; the fourth asks the player.
 * - check (判定): a 2d6 roll; the model declares what failure costs first, the tool carries it out
 * - update (变动): what happened this step: time, places, people, things, flags, clues, endings
 * - lookup (查阅): the GM's data already handed over, read only
 * - ask (抉择): a choice box in the middle of a reply
 * They are built over a store (load, save, data) so the tests can run them without a page.
 */
import { asList, HUB, person, place, places, type GameData, type Module } from './data';
import { Engine, YOU, type Change, type CheckArgs } from './engine';
import { endingCard, laterCard, memoryCard, personCard, trackCard, truthCard } from './gm';
import type { ToolDef } from './env';
import type { GameState } from './state';

export interface Store {
  data(): Promise<GameData>;
  load(): GameState | undefined;
  save(s: GameState): Promise<void>;
  ask?(question: string, options: string[], custom: boolean): Promise<{ choice?: string; custom?: string } | null>;
}

const COST = {
  type: 'object',
  description: '代价，按判定结果由工具执行。所有字段可选',
  properties: {
    text: { type: 'string', description: '代价是什么，一句话（原样写进结果）' },
    wound: { type: 'integer', description: '加几级伤：1 轻伤一级，2 两级……伤到濒死之后再加就死' },
    pollution: { type: 'integer', description: '精神污染增加的百分点' },
    track: { type: 'object', description: '副本计量的增加，如 {"鱼苗": 2}', additionalProperties: { type: 'integer' } },
    lose: { type: 'string', description: '丢掉身上的一样东西' },
    flags: { type: 'object', description: '设下的标记，如 {"厨房门": "开"}' },
    die: { type: 'boolean', description: '直接死亡' },
    to: { type: 'string', description: '代价落在谁身上，默认是判定的人' },
  },
} as const;

const ITEMS = (what: string) => ({
  type: 'array',
  description: what,
  items: { type: 'object', properties: { item: { type: 'string' }, qty: { type: 'integer', description: '数量，默认1' }, note: { type: 'string', description: '备注，如“从厨房拿的斩骨刀”' } }, required: ['item'] },
});

export function makeTools(store: Store): ToolDef[] {
  /** One engine call on the saved state: saved again only when something was done. */
  const run = async (act: (e: Engine) => void, write = true): Promise<string> => {
    const data = await store.data();
    const s = store.load();
    if (!s) return '【未执行】这个聊天还没有游戏状态：等玩家在界面上建好角色。';
    const e = new Engine(data, s, true);
    act(e);
    if (write) await store.save(s);
    return e.result() || '（没有变化）';
  };

  return [
    {
      name: 'check',
      displayName: '判定',
      description: [
        '掷骰判定：2d6 + 属性 + 专长 + 难度 + 情境，10以上成功，7到9有代价的成功，6以下失败。',
        '只在结果真的不确定、失败有代价的时候用：跑、躲、打、撬、游、骗、扛住恐惧。观察、推理、找到线索、和人说话都不判定。',
        '掷骰之前先想好失败会怎样，写进 cost；有代价的成功写进 partial，通常是 cost 的一部分，或者另一个麻烦。工具按结果自动执行代价：伤势、精神污染、计量、丢东西、标记、死亡。',
        '照结果写，不改结果。同伴和副本人物也能判定：who 写名字；没有属性资料的人物，给 value（0到3）。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: '要做的事，一句话，如“趁厨房里剁肉的时候从厨房门口溜过去”。这句话会显示在玩家的界面和记录里：用玩家知道的说法，不写玩家还不知道的名字和真相' },
          attribute: { type: 'string', enum: ['体魄', '身手', '感知', '智力', '心志'] },
          who: { type: 'string', description: '谁来做，默认玩家' },
          value: { type: 'integer', description: '没有属性资料的人物的属性值，0到3' },
          difficulty: { type: 'string', enum: ['普通', '困难', '极难'], description: '默认普通' },
          specialty: { type: 'boolean', description: '专长对口时为 true（+1）' },
          bonus: { type: 'integer', description: '情境调整，−2到+2：趁手的工具、好的准备、帮手为正，黑暗、受伤、慌乱为负' },
          cost: COST,
          partial: COST,
        },
        required: ['action', 'attribute'],
      },
      formatMessage: (a: CheckArgs) => `判定：${a.action ?? ''}`,
      action: (a: CheckArgs) => run(e => e.check(a)),
    },
    {
      name: 'update',
      displayName: '变动',
      description: [
        '把这一步故事里发生的变化记进游戏：时间、位置、人物、物品、标记、线索、规则、购买、吃饭、进电梯、结局。字段都可选，一次可以写好几项。',
        '执行顺序：先 flags、people 和 expose（这一步行动的结果），再 move（走过去，路上的时间自动算进去），再 minutes（行动本身花的时间：定时事件、人物的作息、饥饿随之发生），再 look、take、drop、buy、eat、clues、rules，最后 end。',
        '工具返回到达处的样子、到点的事件、人物的变化，还有刚登场的人物、到了时候的资料（以【主持资料·……】开头，只给你看）。以【未执行】开头的部分没有发生，原因写在后面：叙述要和结果一致。',
        '玩家行动之后、写下一段之前调用；一段叙述里走了路、花了时间、拿了东西、有人受伤，都要记。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          move: { type: 'string', description: '玩家走到哪个地点。工具按地图找最短的路；门锁着、门禁不够、无路可走时拒绝' },
          with: { type: 'array', items: { type: 'string' }, description: '和玩家一起走的人（要在同一处）' },
          minutes: { type: 'integer', description: '行动本身花了几分钟：搜查、交谈、等待、躲藏……走路的时间不用算' },
          look: { type: 'string', description: '查看当前地点的一样东西（「能查看」里的名字）：返回它的样子、藏着的线索、刻在上面的规则' },
          take: ITEMS('玩家拿到的东西：玩家说了要拿、或行动列表里有「拿起」的才拿，只是看过的东西不算'),
          drop: ITEMS('玩家用掉、丢掉、给出去的东西'),
          people: {
            type: 'array',
            description: '人物的变化（玩家自己写“你”）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '名字' },
                place: { type: 'string', description: '去了哪个地点；离开场景写“不在场”' },
                doing: { type: 'string', description: '在做什么，一句话' },
                wound: { type: 'integer', description: '加几级伤' },
                heal: { type: 'integer', description: '好几级伤' },
                alive: { type: 'boolean', description: 'false 死亡' },
                track: { type: 'object', description: '副本计量的直接增减（计量的资料交给你之后才用；吃喝之类用 expose）', additionalProperties: { type: 'integer' } },
                pollution: { type: 'integer', description: '精神污染增减的百分点' },
                money: { type: 'number', description: '余额的增减（元）' },
                note: { type: 'string', description: '你给这个人记的一句备注（立场、处境），覆盖旧的' },
                met: { type: 'boolean', description: 'true：玩家认识了这个人' },
                learn: { type: 'array', items: { type: 'string' }, description: '这个人得知的线索名或规则编号：玩家告诉了他、他亲眼看到了（和玩家在一起时发现的工具会自动记）' },
                named: { type: 'boolean', description: 'true：玩家知道了这个人的名字（在那之前，玩家的面板用资料里的称呼叫他）' },
                saw: { type: 'string', description: '玩家亲眼看到、亲耳听到的关于这个人的一件事，一句话，记进玩家的角色面板。只写玩家知道的事实，不写你的推断和秘密' },
              },
              required: ['id'],
            },
          },
          flags: { type: 'object', description: '标记的新值，如 {"防盗门": "反锁", "已报警": true}。门的状态：开、关、锁、反锁、堵死（锁、反锁、堵死的门走不过去）' },
          clues: { type: 'array', items: { type: 'string' }, description: '玩家得到的线索：资料里的线索名，或者一句话记下的新发现' },
          rules: { type: 'array', items: { type: 'string' }, description: '玩家从别处得知的规则编号（查看刻字处得到的会自动记下）' },
          buy: ITEMS('在房间的售卖机买东西：只在大楼、只在有售卖机的房间，扣玩家的余额'),
          eat: { type: 'array', items: { type: 'string' }, description: '吃了一顿饱饭的人（身上有食物就扣一份），饥饿清零' },
          expose: {
            type: 'array',
            description: '副本里谁吃了、喝了、涂了、听到了什么：副本给的饭菜、茶水、药、歌声、气味……工具按资料算它的后果，有了看得出的变化才报出来',
            items: { type: 'object', properties: { who: { type: 'string', description: '谁，默认玩家' }, what: { type: 'string', description: '什么，如“一杯茶”' }, qty: { type: 'integer', description: '几份，默认1' } }, required: ['what'] },
          },
          enter: { type: 'string', description: '进电梯：写 next 去下一个副本。只在大楼8楼电梯口' },
          end: { type: 'string', description: '副本结束：结局名。工具结算报酬，然后把玩家送回大楼' },
          memory_to: { type: 'string', description: '结局给的记忆碎片归谁，默认玩家' },
        },
      },
      formatMessage: (c: Change) => `变动：${[c.move && `去${c.move}`, c.minutes && `${c.minutes}分钟`, c.look && `查看${c.look}`, c.enter && '进电梯', c.end && `结局·${c.end}`].filter(Boolean).join('，') || '记录'}`,
      action: (c: Change) => run(e => e.apply(c)),
    },
    {
      name: 'lookup',
      displayName: '查阅',
      description: [
        '查阅已经交给你的资料，结果只给你看；还没交给你的查不到，它会在登场或到了时候随工具结果给出。topic 写：',
        '「地图」整张地图的地名和通路；地点名：去过的地方的全部细节；人物名：交给你的人物设定（和此刻在场、在隔壁的人）和他此刻的状态；',
        '规则编号、线索名、结局名、记忆碎片名；「售卖机」价目表，商品名查价格；其他词：在已经交给你的资料里搜索。',
        '不写 topic 列出能查的东西。',
      ].join(''),
      parameters: { type: 'object', properties: { topic: { type: 'string' } } },
      readOnly: true,
      formatMessage: (a: { topic?: string }) => `查阅${a.topic ? `：${a.topic}` : ''}`,
      action: async ({ topic }: { topic?: string }) => lookup(await store.data(), store.load(), topic),
    },
    {
      name: 'ask',
      displayName: '抉择',
      description: '弹出选项框，让玩家亲自做一个关键抉择，等玩家选了再接着写。只用于真正的分岔：去留、救不救人、信谁、冒险还是保守。选项2到5个，每个一句话，具体可做，分量相当；不要列“其他”，玩家可以自己写。一次回复最多用一次；日常的、开放的行动不弹框，直接停笔等玩家输入。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '摆在玩家面前的局面和问题，一两句' },
          options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 5 },
          allow_custom: { type: 'boolean', description: '允许玩家自己写做法，默认允许' },
        },
        required: ['question', 'options'],
      },
      formatMessage: (a: { question?: string }) => `抉择：${a.question ?? ''}`,
      action: async ({ question, options, allow_custom = true }: { question: string; options: string[]; allow_custom?: boolean }) => {
        if (!Array.isArray(options) || options.length < 2) return '【未执行】至少要两个选项。';
        if (!store.ask) return '【未执行】这里弹不出选项框：把抉择写在叙述里，停笔等玩家输入。';
        const r = await store.ask(question, options.slice(0, 5), allow_custom !== false);
        if (!r) return '玩家关掉了选项框，没有选。把场面停在这个抉择前，结束这次回复，等玩家自己输入。';
        if (r.custom) return `玩家没有选给出的选项，而是这样做：${r.custom}`;
        return `玩家选了：${r.choice}`;
      },
    },
  ];
}

// ———————————————————————————— lookup

const norm = (s: unknown) => String(s ?? '').replace(/[\s·・「」“”"'（）()【】]/g, '').toLowerCase();
const LIMIT = 8000;

function dump(v: unknown, indent = ''): string {
  if (v === null || v === undefined) return '';
  if (typeof v !== 'object') return String(v);
  if (Array.isArray(v)) return v.map(x => `\n${indent}- ${dump(x, indent + '  ').replace(/^\n\s*/, '')}`).join('');
  return Object.entries(v).map(([k, x]) => `\n${indent}${k}: ${dump(x, indent + '  ')}`).join('');
}

/**
 * The lookup tool: the GM's data already handed over, again. What has not come into play is not there,
 * and asking for it gets the same answer as asking for something the data does not have.
 */
export function lookup(data: GameData, s: GameState | undefined, topic?: string): string {
  const m: Module = s?.module ? (data.modules[s.module] ?? data.modules[HUB]) : data.modules[HUB];
  const t = (topic ?? '').trim(), n = norm(t);
  const cap = (text: string) => (text.length > LIMIT ? `${text.slice(0, LIMIT)}\n……（太长，截断了；换个更具体的 topic）` : text);
  const cat = data.catalog;
  const goods = () => {
    if (n === '售卖机' || n === '价目表') {
      return cap(`【售卖机】${cat.pricing}\n${cat.items.map(i => `${i.id} ${i.price}元/${i.unit}${i.meal ? '（一顿饭）' : ''}${i.weapon ? '（武器，不能带进副本）' : ''}${i.note ? `：${i.note}` : ''}`).join('\n')}\n服务：${cat.services.map(x => `${x.id} ${x.price}元${x.note ? `（${x.note}）` : ''}`).join('；')}`);
    }
    const list = n ? cat.items.filter(i => norm(i.id).includes(n) || norm(i.kind) === n) : [];
    return list.length ? list.map(i => `【商品】${i.id} ${i.price}元/${i.unit}，${i.kind}${i.note ? `：${i.note}` : ''}`).join('\n') : '';
  };
  if (!s || s.phase === 'creation') return goods() || '游戏还没开始：玩家还在建角色。';
  const e = new Engine(data, s);
  const notFound = `没有查到「${t}」：它可能还没交给你，也可能资料里没有。不写 topic 可以看能查的东西。`;

  const here = e.where(), hp = here ? place(m, here) : undefined;
  const near = new Set<string>([here, ...(hp ? e.edges(hp).map(x => x.to.id) : [])].filter(Boolean) as string[]);
  const people = Object.keys(s.people).filter(id => id !== YOU && person(m, id) && (s.known.includes(`人:${id}`) || near.has(s.people[id].place ?? '')));
  const card = (id: string) => {
    const c = person(m, id)!;
    const later = (c.later ?? []).filter((_, i) => s.known.includes(`后:${id}:${i}`)).map(x => laterCard(c, x));
    return [personCard(m, c), ...later].join('\n');
  };
  const placeText = (id: string) => {
    const p = place(m, id)!;
    const ways = e.edges(p).map(x => `${x.to.id}${x.door ? `（${x.door}${String(s.flags[x.door] ?? '关')}）` : ''}${x.gate ? '（门禁）' : ''}${x.minutes ? `·${x.minutes}分` : ''}`).join('、');
    if (!s.seen.includes(p.id)) return `【地点·${p.name ?? p.id}】还没去过：样子要到了才知道。通往：${ways || '—'}`;
    const things = (p.things ?? []).filter(x => e.conditions(x.if)).map(x => `\n能查看·${x.id}：${e.text(x.desc)}${x.hide ? `（能藏人：${x.hide}）` : ''}${x.gm ? `（主持：${x.gm}）` : ''}`).join('');
    const who = Object.entries(s.people).filter(([pid, st]) => pid !== YOU && st.place === p.id).map(([pid, st]) => `${e.label(pid)}${st.alive ? '' : '（尸体）'}`);
    return `【地点·${p.name ?? p.id}】${e.text(p.desc)}${p.night ? `\n夜里：${e.text(p.night)}` : ''}\n通往：${ways || '—'}${p.hide ? `\n能藏：${p.hide}` : ''}${p.gm ? `\n（主持：${p.gm}）` : ''}${things}${who.length ? `\n此刻在这里：${who.join('、')}` : ''}`;
  };
  const rules = s.rules.map(id => (m.rules ?? []).find(r => r.id === id)).filter(Boolean) as NonNullable<Module['rules']>;
  const ruleText = (r: (typeof rules)[number]) => `【规则·${r.id}】「${r.text}」${r.gm && s.known.includes(`规:${r.id}`) ? `（主持：${r.gm}）` : ''}`;
  const clues = (m.clues ?? []).filter(c => s.clues.includes(c.id));
  const endings = (m.endings ?? []).filter(x => e.has('局', x.id));
  const truths = (m.truths ?? []).filter(x => e.has('真', x.id));
  const tracks = (m.tracks ?? []).filter(x => e.has('量', x.id));
  const held = Object.values(s.carry).flatMap(c => c.memories);
  const memories = Object.values(data.modules).flatMap(x => x.memories ?? []).filter(x => held.includes(x.id));
  const companions = data.roles.companions.filter(c => s.carry[c.id]);

  if (!n) {
    return [
      `当前：${m.title}。能查：`,
      '地图',
      `去过的地方：${s.seen.join('、') || '—'}`,
      people.length > 0 && `人物：${people.join('、')}`,
      companions.length > 0 && `同伴：${companions.map(c => c.id).join('、')}`,
      rules.length > 0 && `规则：${rules.map(r => r.id).join('、')}`,
      clues.length > 0 && `线索：${clues.map(c => c.name ?? c.id).join('、')}`,
      truths.length > 0 && `真相：${truths.map(x => x.id).join('、')}`,
      tracks.length > 0 && `计量：${tracks.map(x => x.id).join('、')}`,
      endings.length > 0 && `结局：${endings.map(x => x.id).join('、')}`,
      memories.length > 0 && `记忆碎片：${memories.map(x => x.name).join('、')}`,
      '售卖机（或商品名）',
    ].filter(Boolean).join('\n');
  }
  if (n === '地图') {
    return cap(m.map.areas.map(a => `【${a.name ?? a.id}】\n${a.places.map(p => {
      const ways = e.edges(p).map(x => `${x.to.id}${x.door ? `（${x.door}${String(s.flags[x.door] ?? '关')}）` : ''}${x.gate ? '（门禁）' : ''}${x.minutes ? `·${x.minutes}分` : ''}`).join('、');
      const seen = s.seen.includes(p.id);
      return `- ${p.name ?? p.id}${p.floor !== undefined ? `（${p.floor}楼）` : ''}${seen ? '' : '（没去过）'}：通往 ${ways || '—'}${seen && p.things?.length ? `；能查看：${p.things.filter(x => e.conditions(x.if)).map(x => x.id).join('、')}` : ''}`;
    }).join('\n')}`).join('\n'));
  }
  const p = place(m, t) ?? places(m).find(x => norm(x.id) === n || norm(x.name) === n);
  if (p) return cap(placeText(p.id));
  const pid = people.find(id => norm(id) === n || norm(person(m, id)?.name) === n);
  if (pid) return cap(`${card(pid)}\n此刻：${dump(s.people[pid])}`);
  const mate = companions.find(x => norm(x.id) === n || norm(x.name) === n);
  if (mate) return cap(`【同伴·${mate.id}】${dump(mate)}${s.carry[mate.id] ? `\n随身：${dump(s.carry[mate.id])}` : ''}`);
  const rule = rules.find(r => norm(r.id) === n || norm(r.name) === n);
  if (rule) return ruleText(rule);
  if (n === '规则') return rules.map(ruleText).join('\n') || '玩家还没有见过规则。';
  const clue = clues.find(x => norm(x.id) === n || norm(x.name) === n);
  if (clue) return `【线索·${clue.name ?? clue.id}】${clue.text.trim()}${clue.gm ? `（主持：${clue.gm}）` : ''}`;
  const truth = truths.find(x => norm(x.id) === n);
  if (truth) return truthCard(truth);
  const track = tracks.find(x => norm(x.id) === n);
  if (track) return trackCard(track);
  const ending = endings.find(x => norm(x.id) === n || norm(x.name) === n);
  if (ending) return endingCard(ending);
  const memory = memories.find(x => norm(x.id) === n || norm(x.name) === n || norm(x.name).includes(n));
  if (memory) return memoryCard(memory);
  const sold = goods();
  if (sold) return sold;
  // anything else: search what has been handed over
  const corpus: Array<[string, string]> = [
    ...s.seen.filter(id => place(m, id)).map(id => [`地点·${id}`, placeText(id)] as [string, string]),
    ...people.map(id => [`人物·${id}`, card(id)] as [string, string]),
    ...rules.map(r => [`规则·${r.id}`, ruleText(r)] as [string, string]),
    ...clues.map(c => [`线索·${c.name ?? c.id}`, c.text] as [string, string]),
    ...truths.map(x => [`真相·${x.id}`, x.text] as [string, string]),
    ...endings.map(x => [`结局·${x.id}`, endingCard(x)] as [string, string]),
  ];
  const hits = corpus.flatMap(([k, text]) => text.split('\n').filter(l => norm(l).includes(n)).map(l => `${k}：${l.trim()}`)).slice(0, 15);
  if (hits.length) return cap(`在交给你的资料里找到「${t}」：\n${hits.join('\n')}`);
  const items = asList(s.carry[YOU]?.items).filter(h => norm(h.id).includes(n));
  if (items.length) return `玩家身上的${items.map(h => `${h.id}×${h.qty}${h.note ? `（${h.note}）` : ''}`).join('、')}。资料里没有更多。`;
  return notFound;
}
