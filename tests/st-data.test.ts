/**
 * Runs the full assembly pipeline over the local SillyTavern data directory (read-only).
 * Skipped when no ST directory is configured.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import { STData } from '../src/server/stdata';
import { assemble } from '../src/core/prompt/assemble';
import { layoutPrompt } from '../src/core/prompt/layout';
import { VariableStore } from '../src/core/vars';
import { convertCharacterBook } from '../src/core/st/card';
import { normalizeRegexScript } from '../src/core/regex';
import { DEFAULT_WI_SETTINGS, type LoreBookRef } from '../src/core/worldinfo/scan';
import type { ChatMessage, ChatMetadata } from '../src/core/st/types';

const ST_DIR = process.env.ST_DATA_DIR ?? 'D:/sillytavern/SillyTavern/data/default-user';
const st = new STData(ST_DIR);
const has = fs.existsSync(`${ST_DIR}/characters`);

describe.skipIf(!has)('real SillyTavern data', async () => {
  const settings = has ? await st.settingsSummary() : null;
  const chars = has ? await st.listCharacters() : [];
  const presets = has ? await st.listPresets() : [];

  it('reads characters, worlds and presets', () => {
    expect(chars.length).toBeGreaterThan(0);
    expect(presets.length).toBeGreaterThan(0);
  });

  for (const summary of chars) {
    it(`assembles ${summary.name}`, async () => {
      const character = await st.getCharacter(summary.avatar);
      const books: LoreBookRef[] = [];
      const worldName = character.data.extensions?.world;
      if (worldName) {
        const w = await st.getWorld(worldName);
        if (w) books.push({ name: worldName, source: 'character', entries: Object.values(w.entries) });
      } else if (character.data.character_book) {
        const w = convertCharacterBook(character.data.character_book, character.name);
        books.push({ name: character.name, source: 'character', entries: Object.values(w.entries) });
      }

      const chats = await st.listChats(summary.avatar);
      let messages: ChatMessage[] = [];
      let metadata: ChatMetadata = { variables: {} };
      if (chats.length) {
        const c = await st.readChat(summary.avatar, chats[0].file);
        messages = c.messages;
        metadata = c.header.chat_metadata;
      } else {
        messages = [{ name: character.name, is_user: false, mes: character.data.first_mes }];
      }
      messages = [...messages, { name: settings!.userName, is_user: true, mes: '你好，继续。' }];

      const globals = { ...settings!.globalVariables };
      const vars = new VariableStore({
        chat: () => messages,
        metadata: () => metadata,
        globals: () => globals,
        characterVars: () => ({}),
        presetVars: () => ({}),
        scriptVars: () => ({}),
        changed: () => {},
      });
      const regex = [
        ...settings!.regex,
        ...((character.data.extensions?.regex_scripts as any[]) ?? []),
      ].map(normalizeRegexScript);

      for (const presetName of [settings!.presetName, ...presets.slice(0, 3)]) {
        const preset = await st.getPreset(presetName);
        if (!preset) continue;
        const { plan } = assemble({
          type: 'normal',
          character,
          userName: settings!.userName,
          persona: settings!.personas[0] ?? null,
          chat: messages,
          metadata: structuredClone(metadata),
          chatId: 'test',
          preset,
          books,
          regex,
          vars,
          wiSettings: { ...DEFAULT_WI_SETTINGS, ...settings!.wi },
          isDryRun: true,
          random: () => 0.5,
        });
        const result = layoutPrompt(plan, { mode: 'conversation' });
        expect(result.messages.length).toBeGreaterThan(0);
        expect(result.messages.some(m => m.role === 'user')).toBe(true);
        for (const inj of plan.injections) {
          if (inj.content.trim()) expect(result.messages.some(m => m.content.includes(inj.content.trim()))).toBe(true);
        }
        expect(new Set(result.newLore.map(l => l.id)).size).toBe(result.newLore.length);
        expect(result.tokens).toBeLessThanOrEqual(plan.budget.maxContext - plan.budget.maxTokens);
      }
    });
  }
});
