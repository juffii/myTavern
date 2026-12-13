/** The example card 骇夜: its rules engine, run on the card's own data (examples/haiye/worldbooks/骇夜/资料). */
import fs from 'node:fs';
import path from 'node:path';
import * as YAML from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseData, type GameData } from '../examples/haiye/src/data';
import { Engine, YOU } from '../examples/haiye/src/engine';
import { emptyState, type GameState, type PlayerProfile } from '../examples/haiye/src/state';
import { directorMacro, rolesMacro, stateMacro } from '../examples/haiye/src/text';
import { lookup, makeTools } from '../examples/haiye/src/tools';

const dir = path.resolve(__dirname, '../examples/haiye/worldbooks/骇夜/资料');
const data: GameData = parseData(
  fs.readdirSync(dir).map(f => ({ name: f, content: fs.readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '') })),
  YAML.parse,
);
const shao = data.roles.presets[0];
const profile: PlayerProfile = { preset: '邵澜', name: '邵澜', gender: '男', age: shao.age!, look: shao.look!, job: shao.job!, before: shao.before!, attributes: shao.attributes, specialties: shao.specialties, number: shao.number, brand: shao.brand, room: shao.room };

function start(): GameState {
  const s = emptyState();
  new Engine(data, s).createCharacter(profile);
  return s;
}
const run = (s: GameState, f: (e: Engine) => void) => { const e = new Engine(data, s); f(e); return e; };
/** as a tool call does: the engine also hands the GM what has come into play */
const gm = (s: GameState, f: (e: Engine) => void) => { const e = new Engine(data, s, true); f(e); return e; };

afterEach(() => { vi.restoreAllMocks(); });

describe('食人魔之夜', () => {
  it('starts at 03:58 with everyone where the data puts them', () => {
    const s = start();
    expect(s.module).toBe('食人魔之夜');
    expect(s.time).toBe(3 * 60 + 58);
    expect(s.loop).toEqual({ n: 1, lives: 4 });
    expect(s.people[YOU].place).toBe('客厅');
    expect(s.people['蒋明燃'].place).toBe('次卧');
    expect(s.people['素霞'].place).toBe('卫生间');
    expect(s.people['李诚远'].place).toBe('门外');
    expect(s.fired['滴答']).toBe(238);
  });

  it('the owl calls at 04:00 and the routines move the two of them', () => {
    const s = start();
    const e = run(s, x => x.apply({ minutes: 2 }));
    expect(e.result()).toContain('游戏开始！游戏开始！');
    expect(s.people['素霞'].place).toBe('厨房');
    expect(s.people['李诚远'].place).toBe('楼外');
  });

  it('a held husband stays put and the door does not click', () => {
    const s = start();
    const e = run(s, x => x.apply({ flags: { 李诚远被制住: true }, minutes: 3 }));
    expect(e.result()).not.toContain('游戏开始');
    expect(s.people['李诚远'].place).toBe('门外');
  });

  it('looking finds clues; the carved rule depends on the loop', () => {
    const s = start();
    let e = run(s, x => x.apply({ move: '次卧', look: '书桌下垃圾桶' }));
    expect(e.result()).toContain('王哥在我家的冰箱里');
    expect(s.clues).toContain('日记纸团');
    e = run(s, x => x.apply({ move: '客厅', look: '沙发' }));
    expect(e.result()).toContain('「规则」');
    expect(e.result()).not.toContain('迷雾');
  });

  it('the stairwell kills, and when every player is dead the module starts over, told as what one wakes up to', () => {
    const s = start();
    let e = run(s, x => x.apply({ look: '灵堂' }));
    expect(e.result()).toContain('里面游着四条红色小金鱼');
    e = run(s, x => x.apply({ move: '楼梯间' }));
    expect(e.result()).toContain('【死亡】邵澜');
    expect(s.loop!.n).toBe(1);
    run(s, x => x.apply({ move: '次卧' })); // the dead cannot move
    run(s, x => x.apply({ look: '书桌下垃圾桶' }));
    e = run(s, x => x.apply({ people: [{ id: '蒋明燃', alive: false }, { id: '饼叔', alive: false }] }));
    expect(e.result()).toContain('你猛地吸进一口气');
    expect(e.result()).toContain('刻痕的味道');
    expect(e.result()).toContain('游着三条红色小金鱼');
    expect(e.result()).not.toMatch(/循环|条命|重置/);
    expect(s.loop).toEqual({ n: 2, lives: 3 });
    expect(s.time).toBe(238);
    expect(s.people[YOU]).toMatchObject({ alive: true, place: '客厅' });
    e = run(s, x => x.apply({ look: '沙发' }));
    expect(e.result()).toContain('未走进迷雾深处的人');
  });

  it('the fourth death of everyone is the end', () => {
    const s = start();
    for (let i = 0; i < 4; i++) run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    expect(s.phase).toBe('dead');
  });

  it('the police come ten minutes after the call, the fake one a minute before them', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 已报警: true } }));
    let e = run(s, x => x.apply({ minutes: 10 }));
    expect(e.result()).toContain('警笛');
    e = run(s, x => x.apply({ minutes: 1 }));
    expect(e.result()).toContain('警察，开门！');
    e = run(s, x => x.apply({ minutes: 8 }));
    expect(e.result()).toContain('十三楼发现异常');
  });

  it('the locked door stops the way out', () => {
    const s = start();
    const e = run(s, x => x.apply({ flags: { 防盗门: '锁' }, move: '走廊' }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('防盗门锁着');
  });

  it('an ending not handed over yet is refused to the GM', () => {
    const s = start();
    const e = gm(s, x => x.apply({ end: '再见素霞' }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('还没有结局交给你');
    expect(s.module).toBe('食人魔之夜');
  });

  it('the farewell pays the base and the memory, then the building', () => {
    const s = start();
    const e = run(s, x => x.apply({ end: '再见素霞' }));
    expect(e.result()).toContain('共10500元');
    expect(s.module).toBe('大楼');
    expect(s.carry[YOU]).toMatchObject({ money: 10500, income: 10500, memories: ['素霞的怀表'], number: 'VIII', room: '802' });
    expect(s.carry['蒋明燃'].money).toBe(500);
    expect(s.settlement).toMatchObject({ total: 10500, shown: false });
    expect(s.people[YOU].place).toBe('电梯口');
    expect(s.people['801的女人'].alive).toBe(false);
  });
});

describe('大楼 and 溟神祭', () => {
  function inHub(): GameState {
    const s = start();
    run(s, x => x.apply({ end: '等到警察' }));
    return s;
  }

  it('the vending machine is in the rooms; buying spends the balance; a meal clears hunger', () => {
    const s = inHub();
    let e = run(s, x => x.apply({ buy: [{ item: '三明治' }] }));
    expect(e.refused).toBe(true);
    e = run(s, x => x.apply({ move: '802', buy: [{ item: '三明治', qty: 2 }, { item: '匕首' }] }));
    expect(e.result()).toContain('经过8楼走廊');
    expect(s.carry[YOU].money).toBe(500 - 50 - 300);
    run(s, x => x.apply({ minutes: 60 * 30 }));
    expect(new Engine(data, s).hunger(YOU)).toBeGreaterThanOrEqual(2);
    run(s, x => x.apply({ eat: ['你'] }));
    expect(new Engine(data, s).hunger(YOU)).toBe(0);
    expect(s.carry[YOU].items.find(h => h.id === '三明治')!.qty).toBe(1);
  });

  it('the stairs go up and down, the 50th floor needs the income', () => {
    const s = inHub();
    let e = run(s, x => x.apply({ move: '1楼大厅' }));
    expect(e.result()).toContain('到了1楼大厅');
    e = run(s, x => x.apply({ move: '50楼门禁' }));
    expect(e.refused).toBe(true);
  });

  it('the elevator leads to 溟神祭, weapons stay behind, the building waits', () => {
    const s = inHub();
    run(s, x => x.apply({ move: '802', buy: [{ item: '匕首' }, { item: '压缩饼干' }] }));
    let e = run(s, x => x.apply({ enter: 'next' }));
    expect(e.refused).toBe(true);
    run(s, x => x.apply({ move: '电梯口' }));
    e = run(s, x => x.apply({ enter: 'next' }));
    expect(s.module).toBe('溟神祭');
    expect(e.result()).toContain('神在深处注视');
    expect(s.people[YOU].place).toBe('山路');
    expect(s.people['徐佳蔚'].place).toBe('山路');
    expect(s.carry[YOU].items.map(h => h.id)).toEqual(['压缩饼干']);
    expect(s.hub?.people['蒋明燃']).toBeTruthy();
    expect(s.history.streak).toBe(1);
  });

  it('meters count what people take in and tell only the steps reached, never the number', () => {
    const s = inHub();
    run(s, x => x.apply({ enter: 'next' }));
    let e = run(s, x => x.apply({ expose: [{ what: '腥茶' }] }));
    expect(e.result()).toBe('');
    e = run(s, x => x.apply({ expose: [{ what: '一碗海鲜米粉' }] }));
    expect(e.result()).toBe('【邵澜】话变少，发呆，缩在角落，谁搭话都不理。');
    e = run(s, x => x.apply({ expose: [{ who: '你', what: '卫生站的药膏' }] }));
    expect(e.result()).toContain('嘴里哼着一首调子古怪的歌');
    expect(e.result()).toContain('瞳孔散得很大');
    expect(e.result()).not.toMatch(/\d|鱼苗/);
    expect(s.people[YOU].tracks).toEqual({ 鱼苗: 6 });
    // past the fourth step it grows by itself, one every twelve hours
    run(s, x => x.apply({ minutes: 12 * 60 }));
    expect(s.people[YOU].tracks!.鱼苗).toBe(7);
    // the song passes 徐家人 by, silently
    e = run(s, x => x.apply({ expose: [{ who: '徐佳蔚', what: '村民合唱' }] }));
    expect(e.result()).toBe('');
    expect(s.people['徐佳蔚'].tracks).toBeUndefined();
    expect(stateMacro(data, s)).toContain('样子：瞳孔散得很大');
  });

  it('a back-to-back game doubles the pay and tells the hidden rule', () => {
    const s = inHub();
    run(s, x => x.apply({ enter: 'next' }));
    run(s, x => x.apply({ end: '逃到深海' }));
    expect(s.carry[YOU].money).toBe(500 + 5000);
    expect(s.module).toBe('大楼');
    run(s, x => x.apply({ move: '电梯口' }));
    run(s, x => x.apply({ enter: 'next' }));
    expect(s.module).toBe('即兴');
    const e = run(s, x => x.apply({ move: '仓库', end: '通关' }));
    expect(e.result()).toContain('×2');
    expect(e.result()).toContain('【隐藏规则】');
  });

  it('the player dying outside a loop ends the game', () => {
    const s = inHub();
    run(s, x => x.apply({ enter: 'next' }));
    run(s, x => x.apply({ people: [{ id: '你', wound: 4 }] }));
    expect(s.phase).toBe('dead');
  });
});

describe('what the panels show', () => {
  it('the record keeps what happened to the player, by kind, in order', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 2 }));
    run(s, x => x.apply({ move: '次卧', look: '书桌抽屉' }));
    const kinds = [...s.log].reverse().map(l => `${l.kind}:${l.text}`);
    expect(kinds.slice(0, 2)).toEqual(['进入:审核副本：食人魔之夜', '事件:“滴答，滴答。”是水声。']);
    expect(kinds.indexOf('到达:次卧')).toBeLessThan(kinds.indexOf('见到:大个子'));
    expect(kinds).toContain('线索:剪报');
    expect(s.log.every(l => l.m === '审核副本：食人魔之夜')).toBe(true);
  });

  it('someone is called by what the player calls them until the name is learned', () => {
    const s = start();
    s.people['素霞'].place = '客厅';
    const e = run(s, x => x.apply({ minutes: 1 }));
    expect(e.shown('素霞')).toBe('厨房里的女人');
    expect(s.people['素霞'].met).toBe(true);
    expect(s.log.some(l => l.kind === '见到' && l.text === '厨房里的女人')).toBe(true);
    run(s, x => x.apply({ people: [{ id: '素霞', named: true, saw: '从卫生间出来，在沙发前停了几秒。' }] }));
    expect(run(s, () => {}).shown('素霞')).toBe('素霞');
    expect(s.people['素霞'].notes).toEqual([{ t: '03:59', text: '从卫生间出来，在沙发前停了几秒。' }]);
  });

  it('the engine keeps where each person was last seen', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧' }));
    expect(s.people['蒋明燃'].last).toEqual({ place: '次卧', t: '03:58' });
    run(s, x => x.apply({ minutes: 3 }));
    expect(s.people['蒋明燃'].last).toEqual({ place: '次卧', t: '04:01' });
    expect(s.people['饼叔'].last).toBeUndefined();
  });

  it('clues and rules remember where they were found, things looked at are kept', () => {
    const s = start();
    run(s, x => x.apply({ look: '沙发' }));
    run(s, x => x.apply({ move: '次卧', look: '书桌抽屉' }));
    expect(s.found!['报纸']).toEqual({ at: '次卧·书桌抽屉', t: '03:58' });
    expect(s.found!['规则:R0']).toEqual({ at: '客厅·沙发', t: '03:58' });
    expect(s.looked).toEqual(['客厅/沙发', '次卧/书桌抽屉']);
  });

  it('a carried thing has its description, where and when it was taken, and the clue it carries', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 4, take: [{ item: '怀表' }] }));
    const h = s.carry[YOU].items.find(i => i.id === '怀表')!;
    expect(h.got).toBe('客厅　04:02');
    expect(s.clues).toContain('怀表');
    expect(data.modules['食人魔之夜'].items!.find(i => i.id === '斩骨刀')!.desc).toContain('刀背');
  });

  it('a finished module is kept with its ending and pay', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 李诚远被制住: true } }));
    run(s, x => x.apply({ end: '再见素霞' }));
    expect(s.history.runs).toEqual([{ title: '审核副本：食人魔之夜', ending: '再见素霞', total: expect.any(Number), memory: expect.any(String) }]);
  });
});

describe('checks', () => {
  it('rolls 2d6 + attribute and pays the declared cost on a failure', () => {
    const s = start();
    vi.spyOn(Math, 'random').mockReturnValue(0); // two ones
    const e = run(s, x => x.check({ action: '冲过客厅', attribute: '身手', difficulty: '困难', cost: { wound: 2, text: '被她抓住' } }));
    expect(e.result()).toContain('2d6[1,1] 身手1 困难-1 → 2：失败');
    expect(s.people[YOU].wound).toBe(2);
    expect(s.log.slice(0, 2).map(l => l.kind)).toEqual(['受伤', '判定']);
    expect(s.log[1]).toMatchObject({ text: '邵澜·冲过客厅（身手）', dice: [1, 1], result: '失败', total: 2 });
  });

  it('a success costs nothing', () => {
    const s = start();
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // two sixes
    run(s, x => x.check({ action: '翻窗', attribute: '智力', cost: { die: true } }));
    expect(s.people[YOU].alive).toBe(true);
  });
});

describe('what the model reads', () => {
  it('the director gives only what is known at the start: no truths, rules, endings or people', () => {
    const fresh = emptyState();
    expect(stateMacro(data, fresh)).toContain('建角色');
    expect(directorMacro(data, fresh)).toBe('');
    const s = start();
    expect(rolesMacro(data, s)).toContain('<玩家角色>');
    expect(rolesMacro(data, s)).toContain('蒋明燃');
    const d = directorMacro(data, s);
    expect(d).toContain('<副本·审核副本：食人魔之夜>');
    expect(d).toContain('客厅');
    for (const secret of ['李诚远', '棉花', '再见素霞', '怀表', '金鱼', '猫头鹰', '真相', '迷雾', '素霞']) expect(d).not.toContain(secret);
  });

  it('this moment shows the time and place, not the loop or the names of coming events', () => {
    const s = start();
    const now = stateMacro(data, s);
    expect(now).toContain('03:58');
    expect(now).toContain('定时事件将在 04:00 发生');
    expect(now).not.toMatch(/循环|条命|猫头鹰/);
    expect(now).toMatch(/隔壁（玩家不一定知道）：.*【卫生间】素霞/);
    expect(now).not.toContain('李诚远'); // outside, two rooms away
    expect(now).toContain('有新的主持资料还没交给你');
  });

  it('the first tool call hands over where the player is and who is in play from the start', () => {
    const s = start();
    const e = gm(s, x => x.apply({ minutes: 0 }));
    const out = e.result();
    expect(out).toContain('【客厅】老房子');
    expect(out).toContain('【主持资料·人物·素霞】');
    expect(out).toContain('【主持资料·人物·饼叔】');
    expect(out).toContain('药方口诀「'); // what 饼叔 knows comes with him
    expect(out).not.toContain('李诚远');
    expect(out).not.toContain('棉花');
    expect(stateMacro(data, s)).not.toContain('有新的主持资料还没交给你');
    // each piece once
    expect(gm(s, x => x.apply({ minutes: 0 })).result()).not.toContain('【主持资料');
  });

  it('a person comes into play where the player meets them; their later parts and the endings when the time comes', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 0 }));
    let e = gm(s, x => x.apply({ move: '门外' }));
    expect(e.result()).toContain('【主持资料·人物·李诚远】');
    expect(e.result()).toContain('「李诚远被制住」：');
    expect(e.result()).toContain('【主持资料·人物·素霞·补充】'); // her reactions to him
    expect(e.result()).not.toContain('棉花');
    expect(e.result()).not.toContain('【主持资料·结局');
    e = gm(s, x => x.apply({ flags: { 李诚远被制住: true } }));
    expect(e.result()).toContain('【主持资料·真相·素霞和李诚远】');
    expect(e.result()).toContain('【主持资料·结局·再见素霞】');
    expect(e.result()).not.toContain('活到警察上门');
    expect(stateMacro(data, s)).toContain('李诚远被制住=true');
  });

  it('the police come into play with the number to call, not with the phone', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 0 }));
    let e = gm(s, x => x.apply({ look: '茶几' }));
    expect(e.result()).toContain('【线索·红色座机】');
    expect(e.result()).not.toContain('报纸');
    expect(e.result()).not.toContain('【主持资料·人物·警察】');
    e = gm(s, x => x.apply({ move: '次卧', look: '书桌抽屉' }));
    expect(e.result()).toContain('【主持资料·人物·警察】');
    expect(e.result()).toContain('「已报警」：');
  });

  it('an event brings in whom it moves', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 3 })); // past 04:00: he has left
    const e = gm(s, x => x.apply({ flags: { 已报警: true }, minutes: 11 }));
    expect(e.result()).toContain('警察，开门！');
    expect(e.result()).toContain('【主持资料·人物·李诚远】');
    expect(e.result()).toContain('【主持资料·结局·活到警察上门】');
    expect(s.people['李诚远'].place).toBe('门外');
  });

  it('the companions know what they saw with the player and what they were told', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧', look: '书桌抽屉' }));
    expect(s.people['蒋明燃'].knows).toEqual(['报纸', '账本']);
    expect(s.people['饼叔'].knows).toEqual(['药方口诀']);
    run(s, x => x.apply({ people: [{ id: '饼叔', learn: ['报纸'] }] }));
    expect(s.people['饼叔'].knows).toContain('报纸');
    const now = stateMacro(data, s);
    expect(now).toContain('蒋明燃（玩家还不知道名字，称呼「大个子」）｜知道：剪报、牛皮账本');
    // what they know survives the start over
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    expect(s.people['蒋明燃'].knows).toEqual(['报纸', '账本']);
  });

  it('the director shows the building after the first dungeon', () => {
    const s = start();
    run(s, e => e.end('再见素霞'));
    expect(directorMacro(data, s)).toContain('<大楼·幸福小区7号楼>');
    expect(directorMacro(data, s)).not.toContain('溟神祭');
    expect(stateMacro(data, s)).toContain('编号VIII（后颈大椎），住802');
  });

  it('lookup gives what was handed over, and the people standing near; nothing else', () => {
    const s = start();
    expect(lookup(data, s)).toContain('能查');
    expect(lookup(data, s, '地图')).toContain('客厅');
    expect(lookup(data, s, '厨房')).toContain('还没去过');
    expect(lookup(data, s, '素霞')).toContain('【主持资料·人物·素霞】'); // next door
    expect(lookup(data, s, '李诚远')).toContain('没有查到');
    expect(lookup(data, s, '再见素霞')).toContain('没有查到');
    expect(lookup(data, s, '棉花')).toContain('没有查到');
    expect(lookup(data, s, '矿泉水')).toContain('【商品】矿泉水');
    expect(lookup(data, s, '溟神祭')).toContain('没有查到');
    gm(s, x => x.apply({ move: '门外' }));
    expect(lookup(data, s, '李诚远')).toContain('此刻');
  });

  it('the tools run on a store, hand over the GM data, and save only what the engine did', async () => {
    let saved: GameState | undefined = start();
    const tools = makeTools({ data: async () => data, load: () => structuredClone(saved), save: async s => { saved = s; } });
    const update = tools.find(t => t.name === 'update')!;
    const text = String(await update.action({ minutes: 2 }));
    expect(text).toContain('游戏开始！游戏开始！');
    expect(text).toContain('【主持资料·人物·素霞】');
    expect(saved!.time).toBe(240);
    expect(saved!.known).toContain('人:素霞');
    const ask = tools.find(t => t.name === 'ask')!;
    expect(String(await ask.action({ question: '?', options: ['a', 'b'] }))).toContain('弹不出');
  });
});
