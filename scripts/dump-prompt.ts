/** Dev helper: print the assembled prompt for a character/preset from the ST data dir. */
import { STData } from '../src/server/stdata';
import { assemble } from '../src/core/prompt/assemble';
import { layoutPrompt } from '../src/core/prompt/layout';
import { VariableStore } from '../src/core/vars';
import { normalizeRegexScript } from '../src/core/regex';
import { DEFAULT_WI_SETTINGS, type LoreBookRef } from '../src/core/worldinfo/scan';
import type { ChatMessage } from '../src/core/st/types';

const [avatar, presetName, layout = 'conversation'] = process.argv.slice(2);
const st = new STData(process.env.ST_DATA_DIR ?? 'D:/sillytavern/SillyTavern/data/default-user');
const settings = await st.settingsSummary();
const character = await st.getCharacter(avatar);
const books: LoreBookRef[] = [];
const wn = character.data.extensions?.world;
if (wn) { const w = await st.getWorld(wn); if (w) books.push({ name: wn, source: 'character', entries: Object.values(w.entries) }); }
const chats = await st.listChats(avatar);
const c = chats.length ? await st.readChat(avatar, chats[0].file) : { messages: [{ name: character.name, is_user: false, mes: character.data.first_mes }] as ChatMessage[], header: { chat_metadata: {} } as any };
const messages: ChatMessage[] = [...c.messages, { name: settings.userName, is_user: true, mes: '（测试输入）向前走。' }];
const metadata = c.header.chat_metadata;
const vars = new VariableStore({ chat: () => messages, metadata: () => metadata, globals: () => ({}), characterVars: () => ({}), presetVars: () => ({}), scriptVars: () => ({}), changed: () => {} });
const preset = (await st.getPreset(presetName ?? settings.presetName))!;
const { plan } = assemble({ type: 'normal', character, userName: settings.userName, persona: settings.personas[0] ?? null, chat: messages, metadata, chatId: 'dump', preset, books,
  regex: [...settings.regex, ...((character.data.extensions?.regex_scripts as any[]) ?? [])].map(normalizeRegexScript), vars, wiSettings: { ...DEFAULT_WI_SETTINGS, ...settings.wi }, isDryRun: true });
const out = layoutPrompt(plan, { mode: 'conversation' });
for (const [i, m] of out.messages.entries()) {
  const t = m.content.length > 1600 ? m.content.slice(0, 700) + `\n…[${m.content.length - 1400} chars]…\n` + m.content.slice(-700) : m.content;
  console.log(`\n===== #${i} ${m.role}${m.cache ? ' [cache]' : ''} (${m.content.length} chars)\n${t}`);
}
console.log('\n===== blocks');
for (const b of out.blocks) console.log(`#${b.message} ${b.role.padEnd(9)} ${b.kind.padEnd(11)} ${String(b.tokens).padStart(6)}  ${b.label}`);
