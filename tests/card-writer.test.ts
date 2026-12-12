/**
 * Lyra's file format: settings + body files for worldbook entries, regexes, scripts and preset
 * prompts, in Tavern Helper's object shapes. Real data on this machine (myTavern's default user, SillyTavern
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

describe('the built card', () => {
  it('carries its docs behind an index, the tool script and a preset with the identity', async () => {
    const { buildCard } = await import('../examples/lyra/build');
    const { card, world, preset } = await buildCard();
    expect(world.length).toBeGreaterThan(50);
    // the index is the one entry always sent; it lists every other entry and runs no macro or template
    const [index, ...docs] = world;
    expect(index).toMatchObject({ comment: 'Index', constant: true, position: 0 });
    for (const e of docs) {
      expect([e.comment, e.constant, e.key]).toEqual([e.comment, false, []]);
      expect(e.content.startsWith('Purpose: '), e.comment).toBe(true);
      // every entry sits in a folder and is listed under it, folders nested by indentation
      const folder = folderOf(e);
      expect(folder, e.comment).not.toBe('');
      const parts = folder.split('/');
      const lines = index.content.split('\n');
      // the nearest line above at each shallower indentation is that level's folder (names repeat across folders)
      const folders = (at: number) => {
        const found: string[] = [];
        for (let i = parts.length - 1, j = at; i >= 0; i--) {
          const pad = '  '.repeat(i);
          do j--; while (j > 0 && !(lines[j].startsWith(pad) && lines[j][pad.length] !== ' '));
          found.unshift(lines[j].trim().replace(/\/$/, ''));
        }
        return found.join('/');
      };
      const listed = lines.flatMap((l, i) => (l.startsWith(`${'  '.repeat(parts.length)}${e.comment}: `) ? [i] : []));
      expect(listed.map(folders), e.comment).toContain(folder);
    }
    expect(index.content).not.toMatch(/\{\{|<%/);
    expect(card.data.name).toBe('Lyra');
    expect(card.data.character_book.entries).toHaveLength(world.length);
    expect(card.data.extensions.tavern_helper.scripts[0]).toMatchObject({ name: 'Lyra tools', enabled: true });
    for (const tool of ['Read', 'Write', 'Edit', 'Delete', 'Move', 'Glob', 'Grep', 'Export', 'Import', 'TodoWrite', 'SlashCommand', 'Bash', 'Eval', 'Agent', 'WebSearch', 'WebFetch']) expect(card.data.extensions.tavern_helper.scripts[0].content).toMatch(new RegExp(`name: ["']${tool}["']`));
    const prompts = (preset!.prompts as Array<{ identifier: string; marker?: boolean; content?: string }>);
    for (const id of ['chatHistory', 'worldInfoBefore']) expect(prompts.find(p => p.identifier === id)).toMatchObject({ marker: true });
    expect(prompts.filter(p => !p.marker).every(p => p.content?.trim())).toBe(true);
    expect(prompts.some(p => p.content?.includes('You are Lyra.'))).toBe(true);
  }, 30000);
});

// ---- real data ----------------------------------------------------------------------------------

const dirs = ['data/default-user', process.env.ST_DATA_DIR ?? 'D:/SillyTavern/data/default-user'].filter(d => fs.existsSync(d));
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
    // every local worldbook, whatever the user has: some are tens of MB (2-4 s alone, more in a full run)
  }, 60000);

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
