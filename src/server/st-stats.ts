/**
 * SillyTavern's character stats (src/endpoints/stats.js): per card, the generation time, words, messages, swipes,
 * chat size and first and last chat dates, counted from its chat files, kept in `stats.json` in the user's folder.
 * ST counts every user's at startup; here a user's are read (or counted) the first time they are asked for.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import writeFileAtomic from 'write-file-atomic';

const STATS_FILE = 'stats.json';
const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const FAR_FUTURE = new Date('9999-12-31T23:59:59.999Z').getTime();

/** ST parseTimestamp: a message date in any of the forms ST wrote over the years, as milliseconds (0 unknown). */
export function parseTimestamp(timestamp: unknown): number {
  if (!timestamp) return 0;
  if (timestamp instanceof Date) return timestamp.getTime();
  if (typeof timestamp === 'number' || /^\d+$/.test(String(timestamp))) {
    const unixTime = Number(timestamp);
    return Number.isFinite(unixTime) && unixTime >= 0 ? new Date(unixTime).getTime() : 0;
  }
  const text = String(timestamp);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(text)) return new Date(text).getTime();
  const fromMeridiem = (_: string, month: string, day: string, year: string, hour: string, minute: string, meridiem: string) => {
    const hour24 = meridiem.toLowerCase() === 'pm' ? (parseInt(hour, 10) % 12) + 12 : parseInt(hour, 10) % 12;
    return `${year}-${monthNames.indexOf(month) + 1}-${day.padStart(2, '0')}T${hour24.toString().padStart(2, '0')}:${minute.padStart(2, '0')}:00`;
  };
  const fromHumanized = (_: string, year: string, month: string, day: string, hour: string, min: string, sec: string, ms?: string) =>
    `${year.padStart(4, '0')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}T${hour.padStart(2, '0')}:${min.padStart(2, '0')}:${sec.padStart(2, '0')}${ms !== undefined ? `.${ms.padStart(3, '0')}` : ''}Z`;
  const formats: Array<[RegExp, (...m: any[]) => string]> = [
    [/(\w+)\s(\d{1,2}),\s(\d{4})\s(\d{1,2}):(\d{1,2})(am|pm)/i, fromMeridiem],
    [/(\d{4})-(\d{1,2})-(\d{1,2})@(\d{1,2})h(\d{1,2})m(\d{1,2})s(\d{1,3})ms/, fromHumanized],
    [/(\d{4})-(\d{1,2})-(\d{1,2})@(\d{1,2})h(\d{1,2})m(\d{1,2})s/, fromHumanized],
    [/(\d{4})-(\d{1,2})-(\d{1,2}) @(\d{1,2})h (\d{1,2})m (\d{1,2})s (\d{1,3})ms/, fromHumanized],
  ];
  for (const [pattern, convert] of formats) {
    const m = text.match(pattern);
    if (m) return new Date(convert(...m)).getTime();
  }
  return 0;
}

const countWords = (str: string) => str.match(/\b\w+\b/g)?.length ?? 0;
const genTime = (started: unknown, finished: unknown) => Number(new Date(finished as string)) - Number(new Date(started as string));

/** ST calculateTotalGenTimeAndWordCount over one chat file. */
function chatTotals(file: string, seen: Set<string>) {
  let lines: string[];
  try {
    lines = fs.readFileSync(file, 'utf8').split('\n');
  } catch (error) {
    console.error(`Error reading file at ${file}: ${error}`);
    lines = [];
  }
  const t = { totalGenTime: 0, userWordCount: 0, nonUserWordCount: 0, userMsgCount: 0, nonUserMsgCount: 0, totalSwipeCount: 0, firstChatTime: FAR_FUTURE };
  for (const line of lines) {
    if (!line.length) continue;
    try {
      const json = JSON.parse(line);
      if (json.mes) {
        const hash = crypto.createHash('sha256').update(json.mes).digest('hex');
        if (seen.has(hash)) continue;
        seen.add(hash);
      }
      if (json.gen_started && json.gen_finished) {
        const time = genTime(json.gen_started, json.gen_finished);
        t.totalGenTime += time;
        if (json.swipes && !json.swipe_info) t.totalGenTime += time * json.swipes.length;
      }
      if (json.mes) {
        const words = countWords(json.mes);
        if (json.is_user) { t.userWordCount += words; t.userMsgCount++; } else { t.nonUserWordCount += words; t.nonUserMsgCount++; }
      }
      if (json.swipes && json.swipes.length > 1) {
        t.totalSwipeCount += json.swipes.length - 1;
        for (let i = 1; i < json.swipes.length; i++) {
          const words = countWords(json.swipes[i]);
          if (json.is_user) { t.userWordCount += words; t.userMsgCount++; } else { t.nonUserWordCount += words; t.nonUserMsgCount++; }
        }
      }
      if (json.swipe_info && json.swipe_info.length > 1) {
        for (let i = 1; i < json.swipe_info.length; i++) {
          const swipe = json.swipe_info[i];
          if (swipe.gen_started && swipe.gen_finished) t.totalGenTime += genTime(swipe.gen_started, swipe.gen_finished);
        }
      }
      if (json.is_user) t.firstChatTime = Math.min(parseTimestamp(json.send_date), t.firstChatTime);
    } catch (error) {
      console.error(`Error parsing line ${line}: ${error}`);
    }
  }
  return t;
}

/** ST calculateStats: one card's stats from the files of its chats folder. */
function cardStats(chatsDir: string, avatar: string): Record<string, Record<string, number>> {
  const chatDir = path.join(chatsDir, avatar.replace('.png', ''));
  const stats = { total_gen_time: 0, user_word_count: 0, non_user_word_count: 0, user_msg_count: 0, non_user_msg_count: 0, total_swipe_count: 0, chat_size: 0, date_last_chat: 0, date_first_chat: FAR_FUTURE };
  const seen = new Set<string>();
  if (fs.existsSync(chatDir)) {
    for (const chat of fs.readdirSync(chatDir)) {
      const r = chatTotals(path.join(chatDir, chat), seen);
      stats.total_gen_time += r.totalGenTime || 0;
      stats.user_word_count += r.userWordCount || 0;
      stats.non_user_word_count += r.nonUserWordCount || 0;
      stats.user_msg_count += r.userMsgCount || 0;
      stats.non_user_msg_count += r.nonUserMsgCount || 0;
      stats.total_swipe_count += r.totalSwipeCount || 0;
      const chatStat = fs.statSync(path.join(chatDir, chat));
      stats.chat_size += chatStat.size;
      stats.date_last_chat = Math.max(stats.date_last_chat, Math.floor(chatStat.mtimeMs));
      stats.date_first_chat = Math.min(stats.date_first_chat, r.firstChatTime);
    }
  }
  return { [avatar]: stats };
}

/** each user's stats, by the user's folder */
const STATS = new Map<string, Record<string, any>>();

const save = (root: string, stats: Record<string, any>) => writeFileAtomic(path.join(root, STATS_FILE), JSON.stringify(stats));

/** ST recreateStats: every card's stats counted again from its chats (`cards`: the card files), and saved. */
export async function recreateStats(root: string, chatsDir: string, cards: string[]): Promise<Record<string, any>> {
  let stats: Record<string, any> = {};
  for (const card of cards.filter(file => file.endsWith('.png'))) stats = { ...stats, ...cardStats(chatsDir, card) };
  stats.timestamp = Date.now();
  STATS.set(root, stats);
  await save(root, stats);
  return stats;
}

/** ST's /api/stats/get: the user's stats, read from stats.json or counted when there is none (ST's init). */
export async function getStats(root: string, chatsDir: string, cards: () => Promise<string[]>): Promise<Record<string, any>> {
  const known = STATS.get(root);
  if (known) return known;
  try {
    const stats = JSON.parse(await fsp.readFile(path.join(root, STATS_FILE), 'utf8'));
    STATS.set(root, stats);
    return stats;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT' && !(err instanceof SyntaxError)) throw err;
    return recreateStats(root, chatsDir, await cards());
  }
}

/** ST setCharStats (/api/stats/update): the page's stats object, stamped, in place of the user's. */
export async function setStats(root: string, stats: Record<string, any>): Promise<void> {
  stats.timestamp = Date.now();
  STATS.set(root, stats);
  await save(root, stats);
}
