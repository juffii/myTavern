/**
 * The model's four tools. Three go through the engine; the fourth asks the player.
 * - check (判定): a tree the model writes for something whose outcome is not sure; the tool rolls a d100 and carries out one branch
 * - update (变动): what happened this step: time, places, people, things, flags, clues, endings
 * - lookup (查阅): the GM's data already handed over, read only
 * - ask (抉择): a choice box in the middle of a reply
 * They are built over a store (load, save, data) so the tests can run them without a page.
 */
import { asList, HUB, person, place, places, type GameData, type Module } from './data';
import { callMessage } from './calls';
import { Engine, YOU, type Change, type CheckArgs, type WorldChange } from './engine';
import { endingCard, laterCard, memoryCard, personCard, trackCard, truthCard } from './gm';
import type { ToolDef, ToolHost } from './env';
import type { GameState } from './state';
import {
  againInput, applySummary, logTokens, newLog, playerRefused, readWorld, resultText, TOOL, turnInput, worldChat, worldHas,
  type TurnInput, type WorldLog, type WorldReply, type WorldRunner,
} from './world';

export interface Store {
  data(): Promise<GameData>;
  load(): GameState | undefined;
  save(s: GameState): Promise<void>;
  ask?(question: string, options: string[], custom: boolean): Promise<{ choice?: string; custom?: string } | null>;
  /** runs the world's model (world.ts): the people away from the player; without it the GM runs them */
  world?: WorldRunner;
  /** whether the world is on (the game's settings); on when not given */
  worldOn?(): boolean;
  /** the world's conversation in this chat, a copy to change, and saving it */
  worldLog?(): WorldLog | undefined;
  saveWorldLog?(log: WorldLog): Promise<void>;
  /**
   * The chat since `read` (where the world's last run had read to), for the world: what the player said, what
   * the GM wrote; the latest few messages when it has read nothing yet. With where it reads to now.
   */
  story?(read?: WorldLog['read']): { text: string; read?: WorldLog['read'] };
  /** a text's size in tokens */
  count?(text: string): Promise<number>;
  /**
   * The world's compression, in tokens: at `at` its conversation gets summarized (0: never); once `after` more
   * followed the summary, it replaces the runs it covers (0: at the next run).
   */
  compress?(): { at: number; after: number };
}

/** a summary of the world's conversation, being written or written, outside any tool call (see runWorld) */
interface Summarizing {
  job?: Promise<void>;
  ready?: { upTo: string; text: string };
}

/** a text's size when the page cannot count it: about what a Chinese text takes */
const roughly = (text: string) => Math.ceil(text.length * 0.7);

/**
 * The world runs with the clock. When a call of the GM's is to take time (`ahead`), the world is asked before
 * the clock moves: told how long the GM means it to be, it decides what the people away from the player do in
 * that time, and may give minutes of its own in place of the GM's. Then `ahead.pass` lets the time pass and
 * carries its answer out. After the player's death it runs the rest round by round, saying how long each
 * is. Its failure leaves the step as it was (and, after a death, hands the GM the old notice to decide it
 * off the page).
 *
 * Its conversation is written in the tool call, so a reply regenerated or deleted takes its runs back with
 * the state. The summary is written by the world's model after a run, without holding up the step; it is
 * kept here meanwhile, and goes into the conversation at the next run, waiting there until enough followed
 * the runs it covers (the settings' second threshold), then takes their place.
 */
/** The time a call of the GM's is about to take, and how it passes: with the world's answer and minutes, or without (null). Returns the tool's reply to the world. */
interface Ahead { minutes: number; pass(w: WorldChange | null): string }

async function runWorld(store: Store, data: GameData, e: Engine, loop: number | undefined, step: string, summarizing: Summarizing, host?: ToolHost, ahead?: Ahead): Promise<boolean> {
  const s = e.s, world = store.world!;
  if (s.loop?.n !== loop || s.phase !== 'play') return false;
  if (!ahead && !e.waiting) return false;
  // said on the call's line while the world runs, for the player to see: nothing of what the call did, nor of how
  // long the world runs (after a death, how long the others last)
  host?.status?.('世界引擎在推进……');
  const count = (text: string) => (store.count ? store.count(text).catch(() => roughly(text)) : Promise.resolve(roughly(text)));
  const { at: limit, after } = store.compress?.() ?? { at: 0, after: 0 };

  const saved = store.worldLog?.();
  const log = saved && saved.module === s.module ? saved : newLog(data, s, 0);
  if (!log.headTokens) log.headTokens = await count(`${data.world?.system ?? ''}\n${log.head}`);
  const again = log.loop !== loop ? loop : undefined;
  const read = store.story?.(log.read);
  let kept = false, told = false;

  /** one run: asked with the conversation so far, carried out by `act` (which gives the tool's reply), kept in the conversation */
  const run = async (input: TurnInput, act: (w: NonNullable<ReturnType<typeof readWorld>>) => string) => {
    const l = log;
    if (summarizing.ready) {
      if (!l.pending && l.turns.some(t => t.id === summarizing.ready!.upTo)) l.pending = { ...summarizing.ready, tokens: await count(summarizing.ready.text) };
      summarizing.ready = undefined;
    }
    if (applySummary(l, Math.max(0, after))) l.summaryTokens = await count(l.summary ?? '');
    // the state of the run before goes: this run shows the state of now
    const last = l.turns.at(-1);
    if (last?.state) { last.tokens -= last.stateTokens ?? 0; delete last.state; delete last.stateTokens; }
    let reply: WorldReply | null = null;
    try { reply = await world({ ...worldChat(data, l, input), tool: TOOL }); } catch (err) { console.warn('[骇夜] 世界没有回应', err); }
    const w = reply && readWorld(reply);
    if (!reply || !w) return null;
    const call = asList(reply.tool_calls).find(c => c.function?.name === TOOL.function.name) ?? asList(reply.tool_calls)[0];
    const args = typeof call?.function?.arguments === 'string' ? call.function.arguments : JSON.stringify(call?.function?.arguments ?? w);
    const turn = {
      id: call?.id || `world_${l.turns.length}_${s.time}`, told: input.told, asked: input.asked, state: input.state,
      ...(reply.reasoning ? { reasoning: reply.reasoning } : {}), ...(reply.content ? { content: reply.content } : {}),
      args, result: act(w),
    };
    const stateTokens = await count(input.state);
    l.turns.push({ ...turn, stateTokens, tokens: stateTokens + await count([turn.told, turn.asked, turn.reasoning, turn.content, args, turn.result].filter(Boolean).join('\n')) });
    kept = true;
    summarize(store, data, l, limit, summarizing);
    return w;
  };

  try {
    if (ahead) {
      // an answer with the player in it was written around what it did to them: none of it is done, and the
      // world is asked once more for the same minutes; the clock has not moved meanwhile
      let mine: string[] = [];
      const act = (w: WorldChange) => ((mine = e.playerParts(w)).length ? resultText([playerRefused(mine)]) : ahead.pass(w));
      const input = turnInput(data, s, { from: s.time, step, story: read?.text, again, ahead: ahead.minutes });
      const w = await run(input, act);
      if (mine.length) await run(againInput(input), act);
      // no answer to go by: the time passes all the same
      if (!w || mine.length) ahead.pass(null);
      // its answer may have killed the player (an attack on them), or the time itself (the module's last
      // minute): what is left is run on at once, as after any death, so the call tells how it ends too
      if (!e.waiting) return kept;
      told = true;
    }
    // as many rounds as it takes: each moves the clock on, and a looping module's time runs out (an event that kills the players)
    for (let first = !told; e.waiting; first = false) {
      const w = await run(turnInput(data, s, { from: s.time, step: first ? step : undefined, story: first ? read?.text : undefined, after: true, again: first ? again : undefined }), w => resultText(e.offPageRound(w), e.came));
      if (!w) { e.waitNotice(); return kept; }
    }
    return kept;
  } finally {
    // what it was told is its own once a run of it is kept
    if (kept) {
      log.loop = loop;
      if (read?.read) log.read = read.read;
    }
    await store.saveWorldLog?.(log);
  }
}

/**
 * Once the conversation reaches `limit`, the world's model writes a summary of it, asked with the conversation
 * as the last run sent it (so it reads that request's cache) and an instruction after it (the 世界 entry's
 * 摘要). It runs on its own; what it writes waits in `summarizing` for the next run.
 */
function summarize(store: Store, data: GameData, log: WorldLog, limit: number, summarizing: Summarizing) {
  if (!(limit > 0) || !data.world?.summary || summarizing.job || summarizing.ready || log.pending || !log.turns.length || logTokens(log) < limit) return;
  const upTo = log.turns.at(-1)!.id;
  const chat = worldChat(data, log);
  chat.history.push({ role: 'user', content: data.world.summary });
  summarizing.job = store.world!({ ...chat, tool: TOOL, summary: true })
    .then(reply => {
      const text = String(reply?.content ?? '').trim();
      if (text) summarizing.ready = { upTo, text };
    })
    .catch(err => console.warn('[骇夜] 世界的摘要没有写成', err))
    .finally(() => { summarizing.job = undefined; });
}

/** what a branch of a check brings about: an outcome of a behavior's tree (tree.ts) */
const OUTCOME = {
  type: 'object',
  description: '这条分支的结果，由工具执行。字段都可选',
  properties: {
    text: { type: 'string', description: '发生了什么，一句话' },
    damage: { type: 'string', description: '扣多少生命（满 100，归零就死）：摔、烫、割、淹之类的伤，写数或算式。被人或怪物打的不写在这里，用 next' },
    die: { type: 'boolean', description: '直接死亡。被人或怪物杀的不写在这里，用 next' },
    next: {
      type: 'object',
      description: '接着谁对他下手：工具当场照那个人的资料算躲没躲开、伤了多少。如 {"who": "素霞", "act": "攻击"}。下手的人必须就在他身边（同一个地点），不在身边不要写',
      properties: { who: { type: 'string', description: '下手的人，此刻就在他身边' }, act: { type: 'string', description: '攻击' } },
      required: ['who', 'act'],
    },
    pollution: { type: 'integer', description: '精神污染增加的百分点' },
    track: { type: 'object', description: '副本计量的增加，如 {"计量名": 2}（计量名照交给你的资料）', additionalProperties: { type: 'integer' } },
    lose: { type: 'string', description: '丢掉身上的一样东西' },
    flags: { type: 'object', description: '设下的标记，如 {"后门": "开"}' },
    to: { type: 'string', description: '结果落在谁身上，默认玩家' },
  },
} as const;

const ITEMS = (what: string) => ({
  type: 'array',
  description: what,
  items: { type: 'object', properties: { item: { type: 'string' }, qty: { type: 'integer', description: '数量，默认1' }, note: { type: 'string', description: '备注，如“从储物间拿的”' } }, required: ['item'] },
});
const WHO = { type: 'string', description: '谁，默认玩家' } as const;
const HAND = (what: string, extra: Record<string, unknown>) => {
  const list = ITEMS(what);
  return { ...list, items: { ...list.items, properties: { ...list.items.properties, ...extra } } };
};

export function makeTools(store: Store): ToolDef[] {
  const summarizing: Summarizing = {};
  /** One engine call on the saved state: saved again only when something was done. */
  /**
   * One engine call on the saved state. `change`: an update, which may take time. With a world, the part of it
   * before the clock moves is done first, then the world is asked what the others do in the time it is to
   * take, then the time passes and the rest is done (Engine.before, Engine.after).
   */
  const run = async (act: (e: Engine) => void, write = true, step = '', host?: ToolHost, change?: Change): Promise<string> => {
    const data = await store.data();
    const s = store.load();
    if (!s) return '【未执行】这个聊天还没有游戏状态：等玩家在界面上建好角色。';
    const e = new Engine(data, s, true);
    e.worldRuns = write && !!store.world && !!data.world?.system && store.worldOn?.() !== false;
    const loop = s.loop?.n, module = s.module;
    // the calls of this reply that took no time (a roll, a look) go to the world with the one that does, each
    // with what came of it so far (which branch a check took, what an attack did, who died): the engine decided it
    const stepsNow = () => {
      const came = e.happened().replace(/\s*\n\s*/g, ' ');
      return [...(s.worldSteps ?? []), step && `${step}${came ? `\n→ ${came.length > 600 ? `${came.slice(0, 600)}……` : came}` : ''}`].filter(Boolean);
    };
    let steps: string[] = [], ran = false;
    if (change && e.worldRuns) {
      if (e.before(change, true)) {
        const { walk, total } = e.timeAhead(change);
        let done = false;
        const pass = (w: WorldChange | null) => {
          if (done) return '';
          done = true;
          // minutes of the world's own take the place of the GM's: no shorter than the walk, no longer than was meant
          const own = w && Number(w.minutes) > 0 ? Math.max(walk, 1, Math.min(total, Math.round(Number(w.minutes)))) : undefined;
          let reply = '';
          e.after(change, {
            minutes: own === undefined ? undefined : own - walk,
            world: w ? () => { reply = resultText(e.applyWorld({ ...w, minutes: undefined }), e.came); } : undefined,
          });
          return reply || resultText(['这一段没有照办：时间走到一半，循环重新开始了，或者故事到这里结束了。']);
        };
        if (total > 0 && worldHas(e)) {
          steps = stepsNow();
          ran = await runWorld(store, data, e, loop, steps.join('\n'), summarizing, host, { minutes: total, pass });
        }
        if (!done) pass(null);
      }
    } else act(e);
    if (e.worldRuns) {
      if (!ran) {
        steps = stepsNow();
        // the player dead and others alive, with no time of the GM's for the world to run: it runs what is left
        if (e.waiting) ran = await runWorld(store, data, e, loop, steps.join('\n'), summarizing, host);
      }
      s.worldSteps = ran || s.module !== module || s.loop?.n !== loop ? undefined : steps.slice(-8);
    } else s.worldSteps = undefined;
    if (write) await store.save(s);
    return e.result() || '（没有变化）';
  };

  return [
    {
      name: 'check',
      displayName: '判定',
      description: [
        '判定：一件事结果不确定、没做成有后果时，把可能的结果写成一棵树（tree）交给工具。工具掷一次 d100，取中的那条分支执行并报出：照结果写，不改。',
        'tree 是从上往下的几条分支，每条一个 then（结果）。通常三条：做成了、做成一部分（有代价）、没做成。前面的分支写 chance，这条占百分之几；最后一条不写 chance，剩下的都归它。例：[{"chance": "你.身手 - 20", "then": {"text": "钻过去了"}}, {"chance": "20", "then": {"text": "钻过去了，手电被扯掉", "lose": "手电筒"}}, {"then": {"text": "被她抓住", "next": {"who": "素霞", "act": "攻击"}}}]',
        '分支的条件有三种，可以同时写，都成立才轮到这条：chance（这条占百分之几，掷骰）、test（一条算式成立，不掷骰，如 "你.体魄 >= 60"：够不够、比不比得过是确定的事就用它）、if / unless（标记设了、没设，如 ["厨房门=锁"]）。不写条件的分支一定成立。',
        'chance 和 test 写数或算式。算式里用「名字.属性」取一个人的数：你.身手、素霞.体魄、蒋明燃.生命（属性：体魄、身手、感知、智力、心志；伤势、虚弱、污染工具已经算进去）。做成的机会通常就是做事的人对口的那项属性，专长对口 +15，难 −20，极难 −40，处境有利不利再加减，至多 30；和人较量可以写 50 + 自己的属性 − 对方的属性。照真实情况定，不偏袒玩家：从资料里写着“人打不过”的人或怪物面前逃开、从它身边钻过去、把它制住，都是极难。',
        '结果也照真实情况写。没做成会被人或怪物下手的，那条结果里写 next：{"who": 下手的人, "act": "攻击"}，伤亡由工具照他的资料当场算，不自己写 damage 或 die。只有对方真的下手的那条才写 next，做成了的那条不写。攻击的人必须就在被打的人身边，在同一个地点：对方在别的房间，写了 next 也不会发生，工具不会替他赶过来。对方不在身边时，没做成的后果写别的：弄出了动静、东西没拿到、被困住；动静接着用变动的 sounds 记下，对方听不听得到、过不过来由工具和世界引擎推进。要到别处才做的事，先用变动走到那里，再判定。摔、烫、淹之类别的危险，照实写 damage 或 die。',
        '只在结果真的不确定、没做成有后果时用：跑、躲、撬、游、骗、扛住恐惧。观察、推理、找到线索、和人说话都不判定；直接动手伤人也不判定，用变动的 acts 记“攻击”。',
        '做成只说明动作照说的做成了，效果照对方的资料：资料写着“人打不过”的，砍中了也伤不到它，除非资料写了什么能伤它。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: '要做的事，一句话，如“趁那人背过身的时候从后门溜出去”。只显示在玩家的界面和记录里：用玩家知道的说法，不写玩家还不知道的名字和真相' },
          tree: {
            type: 'array',
            description: '几条分支，从上往下；工具取第一条成立的',
            items: {
              type: 'object',
              properties: {
                chance: { type: 'string', description: '这条分支占百分之几：数或算式，如 "45"、"你.身手 - 20"、"50 + 你.身手 - 素霞.身手"。几条的 chance 依次各占一段，最后一条不写' },
                test: { type: 'string', description: '成立才轮到这条的算式，不掷骰，如 "你.体魄 >= 60"、"你.智力 > 素霞.智力"、"蒋明燃.生命 > 50"' },
                if: { type: 'array', items: { type: 'string' }, description: '这些标记都成立才轮到这条："名字" 是设了，"名字=值" 是等于这个值，如 ["厨房门=锁"]' },
                unless: { type: 'array', items: { type: 'string' }, description: '这些标记都不成立才轮到这条，写法同 if' },
                then: OUTCOME,
              },
              required: ['then'],
            },
          },
        },
        required: ['tree'],
      },
      formatMessage: (a: CheckArgs) => callMessage('check', a),
      action: (a: CheckArgs, host?: ToolHost) => run(e => e.check(a), true, `判定：${JSON.stringify(a)}`, host),
    },
    {
      name: 'update',
      displayName: '变动',
      description: [
        '把这一步故事里发生的变化记进游戏：时间、位置、人物、物品、标记、线索、规则、购买、吃饭、进电梯、结局。字段都可选，一次可以写好几项。',
        '执行顺序：先 flags、people 和 expose（这一步行动的结果），再 move（走过去，路上的时间自动算进去），再 minutes（行动本身花的时间：定时事件、人物的作息、饥饿随之发生），再 look、take、drop、acts、buy、eat、clues、rules，最后 end。',
        '工具返回到达处的样子、到点的事件、人物的变化，还有刚登场的人物、到了时候的资料（以【资料·……】开头，只给你看）。以【未执行】开头的部分没有发生，原因写在后面：叙述要和结果一致。',
        '玩家行动之后、写下一段之前调用；一段叙述里走了路、花了时间、拿了东西、有人受伤，都要记。',
        '有作息的人到点由工具照作息挪动，被挪离作息的位置以后就不再照它走。不在玩家眼前的人谁来推进，<此刻> 里写着。',
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          move: { type: 'string', description: '玩家走到哪个地点。工具按地图找最短的路；门锁着、门禁不够、无路可走时拒绝' },
          with: { type: 'array', items: { type: 'string' }, description: '和玩家一起走的人：要和玩家在同一个地点，不在的不会跟上' },
          minutes: { type: 'integer', description: '行动本身要花几分钟：搜查、交谈、等待、躲藏……走路的时间不用算。这是要过的时间：不在玩家眼前的人在这段时间里做什么，由世界引擎在钟走之前定；它那边中途出了事，实际过的时间会比你写的短，以工具报出的为准' },
          look: { type: 'string', description: '查看一样东西：当前地点「能查看」「看得到的东西」里的，或玩家身上带着的。返回它的样子、上面和里面有什么、藏着的线索、刻在上面的规则。玩家查看过，界面才显示它的卡片' },
          open: { type: 'string', description: '打开当前地点一样关着的东西（抽屉、柜子、冰箱）：里面的东西这才看得到' },
          take: HAND('谁拿到了什么，玩家和别人一样记。玩家说了要拿、或行动列表里有「拿起」的才拿，只是看过的东西不算。一个人把东西给另一个人，写在接的人这里，用 from 写给的人，不用再写 drop', {
            who: { type: 'string', description: '谁拿到，默认玩家' },
            from: { type: 'string', description: '从谁手里接过来（玩家写“你”）；不写就是从拿的人所在的地方捡起来' },
          }),
          drop: HAND('谁用掉、丢掉、放下了什么；放下的东西留在那人所在的地方', { who: WHO }),
          acts: {
            type: 'array',
            description: '谁做了一件由工具照资料算结果的事。两种。一、东西上「能做」的事（查看时工具列出的「能做」；玩家行动列表里有的，或者故事里做了同样的事）：那样东西在他所在的地方，或在他身上；会引出什么，工具照资料执行并报出，没报出的就是什么也没引出。二、对人动手：act 写“攻击”，who 写动手的人，on 写被打的人，动手的人必须就在被打的人身边（同一个地点），不在身边工具不执行；怪物扑向玩家、玩家砍人、两个人打起来都这样记。躲没躲开、伤了多少、死没死，工具照双方的体魄和身手算出并报出，照着写，不要另用 damage、alive 或判定来定这一下的结果',
            items: {
              type: 'object',
              properties: {
                act: { type: 'string', description: '做的事，照「能做」里的字样；对人动手写“攻击”' },
                on: { type: 'string', description: '在哪样东西上做的，只有一处能做时可以不写；攻击时写被打的人（玩家写“你”）' },
                number: { type: 'string', description: '拨号时拨的号码' },
                who: WHO,
              },
              required: ['act'],
            },
          },
          people: {
            type: 'array',
            description: '人物的变化（玩家自己写“你”）',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '名字' },
                place: { type: 'string', description: '去了哪个地点；离开场景写“不在场”。玩家离不开副本，只有结局能让人出去' },
                doing: { type: 'string', description: '在做什么，一句话' },
                damage: { type: 'integer', description: '扣多少生命（满 100，归零就死）：摔、烫、割之类的伤。被人打的不写在这里，用 acts 的攻击' },
                heal: { type: 'integer', description: '恢复多少生命：包扎、上药、歇过来了' },
                alive: { type: 'boolean', description: 'false 死亡。被人打死的不写在这里，用 acts 的攻击' },
                track: { type: 'object', description: '副本计量的直接增减（计量的资料交给你之后才用；吃喝之类用 expose）', additionalProperties: { type: 'integer' } },
                pollution: { type: 'integer', description: '精神污染增减的百分点' },
                money: { type: 'number', description: '余额减少多少（元，写负数）。进账只有副本结局，由工具结算' },
                note: { type: 'string', description: '你给这个人记的一句备注（立场、处境），覆盖旧的' },
                met: { type: 'boolean', description: 'true：玩家见过了这个人（面板列出他）。和玩家同处一地时工具自动记下，只在隔着距离见到时写' },
                learn: { type: 'array', items: { type: 'string' }, description: '这个人得知的线索名或规则编号：玩家告诉了他、他亲眼看到了（和玩家在一起时发现的工具会自动记）' },
                named: { type: 'boolean', description: 'true：玩家知道了这个人的名字（在那之前，玩家的面板用资料里的称呼叫他）' },
                saw: { type: 'string', description: '玩家亲眼看到、亲耳听到的关于这个人的一件事，一句话，记进玩家的角色面板。只写玩家知道的事实，不写你的推断和秘密' },
                sound: { type: 'string', description: '这个人此刻发出的、附近听得到的声音，几个字（“拖东西的声音”“咳嗽声”“电视里的老歌”）；安静了写空字符串。换了地方或在做的事，旧的声音就没了。地图会在声音传来的地方给玩家标出来' },
                loud: { type: 'string', enum: ['轻', '中', '响'], description: '声音传多远：轻只在同一间屋，中传到隔壁（默认），响隔两间也听得到' },
                cancel: { type: 'array', items: { type: 'string' }, description: '取消这个人还没到点的作息步骤：写作息里的时刻，如 ["21:30"]，或 ["全部"]。人还在作息的位置上、却不会照它走了（被吓得不敢出门、被人缠住）时，在推进时间之前（同一次调用里就行）取消。用 place 把他挪去别处的，不用再取消' },
              },
              required: ['id'],
            },
          },
          sounds: {
            type: 'array',
            description: '这一步里只响了一下的声音，从哪里传来：门关上的“咔”、脚步声、东西掉在地上。只写声音和来处，不写是谁弄出来的。玩家听得到的，地图会在来处标出，过两分钟消失。一直在响的声音（拖东西、电视）记在那个人的 sound 上',
            items: {
              type: 'object',
              properties: {
                at: { type: 'string', description: '弄出声音的人所在的地点：站在门外敲门，写门外那一边' },
                text: { type: 'string', description: '什么声音，几个字（“脚步声”“门关上的声音”“玻璃碎了”）' },
                loud: { type: 'string', enum: ['轻', '中', '响'], description: '声音传多远：轻只在同一间屋，中传到隔壁（默认），响隔两间也听得到' },
              },
              required: ['at', 'text'],
            },
          },
          flags: { type: 'object', description: '标记的新值，如 {"后门": "反锁", "台灯": "开"}。门的状态：开、关、锁、反锁、堵死（锁、反锁、堵死的门走不过去）' },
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
          end: { type: 'string', description: '副本结束：结局名，只能写开场资料里交给你的结局。工具结算报酬，然后把玩家送回大楼。没有交给你的结局不用写：故事里真的发生了，工具会报出' },
          memory_to: { type: 'string', description: '结局给的回忆归谁，默认玩家' },
        },
      },
      // the toast the player sees: nothing the player has not been told (an ending's name)
      formatMessage: (c: Change) => callMessage('update', c),
      action: (c: Change, host?: ToolHost) => run(e => e.apply(c), true, `变动：${JSON.stringify(c)}`, host, c),
    },
    {
      name: 'lookup',
      displayName: '查阅',
      description: [
        '查阅已经交给你的资料，结果只给你看；还没交给你的查不到，它会在登场或到了时候随工具结果给出。topic 写：',
        '「地图」整张地图的地名和通路；地点名：去过的地方的全部细节；人物名：交给你的人物设定（和此刻在场、在隔壁的人）和他此刻的状态；',
        '规则编号、线索名、结局名、回忆名；「售卖机」价目表，商品名查价格；其他词：在已经交给你的资料里搜索。',
        '不写 topic 列出能查的东西。',
      ].join(''),
      parameters: { type: 'object', properties: { topic: { type: 'string' } } },
      readOnly: true,
      // the topic is the GM's (a name the player does not know yet)
      formatMessage: () => callMessage('lookup', {}),
      action: async ({ topic }: { topic?: string }) => lookup(await store.data(), store.load(), topic, !!store.world && store.worldOn?.() !== false),
    },
    {
      name: 'ask',
      displayName: '抉择',
      description: '弹出选项框，让玩家亲自做一个关键抉择。只用于真正的分岔：去留、救不救人、信谁、冒险还是保守。选项2到5个，每个一句话，具体可做，分量相当；不要列“其他”，玩家可以自己写。玩家的一次输入里最多用一次；日常的、开放的行动不弹框，做什么由玩家自己输入。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', description: '摆在玩家面前的局面和问题，一两句' },
          options: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 5 },
          allow_custom: { type: 'boolean', description: '允许玩家自己写做法，默认允许' },
        },
        required: ['question', 'options'],
      },
      formatMessage: (a: { question?: string }) => callMessage('ask', a),
      action: async ({ question, options, allow_custom = true }: { question: string; options: string[]; allow_custom?: boolean }) => {
        if (!Array.isArray(options) || options.length < 2) return '【未执行】至少要两个选项。';
        if (!store.ask) return '【未执行】这里弹不出选项框：把抉择写在正文里，由玩家自己输入。';
        const r = await store.ask(question, options.slice(0, 5), allow_custom !== false);
        if (!r) return '玩家关掉了选项框，没有选。';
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
export function lookup(data: GameData, s: GameState | undefined, topic?: string, world = true): string {
  const text = lookupText(data, s, topic, world);
  return s?.module && s.phase !== 'creation' ? new Engine(data, s).fill(text) : text;
}

function lookupText(data: GameData, s: GameState | undefined, topic?: string, world = true): string {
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

  // people away from the player are the world's when it runs: the GM sees them as the player last saw them
  const here = e.where(), worldRuns = world && !!data.world?.system && !!data.modules[s.module];
  const people = Object.keys(s.people).filter(id => id !== YOU && person(m, id) && (s.known.includes(`人:${id}`) || (!!here && s.people[id].place === here)));
  const card = (id: string) => {
    const c = person(m, id)!;
    const later = (c.later ?? []).filter((_, i) => s.known.includes(`后:${id}:${i}`)).map(x => laterCard(c, x));
    return [personCard(m, c), ...later].join('\n');
  };
  const placeText = (id: string) => {
    const p = place(m, id)!;
    const ways = e.edges(p).map(x => `${x.to.id}${x.door ? `（${x.door}${String(s.flags[x.door] ?? '关')}）` : ''}${x.gate ? '（门禁）' : ''}${x.minutes ? `·${x.minutes}分` : ''}`).join('、');
    if (!s.seen.includes(p.id)) return `【地点·${p.name ?? p.id}】还没去过：样子要到了才知道。通往：${ways || '—'}`;
    // a thing's look is handed over when the player looks at it (update's look), not here
    const looked = new Set(s.looked ?? []);
    const things = (p.things ?? []).filter(x => e.conditions(x.if)).map(x => looked.has(`${p.id}/${x.id}`)
      ? `\n查看过·${x.id}：${e.text(x.desc)}${x.hide ? `（能藏人：${x.hide}）` : ''}${x.gm ? `（提示：${x.gm}）` : ''}`
      : `\n能查看·${x.id}（玩家还没查看：要写它的样子，先用变动的 look 查看）`).join('');
    const items = p.id === e.where() ? e.itemsIn(p.id).filter(id => !e.carrying(id)).map(id => `${id}${e.itemSpot(id)}${looked.has(`物:${id}`) ? '' : '（玩家还没查看）'}`) : [];
    const who = p.id !== here ? [] : Object.entries(s.people).filter(([pid, st]) => pid !== YOU && st.place === p.id).map(([pid, st]) => `${e.label(pid)}${st.alive ? '' : '（尸体）'}`);
    return `【地点·${p.name ?? p.id}】${e.text(p.desc)}${p.night ? `\n夜里：${e.text(p.night)}` : ''}\n通往：${ways || '—'}${p.hide ? `\n能藏：${p.hide}` : ''}${p.gm ? `\n（提示：${p.gm}）` : ''}${things}${items.length ? `\n看得到的东西：${items.join('、')}` : ''}${who.length ? `\n此刻在这里：${who.join('、')}` : ''}`;
  };
  /** someone's state: all of it when with the player, or when the GM runs them; else where and when the player last saw them */
  const presentText = (id: string) => {
    const st = s.people[id];
    if ((here && st.place === here) || !worldRuns) return `此刻：${dump(st)}`;
    return `不在玩家眼前（由世界引擎推进）。${st.last ? `玩家最后见到：${st.last.place} ${st.last.t}` : st.met ? '这一回玩家还没见到' : '玩家还没见过'}${st.knows?.length ? `\n知道：${st.knows.join('、')}` : ''}`;
  };
  const rules = s.rules.map(id => (m.rules ?? []).find(r => r.id === id)).filter(Boolean) as NonNullable<Module['rules']>;
  const ruleText = (r: (typeof rules)[number]) => `【规则·${r.id}】「${r.text}」${r.gm && s.known.includes(`规:${r.id}`) ? `（提示：${r.gm}）` : ''}`;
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
      memories.length > 0 && `回忆：${memories.map(x => x.name).join('、')}`,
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
  if (pid) return cap(`${card(pid)}\n${presentText(pid)}`);
  const mate = companions.find(x => norm(x.id) === n || norm(x.name) === n);
  if (mate) return cap(`【同伴·${mate.id}】${dump(mate)}${s.carry[mate.id] ? `\n随身：${dump(s.carry[mate.id])}` : ''}${s.people[mate.id] ? `\n${presentText(mate.id)}` : ''}`);
  const rule = rules.find(r => norm(r.id) === n || norm(r.name) === n);
  if (rule) return ruleText(rule);
  if (n === '规则') return rules.map(ruleText).join('\n') || '玩家还没有见过规则。';
  const clue = clues.find(x => norm(x.id) === n || norm(x.name) === n);
  if (clue) return `【线索·${clue.name ?? clue.id}】${clue.text.trim()}${clue.gm ? `（提示：${clue.gm}）` : ''}`;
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
