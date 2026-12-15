/** The example card 骇夜: its rules engine, run on the card's own data (examples/haiye/worldbooks/骇夜/资料). */
import fs from 'node:fs';
import path from 'node:path';
import * as YAML from 'yaml';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseData, type GameData } from '../examples/haiye/src/data';
import { Engine, YOU, type WorldChange } from '../examples/haiye/src/engine';
import { emptyState, upgrade, VAR, type GameState, type PlayerProfile } from '../examples/haiye/src/state';
import { callLine, callMessage } from '../examples/haiye/src/calls';
import { diff, plan, redo, undo, type Change } from '../examples/haiye/src/history';
import { worldReply, worldToolChoice } from '../examples/haiye/src/st';
import { directorMacro, rolesMacro, stateMacro } from '../examples/haiye/src/text';
import { lookup, makeTools } from '../examples/haiye/src/tools';
import { calc, exprsOf, treeOf } from '../examples/haiye/src/tree';
import { applySummary, newLog, presetMessages, presetParams, turnInput, worldChat, type PresetData, type WireMessage, type WorldAsk, type WorldLog } from '../examples/haiye/src/world';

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
/** 食人魔之夜 the way it ends: the police called with the door number, in through the door 12 minutes on, the survivors carried out 5 after */
const police = (x: Engine) => x.apply({ flags: { 已报警: true, 报了门牌: true }, minutes: 17 });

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
    expect(s.people['李诚远'].place).toBe('玄关');
    expect(s.fired['滴答']).toBe(238);
  });

  it('the owl calls at 04:00 and the routines move the two of them', () => {
    const s = start();
    const e = run(s, x => x.apply({ minutes: 2 }));
    expect(e.result()).toContain('游戏开始！游戏开始！');
    expect(s.people['素霞'].place).toBe('厨房');
    expect(s.people['李诚远'].place).toBe('楼外');
  });

  it('a held husband stays put and the door does not click; the owl calls all the same', () => {
    const s = start();
    const e = run(s, x => x.apply({ flags: { 李诚远被制住: true }, minutes: 3 }));
    expect(e.result()).toContain('游戏开始');
    expect(e.result()).not.toContain('咔哒');
    expect(s.people['李诚远'].place).toBe('玄关');
  });

  it('looking finds clues; the carved rule depends on the loop', () => {
    const s = start();
    let e = run(s, x => x.apply({ move: '次卧', look: '书桌下垃圾桶' }));
    expect(e.result()).toContain('里面有：日记纸团');
    e = run(s, x => x.apply({ look: '日记纸团' }));
    expect(e.result()).toContain('王哥在我家的冰箱里');
    expect(s.clues).toContain('日记纸团');
    e = run(s, x => x.apply({ move: '客厅', look: '沙发' }));
    expect(e.result()).toContain('「规则」');
    expect(e.result()).not.toContain('迷雾');
  });

  it('the stairwell kills; the GM writes the death, then in the same reply settles the others off the page, and the loop starts over', () => {
    const s = start();
    let e = run(s, x => x.apply({ look: '灵堂' }));
    expect(e.result()).toContain('里面游着四条红色小金鱼');
    e = run(s, x => x.apply({ move: '楼梯间', minutes: 5, look: '书桌下垃圾桶' }));
    expect(e.result()).toContain('【死亡】邵澜');
    expect(e.result()).not.toContain('到了楼梯间'); // a death where the move was going ends it there
    expect(e.result()).not.toContain('王哥在我家的冰箱里'); // the rest of the call was never done
    expect(s.time).toBe(238);
    expect(s.loop!.n).toBe(1);
    // the others live: decide what becomes of them first, then write the death and what the tools report
    expect(e.result()).toContain('【等待】邵澜死了，还活着的玩家：蒋明燃、饼叔。玩家看不到死后的事');
    expect(e.result()).toContain('直到工具不再提醒你推进。');
    expect(e.result()).not.toMatch(/又醒|重新醒|醒过来|会醒|重来/); // nothing said before tells the GM the player will wake
    expect(s.phase).toBe('play');
    expect(e.waiting).toBe(true);
    expect(stateMacro(data, s)).toContain('邵澜已经死了，还活着的玩家：蒋明燃、饼叔。玩家看不到死后的事');
    expect(run(s, x => x.apply({ move: '次卧' })).refused).toBe(true); // the dead cannot move
    // an off-page step that settles nothing is answered with a reminder to go on
    e = run(s, x => x.apply({ minutes: 10, people: [{ id: '蒋明燃', alive: false }] }));
    expect(e.result()).toContain('（提示：邵澜已经死了，还活着的玩家：饼叔。接着用变动推进');
    expect(e.result()).not.toMatch(/又醒|重新醒|醒过来|会醒|重来/);
    expect(e.result()).not.toContain('【等待】');
    e = run(s, x => x.apply({ minutes: 5, people: [{ id: '饼叔', alive: false }] }));
    // every player is dead: the result is only the situation the player is in now, nothing about starting over
    expect(e.result()).toMatch(/【死亡】饼叔死了。\n邵澜死去的那一刻还没写的话，先写它[^\n]*\n【03:58】你猛地吸进一口气/);
    expect(e.result()).not.toMatch(/【醒来】|重来|复活|重新开始/);
    expect(e.result()).toContain('刻痕的味道');
    expect(e.result()).toContain('游着三条红色小金鱼');
    expect(e.result()).not.toMatch(/循环|条命|重置/);
    expect(s.loop).toEqual({ n: 2, lives: 3 });
    expect(s.time).toBe(238);
    expect(s.people[YOU]).toMatchObject({ alive: true, place: '客厅' });
    e = run(s, x => x.apply({ look: '沙发' }));
    expect(e.result()).toContain('未走进迷雾深处的人');
  });

  it('with the player dead, the time passes before the others die, and the record leaves their deaths out', () => {
    const s = start();
    run(s, x => x.apply({ move: '楼梯间' }));
    run(s, x => x.apply({ minutes: 20, people: [{ id: '蒋明燃', alive: false }] }));
    expect(s.time).toBe(258);
    expect(s.log.some(l => l.kind === '死亡' && l.text.includes('大个子'))).toBe(false);
    expect(s.log.some(l => l.kind === '死亡' && l.text.includes('邵澜'))).toBe(true);
  });

  it('dead while others live, the police coming in for them checks the player out, who does not wake again', () => {
    const s = start();
    run(s, x => x.apply({ move: '楼梯间' }));
    const e = run(s, police);
    expect(s.phase).toBe('dead');
    expect(e.result()).toContain('【退房】故事到此结束，别的玩家怎样不写进故事。邵澜死去的那一刻还没写的话，先写它；最后另起一段，只写「这一次，再也没有醒来。」');
  });

  it('everyone dying at once: the deaths, then the situation the player wakes up to; the fourth time is the end', () => {
    const s = start();
    const all = () => run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    for (let i = 0; i < 3; i++) {
      const r = all().result();
      expect(r).toContain('【死亡】邵澜死了。');
      expect(r).toContain('你猛地吸进一口气');
      expect(r).not.toMatch(/【醒来】|【等待】|重来/);
    }
    expect(s.loop).toEqual({ n: 4, lives: 1 });
    const e = all();
    expect(s.phase).toBe('dead');
    expect(s.loop!.lives).toBe(0);
    expect(e.result()).toContain('写下他死去的那一刻，最后一句写「这一次，再也没有醒来。」');
    expect(run(s, x => x.apply({ minutes: 1 })).result()).toContain('故事结束');
  });

  it('on the last waking the player\'s death ends the game at once: nobody waits for what becomes of the others', () => {
    const s = start();
    s.loop = { n: 4, lives: 1 };
    const e = run(s, x => x.apply({ people: [{ id: '你', alive: false }] }));
    expect(s.phase).toBe('dead');
    expect(e.waiting).toBe(false); // the world is not asked to run the rest
    expect(s.people['饼叔'].alive).toBe(true);
    expect(e.result()).toContain('写下他死去的那一刻，最后一句写「这一次，再也没有醒来。」');
    expect(e.result()).not.toContain('【等待】');
  });

  it('with the player dead, the others keep to the map: no way out but an ending, the stairwell kills, the dead stay dead', () => {
    const s = start();
    run(s, x => x.apply({ move: '楼梯间' }));
    let e = run(s, x => x.apply({ people: [{ id: '饼叔', place: '不在场', doing: '坐电梯走了' }] }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('饼叔是玩家，离不开这里');
    expect(s.people['饼叔'].place).toBe('主卧');
    e = run(s, x => x.apply({ people: [{ id: '李诚远', alive: false }] }));
    e = run(s, x => x.apply({ people: [{ id: '李诚远', alive: true }] }));
    expect(e.result()).toContain('死人不会再活过来');
    expect(s.people['李诚远'].alive).toBe(false);
    e = run(s, x => x.apply({ people: [{ id: '蒋明燃', place: '楼梯间' }] }));
    expect(e.result()).toContain('【死亡】蒋明燃死在楼梯间。');
    e = run(s, x => x.apply({ people: [{ id: '饼叔', place: '楼梯间' }] }));
    expect(e.result()).toContain('你猛地吸进一口气'); // the last of them: the module starts over
  });

  it('the stairwell kills only the players: 李诚远 coming home through it lives', () => {
    const s = start();
    gm(s, e => e.applyWorld({ people: [{ id: '李诚远', place: '楼梯间' }, { id: '蒋明燃', place: '楼梯间' }] }));
    expect(s.people['李诚远'].alive).toBe(true);
    expect(s.people['李诚远'].place).toBe('楼梯间');
    expect(s.people['蒋明燃'].alive).toBe(false);
  });

  it('dead, the player perceives nothing more: what happens meanwhile is not in their record', () => {
    const s = start();
    run(s, x => x.apply({ people: [{ id: '你', alive: false }] }));
    expect(s.log[0]).toMatchObject({ kind: '死亡' });
    const lines = s.log.length;
    // the owl calls at 04:00 while the others are played on, someone is hurt, a clue turns up: none of it recorded
    const e = run(s, x => x.apply({ minutes: 3, people: [{ id: '蒋明燃', damage: 30 }] }));
    expect(e.result()).toContain('游戏开始！游戏开始！');
    expect(s.log).toHaveLength(lines);
  });

  it('a death in a check while others live waits for them too', () => {
    const s = start();
    vi.spyOn(Math, 'random').mockReturnValue(0.99); // a 100
    const e = run(s, x => x.check({ action: '翻出窗外', tree: [{ chance: '你.身手 - 40', then: { text: '翻过去了' } }, { then: { text: '摔了下去', die: true } }] }));
    expect(e.result()).toContain('【等待】');
    expect(s.loop!.n).toBe(1);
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

  it('the GM cannot write an ending: the engine carries them out', () => {
    const s = start();
    const e = gm(s, x => x.apply({ end: '再见素霞' }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('这个副本的结局不用你写');
    expect(s.module).toBe('食人魔之夜');
  });

  it('the police come in when they come; the ending is told when the survivors are carried out', () => {
    const s = start();
    let e = gm(s, x => x.apply({ flags: { 已报警: true, 报了门牌: true }, minutes: 13 }));
    expect(e.result()).toContain('报告！案发现场为1301！');
    expect(e.result()).toContain('端着枪冲进屋里');
    expect(e.result()).not.toMatch(/结局|活到警察上门/);
    e = gm(s, x => x.apply({ minutes: 3 }));
    expect(s.module).toBe('食人魔之夜'); // a dying player may still start the loop over
    e = gm(s, x => x.apply({ minutes: 1 }));
    expect(e.result()).toMatch(/抬上担架[\s\S]*【结局·活到警察上门】担架抬到门口时/);
    expect(s.module).toBe('大楼');
  });

  it('without the door number, the police name it when they come in', () => {
    const s = start();
    const e = run(s, x => x.apply({ flags: { 已报警: true }, minutes: 14 }));
    expect(e.result()).toContain('十三楼发现异常');
    expect(e.result()).toContain('报告！案发现场为1301！');
  });

  it('without the door number the police search floor by floor first', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 已报警: true }, minutes: 18 }));
    expect(s.module).toBe('食人魔之夜');
    run(s, x => x.apply({ minutes: 1 }));
    expect(s.module).toBe('大楼');
  });

  it('the memory of the farewell goes to whoever holds the watch', () => {
    const s = start();
    s.carry['蒋明燃'].items.push({ id: '怀表', qty: 1 });
    run(s, x => x.apply({ flags: { 李诚远告别: true } }));
    expect(s.carry[YOU].memories).toEqual([]);
    expect(s.carry['蒋明燃'].memories).toEqual(['素霞的怀表']);
  });

  it('the farewell pays the base and the memory, then the building', () => {
    const s = start();
    const e = run(s, x => x.apply({ flags: { 李诚远告别: true } }));
    expect(e.result()).toContain('共10500元');
    expect(s.module).toBe('大楼');
    expect(s.carry[YOU]).toMatchObject({ money: 10500, income: 10500, memories: ['素霞的怀表'], number: 'VIII', room: '802' });
    expect(s.carry['蒋明燃'].money).toBe(500);
    expect(s.settlement).toMatchObject({ total: 10500, shown: false });
    expect(s.people[YOU].place).toBe('电梯口');
    expect(s.people['801的女人'].alive).toBe(false);
  });
});

describe('acts', () => {
  it('dialling brings 素霞 from the kitchen to the phone: she attacks the caller there, and the call still went through', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 3 }));
    expect(s.people['素霞'].place).toBe('厨房');
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // a 51: he is not the one in ten who gets away
    const e = gm(s, x => x.apply({ acts: [{ act: '拨号', on: '红色座机', number: '8526 0110' }] }));
    expect(e.refused).toBe(false);
    expect(e.result()).toContain('【客厅】拨号的人还没离开电话');
    // what she does to the caller is her attack, counted as any other: the text does not tell it beforehand
    expect(e.result()).not.toContain('穿透');
    expect(e.result()).toContain('【客厅】素霞攻击邵澜：没有躲开。');
    expect(e.result()).toContain('【死亡】邵澜伤重死去。');
    expect(s.people[YOU].alive).toBe(false);
    expect(s.people['素霞'].place).toBe('客厅');
    // the task force was dialled: the call counts, though the caller died with no door number said
    expect(s.flags['已报警']).toBe(true);
    expect(s.flags['报了门牌']).toBe(false);
    expect(e.result()).toContain('已报警：false→true');
  });

  it('another number gets nobody on the line, and still brings her', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 3 }));
    const e = gm(s, x => x.apply({ acts: [{ act: '拨号', number: '110' }] }));
    expect(e.result()).toContain('【客厅】素霞攻击邵澜');
    expect(s.flags['已报警']).toBe(false);
    // nor does a dial with no number written
    const t = start();
    run(t, x => x.apply({ minutes: 3 }));
    gm(t, x => x.apply({ acts: [{ act: '拨号' }] }));
    expect(t.flags['已报警']).toBe(false);
  });

  it('the world\'s caller gets the task force on the line too, though she attacks him', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧', people: [{ id: '蒋明燃', place: '客厅' }], minutes: 3 }));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const e = gm(s, () => {});
    e.applyWorld({ acts: [{ act: '拨号', who: '蒋明燃', number: '85260110' }] } as WorldChange);
    expect(s.flags['已报警']).toBe(true);
    expect(e.came.join('\n')).toContain('已报警：false→true');
    expect(e.came.join('\n')).toContain('【客厅】素霞攻击蒋明燃');
  });

  it('a caller strong and quick enough may live through it: 蒋明燃 at the phone', () => {
    const s = start();
    run(s, x => x.apply({ people: [{ id: '蒋明燃', place: '客厅' }], minutes: 3 }));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let e = gm(s, x => x.apply({ acts: [{ act: '拨号', who: '蒋明燃' }] }));
    expect(e.result()).toContain('【客厅】素霞攻击蒋明燃：没有躲开。');
    expect(e.result()).toContain('蒋明燃：生命 100→20（重伤）。');
    expect(s.people['蒋明燃'].alive).toBe(true);
    expect(s.people['素霞'].place).toBe('客厅');
    // 15 in a hundred he gets out of her way
    s.people['蒋明燃'].life = undefined;
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
    e = gm(s, x => x.apply({ acts: [{ act: '拨号', who: '蒋明燃' }] }));
    expect(e.result()).toContain('【客厅】素霞攻击蒋明燃：被躲开了。');
    expect(s.people['蒋明燃'].life).toBeUndefined();
  });

  it('whoever dials is the one she attacks: 饼叔 at the phone, the player away', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧', people: [{ id: '饼叔', place: '客厅' }], minutes: 3 }));
    const e = gm(s, x => x.apply({ acts: [{ act: '拨号', who: '饼叔' }] }));
    expect(e.result()).toContain('【客厅】素霞攻击饼叔：没有躲开。');
    expect(e.result()).toContain('【死亡】饼叔伤重死去。');
    expect(s.people['饼叔'].alive).toBe(false);
    expect(s.people[YOU].alive).toBe(true);
  });

  it('with 李诚远 held the engine kills no one: the GM is told what she does then, and plays it', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 李诚远被制住: true }, minutes: 3 }));
    const e = gm(s, x => x.apply({ acts: [{ act: '拨号', number: '85260110' }] }));
    expect(e.refused).toBe(false);
    expect(e.result()).not.toContain('【死亡】');
    expect(s.flags['已报警']).toBe(true);
    expect(e.result()).toContain('（提示：按键声和说话声素霞都听得到');
    expect(e.result()).toContain('没见到，就照常对打电话的人下手');
    expect(s.people[YOU].alive).toBe(true);
    expect(s.people['素霞'].place).toBe('厨房');
  });

  it('shut out behind the chained door she cannot come: the chain is a door state that bars the way', () => {
    const s = start();
    run(s, x => x.apply({ move: '玄关', people: [{ id: '素霞', place: '门外' }], acts: [{ act: '挂上防盗链' }] }));
    expect(s.flags['防盗门']).toBe('挂链');
    expect(run(s, x => x.apply({ move: '走廊' })).result()).toContain('防盗门挂链着');
    const e = gm(s, x => x.apply({ move: '客厅', acts: [{ act: '拨号' }] }));
    expect(e.result()).not.toContain('【死亡】');
    expect(e.result()).toContain('门锁着进不来，就撞门');
    expect(s.people['素霞'].place).toBe('门外');
    // let in, she comes
    run(s, x => x.apply({ flags: { 防盗门: '关' } }));
    expect(gm(s, x => x.apply({ acts: [{ act: '拨号' }] })).result()).toContain('【死亡】邵澜伤重死去。');
  });

  it('looking tells what can be done there, never what comes of it; an act not there is refused', () => {
    const s = start();
    let e = gm(s, x => x.apply({ look: '红色座机' }));
    expect(e.result()).toContain('能做：拨号');
    expect(e.result()).not.toContain('穿透');
    e = gm(s, x => x.apply({ look: '沙发' }));
    expect(e.result()).toContain('能做：躲到沙发底下、摸地板上的刻痕');
    e = gm(s, x => x.apply({ acts: [{ act: '挂上防盗链' }] }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('没有「挂上防盗链」可做');
    // an act with nothing to it is taken, and nothing is said
    e = gm(s, x => x.apply({ acts: [{ act: '躲到沙发底下' }] }));
    expect(e.refused).toBe(false);
    expect(e.result()).toBe('');
  });

  it('the world\'s acts are carried out off the page: what comes of them is not told unless the player perceives it', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧', people: [{ id: '饼叔', place: '客厅' }], minutes: 3 }));
    const e = gm(s, () => {});
    const refused = e.applyWorld({ acts: [{ act: '拨号', who: '饼叔' }, { act: '拨号', who: '你' }] } as WorldChange);
    expect(refused).toEqual(['拨号：玩家不归你动。']);
    expect(s.people['饼叔'].alive).toBe(false);
    expect(s.people['素霞'].place).toBe('客厅');
    expect(e.result()).not.toContain('拨号的人');
    // the world is told what came of it
    expect(e.came.join('\n')).toContain('【客厅】拨号的人还没离开电话');
    expect(e.came.join('\n')).toContain('【客厅】素霞攻击饼叔：没有躲开。');
    expect(e.came.join('\n')).toContain('【死亡】饼叔伤重死去。');
  });

  it('jumping into the whirlpool ends 溟神祭 for the player; a companion who jumps does not end it', () => {
    const s = emptyState();
    new Engine(data, s).createCharacter({ ...profile, preset: undefined, name: '林晚', gender: '女' });
    run(s, police);
    run(s, x => x.apply({ move: '电梯口' }));
    run(s, x => x.apply({ enter: 'next' }));
    expect(s.module).toBe('溟神祭');
    s.people[YOU].place = '溟海交界';
    s.people['周屿'].place = '溟海交界';
    let e = gm(s, x => x.apply({ acts: [{ act: '跳进漩涡', who: '周屿' }] }));
    expect(e.result()).not.toContain('结局');
    expect(s.flags['玩家跳进漩涡']).toBe(false);
    e = gm(s, x => x.apply({ acts: [{ act: '跳进漩涡' }] }));
    expect(e.result()).toContain('【结局·');
    expect(s.module).toBe('大楼');
  });
});

describe('behaviors: the trees and the life', () => {
  /** 素霞 in the living room with the player */
  const withHer = () => { const s = start(); run(s, x => x.apply({ people: [{ id: '素霞', place: '客厅' }] })); return s; };

  it('an expression counts with both sides: brackets, max and min, comparisons, the wide marks of a Chinese keyboard', () => {
    const num = (side: string, name: string) => ({ 自己: { 体魄: 90, 身手: 50 }, 目标: { 体魄: 30, 身手: 45, 生命: 100 } } as Record<string, Record<string, number>>)[side]?.[name];
    expect(calc('(目标.身手 - 自己.身手) * 2', num)).toBe(-10);
    expect(calc('(自己.体魄 - 目标.体魄) * 5', num)).toBe(300);
    expect(calc('max(80 - 目标.体魄, 0) + min(1, 2) / 2', num)).toBe(50.5);
    expect(calc('（自己.体魄－目标.体魄）×5', num)).toBe(300);
    expect(calc('-目标.生命 + 2 * 3', num)).toBe(-94);
    expect(calc('目标.生命 >= 100', num)).toBe(1);
    expect(calc('目标.身手 > 自己.身手', num)).toBe(0);
    expect(calc(42, num)).toBe(42);
    expect(() => calc('目标.运气 * 2', num)).toThrow('没有这个数');
    expect(() => calc('(1 + 2', num)).toThrow();
    expect(() => calc('1 + ; 2', num)).toThrow();
    expect(() => calc('1 / 0', num)).toThrow('算不出数');
  });

  it('every tree of the data can be counted', () => {
    const num = () => 50;
    const trees = [
      ...Object.values(data.roles.actions ?? {}),
      ...Object.values(data.modules).flatMap(m => [
        ...m.cast.flatMap(c => Object.values(c.actions ?? {})),
        ...m.map.areas.flatMap(a => a.places).flatMap(p => p.things ?? []).flatMap(t => (t.acts ?? []).map(a => treeOf(typeof a === 'string' ? undefined : a.does))),
        ...(m.items ?? []).flatMap(i => (i.acts ?? []).map(a => treeOf(typeof a === 'string' ? undefined : a.does))),
      ]),
    ];
    expect(trees.length).toBeGreaterThan(3);
    for (const x of trees.flatMap(exprsOf)) expect(Number.isFinite(calc(x, num))).toBe(true);
    expect(data.roles.actions?.['攻击']).toBeDefined();
  });

  it('素霞 attacks the player: he gets away by how much quicker he is, and what he loses is by how much stronger she is', () => {
    const s = withHer();
    vi.spyOn(Math, 'random').mockReturnValue(0.1); // an 11
    const e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞', on: '你' }] }));
    expect(e.refused).toBe(false);
    // 身手 25 against her 20: five in a hundred; (80 − 20) × 2 is more than all his life
    expect(e.result()).toContain('【客厅】素霞攻击邵澜：没有躲开。');
    expect(e.result()).toContain('邵澜：生命 100→0。');
    expect(e.result()).toContain('【死亡】邵澜伤重死去。');
    expect(s.people[YOU].alive).toBe(false);
    expect(s.log.some(l => l.kind === '死亡')).toBe(true);
  });

  it('someone quicker may get away; someone stronger lives, hurt, and is the weaker for it', () => {
    const s = withHer();
    run(s, x => x.apply({ people: [{ id: '蒋明燃', place: '客厅' }] }));
    // 身手 35 against 20: 15 in a hundred
    vi.spyOn(Math, 'random').mockReturnValue(0.14); // a 15
    let e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞', on: '蒋明燃' }] }));
    expect(e.result()).toContain('【客厅】素霞攻击蒋明燃：被躲开了。');
    expect(s.people['蒋明燃'].life).toBeUndefined();
    vi.spyOn(Math, 'random').mockReturnValue(0.15); // a 16
    e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞', on: '蒋明燃' }] }));
    // (80 − 40) × 2
    expect(e.result()).toContain('【客厅】素霞攻击蒋明燃：没有躲开。');
    expect(e.result()).toContain('蒋明燃：生命 100→20（重伤）。');
    expect(s.people['蒋明燃'].alive).toBe(true);
    expect(e.wound('蒋明燃')).toMatchObject({ id: '重伤', factor: 0.6 });
    expect(e.attr('蒋明燃', '体魄')).toBe(24);
    expect(e.attr('蒋明燃', '身手')).toBe(21);
    expect(e.attr('蒋明燃', '感知')).toBe(25);
    // in the player's record, by what the player calls him
    expect(s.log[0]).toMatchObject({ kind: '受伤', text: '大个子：生命 100→20（重伤）' });
    // hurt, he is hardly quicker than she is, and weaker: one in a hundred he gets away, and the next one he does not live through
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞', on: '蒋明燃' }] }));
    expect(e.result()).toContain('蒋明燃：生命 20→0。');
    expect(s.people['蒋明燃'].alive).toBe(false);
  });

  it('anyone can attack, by the tree everyone has: an ordinary man does not hurt her', () => {
    const s = withHer();
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const e = gm(s, x => x.apply({ acts: [{ act: '攻击', on: '素霞' }] }));
    expect(e.refused).toBe(false);
    expect(e.result()).toContain('【客厅】邵澜攻击素霞：打中了。');
    expect(e.result()).toContain('素霞没有受伤。');
    expect(s.people['素霞'].life).toBeUndefined();
    expect(s.log[0]).toMatchObject({ kind: '攻击', text: '邵澜 → 穿红鞋的女人：打中了，没有受伤' });
    // 30 + (20 − 25) × 2: she gets out of the way of two in ten
    vi.spyOn(Math, 'random').mockReturnValue(0.19);
    expect(gm(s, x => x.apply({ acts: [{ act: '攻击', on: '素霞' }] })).result()).toContain('【客厅】邵澜攻击素霞：被躲开了。');
  });

  it('an action is on someone in the same place, alive, and not oneself', () => {
    const s = start();
    let e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞', on: '你' }] }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('素霞在卫生间，邵澜在客厅：不在同一个地方，攻击不到。');
    expect(s.people[YOU].alive).toBe(true);
    e = gm(s, x => x.apply({ acts: [{ act: '攻击', who: '素霞' }] }));
    expect(e.result()).toContain('素霞的「攻击」要写对谁做（on）。');
    e = gm(s, x => x.apply({ acts: [{ act: '攻击', on: '你' }] }));
    expect(e.result()).toContain('「攻击」是对别人做的。');
    e = gm(s, x => x.apply({ acts: [{ act: '攻击', on: '王五' }] }));
    expect(e.result()).toContain('没有「王五」这个人。');
  });

  it('life: lost and got back by the number, never above whole; how badly one is hurt comes of the share left', () => {
    const s = start();
    let e = gm(s, x => x.apply({ people: [{ id: '你', damage: 30 }] }));
    expect(e.result()).toContain('邵澜：生命 100→70（轻伤）。');
    expect(e.attr(YOU, '身手')).toBe(23); // 25 × 0.9
    e = gm(s, x => x.apply({ people: [{ id: '你', damage: 55 }] }));
    expect(e.result()).toContain('邵澜：生命 70→15（濒死）。');
    expect(e.attr(YOU, '身手')).toBe(3); // 25 × 0.1
    expect(stateMacro(data, s)).toContain('玩家（邵澜）：生命15/100（濒死）');
    e = gm(s, x => x.apply({ people: [{ id: '你', heal: 30 }] }));
    expect(e.result()).toContain('邵澜：生命 15→45（重伤）。');
    e = gm(s, x => x.apply({ people: [{ id: '你', heal: 500 }] }));
    expect(s.people[YOU].life).toBe(100);
    expect(e.wound(YOU)).toMatchObject({ n: 0, id: '无伤', factor: 1 });
    e = gm(s, x => x.apply({ people: [{ id: '你', damage: 100 }] }));
    expect(e.result()).toContain('【死亡】邵澜伤重死去。');
  });

  it('the GM is told a person can attack, never the numbers or the tree', () => {
    const s = withHer();
    const card = lookup(data, s, '素霞');
    expect(card).toContain('能对人做：攻击');
    expect(card).not.toContain('chance');
    expect(card).not.toContain('目标.');
    expect(card).not.toContain('90');
    expect(rolesMacro(data, s)).toContain('生命：满 100，归零就死。伤势看剩下的生命：无伤（全满） → 轻伤（剩 60% 以上，体魄和身手×0.9，疼，不大影响行动） → 重伤（剩 20% 以上，体魄和身手×0.6');
    expect(rolesMacro(data, s)).toContain('濒死（不到 20%，体魄和身手×0.1');
  });
});

describe('entities', () => {
  it('items lie on things, seen with the room; taken from here only; put down on the floor', () => {
    const s = start();
    let e = run(s, x => x.apply({ take: [{ item: '尖刀' }] }));
    expect(e.refused).toBe(true); // it is in the kitchen
    run(s, x => x.apply({ move: '厨房' }));
    e = run(s, () => {});
    expect(e.itemsIn('厨房')).toEqual(['斩骨刀', '尖刀', '剔骨刀', '食用油']);
    expect(e.describe('厨房')).toContain('看得到的东西：斩骨刀（在案板上）');
    e = run(s, x => x.apply({ take: [{ item: '尖刀' }] }));
    expect(e.refused).toBe(false);
    expect(e.carrying('尖刀')).toBe(true);
    expect(e.itemsIn('厨房')).not.toContain('尖刀');
    expect(s.looked).toContain('物:尖刀');
    run(s, x => x.apply({ move: '客厅', drop: [{ item: '尖刀' }] }));
    e = run(s, () => {});
    expect(e.itemsIn('客厅')).toContain('尖刀');
    expect(e.itemSpot('尖刀')).toBe('（在地上）');
  });

  it('the phone cannot be taken; a closed drawer shows its inside once opened; a new night puts all back', () => {
    const s = start();
    expect(run(s, x => x.apply({ take: [{ item: '红色座机' }] })).result()).toContain('红色座机拿不走');
    let e = run(s, x => x.apply({ move: '次卧', look: '书桌抽屉' }));
    expect(e.result()).toContain('关着，看不到里面');
    expect(e.itemsIn('次卧')).toEqual([]);
    e = run(s, x => x.apply({ open: '书桌抽屉' }));
    expect(e.result()).toContain('打开了书桌抽屉。里面有：剪报、牛皮账本');
    run(s, x => x.apply({ take: [{ item: '剪报' }] }));
    expect(s.clues).toContain('报纸');
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    e = run(s, () => {});
    expect(e.carrying('剪报')).toBe(false);
    expect(e.itemAt('剪报')).toEqual({ place: '次卧', thing: '书桌抽屉', how: 'in' });
    expect(s.opened).toBeUndefined();
  });

  it('a detail shows only when its condition holds: here, knowing herbs', () => {
    const s = start();
    let e = run(s, x => x.apply({ look: '中药纸袋' }));
    expect(e.result()).toContain('上面写着：柴胡');
    expect(e.result()).not.toContain('纸袋上的药材，认得中药');
    s.player!.specialties = ['认得中药'];
    e = run(s, x => x.apply({ look: '中药纸袋' }));
    expect(e.result()).toContain('纸袋上的药材，认得中药');
    expect(e.ok({ attr: { 智力: 40 } })).toBe(true);
    expect(e.ok({ attr: { 体魄: 35 } })).toBe(false);
    expect(e.ok({ flags: ['!已报警'] })).toBe(true);
    expect(e.ok({ carry: ['尖刀'] })).toBe(false);
  });
});

describe('what the player hears and reads', () => {
  it('sounds carry as far as they are loud, by where they come from, not by whom', () => {
    const s = start();
    let e = run(s, () => {});
    expect(e.heard()).toEqual([{ place: '卫生间', text: '滴答的水声' }]); // the rustling at the door is too soft
    expect(stateMacro(data, s)).toContain('玩家听得到（地图上也标着）：卫生间传来滴答的水声');
    e = run(s, x => x.apply({ minutes: 3 }));
    expect(e.heard()).toEqual([{ place: '厨房', text: '剁肉声' }]);
    // a new doing without a sound is quiet; the GM can give one
    run(s, x => x.apply({ people: [{ id: '素霞', doing: '停手，侧耳听' }] }));
    expect(run(s, () => {}).heard()).toEqual([]);
    run(s, x => x.apply({ people: [{ id: '素霞', doing: '把收音机拿进厨房', sound: '收音机里的老歌', loud: '响' }] }));
    expect(run(s, () => {}).heard()).toEqual([{ place: '厨房', text: '收音机里的老歌' }]);
  });

  it('the map draws the rooms in view and the people in them; a dark room next door stays fog', async () => {
    const { drawPlan, knownPlaces } = await import('../examples/haiye/src/ui/plan');
    const s = start();
    Object.assign(s.flags, { 厨房门: '开', 厨房灯: '开' });
    s.people['素霞'].place = '厨房';
    const e = new Engine(data, s);
    expect(knownPlaces(e, s).seen.has('厨房')).toBe(true);
    expect(knownPlaces(e, s).seen.has('玄关')).toBe(false); // dark: 李诚远 there is not seen
    const svg = drawPlan(e, s, { unit: 56 }).svg;
    expect(svg).toContain('<title>穿红鞋的女人</title>');
    expect(svg).not.toContain('穿夹克的男人');
    expect(s.seen).not.toContain('厨房'); // looked into, not been to
  });

  it('a sound heard once is marked where it came from, as far as it carries, and fades', async () => {
    const { drawPlan } = await import('../examples/haiye/src/ui/plan');
    const s = start();
    const e = gm(s, x => x.apply({ sounds: [{ at: '厨房', text: '门关上的声音' }, { at: '卫生间', text: '很轻的叹气', loud: '轻' }, { at: '火星', text: '口哨' }] }));
    expect(e.result()).toContain('没有叫「火星」的地方');
    let heard = run(s, () => {}).heard();
    expect(heard).toContainEqual({ place: '厨房', text: '门关上的声音' });
    expect(heard).not.toContainEqual({ place: '卫生间', text: '很轻的叹气' }); // too soft to carry a room off
    expect(stateMacro(data, s)).toContain('厨房传来门关上的声音');
    const ex = new Engine(data, s);
    expect(drawPlan(ex, s, { unit: 56 }).svg).toContain('门关上的声音');
    run(s, x => x.apply({ minutes: 3 }));
    heard = run(s, () => {}).heard();
    expect(heard).not.toContainEqual({ place: '厨房', text: '门关上的声音' });
  });

  it('a paper clue comes to the GM with its text, the marks said in words', () => {
    const s = start();
    gm(s, x => x.apply({ move: '次卧', open: '书桌抽屉' }));
    const e = gm(s, x => x.apply({ look: '剪报' }));
    expect(e.result()).toContain('上面写着：标题：我市多处发现无名遗骸');
    expect(e.result()).toContain('85260110（红笔圈着）（红笔写着：报警电话）');
  });

  it('the carving can be felt for once found, as it stands in this loop', async () => {
    const { carvedAt } = await import('../examples/haiye/src/ui/panels');
    const s = start();
    const sofa = data.modules['食人魔之夜'].map.areas.flatMap(a => a.places).find(p => p.id === '客厅')!.things!.find(t => t.id === '沙发')!;
    expect(carvedAt(new Engine(data, s), s, sofa)).toEqual([]);
    run(s, x => x.apply({ look: '沙发' }));
    expect(carvedAt(new Engine(data, s), s, sofa).map(r => r.id)).toEqual(['R0']);
  });

  it('the 徐 players start with the message on their phone', () => {
    const s = emptyState();
    new Engine(data, s).createCharacter({ ...profile, preset: undefined, name: '徐明', gender: '男' });
    run(s, police);
    run(s, x => x.apply({ move: '电梯口' }));
    run(s, x => x.apply({ enter: 'next' }));
    expect(s.clues).toContain('短信');
  });
});

describe('found in play', () => {
  it('a walk the engine refuses takes none of the minutes asked for', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 防盗门: '反锁' } }));
    const e = run(s, x => x.apply({ move: '王哥家', minutes: 5 }));
    expect(e.refused).toBe(true);
    expect(s.time).toBe(238);
    expect(e.result()).toContain('没有算进去');
  });

  it('the woman out of the window stays gone this loop', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 素霞坠窗: true }, people: [{ id: '素霞', place: '不在场' }] }));
    run(s, x => x.apply({ minutes: 15 }));
    expect(s.people['素霞'].place).toBeUndefined();
  });

  it('the map keeps the places seen across a loop; two lives are 两', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧' }));
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    expect(s.loop!.lives).toBe(2);
    expect(s.seen).toContain('次卧');
    expect(run(s, x => x.apply({ look: '灵堂' })).result()).toContain('两条红色小金鱼');
  });

  it('a clue not in the data is refused', () => {
    const s = start();
    const e = run(s, x => x.apply({ clues: ['本层须知'] }));
    expect(e.refused).toBe(true);
    expect(s.clues).not.toContain('·本层须知');
  });

  it('the GM is told when someone it knows moves by their routine, and not about people not handed over yet', () => {
    const s = start();
    const e = gm(s, x => x.apply({ minutes: 2 }));
    expect(e.result()).toContain('【04:00】素霞：卫生间→厨房。穿过客厅（在沙发前停几秒）');
    expect(e.result()).not.toContain('李诚远');
  });

  it('the stove is cold until 素霞 puts the medicine on at 04:10; the finger is found in that brew', () => {
    const s = start();
    let e = run(s, x => x.apply({ move: '厨房', look: '灶台' }));
    expect(e.result()).toContain('火关着，砂锅是凉的');
    expect(e.result()).not.toContain('手指');
    expect(s.clues).not.toContain('药汤里的手指');
    run(s, x => x.apply({ minutes: 12 }));
    e = run(s, x => x.apply({ look: '灶台' }));
    expect(e.result()).toContain('蓝莹莹的火');
    expect(s.clues).toContain('药汤里的手指');
  });

  it('a routine step sets its flags: the kitchen door opens at 04:10', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 5 }));
    expect(s.flags['厨房门']).toBe('关');
    run(s, x => x.apply({ minutes: 8 }));
    expect(s.flags['厨房门']).toBe('开');
  });

  it('lookup does not tell what is inside a thing before the player looks at it', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧' }));
    expect(lookup(data, s, '次卧')).toContain('能查看·书桌抽屉（玩家还没查看');
    run(s, x => x.apply({ look: '书桌抽屉' }));
    expect(lookup(data, s, '次卧')).toContain('查看过·书桌抽屉：');
  });
});

describe('大楼 and 溟神祭', () => {
  function inHub(): GameState {
    const s = start();
    run(s, police);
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

  it('the companions stay in the building; eating names the food or the eater; the greeting fits the player', () => {
    const s = inHub();
    run(s, x => x.apply({ move: '802', buy: [{ item: '三明治' }] }));
    let e = run(s, x => x.apply({ eat: ['三明治'] }));
    expect(e.refused).toBe(false);
    expect(s.carry[YOU].items.find(h => h.id === '三明治')).toBeUndefined();
    run(s, x => x.apply({ move: '电梯口' }));
    e = run(s, x => x.apply({ enter: 'next' }));
    expect(e.result()).toContain('蒋明燃、饼叔留在楼里');
    expect(e.result()).toContain('你醒了，老公');
  });

  it('the arrival at the village waits for the player to get there, and the rest follows it', () => {
    const s = inHub();
    run(s, x => x.apply({ move: '电梯口' }));
    run(s, x => x.apply({ enter: 'next' }));
    let e = run(s, x => x.apply({ minutes: 30 }));
    expect(e.result()).not.toContain('徐家村');
    e = run(s, x => x.apply({ move: '村口', with: ['徐佳蔚'] }));
    expect(e.result()).toContain('木牌子上写着“徐家村”');
    const arrived = s.time;
    e = run(s, x => x.apply({ minutes: 6 }));
    expect(e.result()).toContain('我是徐家村的村长');
    e = run(s, x => x.apply({ minutes: 19 }));
    expect(e.result()).toContain('咱们徐家村是个小渔村');
    expect(s.fired['茶会']).toBe(arrived + 1 + 5 + 19);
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
    run(s, x => x.apply({ flags: { 玩家跳进漩涡: true } }));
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
    run(s, x => x.apply({ people: [{ id: '你', damage: 100 }] }));
    expect(s.phase).toBe('dead');
  });
});

describe('溟神祭 seats', () => {
  /** a player of this name and gender, through the first dungeon and into the elevator */
  function into(name: string, gender: string) {
    const s = emptyState();
    new Engine(data, s).createCharacter({ ...profile, preset: undefined, name, gender });
    run(s, police);
    run(s, x => x.apply({ move: '电梯口' }));
    const e = gm(s, x => x.apply({ enter: 'next' }));
    return { s, e };
  }

  it('a man not named 徐 rides with 徐佳蔚 from the mountain road; the stand-in stays out', () => {
    const { s, e } = into('林舟', '男');
    expect(s.seat).toBeUndefined();
    expect(s.time).toBe(14 * 60 + 30);
    expect(s.people[YOU].place).toBe('山路');
    expect(s.people['徐佳蔚'].place).toBe('山路');
    expect(s.people['周屿']).toBeUndefined();
    expect(e.result()).toContain('你醒了，老公');
    expect(directorMacro(data, s)).toContain('你和徐佳蔚是一对');
  });

  it('a woman not named 徐 takes 宋丽茹\'s place beside 徐楠 and wakes at the village; 周屿 rides with 徐佳蔚', () => {
    const { s, e } = into('林晚', '女');
    expect(s.seat).toBe('宋丽茹');
    expect(s.people['宋丽茹']).toBeUndefined();
    expect(s.time).toBe(16 * 60 + 55);
    expect(s.people[YOU].place).toBe('村口');
    expect(s.people['周屿'].place).toBe('村口');
    expect(s.people['徐佳蔚'].place).toBe('村口');
    expect(e.result()).toContain('车刚刚停下');
    expect(e.result()).toContain('同车的是你的搭档徐楠');
    expect(e.result()).toContain('木牌子上写着“徐家村”');
    expect(e.result()).not.toContain('宋丽茹');
    expect(directorMacro(data, s)).toContain('你和徐楠是一对');
    expect(e.fill('二楼第一间「徐楠 宋丽茹」，三楼望月阁「徐佳蔚 {你}」')).toBe('二楼第一间「徐楠 林晚」，三楼望月阁「徐佳蔚 周屿」');
    expect(e.def(YOU)?.faction).toBe('祭品');
  });

  it('a man named 徐 is on the 徐 side in 徐楠\'s place: his knock, his partner; his offering, once made, ends it', () => {
    const { s, e } = into('徐明', '男');
    expect(s.seat).toBe('徐楠');
    expect(e.def(YOU)?.faction).toBe('徐家');
    expect(s.clues).toContain('敲门暗号');
    expect(e.fill('{搭档}')).toBe('宋丽茹');
    expect(directorMacro(data, s)).toContain('带女朋友宋丽茹回老家');
    expect(e.result() + gm(s, x => x.apply({ minutes: 1 })).result()).not.toContain('【资料·结局');
    expect(gm(s, x => x.apply({ flags: { 玩家献上祭品: true } })).result()).toContain('【结局·献上祭品】');
    expect(s.module).toBe('大楼');
  });

  it('a woman named 徐 is on the 徐 side in 徐娇娇\'s place, with 张放', () => {
    const { s, e } = into('徐丽', '女');
    expect(s.seat).toBe('徐娇娇');
    expect(s.people['徐娇娇']).toBeUndefined();
    expect(e.fill('{搭档}')).toBe('张放');
    expect(e.fill('徐家阵营，徐娇娇的搭档，负责动手。')).toBe('徐家阵营，徐丽的搭档，负责动手。');
  });

  it('the 祭品 player never ends it with the offering', () => {
    const { s, e } = into('林晚', '女');
    run(s, x => x.apply({ flags: { 玩家献上祭品: true } }));
    expect(s.module).toBe('溟神祭');
    expect(e.result()).toContain('开局时的样子和资料已经放在 <副本·');
    expect(directorMacro(data, s)).toContain('搭档：周屿');
  });
});

describe('what the panels show', () => {
  it('the record keeps what happened to the player, by kind, in order', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 2 }));
    run(s, x => x.apply({ move: '次卧', open: '书桌抽屉', look: '剪报' }));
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
    expect(e.shown('素霞')).toBe('穿红鞋的女人');
    expect(s.people['素霞'].met).toBe(true);
    expect(s.log.some(l => l.kind === '见到' && l.text === '穿红鞋的女人')).toBe(true);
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
    run(s, x => x.apply({ open: '书桌抽屉', look: '剪报' }));
    expect(s.found!['报纸']).toEqual({ at: '次卧·剪报', t: '03:58' });
    expect(s.found!['规则:R0']).toEqual({ at: '客厅·沙发', t: '03:58' });
    expect(s.looked).toEqual(['客厅/沙发', '次卧/书桌抽屉', '物:剪报']);
  });

  it('a carried thing has its description, where and when it was taken, and the clue it carries', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 4, take: [{ item: '怀表' }] }));
    const h = s.carry[YOU].items.find(i => i.id === '怀表')!;
    expect(h.got).toBe('客厅　04:02');
    expect(s.clues).toContain('怀表');
    expect(data.modules['食人魔之夜'].items!.find(i => i.id === '斩骨刀')!.desc).toContain('刀背');
  });

  it('everyone carries things the way the player does: from the start, picked up, put down, handed over', () => {
    const s = start();
    // their own things go with them; what a module's people carry is the module's
    expect(s.carry['饼叔'].items).toEqual([{ id: '旧钱夹', qty: 1 }]);
    expect(s.carry['蒋明燃'].items).toEqual([{ id: '校园卡', qty: 1 }]);
    expect(s.people['李诚远'].items).toEqual([{ id: '怀表', qty: 1, note: expect.stringContaining('夹克口袋'), from: '食人魔之夜' }]);
    expect(stateMacro(data, s)).toContain('身上：旧钱夹');

    let e = run(s, x => x.apply({ take: [{ item: '怀表', from: '李诚远' }] }));
    expect(s.people['李诚远'].items).toEqual([]);
    expect(s.carry[YOU].items.find(h => h.id === '怀表')).toMatchObject({ from: '食人魔之夜' });
    expect(s.clues).toContain('怀表');
    e = run(s, x => x.apply({ take: [{ item: '怀表', from: '李诚远' }] }));
    expect(e.result()).toContain('【未执行】李诚远身上没有「怀表」');

    // someone elsewhere picks up only what lies where they are
    e = run(s, x => x.apply({ take: [{ item: '斩骨刀', who: '饼叔' }] }));
    expect(e.result()).toContain('饼叔那里没有「斩骨刀」');
    run(s, x => x.apply({ people: [{ id: '饼叔', place: '厨房' }], take: [{ item: '斩骨刀', who: '饼叔' }] }));
    expect(s.carry['饼叔'].items.map(h => h.id)).toEqual(['旧钱夹', '斩骨刀']);
    expect(new Engine(data, s).itemAt('斩骨刀')).toBeUndefined();
    run(s, x => x.apply({ drop: [{ item: '斩骨刀', who: '饼叔' }] }));
    expect(new Engine(data, s).itemAt('斩骨刀')).toEqual({ place: '厨房' });

    run(s, x => x.apply({ take: [{ item: '怀表', who: '饼叔', from: '你' }] }));
    expect(s.carry[YOU].items.some(h => h.id === '怀表')).toBe(false);
    expect(s.carry['饼叔'].items.map(h => h.id)).toEqual(['旧钱夹', '怀表']);

    // a new loop: the module's things go back where they were, their own stay with them
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    expect(s.carry['饼叔'].items).toEqual([{ id: '旧钱夹', qty: 1 }]);
    expect(s.people['李诚远'].items?.map(h => h.id)).toEqual(['怀表']);
  });

  it('let go after being held, 李诚远 does not take the steps of his routine that passed meanwhile', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 李诚远被制住: true }, minutes: 10 }));
    expect(s.people['李诚远'].place).toBe('玄关');
    run(s, x => x.apply({ flags: { 李诚远被制住: false }, minutes: 1 }));
    expect(s.people['李诚远'].place).toBe('玄关');
  });

  it('taken off her routine, 素霞 is not pulled back by it; put back where it left her, she keeps to it', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 5 }));
    expect(s.people['素霞'].place).toBe('厨房');
    run(s, x => x.apply({ people: [{ id: '素霞', place: '客厅', doing: '循着喊声摸过来' }] }));
    expect(new Engine(data, s).offRoutine('素霞')).toBe(true);
    expect(new Engine(data, s).upcomingSteps().some(x => x.id === '素霞')).toBe(false);
    run(s, x => x.apply({ minutes: 10 }));
    expect(s.people['素霞']).toMatchObject({ place: '客厅', doing: '循着喊声摸过来' });
    expect(s.flags['药锅']).not.toBe('煮着');

    const t = start();
    run(t, x => x.apply({ minutes: 5 }));
    run(t, x => x.apply({ people: [{ id: '素霞', place: '客厅' }] }));
    run(t, x => x.apply({ people: [{ id: '素霞', place: '厨房', doing: '回到案板前' }] }));
    expect(new Engine(data, t).offRoutine('素霞')).toBe(false);
    run(t, x => x.apply({ minutes: 10 }));
    expect(t.flags['药锅']).toBe('煮着');
  });

  it('李诚远 comes back at 04:08, also when he was written off the stage meanwhile', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 4 }));
    expect(s.people['李诚远'].place).toBe('楼外');
    run(s, x => x.apply({ people: [{ id: '李诚远', place: '不在场', doing: '在河堤上扔袋子' }], minutes: 6 }));
    expect(s.people['李诚远'].place).toBe('玄关');
  });

  it('starting over, only the players remember: the module\'s own people forget what they lived and learned', () => {
    const s = start();
    Object.assign(s.people['李诚远'], { lived: [{ t: '04:10', text: '照旧把收音机抱进厨房', loop: 1 }], knows: ['报纸'] });
    Object.assign(s.people['蒋明燃'], { lived: [{ t: '04:18', text: '抡起椅子砸过去', loop: 1 }], knows: ['报纸'] });
    run(s, x => x.apply({ people: ['你', '蒋明燃', '饼叔'].map(id => ({ id, alive: false })) }));
    expect(s.loop!.n).toBe(2);
    expect(s.people['李诚远'].lived).toBeUndefined();
    expect(s.people['李诚远'].knows ?? []).not.toContain('报纸');
    expect(s.people['蒋明燃'].lived?.[0].text).toBe('抡起椅子砸过去');
    expect(s.people['蒋明燃'].knows).toContain('报纸');
  });

  it('someone asked along who is not where the player is stays behind, and the GM is told', () => {
    const s = start();
    const e = gm(s, x => x.apply({ move: '玄关', with: ['蒋明燃'], minutes: 1 }));
    expect(e.result()).toContain('【未执行】蒋明燃在次卧，不和你在一处：没有一起走。');
    expect(s.people[YOU].place).toBe('玄关');
    expect(s.people['蒋明燃'].place).toBe('次卧');
    expect(e.result()).toContain('过了1分钟'); // the player went all the same
  });

  it('who runs the people away is said in 此刻: the world, or with it off the GM, who then sees next door', () => {
    const s = start();
    const on = stateMacro(data, s), off = stateMacro(data, s, false);
    expect(on).toContain('不在玩家眼前的人由世界引擎推进');
    expect(on).not.toContain('隔壁');
    expect(off).toContain('不在玩家眼前的人由你推进');
    expect(off).toMatch(/隔壁（玩家不一定知道）：.*【卫生间】素霞/);
  });

  it('at 05:00 the time runs out: every player dies at once and the loop starts over', () => {
    const s = start();
    const e = run(s, x => x.apply({ minutes: 62 }));
    expect(e.result()).toContain('游戏结束！游戏结束！');
    expect(s.loop).toEqual({ n: 2, lives: 3 });
    expect(s.time).toBe(3 * 60 + 58);
  });

  it('every looping module runs out of time: an event at a set time kills the players, so the world after a death ends', () => {
    for (const m of Object.values(data.modules).filter(m => m.loop)) {
      expect((m.events ?? []).some(e => e.kill === 'players' && e.at && !e.if?.length && !e.unless?.length), m.id).toBe(true);
    }
  });

  it('letting 李诚远 say goodbye is the farewell, with the watch; his killing her is what follows, even if she is marked dead too', () => {
    const s = start();
    const text = run(s, x => x.apply({ flags: { 李诚远告别: true }, people: [{ id: '素霞', alive: false }] })).result();
    expect(s.history.runs?.[0].ending).toBe('再见素霞');
    expect(s.carry[YOU].memories).toEqual(['素霞的怀表']);
    expect(text).toContain('他夹克里藏着的第二把刀从她胸前刺了进去，刀锋从后心穿出');
    expect(text).toContain('李诚远拔出刀，回身刺进了自己的身体');
    expect(text).toContain('电梯门开了');
  });

  it('素霞 killed any other way ends it too, without the memory', () => {
    const s = start();
    const text = run(s, x => x.apply({ people: [{ id: '素霞', alive: false }] })).result();
    expect(s.module).toBe('大楼');
    expect(s.history.runs?.[0]).toMatchObject({ ending: '杀死食人魔', memory: undefined });
    expect(s.carry[YOU].memories).toEqual([]);
    expect(text).toContain('眉目平凡');
  });

  it('the police ending tells what follows: the room is gone and an elevator waits', () => {
    const s = start();
    const text = run(s, police).result();
    expect(text).toContain('【结局·活到警察上门】担架抬到门口时');
    expect(text).toContain('唯一的路通向一台电梯');
  });

  it('a finished module is kept with its ending and pay', () => {
    const s = start();
    run(s, x => x.apply({ flags: { 李诚远被制住: true } }));
    run(s, x => x.apply({ flags: { 李诚远告别: true } }));
    expect(s.history.runs).toEqual([{ title: '审核副本：食人魔之夜', ending: '再见素霞', total: expect.any(Number), memory: expect.any(String) }]);
  });
});

describe('checks', () => {
  /** the old check as a tree: done, done in part, not done; the first two by chance */
  const three = (chance: string, part: object, failed: object) => [
    { chance, then: { text: '做成了' } },
    { chance: '20', then: { text: '做成了一部分', ...part } },
    { then: { text: '没做成', ...failed } },
  ];

  it('a check is a tree the GM writes: one d100, each branch by chance takes its share, the last takes the rest', () => {
    const tree = three('你.身手', { lose: '手电筒' }, { damage: '50' });
    // 身手 25: 1–25 done, 26–45 in part, the rest not
    let s = start();
    vi.spyOn(Math, 'random').mockReturnValue(0.24); // a 25
    let e = run(s, x => x.check({ action: '冲过客厅', tree }));
    expect(e.refused).toBe(false);
    // every chance it was rolled against is told, the ones after the branch taken too
    expect(e.result()).toBe('【判定·冲过客厅】d100 掷出 25（各条的机会：25、20）：做成了');
    expect(s.people[YOU].life).toBeUndefined();
    expect(s.log[0]).toMatchObject({ kind: '判定', text: '冲过客厅', dice: [25], mods: '机会 25／20', result: '做成了' });

    s = start();
    run(s, x => x.apply({ take: [{ item: '手电筒' }] }));
    vi.spyOn(Math, 'random').mockReturnValue(0.44); // a 45
    e = run(s, x => x.check({ action: '冲过客厅', tree }));
    expect(e.result()).toContain('【判定·冲过客厅】d100 掷出 45（各条的机会：25、20）：做成了一部分');
    expect(s.people[YOU].life).toBeUndefined();

    s = start();
    vi.spyOn(Math, 'random').mockReturnValue(0.45); // a 46
    e = run(s, x => x.check({ action: '冲过客厅', tree }));
    expect(e.result()).toContain('【判定·冲过客厅】d100 掷出 46（各条的机会：25、20）：没做成');
    expect(e.result()).toContain('邵澜：生命 100→50（重伤）。');
    expect(s.people[YOU].life).toBe(50);
    // the roll first in the record, then what came of it
    expect(s.log.slice(0, 2).map(l => l.kind)).toEqual(['受伤', '判定']);
    expect(s.log[1]).toMatchObject({ text: '冲过客厅', dice: [46], mods: '机会 25／20', result: '没做成' });
  });

  it('what comes of not making it may be someone\'s attack, counted there and then by their own tree', () => {
    const s = start();
    run(s, x => x.apply({ people: [{ id: '素霞', place: '客厅' }] }));
    const tree = [
      { chance: '50 + 你.身手 - 素霞.身手 - 10', then: { text: '钻过去了' } },
      { then: { text: '被她抓住', next: { who: '素霞', act: '攻击' } } },
    ];
    vi.spyOn(Math, 'random').mockReturnValue(0.5); // a 51: 50 + 25 − 20 − 10 is 45, and her five in a hundred is missed too
    const e = gm(s, x => x.check({ action: '从她身边钻过去', tree }));
    expect(e.refused).toBe(false);
    expect(e.result()).toContain('【判定·从她身边钻过去】d100 掷出 51（各条的机会：45）：被她抓住');
    expect(e.result()).toContain('【客厅】素霞攻击邵澜：没有躲开。');
    expect(e.result()).toContain('【死亡】邵澜伤重死去。');
    expect(s.people[YOU].alive).toBe(false);
    // the record: the roll, her attack by the name the player knows her by, the death
    expect(s.log.map(l => l.kind).slice(0, 3)).toEqual(['死亡', '攻击', '判定']);
    expect(s.log[1].text).toBe('穿红鞋的女人 → 邵澜：没有躲开');
  });

  it('an outcome falls on the player unless it says on whom; an attack by someone not there does not happen', () => {
    const s = start();
    run(s, x => x.apply({ people: [{ id: '蒋明燃', place: '客厅' }] }));
    let e = gm(s, x => x.check({ action: '拉他一把', tree: [{ then: { text: '没拉住，他摔下去了', damage: '30', to: '蒋明燃' } }] }));
    expect(e.result()).toContain('【判定·拉他一把】：没拉住，他摔下去了');
    expect(e.result()).toContain('蒋明燃：生命 100→70（轻伤）。');
    expect(s.people[YOU].life).toBeUndefined();
    expect(s.log.find(l => l.kind === '判定')).toMatchObject({ text: '拉他一把', dice: [], result: '没拉住，他摔下去了' });
    // 素霞 is in the bathroom
    e = gm(s, x => x.check({ tree: [{ then: { text: '弄出了响动', next: { who: '素霞', act: '攻击' } } }] }));
    expect(e.result()).toContain('【判定】：弄出了响动');
    expect(e.result()).toContain('素霞不在邵澜身边，没有攻击（攻击的人要和对方在同一个地点）。');
    expect(s.people[YOU].alive).toBe(true);
  });

  it('the attributes a tree counts with are as wounds, hunger and pollution leave them', () => {
    const s = start();
    const tree = [{ chance: '你.身手', then: { text: '成' } }, { then: { text: '不成' } }];
    const mind = [{ chance: '你.心志', then: { text: '成' } }, { then: { text: '不成' } }];
    vi.spyOn(Math, 'random').mockReturnValue(0);
    run(s, x => x.check({ tree }));
    expect(s.log[0]).toMatchObject({ mods: '机会 25', text: '成' });
    s.people[YOU].life = 70; // 轻伤: ×0.9
    run(s, x => x.check({ tree }));
    expect(s.log[0].mods).toBe('机会 23');
    s.carry[YOU].fedAt = s.clock - 4 * 12 * 60; // weak from hunger: −15
    run(s, x => x.check({ tree }));
    expect(s.log[0].mods).toBe('机会 8');
    // the mind is as it was, until polluted
    run(s, x => x.check({ tree: mind }));
    expect(s.log[0].mods).toBe('机会 30');
    s.carry[YOU].pollution = 50;
    run(s, x => x.check({ tree: mind }));
    expect(s.log[0].mods).toBe('机会 15');
    // someone the data gives no attributes is an ordinary person; what it gives is used
    run(s, x => x.check({ tree: [{ chance: '李诚远.体魄 + 素霞.体魄', then: { text: '成' } }] }));
    expect(s.log[0].mods).toBe('机会 110');
  });

  it('a branch may hold by a formula or by flags as well as by chance, or by several of them together', () => {
    const s = start();
    // no dice: what is sure is not rolled for
    let e = gm(s, x => x.check({ action: '认药材', tree: [{ test: '你.智力 >= 40', then: { text: '认出来了' } }, { then: { text: '认不出' } }] }));
    expect(e.result()).toBe('【判定·认药材】：认出来了');
    expect(s.log[0]).toMatchObject({ text: '认药材', dice: [], result: '认出来了' });
    e = gm(s, x => x.check({ tree: [{ test: '你.体魄 >= 素霞.体魄', then: { text: '顶住了' } }, { then: { text: '顶不住' } }] }));
    expect(e.result()).toContain('【判定】：顶不住');
    // a flag, and a chance only when it holds: a branch not come to takes no share of the hundred
    const tree = [
      { if: ['厨房门=锁'], then: { text: '门锁着，推不开' } },
      { unless: ['厨房灯'], chance: '50', then: { text: '摸黑进去了' } },
      { chance: '80', then: { text: '进去了' } },
      { then: { text: '绊了一下' } },
    ];
    vi.spyOn(Math, 'random').mockReturnValue(0.6); // a 61
    expect(gm(s, x => x.check({ tree })).result()).toContain('d100 掷出 61（各条的机会：50、80）：进去了');
    run(s, x => x.apply({ flags: { 厨房灯: '开' } }));
    expect(gm(s, x => x.check({ tree })).result()).toContain('d100 掷出 61（各条的机会：80）：进去了');
    run(s, x => x.apply({ flags: { 厨房门: '锁' } }));
    expect(gm(s, x => x.check({ tree })).result()).toContain('【判定】：门锁着，推不开');
  });

  it('a tree of the GM\'s moves no one, and one that cannot be read is refused with the reason', () => {
    const s = start();
    run(s, x => x.apply({ minutes: 3 }));
    // `by` is the data's: 素霞 stays in the kitchen
    let e = gm(s, x => x.check({ tree: [{ by: '素霞', then: { text: '有动静' } }] as never }));
    expect(e.result()).toContain('【判定】：有动静');
    expect(s.people['素霞'].place).toBe('厨房');
    e = gm(s, x => x.check({ tree: [{ chance: '你.运气', then: { text: '成' } }] }));
    expect(e.refused).toBe(true);
    expect(e.result()).toContain('判定里有读不懂的地方：「你.运气」里的「你.运气」没有这个数');
    e = gm(s, x => x.check({ tree: [{ then: { text: '摔了', damage: '10', to: '王五' } }] }));
    expect(e.result()).toContain('判定里有读不懂的地方：没有「王五」这个人');
    e = gm(s, x => x.check({ tree: [] }));
    expect(e.result()).toContain('【未执行】判定要给一棵树');
  });

  it('a game saved before the percentile dice has its 0–3 attributes brought to the new scale', () => {
    const old = { ...start(), v: 1 } as GameState;
    old.player = { ...old.player!, attributes: { 体魄: 0, 身手: 1, 感知: 2, 智力: 3, 心志: 2 } };
    const s = upgrade(old);
    expect(s.v).toBe(2);
    expect(s.player!.attributes).toEqual({ 体魄: 30, 身手: 45, 感知: 60, 智力: 75, 心志: 60 });
    expect(upgrade(s).player!.attributes.智力).toBe(75);
  });
});

describe('what the model reads', () => {
  it('the director gives what is known at the start and the opening: no truths, rules, endings or people not in play', () => {
    const fresh = emptyState();
    expect(stateMacro(data, fresh)).toContain('建角色');
    expect(directorMacro(data, fresh)).toBe('');
    const s = start();
    expect(rolesMacro(data, s)).toContain('<玩家角色>');
    expect(rolesMacro(data, s)).toContain('蒋明燃');
    const d = directorMacro(data, s);
    expect(d).toContain('<副本·审核副本：食人魔之夜>');
    expect(d).toContain('客厅');
    // where the player wakes and who is in play: the room as it is, the people's data
    expect(d).toContain('## 开局');
    expect(d).toContain('【客厅】老房子');
    expect(d).toContain('【资料·人物·素霞】');
    for (const secret of ['李诚远', '棉花', '再见素霞', '怀表', '猫头鹰', '真相', '迷雾']) expect(d).not.toContain(secret);
  });

  it('this moment shows the time and place, not the loop or the names of coming events', () => {
    const s = start();
    const now = stateMacro(data, s);
    expect(now).toContain('03:58');
    expect(now).toContain('定时事件将在 04:00 发生');
    expect(now).not.toMatch(/循环|条命|猫头鹰/);
    // the people away from the player are the world's: the GM hears 素霞's water, it is not told where she is
    expect(now).toContain('卫生间传来滴答的水声');
    expect(now).not.toMatch(/隔壁|这一带|李诚远/);
    expect(now).not.toMatch(/素霞在|素霞（/);
    expect(now).toContain('开场：玩家醒来以后还没有行动过时'); // the module's first moment
    expect(now).not.toContain('有新的资料还没交给你');
  });

  it('the start hands over where the player is and who is in play, in the opening, with no call', () => {
    const s = start();
    const out = s.opening!.text;
    expect(s.opening!.module).toBe('食人魔之夜');
    expect(out).toContain('【客厅】老房子');
    expect(out).toContain('【资料·人物·素霞】');
    expect(out).toContain('【资料·人物·饼叔】');
    expect(out).toContain('药方口诀「'); // what 饼叔 knows comes with him
    expect(out).not.toContain('李诚远');
    expect(out).not.toContain('棉花');
    expect(s.known).toEqual(expect.arrayContaining(['地:客厅', '人:素霞', '人:饼叔', '人:蒋明燃']));
    // each piece once: not again in the first call
    expect(gm(s, x => x.apply({ minutes: 0 })).result()).not.toMatch(/【资料|【客厅】/);
  });

  it('a person comes into play where the player meets them, their later parts when the time comes; never an ending', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 0 }));
    let e = gm(s, x => x.apply({ move: '玄关' }));
    expect(e.result()).toContain('【资料·人物·李诚远】');
    expect(e.result()).toContain('「李诚远被制住」：');
    // nothing yet of what holding him and calling the police lead to
    expect(e.result()).not.toMatch(/素霞·补充|告别|抱抱她|她也不阻止/);
    expect(e.result()).not.toContain('棉花');
    expect(e.result()).not.toContain('【资料·结局');
    e = gm(s, x => x.apply({ flags: { 李诚远被制住: true } }));
    expect(e.result()).toContain('【资料·真相·素霞和李诚远】');
    expect(e.result()).toContain('【资料·人物·素霞·补充】'); // she stops while he is held
    expect(e.result()).toContain('她也不阻止');
    expect(e.result()).not.toMatch(/结局|再见素霞|活到警察上门|告别|抱抱她/);
    expect(stateMacro(data, s)).toContain('李诚远被制住=true');
    expect(stateMacro(data, s)).not.toContain('李诚远告别');
    // held, and the police called: his wish to say goodbye, and what it takes
    e = gm(s, x => x.apply({ flags: { 已报警: true } }));
    expect(e.result()).toContain('【资料·人物·李诚远·补充】');
    expect(e.result()).toContain('可以让我抱抱她吗');
    expect(e.result()).toContain('「李诚远告别」：');
    expect(e.result()).toContain('不躲，也不伤他');
    expect(e.result()).not.toMatch(/结局|活到警察上门/);
    expect(stateMacro(data, s)).toContain('李诚远告别=false');
  });

  it('the police come into play with the number to call, not with the phone', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 0 }));
    let e = gm(s, x => x.apply({ look: '茶几' }));
    expect(e.result()).toContain('上面有：红色座机');
    e = gm(s, x => x.apply({ look: '红色座机' }));
    expect(e.result()).toContain('【线索·红色座机】');
    expect(e.result()).toContain('拿不走');
    expect(e.result()).not.toContain('报纸');
    expect(e.result()).not.toContain('【资料·人物·警察】');
    e = gm(s, x => x.apply({ move: '次卧', open: '书桌抽屉', look: '剪报' }));
    expect(e.result()).toContain('【资料·人物·警察】');
    // the call counts as dialled (the phone's tree sets it): the GM sets only whether the door number was said
    expect(e.result()).toContain('「报了门牌」：');
    expect(e.result()).not.toContain('「已报警」');
    expect(e.result()).toContain('打电话的人没说完话也一样');
  });

  it('an event brings in whom it moves', () => {
    const s = start();
    gm(s, x => x.apply({ minutes: 3 })); // past 04:00: he has left
    const e = gm(s, x => x.apply({ flags: { 已报警: true }, minutes: 11 }));
    expect(e.result()).toContain('警察，开门！');
    expect(e.result()).toContain('【资料·人物·李诚远】');
    expect(e.result()).not.toContain('【资料·结局');
    expect(s.people['李诚远'].place).toBe('门外');
  });

  it('the companions know what they saw with the player and what they were told', () => {
    const s = start();
    run(s, x => x.apply({ move: '次卧', open: '书桌抽屉', look: '剪报' }));
    run(s, x => x.apply({ look: '牛皮账本' }));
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
    run(s, x => x.apply({ flags: { 李诚远告别: true } }));
    expect(directorMacro(data, s)).toContain('<大楼·幸福小区7号楼>');
    expect(directorMacro(data, s)).not.toContain('溟神祭');
    expect(stateMacro(data, s)).toContain('编号VIII（后颈大椎），住802');
  });

  it('lookup gives what was handed over; people away from the player only as the player last saw them', () => {
    const s = start();
    expect(lookup(data, s)).toContain('能查');
    expect(lookup(data, s, '地图')).toContain('客厅');
    expect(lookup(data, s, '厨房')).toContain('还没去过');
    expect(lookup(data, s, '素霞')).toContain('【资料·人物·素霞】'); // handed over at the start
    expect(lookup(data, s, '素霞')).toContain('不在玩家眼前');
    expect(lookup(data, s, '素霞')).not.toContain('此刻：');
    expect(lookup(data, s, '李诚远')).toContain('没有查到');
    expect(lookup(data, s, '再见素霞')).toContain('没有查到');
    expect(lookup(data, s, '棉花')).toContain('没有查到');
    expect(lookup(data, s, '矿泉水')).toContain('【商品】矿泉水');
    expect(lookup(data, s, '溟神祭')).toContain('没有查到');
    gm(s, x => x.apply({ move: '玄关' }));
    expect(lookup(data, s, '李诚远')).toContain('此刻');
  });

  it('the GM is told a routine step only when the player sees it', () => {
    const s = start();
    gm(s, x => x.apply({ move: '次卧' }));
    expect(gm(s, x => x.apply({ minutes: 2 })).result()).not.toContain('素霞：卫生间→厨房');
  });

  it('the tools run on a store, hand over the GM data, and save only what the engine did', async () => {
    let saved: GameState | undefined = start();
    const tools = makeTools({ data: async () => data, load: () => structuredClone(saved), save: async s => { saved = s; } });
    const update = tools.find(t => t.name === 'update')!;
    const text = String(await update.action({ minutes: 2 }));
    expect(text).toContain('游戏开始！游戏开始！');
    expect(text).not.toContain('【资料·人物·素霞】'); // handed over at the start
    expect(saved!.time).toBe(240);
    expect(saved!.known).toContain('人:素霞');
    const ask = tools.find(t => t.name === 'ask')!;
    expect(String(await ask.action({ question: '?', options: ['a', 'b'] }))).toContain('弹不出');
  });
});

describe('fixed after the play-tests', () => {
  it('a place written by its name is kept by its id: its description is handed over once', () => {
    const s = start();
    const text = gm(s, e => e.apply({ people: [{ id: '你', place: '对门（王哥家）' }], minutes: 1 })).result();
    expect(s.people[YOU].place).toBe('对门');
    expect(text.split('【对门（王哥家）】').length - 1).toBe(1);
  });

  it('the names the player learned stay learned when the loop starts over; the others remember', () => {
    const s = start();
    s.people['饼叔'].named = true;
    gm(s, e => e.apply({ people: [{ id: '你', alive: false }, { id: '蒋明燃', alive: false }, { id: '饼叔', alive: false }] }));
    expect(s.loop?.n).toBe(2);
    expect(s.people['饼叔'].named).toBe(true);
    expect(data.modules['食人魔之夜'].brief).toContain('他们和玩家一样记得之前发生的一切');
  });

  it('once the player is dead, nobody is met at their side', () => {
    const s = start();
    gm(s, e => e.apply({ people: [{ id: '你', alive: false }] }));
    gm(s, e => e.apply({ people: [{ id: '饼叔', place: '客厅' }], minutes: 1 }));
    expect(s.people['饼叔'].met).toBeFalsy();
    expect(s.log.some(l => l.kind === '见到' && l.text.includes('瘸腿老人'))).toBe(false);
  });

  it('a carving with no rule this time says so; the peephole shows the corridor as it is', () => {
    const s = start();
    const peep = gm(s, e => e.apply({ move: '玄关', look: '猫眼' })).result();
    expect(peep).toContain('看出去是门外：1301 门口堆着大量黑色垃圾袋');
    expect(peep).toContain('那里没有人。');
    expect(gm(s, e => e.apply({ move: '次卧', look: '墙边地板' })).result()).toContain('刻痕很乱，认不出写了什么。');
  });

  it('a roll in the record keeps the chances it was rolled against', () => {
    const s = start();
    gm(s, e => e.check({ action: '撬开抽屉', tree: [{ chance: '你.身手 - 20', then: { text: '撬开了' } }, { then: { text: '没撬开' } }] }));
    expect(s.log[0]).toMatchObject({ text: '撬开抽屉', mods: '机会 5' });
    expect(s.log[0].dice).toHaveLength(1);
  });

  it('the world is told who the player is', () => {
    const s = start();
    expect(turnInput(data, s, { from: s.time }).state).toContain(`玩家（邵澜，男，${shao.age}）`);
  });

  it('the record calls a module by its kind until it is cleared', async () => {
    const { logBody } = await import('../examples/haiye/src/ui/panels');
    const s = start();
    const ui = { state: () => s, data, sel: {}, fresh: new Set() } as never;
    expect(logBody(ui)).toContain('审核副本');
    expect(logBody(ui)).not.toContain('食人魔之夜');
    s.history.done.push('食人魔之夜');
    expect(logBody(ui)).toContain('审核副本：食人魔之夜');
  });
});

describe('routine steps cancelled before their time', () => {
  it('a cancelled step is not taken; the next one still is', () => {
    const s = start();
    const text = gm(s, e => e.apply({ people: [{ id: '素霞', cancel: ['04:00'] }], minutes: 3 })).result();
    expect(text).toContain('素霞：04:00的作息取消了。');
    expect(text).not.toContain('卫生间→厨房');
    expect(s.people['素霞'].place).toBe('卫生间');
    run(s, e => e.apply({ minutes: 10 }));
    expect(s.people['素霞'].place).toBe('厨房');
    expect(s.flags['厨房门']).toBe('开');
  });

  it('全部 cancels every step to come, and a step past or not in the routine is refused', () => {
    const s = start();
    run(s, e => e.apply({ people: [{ id: '素霞', cancel: '全部' }] }));
    expect(s.people['素霞'].cancelled).toEqual(['04:00', '04:10']);
    run(s, e => e.apply({ minutes: 20 }));
    expect(s.people['素霞'].place).toBe('卫生间');
    const past = run(s, e => e.apply({ people: [{ id: '素霞', cancel: ['03:58'] }] }));
    expect(past.refused).toBe(true);
    expect(past.result()).toContain('已经到点');
    const none = run(start(), e => e.apply({ people: [{ id: '素霞', cancel: ['05:00'] }] }));
    expect(none.result()).toContain('作息里没有05:00这一步');
    expect(run(start(), e => e.apply({ people: [{ id: '蒋明燃', cancel: '全部' }] })).result()).toContain('没有作息');
  });

  it('what was cancelled holds until the loop starts over', () => {
    const s = start();
    run(s, e => e.apply({ people: [{ id: '素霞', cancel: ['04:00'] }] }));
    gm(s, e => e.apply({ people: [{ id: '你', alive: false }, { id: '蒋明燃', alive: false }, { id: '饼叔', alive: false }] }));
    expect(s.loop?.n).toBe(2);
    expect(s.people['素霞'].cancelled).toBeUndefined();
  });

  it('this moment lists the steps coming that the player will see, without the cancelled ones', () => {
    const s = start();
    s.known.push('人:素霞');
    expect(stateMacro(data, s)).toContain('接下来玩家看得到的作息');
    expect(stateMacro(data, s)).toContain('04:00 素霞：卫生间→厨房，穿过客厅');
    run(s, e => e.apply({ people: [{ id: '素霞', cancel: ['04:00'] }] }));
    expect(stateMacro(data, s)).not.toContain('04:00 素霞');
    expect(stateMacro(data, s)).toContain('04:10 素霞：卫生间→厨房');
    s.people['素霞'].cancelled = undefined;
    run(s, e => e.apply({ move: '次卧' })); // behind a door: not seen
    expect(stateMacro(data, s)).not.toContain('接下来玩家看得到的作息');
  });

  it('arriving in the building gives its own opening; a loop starting over keeps the module\'s', () => {
    const s = start();
    const before = s.opening;
    gm(s, e => e.apply({ people: [{ id: '你', alive: false }, { id: '蒋明燃', alive: false }, { id: '饼叔', alive: false }] }));
    expect(s.loop?.n).toBe(2);
    expect(s.opening).toEqual(before);
    expect(stateMacro(data, s)).not.toContain('开场：');
    const end = gm(s, police).result();
    expect(s.module).toBe('大楼');
    expect(s.opening?.module).toBe('大楼');
    expect(end).toContain('到达时的样子和资料已经放在 <大楼·');
    expect(directorMacro(data, s)).toContain('## 到达时');
    expect(directorMacro(data, s)).toContain('【电梯口】');
  });

  it('the opening tells the GM where the player wakes, and to write it without a call', () => {
    const s = start();
    expect(directorMacro(data, s)).toContain('玩家开局：醒在客厅那张肮脏的皮沙发上。');
    expect(stateMacro(data, s)).toContain('开场：玩家醒来以后还没有行动过时，不调用变动');
    gm(s, e => e.apply({ minutes: 1 }));
    expect(stateMacro(data, s)).not.toContain('开场：');
  });
});

describe('what the others went through away from the player', () => {
  it('the tool call that brings them together tells it once, the entries of an earlier waking marked', () => {
    const s = start();
    s.loop = { n: 3, lives: 2 };
    s.people['蒋明燃'].lived = [
      { t: '04:12', text: '在客厅打电话，被扭断了脖子', loop: 1 },
      { t: '04:04', text: '跑出防盗门，躲进对门', loop: 2 },
      { t: '03:59', text: '又在行军床上醒来', loop: 3 },
    ];
    let text = gm(s, x => x.apply({ move: '次卧' })).result();
    expect(text).toContain('【蒋明燃不在玩家身边时】（2回之前）04:12 在客厅打电话，被扭断了脖子；（上一回）04:04 跑出防盗门，躲进对门；03:59 又在行军床上醒来');
    expect(gm(s, x => x.apply({ minutes: 1 })).result()).not.toContain('不在玩家身边时'); // told once
    expect(stateMacro(data, s)).toContain('｜不在一起时：（2回之前）04:12');
    s.people['蒋明燃'].lived!.push({ t: '04:05', text: '去厨房找刀', loop: 3 });
    text = gm(s, x => x.apply({ minutes: 1 })).result();
    expect(text).toContain('【蒋明燃不在玩家身边时】04:05 去厨房找刀');
    expect(text).not.toContain('扭断');
  });
});

describe('dark rooms and what is seen', () => {
  it('the whole flat is dark; the kitchen lights up when 素霞 switches the light on at 04:00', () => {
    const s = start();
    Object.assign(s.flags, { 厨房门: '开', 次卧门: '开' });
    const e = new Engine(data, s);
    expect(e.inView()).toEqual(['客厅']); // the kitchen, 次卧 and the entrance all dark
    run(s, x => x.apply({ minutes: 3 }));
    expect(s.flags['厨房灯']).toBe('开');
    s.flags['厨房门'] = '开';
    expect(new Engine(data, s).inView()).toContain('厨房');
  });

  it('someone met in an earlier waking is 这一回还没见到; their record comes when they are in sight', () => {
    const s = start();
    s.loop = { n: 2, lives: 3 };
    Object.assign(s.people['蒋明燃'], { met: true, lived: [{ t: '04:18', text: '被撞开的门后扭断了脖子', loop: 1 }] });
    expect(stateMacro(data, s)).toContain('蒋明燃：这一回还没见到');
    // he stands in the lit kitchen, its door open: in sight from the living room
    Object.assign(s.flags, { 厨房门: '开', 厨房灯: '开' });
    s.people['蒋明燃'].place = '厨房';
    expect(gm(s, x => x.apply({})).result()).toContain('【蒋明燃不在玩家身边时】（上一回）04:18 被撞开的门后扭断了脖子');
  });

  it('cancelling a step already cancelled says so, not that it is past', () => {
    const s = start();
    run(s, x => x.apply({ people: [{ id: '素霞', cancel: ['04:10'] }] }));
    const e = run(s, x => x.apply({ people: [{ id: '素霞', cancel: ['04:10'] }] }));
    expect(e.refused).toBe(false);
    expect(e.result()).toContain('素霞：04:10的作息已经取消了。');
  });
});

describe("the GM's changes to the player", () => {
  it('cannot take the player off the map, pay them outside an ending, or heal past whole', () => {
    const s = start();
    s.people[YOU].life = 40;
    const money = s.carry[YOU].money;
    const text = gm(s, e => e.apply({ people: [{ id: '你', place: '不在场', damage: -300, money: 500, doing: '在雾里落地' }] })).result();
    expect(text).toContain('【未执行】邵澜是玩家，离不开这里：只有结局能让人出去');
    expect(text).toContain('【未执行】邵澜的余额只在副本结局结算时增加');
    expect(text).not.toContain('undefined');
    expect(s.people[YOU].place).toBe('客厅');
    expect(s.people[YOU].life).toBe(100); // a damage below zero heals, up to whole
    expect(s.carry[YOU].money).toBe(money);
    // a balance can still go down
    expect(gm(s, e => e.apply({ people: [{ id: '你', money: -1 }] })).result()).not.toContain('未执行');
  });
});

describe('the world', () => {
  /** the last user message of a request: the run being asked */
  const asking = (ask: WorldAsk) => ask.history.filter(m => m.role === 'user').at(-1)!.content;
  /**
   * The tools on a saved state, with a world that answers as `answer` says (with some thinking) and keeps what
   * it was asked; its conversation kept as the chat keeps it; a summary asked for is `summary`.
   */
  function setup(answer: (ask: WorldAsk, n: number) => WorldChange | null, o: { compress?: { at: number; after: number }; summary?: string } = {}) {
    let saved: GameState | undefined = start();
    let log: WorldLog | undefined;
    const asked: WorldAsk[] = [], summaries: WorldAsk[] = [], reads: unknown[] = [];
    let n = 0;
    const tools = makeTools({
      data: async () => data, load: () => structuredClone(saved), save: async x => { saved = x; },
      world: async ask => {
        if (ask.summary) { summaries.push(structuredClone(ask)); return { content: o.summary ?? '' }; }
        asked.push(structuredClone(ask));
        const w = answer(ask, ++n);
        return w ? { reasoning: `想法${n}`, tool_calls: [{ id: `c${n}`, function: { name: 'world', arguments: JSON.stringify(w) } }] } : null;
      },
      worldLog: () => structuredClone(log), saveWorldLog: async x => { log = structuredClone(x); },
      story: read => { reads.push(read); return { text: '玩家：我在沙发底下屏住呼吸。', read: { i: reads.length, len: 0 } }; },
      // the module's data as a hundred, the rest by its length
      count: async text => (text.includes('# 副本资料') ? 100 : text.length),
      compress: () => o.compress ?? { at: 0, after: 0 },
    });
    const update = async (c: object, host?: object) => String(await tools.find(t => t.name === 'update')!.action(c, host));
    return { update, asked, summaries, reads, state: () => saved!, log: () => log! };
  }

  it('runs the people away from the player when the clock moves; the GM hears only what the player perceives', async () => {
    const w = setup(() => ({
      people: [
        { id: '饼叔', place: '客厅', doing: '扶着墙探头张望', lived: '在主卧床上醒来，听见客厅有人说话，出来看看', plan: '找人问问这是哪儿' },
        { id: '蒋明燃', place: '主卧', doing: '摸黑找门' },
      ],
      sounds: [{ at: '次卧', text: '椅子倒地', loud: '响' }],
    }));
    await w.update({ minutes: 0 }); // the clock did not move: no world
    expect(w.asked).toHaveLength(0);
    const text = await w.update({ minutes: 1, sounds: [{ at: '客厅', text: '有人在说话' }] });
    expect(w.asked).toHaveLength(1);
    expect(w.asked[0].history[0].content).toContain('棉花'); // it knows the whole module
    const req = asking(w.asked[0]);
    // the call that moved no clock goes with the one that did
    expect(req).toContain('# 叙事引擎这一步记下的\n变动：{"minutes":0}\n变动：{"minutes":1,"sounds":[{"at":"客厅","text":"有人在说话"}]}');
    expect(w.state().worldSteps).toBeUndefined();
    expect(req).toContain('我在沙发底下屏住呼吸');
    expect(req).toMatch(/- 蒋明燃（另一名玩家）：在次卧.*听得到：客厅传来有人在说话/);
    expect(req).not.toContain('wake:'); // the GM's texts are not the world's
    expect(text).toContain('饼叔（玩家还不知道名字，称呼「瘸腿老人」）进了客厅：扶着墙探头张望');
    expect(text).toContain('次卧传来椅子倒地');
    expect(text).not.toContain('蒋明燃'); // away, and nothing the player perceives
    const s = w.state();
    expect(s.people['蒋明燃'].place).toBe('主卧');
    expect(s.plans).toEqual({ 饼叔: '找人问问这是哪儿' });
    expect(stateMacro(data, s)).toContain('不在一起时：03:59 在主卧床上醒来，听见客厅有人说话，出来看看');
    expect(stateMacro(data, s)).not.toContain('找人问问');
    expect(s.log.some(l => l.text.includes('蒋明燃'))).toBe(false);
  });

  it('an answer with the player in it is not carried out at all; the world is asked once more for the same minutes', async () => {
    const w = setup((ask, n) => (n === 1
      ? { people: [{ id: '饼叔', place: '客厅', lived: '听见厨房里那人不再有心跳' }, { id: '邵澜', alive: false }], sounds: [{ at: '次卧', text: '骨头碎了', loud: '响' }] }
      : { people: [{ id: '饼叔', place: '客厅', doing: '扶着墙探头张望' }] }));
    const text = await w.update({ minutes: 1 });
    expect(w.asked).toHaveLength(2);
    const again = w.asked[1].history;
    expect(again.filter(m => m.role === 'tool').at(-1)!.content).toContain('里面写了玩家（people 里的邵澜），一样都没有照办');
    expect(asking(w.asked[1])).toContain('重新交回这一段');
    expect(asking(w.asked[1])).toContain('# 此刻'); // the state goes with the run asked again
    expect(again.filter(m => m.role === 'user').slice(0, -1).some(m => m.content.includes('# 此刻'))).toBe(false);
    const s = w.state();
    expect(s.people[YOU].alive).toBe(true);
    expect(s.people['饼叔'].doing).toBe('扶着墙探头张望');
    expect(s.people['饼叔'].lived).toBeUndefined(); // nothing of the first answer
    expect(text).not.toContain('骨头碎了');
    expect(w.log().turns).toHaveLength(2);
  });

  it('the world has someone attack the player: the engine counts it, the GM is told what came of it, and so is the world', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const w = setup((ask, n) => (n === 1 ? {
      people: [{ id: '素霞', place: '客厅', doing: '循着声音扑向沙发', lived: '听见沙发那边有人喘气，扑了过去' }],
      acts: [{ act: '攻击', who: '素霞', on: '邵澜' }],
    } : { minutes: 120 }));
    const text = await w.update({ minutes: 1 });
    // an attack on the player is the world's to make: the answer is carried out, not asked again. The player
    // dead and others alive, what is left is run on in the same call, so the GM is told how it ends
    expect(w.asked.length).toBeGreaterThan(1);
    expect(w.asked[1].history.filter(m => m.role === 'user').at(-1)!.content).not.toContain('# 叙事引擎这一步记下的');
    expect(w.state().loop!.n).toBe(2);
    expect(text).toContain('醒');
    expect(text).toContain('素霞（玩家还不知道名字，称呼「穿红鞋的女人」）进了客厅：循着声音扑向沙发');
    expect(text).toContain('【客厅】素霞攻击邵澜：没有躲开。');
    expect(text).toContain('邵澜：生命 100→0。');
    expect(text).toContain('【死亡】邵澜伤重死去。');
    // what happened before comes first: she came in, then she struck
    expect(text.indexOf('进了客厅')).toBeLessThan(text.indexOf('素霞攻击邵澜'));
    const s = w.state();
    expect(s.log.some(l => l.kind === '死亡' && l.text.includes('邵澜'))).toBe(true);
    const reply = w.log().turns[0].result;
    expect(reply).toContain('已照办。\nacts 的结果：\n- 【客厅】素霞攻击邵澜：没有躲开。');
    expect(reply).toContain('- 【死亡】邵澜伤重死去。');
  });

  it('an attack away from the player is counted the same and told only the world; one in view is told the GM once', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    // the player in the living room, the doors shut: 素霞 on 蒋明燃 in the next room
    let w = setup(() => ({ people: [{ id: '素霞', place: '次卧' }], acts: [{ act: '攻击', who: '素霞', on: '蒋明燃' }] }));
    let text = await w.update({ minutes: 1 });
    expect(text).not.toContain('攻击');
    expect(text).not.toContain('蒋明燃');
    expect(w.state().people['蒋明燃'].life).toBe(20);
    expect(w.log().turns[0].result).toContain('- 蒋明燃：生命 100→20（重伤）。');
    expect(w.state().log.some(l => l.kind === '受伤')).toBe(false); // nothing the player knows of
    // in front of the player
    w = setup(() => ({ people: [{ id: '素霞', place: '客厅' }, { id: '蒋明燃', place: '客厅' }], acts: [{ act: '攻击', who: '素霞', on: '蒋明燃' }] }));
    text = await w.update({ minutes: 1 });
    expect(text).toContain('【客厅】素霞攻击蒋明燃：没有躲开。');
    expect(text.match(/重伤/g)).toHaveLength(1); // not again from how he changed
    expect(w.state().log.find(l => l.kind === '受伤')).toMatchObject({ text: '大个子：生命 100→20（重伤）' }); // seen: in the player's record
  });

  it('runs with the clock: asked before it moves how the time to come goes, its answer carried out as the time has passed', async () => {
    let seen: GameState | undefined;
    const w = setup(() => { seen = structuredClone(w.state()); return { people: [{ id: '饼叔', place: '客厅', doing: '扶着墙探头张望' }] }; });
    const text = await w.update({ minutes: 5, sounds: [{ at: '客厅', text: '椅子倒地', loud: '响' }] });
    const req = asking(w.asked[0]);
    expect(req).toContain('【03:58 起，接下来 5 分钟（到 04:03）】');
    expect(req).toContain('时间：03:58（接下来这一段：03:58 → 04:03，钟还没走）');
    expect(req).toContain('叙事引擎要推进 5 分钟，钟还没走。');
    // what the step did before the time is there for it to decide by: the noise the player made
    expect(req).toMatch(/- 蒋明燃（另一名玩家）：在次卧.*听得到：客厅传来椅子倒地/);
    // then the time passed, with what the data times in it, and its answer was carried out
    expect(w.state().time).toBe(4 * 60 + 3);
    expect(text).toContain('游戏开始！游戏开始！');
    expect(text).toContain('过了5分钟，现在04:03。');
    expect(text).toContain('进了客厅：扶着墙探头张望');
    expect(text.indexOf('过了5分钟')).toBeLessThan(text.indexOf('进了客厅'));
    expect(w.log().turns[0].result).toBe('已照办。');
  });

  it('minutes of the world\'s own take the place of the GM\'s, never more than was meant', async () => {
    let w = setup(() => ({ minutes: 3, people: [{ id: '饼叔', place: '客厅', doing: '探头张望' }] }));
    let text = await w.update({ minutes: 10 });
    expect(w.state().time).toBe(4 * 60 + 1);
    expect(text).toContain('过了3分钟（原本要过10分钟），现在04:01。');
    expect(text).toContain('进了客厅');
    // more than the GM meant: as much as was meant
    w = setup(() => ({ minutes: 30 }));
    text = await w.update({ minutes: 2 });
    expect(w.state().time).toBe(4 * 60);
    expect(text).toContain('过了2分钟，现在04:00。');
    expect(text).not.toContain('原本');
  });

  it('a long wait to the module\'s last minute: the world is asked first all the same, and what it answered for a loop that started over is not done', async () => {
    const w = setup(() => ({ people: [{ id: '饼叔', place: '客厅', lived: '在客厅坐到了天亮' }] }));
    await w.update({ minutes: 62 });
    expect(w.asked).toHaveLength(1);
    expect(asking(w.asked[0])).toContain('【03:58 起，接下来 62 分钟（到 05:00）】');
    const s = w.state();
    expect(s.loop!.n).toBe(2);
    expect(s.people['饼叔'].place).not.toBe('客厅');
    expect(s.people['饼叔'].lived).toBeUndefined();
    expect(w.log().turns[0].result).toContain('这一段没有照办：时间走到一半，循环重新开始了');
  });

  it('when the world does not answer, the time passes as the GM meant it', async () => {
    const w = setup(() => null);
    const text = await w.update({ minutes: 4 });
    expect(w.asked).toHaveLength(1);
    expect(w.state().time).toBe(4 * 60 + 2);
    expect(text).toContain('过了4分钟，现在04:02。');
  });

  it('the world is told what came of the GM\'s steps: which branch a check took, what an attack did', async () => {
    const w = setup(() => ({}));
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    await w.update({ people: [{ id: '素霞', place: '客厅' }], acts: [{ act: '攻击', on: '素霞' }] });
    await w.update({ minutes: 1 });
    const req = asking(w.asked[0]);
    expect(req).toContain('"acts":[{"act":"攻击","on":"素霞"}]}\n→ 【客厅】邵澜攻击素霞：打中了。 素霞没有受伤。');
    // the step that takes the time is told as what is about to pass: the clock has not moved
    expect(req).toContain('变动：{"minutes":1}');
    expect(req).not.toContain('过了1分钟');
    expect(req).not.toContain('【资料'); // the GM's data is not what happened
  });

  it('asked again, an answer with the player in it still does nothing, and the world is not asked a third time', async () => {
    const w = setup(() => ({ people: [{ id: '饼叔', place: '客厅' }], take: [{ item: '校园卡', who: '饼叔', from: '你' }] }));
    await w.update({ minutes: 1 });
    expect(w.asked).toHaveLength(2);
    expect(w.state().people['饼叔'].place).toBe('主卧');
    expect(w.log().turns.at(-1)!.result).toContain('take 里的校园卡');
  });

  it('while the world runs, the call\'s line says so, and nothing of what the call did', async () => {
    const said: string[] = [];
    const w = setup(() => ({ people: [{ id: '饼叔', doing: '坐在床边发呆' }] }));
    const host = { status: (text: string) => said.push(`${text}｜问过${w.asked.length}次`) };
    await w.update({ minutes: 0 }, host); // no time passed: no world, nothing said
    expect(said).toEqual([]);
    await w.update({ minutes: 2 }, host);
    expect(said).toHaveLength(1);
    expect(said[0]).toBe('世界引擎在推进……｜问过0次'); // said before the world is asked, without the result
    // after a death, the same words: nothing of how long it runs
    said.length = 0;
    await w.update({ people: [{ id: '你', alive: false }] }, host);
    expect(said).toHaveLength(1);
    expect(said[0]).not.toMatch(/第\d+段|死后/);
  });

  it('after the player dies, runs the rest alone until everyone is dead; the GM is not asked to', async () => {
    const w = setup((req, n) => (n === 1 ? { minutes: 15, people: [{ id: '饼叔', alive: false }] } : { minutes: 5, people: [{ id: '蒋明燃', alive: false }] }));
    const text = await w.update({ people: [{ id: '你', alive: false }] });
    expect(w.asked).toHaveLength(2);
    expect(asking(w.asked[0])).toContain('玩家已经死了');
    // the second round is asked after the first, in the same conversation
    expect(w.asked[1].history.filter(m => m.role === 'assistant')).toHaveLength(1);
    expect(text).not.toContain('【等待】');
    expect(text).not.toContain('饼叔死了'); // nobody saw it
    expect(text).toMatch(/【死亡】邵澜死了。[\s\S]*邵澜死去的那一刻还没写的话，先写它[\s\S]*【03:58】你猛地吸进一口气/);
    expect(w.state().loop?.lives).toBe(3);
  });

  it('after the player dies, the others are run round after round until the time runs out: all die and the loop starts over', async () => {
    const w = setup(() => ({ minutes: 2 }));
    const text = await w.update({ people: [{ id: '你', alive: false }] });
    expect(w.asked).toHaveLength(31); // 03:58 to 05:00, two minutes a round
    expect(w.state().loop?.lives).toBe(3);
    expect(text).toMatch(/【03:58】你猛地吸进一口气/);
  });

  it('after the player dies, someone left alive reaching an ending: the player does not wake again', async () => {
    const w = setup(() => ({ minutes: 5, flags: { 李诚远告别: true } }));
    const text = await w.update({ people: [{ id: '你', alive: false }] });
    expect(w.asked).toHaveLength(1);
    expect(text).toContain('【退房】');
    expect(w.state().phase).toBe('dead');
  });

  it('is told what the worldbook entry 世界 says, after a death what follows its heading, and how to summarize', () => {
    expect(data.world?.system).toMatch(/^你是恐怖游戏《骇夜》的世界引擎/);
    expect(data.world?.after).toMatch(/^玩家已经死了/);
    expect(data.world?.summary).toMatch(/^这段对话已经很长了/);
    expect(data.world?.after).not.toContain('总结');
    const s = start();
    expect(worldChat(data, newLog(data, s, 0)).system).toBe(data.world!.system);
    expect(turnInput(data, s, { from: s.time, after: true }).asked).toContain(data.world!.after);
  });

  it('keeps its conversation: each run its call with its thinking, the tool saying what was not done; the state on the latest run only', async () => {
    const w = setup((_, n) => (n === 1 ? { people: [{ id: '饼叔', doing: '坐在床边' }, { id: '王五', place: '客厅' }] } : {}));
    await w.update({ minutes: 1 });
    await w.update({ minutes: 2 });
    const [first, second] = w.asked;
    expect(first.history.map(m => m.role)).toEqual(['system', 'user']);
    expect(second.history.map(m => m.role)).toEqual(['system', 'user', 'assistant', 'tool', 'user']);
    const [, told, call, result, now] = second.history as WireMessage[];
    expect(call.reasoning_content).toBe('想法1');
    expect(call.tool_calls).toEqual([{ id: 'c1', type: 'function', function: { name: 'world', arguments: expect.stringContaining('坐在床边') } }]);
    expect(result).toEqual({ role: 'tool', tool_call_id: 'c1', content: '没有照办：\n- 没有「王五」这个人。' });
    // the earlier run as it was told, without the state of its time: the latest run shows the state of now
    expect(told.content).toContain('【03:58 起，接下来 1 分钟（到 03:59）】');
    expect(told.content).not.toContain('# 此刻');
    expect(asking(first)).toContain('# 此刻');
    expect(now.content).toContain('# 此刻');
    expect(now.content).toContain('【03:59 起，接下来 2 分钟（到 04:01）】');
    // it reads the chat on from where the run before had read to
    expect(w.reads).toEqual([undefined, { i: 1, len: 0 }]);
    expect(w.state().people['饼叔'].doing).toBe('坐在床边');
    expect(w.summaries).toHaveLength(0); // no threshold: no summary
  });

  it('cancels the routine steps of the people it takes off them, and is told what it cancelled', async () => {
    const w = setup((_ask, n) => (n === 1 ? { people: [{ id: '素霞', place: '客厅', doing: '贴着墙听', cancel: ['04:00'] }] } : null));
    await w.update({ minutes: 1 });
    expect(w.state().people['素霞'].cancelled).toEqual(['04:00']);
    await w.update({ minutes: 2 });
    expect(w.state().people['素霞'].place).toBe('客厅');
    expect(asking(w.asked[1])).toContain('取消了的作息：04:00');
  });

  it('starts a new conversation in another module, and notes a loop starting over', async () => {
    const w = setup((_, n) => (n === 2 ? { minutes: 15, people: [{ id: '饼叔', alive: false }] } : n === 3 ? { minutes: 5, people: [{ id: '蒋明燃', alive: false }] } : {}));
    await w.update({ minutes: 1 });
    expect(w.log().turns).toHaveLength(1);
    // the player dies, the others after, and the player wakes again: the next run says so
    await w.update({ people: [{ id: '你', alive: false }] });
    expect(w.state().loop?.n).toBe(2);
    await w.update({ minutes: 1 });
    expect(asking(w.asked.at(-1)!)).toContain('循环重新开始了，这是第2次');
    const s = w.state(), log = w.log();
    s.module = '大楼';
    expect(newLog(data, s, 0).module).toBe('大楼');
    expect(log.module).toBe('食人魔之夜');
  });

  it('past the first threshold it writes a summary off the cache of its last run; once the second followed, the summary takes the place of the runs it covers', async () => {
    const w = setup(() => ({}), { compress: { at: 300, after: 100 }, summary: '饼叔一直在主卧。' });
    await w.update({ minutes: 1 });
    await new Promise(r => setTimeout(r, 0));
    // the data and a run are past 300: asked at once, with the run as it was sent
    expect(w.summaries).toHaveLength(1);
    const [sum] = w.summaries, [first] = w.asked;
    expect(sum.history.slice(0, first.history.length)).toEqual(first.history);
    expect(sum.history.slice(first.history.length).map(m => m.role)).toEqual(['assistant', 'tool', 'user']);
    expect(sum.history.at(-1)!.content).toBe(data.world!.summary);
    // the next run keeps it aside: nothing has followed the run it covers yet, and 100 must
    await w.update({ minutes: 1 });
    expect(w.log().pending).toMatchObject({ upTo: 'c1', text: '饼叔一直在主卧。' });
    expect(w.asked[1].history.some(m => m.content.includes('饼叔一直在主卧'))).toBe(false);
    await w.update({ minutes: 1 });
    const third = w.asked[2].history;
    expect(third[1]).toEqual({ role: 'system', content: '# 之前的经过（你自己写的摘要）\n饼叔一直在主卧。' });
    expect(third.filter(m => m.role === 'assistant').map(m => m.tool_calls![0].id)).toEqual(['c2']);
    expect(w.log().pending).toBeUndefined();
    expect(w.log().turns.map(t => t.id)).toEqual(['c2', 'c3']);
  });

  it('with nothing to wait for after the summary, it replaces the runs at the next run', async () => {
    const w = setup(() => ({}), { compress: { at: 300, after: 0 }, summary: '摘要。' });
    await w.update({ minutes: 1 });
    await new Promise(r => setTimeout(r, 0));
    await w.update({ minutes: 1 });
    expect(w.asked[1].history[1]).toEqual({ role: 'system', content: '# 之前的经过（你自己写的摘要）\n摘要。' });
    expect(w.asked[1].history.filter(m => m.role === 'assistant')).toHaveLength(0);
  });

  it('what it does in the places the player looks into is told: people seen there, doors opened; not elsewhere', async () => {
    const w = setup(() => ({ people: [{ id: '素霞', place: '厨房', doing: '打开冰箱' }], flags: { 厨房门: '开', 厨房灯: '开', 王哥家木门: '开' } }));
    // the entrance next door is dark: nobody is seen there
    expect(stateMacro(data, w.state())).not.toContain('看得到（');
    const text = await w.update({ minutes: 1 });
    expect(text).toMatch(/素霞（玩家还不知道名字，称呼「[^」]+」）在厨房：打开冰箱/);
    expect(text).toContain('厨房门：关→开');
    expect(text).not.toContain('王哥家木门'); // across the corridor, out of sight
    expect(asking(w.asked[0])).not.toContain('玩家看得到的地方'); // only the living room: the kitchen door shut and the entrance dark when it was asked
    // the GM goes on seeing her there, and the door as it is
    expect(stateMacro(data, w.state())).toMatch(/看得到（没有门或门开着，连着客厅）：厨房：素霞/);
  });

  it('a summary whose runs a regenerated reply undid is dropped', () => {
    const log: WorldLog = { module: '食人魔之夜', head: '', headTokens: 0, pending: { text: '旧的', upTo: 'gone', tokens: 2 }, turns: [] };
    expect(applySummary(log, 0)).toBe(false);
    expect(log.pending).toBeUndefined();
  });

  it('with a preset: its enabled prompts in its order, the conversation where the chat history goes, its parameters', () => {
    const req = { system: '世界的说明', history: [{ role: 'system' as const, content: '游戏资料' }, { role: 'user' as const, content: '这一段' }] };
    const preset: PresetData = {
      prompts: [
        { identifier: 'main', content: '主提示 {{user}}', role: 'system' },
        { identifier: 'charDescription', marker: true },
        { identifier: 'chatHistory', marker: true },
        { identifier: 'off', content: '关着的' },
        { identifier: 'deep', content: '插在聊天里的', injection_position: 1, role: 'user' },
        { identifier: 'jailbreak', content: '最后的', role: 'system' },
      ],
      prompt_order: [
        { character_id: 100000, order: [{ identifier: 'main', enabled: false }] },
        { character_id: 100001, order: ['main', 'charDescription', 'deep', 'chatHistory', 'off', 'jailbreak'].map(identifier => ({ identifier, enabled: identifier !== 'off' })) },
      ],
      temperature: 0.7, top_p: 0.9, reasoning_effort: 'low', openai_max_tokens: 6000,
    };
    expect(presetMessages(req, preset, t => t.replace('{{user}}', '邵澜'))).toEqual([
      { role: 'system', content: '世界的说明' },
      { role: 'system', content: '主提示 邵澜' },
      { role: 'system', content: '游戏资料' },
      { role: 'user', content: '这一段' },
      { role: 'user', content: '插在聊天里的' },
      { role: 'system', content: '最后的' },
    ]);
    // no chat history in the preset: the conversation at the end
    expect(presetMessages(req, { prompts: preset.prompts, prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }] }] }, t => t).at(-1)).toEqual({ role: 'user', content: '这一段' });
    expect(presetParams(preset)).toEqual({ temperature: 0.7, top_p: 0.9, reasoning_effort: 'low' });
    expect(presetParams(null)).toEqual({});
  });

  it('turned off in the settings: no world, and a death is settled by the GM as before', async () => {
    let saved: GameState | undefined = start();
    let asked = 0;
    const tools = makeTools({ data: async () => data, load: () => structuredClone(saved), save: async x => { saved = x; }, world: async () => { asked++; return { tool_calls: [] }; }, worldOn: () => false });
    const update = tools.find(t => t.name === 'update')!;
    await update.action({ minutes: 2 });
    expect(String(await update.action({ people: [{ id: '你', alive: false }] }))).toContain('【等待】邵澜死了');
    expect(asked).toBe(0);
  });

  it('when the world does not answer, the step goes on; after a death the GM is told to settle it as before', async () => {
    let w = setup(() => null);
    expect(await w.update({ minutes: 2 })).toContain('游戏开始！');
    w = setup(() => null);
    expect(await w.update({ people: [{ id: '你', alive: false }] })).toContain('【等待】邵澜死了');
  });
});

describe('骇夜 in SillyTavern: undoing with the messages (history.ts)', () => {
  /** a change as the scripts record it: the diff of a variable, made on it */
  const change = (id: string, before: unknown, after: unknown): Change => ({ id, v: VAR, ops: diff(before, after) });

  it('a diff undoes and redoes a real step of the game, and keeps an added log line small', async () => {
    const before = start();
    const after = structuredClone(before);
    gm(after, e => e.apply({ minutes: 2 }));
    const ops = diff(before, after);
    // the record is newest first: its new lines are added at the start, not the whole record again
    const log = ops.find(o => o.p.join('.') === 'log');
    expect(log && 'add' in log && log.at).toBe('start');
    expect(JSON.stringify(ops).length).toBeLessThan(JSON.stringify(after).length);
    const back = undo(structuredClone(after), ops);
    expect(back).toEqual(before);
    expect(redo(back, ops)).toEqual(after);
  });

  it('undoing added lines finds them where they are, beside a line added by hand since', () => {
    const before = { log: ['b', 'a'] }, after = { log: ['c', 'b', 'a'] };
    const ops = diff(before, after);
    expect(undo({ log: ['手', 'c', 'b', 'a'] }, ops)).toEqual({ log: ['手', 'b', 'a'] });
    const end = diff({ t: [1] }, { t: [1, 2] });
    expect(undo({ t: [1, 2, 9] }, end)).toEqual({ t: [1, 9] });
  });

  it('values added, taken away and the variable itself', () => {
    const a = { x: 1, keep: { y: [1, 2] }, gone: 'g' };
    const b = { x: 2, keep: { y: [1, 2, 3], z: true }, list: [4] };
    const ops = diff(a, b);
    expect(undo(structuredClone(b), ops)).toEqual(a);
    expect(redo(structuredClone(a), ops)).toEqual(b);
    // created, then undone: no variable at all
    const made = diff(undefined, b);
    expect(undo(structuredClone(b), made)).toBeUndefined();
    expect(redo(undefined, made)).toEqual(b);
    expect(diff(a, structuredClone(a))).toEqual([]);
  });

  it('plan: a regenerated reply undoes its changes, newest first; a swipe brought back makes its own again', () => {
    const [a, b, c] = [change('a', 0, 1), change('b', 1, 2), change('c', 2, 3)];
    // first look at a chat: what is on the messages is in effect
    expect(plan(undefined, [a, b])).toEqual({ revert: [], apply: [], ledger: ['a', 'b'] });
    // the last two messages deleted
    expect(plan(['a', 'b', 'c'], [a])).toEqual({ revert: ['c', 'b'], apply: [], ledger: ['a'] });
    // a tool call's change not on its message yet stays
    expect(plan(['a', 'b'], [a], ['b'])).toEqual({ revert: [], apply: [], ledger: ['a', 'b'] });
    // swiped back to the swipe that had c
    expect(plan(['a'], [a, c])).toEqual({ revert: [], apply: [c], ledger: ['a', 'c'] });
    // swiped from b's swipe to c's
    expect(plan(['a', 'b'], [a, c])).toEqual({ revert: ['b'], apply: [c], ledger: ['a', 'c'] });
    // a message in the middle deleted: what was written after it stands on it, so its change stays in effect
    expect(plan(['a', 'b', 'c'], [a, c])).toEqual({ revert: [], apply: [], ledger: ['a', 'b', 'c'] });
    // ... until the messages after it go too: then it is undone with theirs
    expect(plan(['a', b, 'c'], [a])).toEqual({ revert: ['c', b], apply: [], ledger: ['a'] });
  });

  it('plan: a range deleted oldest first, one message at a time, as SillyTavern\'s /del and /cut do', () => {
    const [a, b, c, d] = [change('a', 0, 1), change('b', 1, 2), change('c', 2, 3), change('d', 3, 4)];
    let ledger: Array<string | Change> = ['a', 'b', 'c', 'd'];
    const reverted: string[] = [];
    // the messages holding b, c, d deleted in that order
    for (const present of [[a, c, d], [a, d], [a]]) {
      const p = plan(ledger, present);
      reverted.push(...p.revert.map(e => (typeof e === 'string' ? e : e.id)));
      ledger = p.ledger;
    }
    expect(reverted).toEqual(['d', 'c', 'b']);
    expect(ledger).toEqual(['a']);
    expect(plan(['a'], [a, b, c]).apply.map(x => x.id)).toEqual(['b', 'c']);
    void d;
  });

  it('the world\'s reply as each backend sends it', () => {
    const args = { people: [] };
    expect(worldReply({ choices: [{ message: { content: '', tool_calls: [{ id: 't1', function: { name: 'world', arguments: '{"people":[]}' } }] } }] })?.tool_calls?.[0].id).toBe('t1');
    const claude = worldReply({ content: [{ type: 'thinking', thinking: '想' }, { type: 'tool_use', id: 't2', name: 'world', input: args }] });
    expect(claude).toEqual({ content: '', reasoning: '想', tool_calls: [{ id: 't2', function: { name: 'world', arguments: args } }] });
    expect(worldReply({ responseContent: { parts: [{ functionCall: { name: 'world', args } }] } })?.tool_calls?.[0].function?.arguments).toEqual(args);
    expect(worldReply({ choices: [{ message: { content: '摘要' } }] })?.content).toBe('摘要');
    expect(worldToolChoice('claude', 'world')).toBe('any');
    expect(worldToolChoice('custom', 'world')).toEqual({ type: 'function', function: { name: 'world' } });
  });
});

describe('the line a tool call shows (calls.ts)', () => {
  it('says what the player did, not what the others did', () => {
    expect(callLine('update', {
      minutes: 2,
      acts: [{ act: '拨号', on: '红色座机', who: '你' }, { act: '敲门', who: '邵澜' }],
      take: [{ item: '钥匙' }, { item: '纸条', from: '邵澜' }, { item: '刀', who: '邵澜' }],
    })).toBe('变动 · 拨号红色座机 · 拿起钥匙 · 2分钟');
    expect(callLine('update', { people: [{ id: '邵澜', place: '厨房' }] })).toBe('变动 · 记录');
    // an attack: not on whom (a name the player may not know), and not another's on the player
    expect(callLine('update', { acts: [{ act: '攻击', on: '素霞' }, { act: '攻击', who: '素霞', on: '你' }] })).toBe('变动 · 攻击');
    expect(callMessage('update', { move: '厨房', minutes: 2 })).toBe('变动：去厨房，2分钟');
  });

  it('cuts a long line short', () => {
    expect(callLine('update', { move: '一', look: '二', open: '三', buy: [{ item: '四' }], minutes: 5, end: '逃出' }))
      .toBe('变动 · 去一 · 打开三 · 查看二 · 购买四 · …');
    expect(callLine('check', { action: '撬开一扇很重很重很重很重很重很重很重很重很重很重的铁门' })).toBe('判定 · 撬开一扇很重很重很重很重很重很重很重很重很重很…');
    expect(callLine('someone_else', {})).toBeUndefined();
  });
});
