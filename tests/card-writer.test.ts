/**
 * Lyra's file format: settings + body files for worldbook entries, regexes, scripts and preset
 * prompts, in Tavern Helper's object shapes. Real data on this machine (myTavern library, SillyTavern
 * data) is round-tripped when present.
 */
import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import * as F from '../examples/lyra/src/format';
import { readCardFromPng } from '../src/server/png';
import { normalizeWorldEntry, convertWorldInfoToCharacterBook, convertCharacterBook } from '../src/core/st/card';
import type { WorldEntry } from '../src/core/st/types';
import { folderOf } from '../src/core/worldinfo/folders';
import { escapeRegExp } from 'lodash-es';

describe('settings block', () => {
  it('splits only the first block and keeps a body that starts with ---', () => {
    const { meta, body } = F.splitFile('---\nenabled: false\n---\n---\n变量更新规则:\n  a: 1\n');
    expect(meta).toEqual({ enabled: false });
    expect(body).toBe('---\n变量更新规则:\n  a: 1\n');
  });
  it('reads text without a block as body only', () => {
    expect(F.splitFile('plain\n---\n')).toEqual({ meta: {}, body: 'plain\n---\n', hasMeta: false });
  });
  it('reports a missing end and broken YAML', () => {
    expect(() => F.splitFile('---\nenabled: false\n')).toThrow('closing ---');
    expect(() => F.splitFile('---\nstrategy: [\n---\n')).toThrow('YAML');
  });
  it('writes lists in flow style and long strings on one line', () => {
    expect(F.dumpYaml({ keys: ['a', 'b'], find_regex: `/${'x'.repeat(120)}/g` })).toBe(`keys: [a, b]\nfind_regex: /${'x'.repeat(120)}/g\n`);
  });
});

describe('worldbook entries', () => {
  it('shows only non-default settings', () => {
    const e = normalizeWorldEntry({ uid: 3, comment: 'MVU', content: 'body', constant: true, position: 4, depth: 0, role: 0, order: 100 }, 3);
    expect(F.entryText(e)).toBe('---\nstrategy:\n  type: constant\nposition:\n  type: at_depth\n  depth: 0\n---\nbody');
  });
  it('creates a selective entry before the character definition by default', () => {
    const e = F.entryFromText('Name', 'content only', { uid: 5 });
    expect(e).toMatchObject({ uid: 5, comment: 'Name', content: 'content only', constant: false, position: 0, order: 100, disable: false });
  });
  it('maps every setting', () => {
    const text = '---\nenabled: false\nstrategy:\n  type: selective\n  keys: [a, /b/i]\n  keys_secondary:\n    logic: not_any\n    keys: [c]\n  scan_depth: 3\n'
      + 'position:\n  type: at_depth\n  role: assistant\n  depth: 2\n  order: 7\nprobability: 50\nrecursion:\n  prevent_incoming: true\n  prevent_outgoing: true\n  delay_until: 2\n'
      + 'effect:\n  sticky: 1\n  cooldown: 2\n  delay: 3\ngroup: g\ngroupWeight: 20\ngroupOverride: true\ncaseSensitive: true\nignoreBudget: true\nlifecycle: persistent\n---\nX';
    const e = F.entryFromText('E', text, { uid: 1 });
    expect(e).toMatchObject({ key: ['a', '/b/i'], keysecondary: ['c'], selectiveLogic: 2, position: 4, depth: 2, role: 2, order: 7, probability: 50, disable: true, scanDepth: 3,
      caseSensitive: true, group: 'g', groupWeight: 20, groupOverride: true, excludeRecursion: true, preventRecursion: true, delayUntilRecursion: 2, sticky: 1, cooldown: 2, delay: 3, ignoreBudget: true,
      mytavern: { lifecycle: 'persistent' } });
    expect(F.entryText(e)).toBe(text);
  });
  it('keeps unmapped fields under other', () => {
    const e = normalizeWorldEntry({ uid: 1, comment: 'x', content: 'c', characterFilter: { isExclude: true, names: ['A'], tags: [] }, automationId: 'auto' }, 1);
    const text = F.entryText(e);
    expect(text).toContain('other:');
    expect(F.entryFromText('x', text, { uid: 1 })).toMatchObject({ characterFilter: { isExclude: true, names: ['A'], tags: [] }, automationId: 'auto' });
  });
  it('rejects unknown keys and bad values with the valid choices', () => {
    expect(() => F.entryFromText('x', '---\nstrategyy: {}\n---\n', { uid: 0 })).toThrow('valid: enabled, strategy');
    expect(() => F.entryFromText('x', '---\nposition: { type: top }\n---\n', { uid: 0 })).toThrow('before_character_definition');
    expect(() => F.entryFromText('x', '---\nposition: { depht: 2 }\n---\n', { uid: 0 })).toThrow('position.depth');
    expect(() => F.entryFromText('x', '---\nother: {constant: true}\n---\n', { uid: 0 })).toThrow('setting of its own');
  });
  it('survives the trip through a card\'s character_book, lifecycle included', () => {
    const e = F.entryFromText('E', '---\nstrategy: { type: constant }\nposition: { type: at_depth, depth: 1 }\nlifecycle: persistent\n---\nX', { uid: 4, displayIndex: 0 });
    const back = Object.values(convertCharacterBook(convertWorldInfoToCharacterBook('W', [e])).entries)[0];
    expect(F.entryText(back)).toBe(F.entryText(e));
  });
});

describe('regexes, scripts, prompts, card info', () => {
  it('regexes always show find_regex / source / destination and require them', () => {
    const text = '---\nfind_regex: <StatusPlaceHolderImpl/>\nsource:\n  ai_output: true\ndestination:\n  display: true\n  prompt: false\nmax_depth: 2\n---\n```\n<body></body>\n```';
    const r = F.regexFromText('状态栏', text, { id: 'id1' });
    expect(r).toMatchObject({ id: 'id1', scriptName: '状态栏', findRegex: '<StatusPlaceHolderImpl/>', placement: [2], markdownOnly: true, promptOnly: false, maxDepth: 2, runOnEdit: true });
    expect(F.regexText(r)).toBe(text);
    expect(() => F.regexFromText('x', '---\nfind_regex: a\n---\n')).toThrow('source');
    expect(() => F.regexFromText('x', '---\nfind_regex: a\nsource: { ai: true }\ndestination: {}\n---\n')).toThrow('source.ai_output');
  });
  it('scripts keep id, data and button order', () => {
    const prev: F.ScriptItem = { type: 'script', enabled: true, name: 'MVU', id: 'keep', content: 'old', info: '', data: { k: 1 }, button: { enabled: true, buttons: [{ name: 'b', visible: false }, { name: 'a', visible: true }] } };
    const text = F.scriptText(prev);
    expect(text).toBe('---\nbutton:\n  buttons: [{name: b, visible: false}, a]\n---\nold');
    const next = F.scriptFromText('MVU', text.replace('old', 'new'), prev);
    expect(next).toMatchObject({ id: 'keep', content: 'new', data: { k: 1 }, button: { buttons: [{ name: 'b', visible: false }, { name: 'a', visible: true }] } });
  });
  it('prompts map role, in-chat position and the enabled switch', () => {
    const text = '---\nrole: user\nposition:\n  type: in_chat\n  depth: 0\nenabled: false\nlifecycle: persistent\n---\nX';
    const { prompt, enabled } = F.promptFromText('尾部', text);
    expect(enabled).toBe(false);
    expect(prompt).toMatchObject({ name: '尾部', role: 'user', injection_position: 1, injection_depth: 0, content: 'X', mytavern: { lifecycle: 'persistent' } });
    expect(F.promptText(prompt, enabled)).toBe(text);
    expect(() => F.promptFromText('m', '---\nmarker: chatHistory\n---\n', { identifier: 'chatHistory', marker: true })).not.toThrow();
    expect(() => F.promptFromText('m', '---\n---\ntext', { identifier: 'chatHistory', marker: true })).toThrow('marker');
  });
  it('character.yaml', () => {
    const text = F.cardInfoText({ name: 'A', creator: '', version: '1', worldbook: 'W' });
    expect(F.cardInfoFromText(text)).toEqual({ name: 'A', creator: '', version: '1', worldbook: 'W' });
    expect(() => F.cardInfoFromText('tags: x')).toThrow('valid: name');
  });
  it('gives repeated names their own paths', () => {
    expect(F.uniqueStems([{ n: 'a', id: 1 }, { n: 'a/b', id: 2 }, { n: 'a', id: 3 }], x => x.n, x => String(x.id))).toEqual(['a~1', 'a／b', 'a~3']);
  });
});

describe('play-test variable diff', () => {
  it('shows an empty object being filled or emptied by its children only', async () => {
    const { variableDiff } = await import('../examples/lyra/src/play');
    const stat = (线索: object) => ({ stat_data: { 案件: { 线索 }, 体能: 70 } });
    expect(variableDiff(stat({}), stat({ 芯片: '加密' }))).toEqual(['+ 案件.线索.芯片: "加密"']);
    expect(variableDiff(stat({ 芯片: '加密' }), stat({}))).toEqual(['- 案件.线索.芯片']);
    expect(variableDiff({ stat_data: { 体能: 75 } }, { stat_data: { 体能: 70, 新: {} } })).toEqual(['~ 体能: 75 → 70', '+ 新: {}']);
  });
  it('reports the prompt cache between turns', async () => {
    const { cacheLines } = await import('../examples/lyra/src/play');
    expect(cacheLines(null, 1)[0]).toContain('This is the first turn');
    expect(cacheLines(null, 3)).toEqual([]);
    const at = { message: 2, role: 'system', context: '世界观\n状态：', previous: '平静', current: '紧张', previousSource: 'worldbook entry 书/状态', currentSource: 'worldbook entry 书/状态' };
    const broken = cacheLines({ matchedTokens: 300, totalTokens: 1200, complete: false, at }, 2).join('\n');
    expect(broken).toContain('~300 tokens (25%)');
    expect(broken).toContain('after "…世界观 状态："');
    expect(broken).toContain('"平静…" (worldbook entry 书/状态)');
    expect(broken).toContain("comes before the previous turn's player input");
    expect(cacheLines({ matchedTokens: 900, totalTokens: 1200, complete: true, at }, 2).join('\n')).toContain('The card and preset add no cache misses');
  });
});

describe('the built card', () => {
  it('carries its knowledge base behind an index, the tool script and a preset with the identity', async () => {
    const { buildCard } = await import('../examples/lyra/build');
    const { card, world, preset } = await buildCard();
    expect(world.length).toBeGreaterThan(50);
    // the index is the one entry always sent; it lists every other entry and runs no macro or template
    const [index, ...docs] = world;
    expect(index).toMatchObject({ comment: 'Index', constant: true, position: 0 });
    for (const e of docs) {
      expect([e.comment, e.constant, e.key]).toEqual([e.comment, false, []]);
      expect(e.content.startsWith('Purpose: '), e.comment).toBe(true);
      // every entry sits in a folder and is listed under it
      const folder = folderOf(e);
      expect(folder, e.comment).not.toBe('');
      expect(index.content).toMatch(new RegExp(`^${escapeRegExp(folder)}/\\n(?:  .*\\n)*?  ${escapeRegExp(e.comment)}: `, 'm'));
    }
    expect(index.content).not.toMatch(/\{\{|<%/);
    expect(card.data.name).toBe('Lyra');
    expect(card.data.character_book.entries).toHaveLength(world.length);
    expect(card.data.extensions.tavern_helper.scripts[0]).toMatchObject({ name: 'Lyra tools', enabled: true });
    for (const tool of ['search', 'playtest', 'preview_prompt', 'read_chat', 'run_command', 'shell']) expect(card.data.extensions.tavern_helper.scripts[0].content).toMatch(new RegExp(`name: ["']${tool}["']`));
    const prompts = (preset!.prompts as Array<{ identifier: string; marker?: boolean; content?: string }>);
    for (const id of ['chatHistory', 'worldInfoBefore']) expect(prompts.find(p => p.identifier === id)).toMatchObject({ marker: true });
    expect(prompts.filter(p => !p.marker).every(p => p.content?.trim())).toBe(true);
    expect(prompts.some(p => p.content?.includes('You are Lyra.'))).toBe(true);
  }, 30000);
});

// ---- real data ----------------------------------------------------------------------------------

const dirs = ['data/library', process.env.ST_DATA_DIR ?? 'D:/SillyTavern/data/default-user'].filter(d => fs.existsSync(d));
const files = (sub: string, ext: string) => dirs.flatMap(d => (fs.existsSync(path.join(d, sub)) ? fs.readdirSync(path.join(d, sub)).filter(f => f.endsWith(ext)).map(f => path.join(d, sub, f)) : []));
const json = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8'));

/** Settings that decide how an entry behaves (depth and role only matter at @depth). */
function behaviour(e: WorldEntry) {
  const at = Number(e.position) === 4;
  return {
    constant: !!e.constant, vectorized: !!e.vectorized, key: e.key, keysecondary: e.keysecondary, logic: Number(e.selectiveLogic ?? 0), position: Number(e.position ?? 0),
    depth: at ? Number(e.depth ?? 4) : null, role: at ? Number(e.role ?? 0) : null, order: Number(e.order ?? 100), disable: !!e.disable,
    probability: e.useProbability === false ? 100 : Number(e.probability ?? 100), content: e.content, group: e.group ?? '', excludeRecursion: !!e.excludeRecursion,
    preventRecursion: !!e.preventRecursion, delay: e.delayUntilRecursion || false, sticky: e.sticky || null, cooldown: e.cooldown || null, lifecycle: e.mytavern ?? null,
  };
}

describe.skipIf(!dirs.length)('round trip over local data', () => {
  it('world entries keep their behaviour and serialize stably', () => {
    let n = 0;
    for (const file of files('worlds', '.json')) {
      for (const raw of Object.values(json(file).entries ?? {}) as WorldEntry[]) {
        const e = normalizeWorldEntry(raw, raw.uid);
        const text = F.entryText(e);
        // the folder is the file's path and an image entry keeps its picture, as the tools pass them
        const back = F.entryFromText(e.comment, text, { uid: e.uid, displayIndex: e.displayIndex, folder: folderOf(e), image: (e.mytavern as { image?: string } | undefined)?.image });
        expect(behaviour(back), `${file} #${e.uid}`).toEqual(behaviour(e));
        expect(F.entryText(back), `${file} #${e.uid}`).toBe(text);
        n++;
      }
    }
    expect(n).toBeGreaterThan(0);
  });

  const cards = files('characters', '.png').map(f => ({ file: f, data: (c => c.data ?? c)(readCardFromPng(fs.readFileSync(f))) }));
  it('regexes and Tavern Helper scripts of cards', () => {
    for (const { file, data } of cards) {
      for (const r of data.extensions?.regex_scripts ?? []) {
        const text = F.regexText(r);
        const back = F.regexFromText(r.scriptName, text, { id: r.id });
        expect(F.regexText(back), `${file} ${r.scriptName}`).toBe(text);
        expect(back.findRegex).toBe(r.findRegex);
        expect(back.replaceString).toBe(r.replaceString);
      }
      let th = data.extensions?.tavern_helper;
      if (Array.isArray(th)) th = Object.fromEntries(th);
      const scripts = (th?.scripts ?? []).flatMap((s: any) => (s.type === 'folder' ? s.scripts : [s]));
      for (const s of scripts) {
        const back = F.scriptFromText(s.name, F.scriptText(s), s);
        expect(back.content, `${file} ${s.name}`).toBe(s.content);
        expect(back.button.buttons, `${file} ${s.name}`).toEqual(s.button?.buttons ?? []);
        expect(back.enabled).toBe(s.enabled !== false);
      }
    }
  });

  it('preset prompts', () => {
    let n = 0;
    for (const file of files('OpenAI Settings', '.json')) {
      const preset = json(file);
      const order = (preset.prompt_order ?? []).find((o: any) => o.character_id === 100001)?.order ?? [];
      for (const p of preset.prompts ?? []) {
        const enabled = order.find((o: any) => o.identifier === p.identifier)?.enabled !== false;
        const text = F.promptText(p, enabled);
        const back = F.promptFromText(p.name ?? p.identifier, text, p);
        expect(F.promptText(back.prompt, back.enabled), `${file} ${p.name}`).toBe(text);
        expect(back.prompt.content ?? '').toBe(p.marker ? (back.prompt.content ?? '') : p.content ?? '');
        n++;
      }
    }
    expect(n).toBeGreaterThan(0);
  });
});
