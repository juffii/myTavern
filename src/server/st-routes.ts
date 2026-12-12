/**
 * SillyTavern endpoints that extensions (and the ports of ST's own UI pieces) call directly, in ST's request and
 * response shapes, over the requesting user's data: prompt post-processing, token counts and logit bias, assets,
 * themes, Quick Reply sets and MovingUI presets saved the ST way, recent chats, background folders and the image
 * metadata index, character stats, chat backups, and the plain model and credit lists of OpenRouter, NanoGPT,
 * ElectronHub and the embedding sources.
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import mime from 'mime-types';
import sanitize from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';
import { currentUser } from './user-context';
import type { ServerConfig } from './config';
import type { TokenizerService } from './tokenizers';
import { getTokenizerModel, isTiktokenModel, SENTENCEPIECE_TOKENIZERS } from '../core/tokens';
import { PROMPT_PROCESSING_TYPE, postProcessPrompt, promptNames } from './st-prompt';
import { assetCategory, assetFileNameError, characterAssets, downloadAsset, ensureAssetFolders, listAssets } from './st-assets';
import { chatInfo } from './st-chats';
import { getStats, recreateStats, setStats } from './st-stats';
import { SECRET_KEYS } from './st-secrets';
import * as metadata from './image-metadata';

export interface STRouteDeps {
  config: Pick<ServerConfig, 'whitelistImportDomains'>;
  tokenizers: TokenizerService;
}

const body = async (c: any): Promise<Record<string, any>> => {
  const json = await c.req.json().catch(() => ({}));
  return json && typeof json === 'object' ? json : {};
};
const library = () => currentUser().library;
const secret = (key: string) => currentUser().stSecrets.readSecret(key);

/** ST's guesstimate (src/endpoints/tokenizers.js): a token count from the UTF-8 length. */
const guesstimate = (text: string) => Math.ceil(Buffer.byteLength(text, 'utf8') / 3.35);
/** ST's tokenizers counted over the messages' values joined (countWebTokenizerTokens, countSentencepieceArrayTokens) */
const JOINED_TOKENIZERS = new Set(['claude', 'llama3', 'qwen2', 'command-r', 'command-a', 'nemo', 'deepseek', 'llama', 'mistral', 'yi', 'gemma', 'jamba']);

/** The name ST's chat backup routes give a backup of myTavern's (`backups/chats/<card>/<chat>.<hour>.jsonl` and the like). */
const BACKUP_PREFIX = 'chat_';
const CHAT_BACKUP_KINDS = ['chats', 'chats-deleted', 'group-chats', 'group-chats-deleted'];
const backupName = (relative: string) => `${BACKUP_PREFIX}${encodeURIComponent(relative.split(path.sep).join('/'))}`;
/** The file a backup name stands for, under the user's backups folder; null for a name that is no chat backup. */
function backupFileOf(name: unknown): string | null {
  const base = sanitize(String(name ?? ''));
  if (!base.startsWith(BACKUP_PREFIX)) return null;
  const dir = currentUser().backupsDir;
  let relative: string;
  try { relative = decodeURIComponent(base.slice(BACKUP_PREFIX.length)); } catch { return null; }
  // an ST backup copied into the folder itself keeps its own name
  if (!relative.includes('/')) return path.join(dir, base);
  const parts = relative.split('/');
  if (!CHAT_BACKUP_KINDS.includes(parts[0]) || parts.some(p => !p || p === '.' || p === '..' || sanitize(p) !== p)) return null;
  return path.join(dir, ...parts);
}

export function registerSTRoutes(app: Hono, deps: STRouteDeps): void {
  // ---- prompts and tokens (ST chat-completions.js /process and /bias, tokenizers.js /openai/count) ----------------

  app.post('/api/backends/chat-completions/process', async c => {
    try {
      const b = await body(c);
      if (!Array.isArray(b.messages)) return c.json({ error: 'Invalid messages format' }, 400);
      if (!(Object.values(PROMPT_PROCESSING_TYPE) as string[]).includes(b.type)) return c.json({ error: 'Unknown processing type' }, 400);
      return c.json({ messages: postProcessPrompt(b.messages, b.type, promptNames(b)) });
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });

  // logit bias: each entry's text (or a JSON array of token ids) as the model's token ids, each given the entry's value
  app.post('/api/backends/chat-completions/bias', async c => {
    const entries = await c.req.json().catch(() => null);
    if (!Array.isArray(entries)) return c.body(null, 400);
    try {
      const result: Record<string, unknown> = {};
      const model = getTokenizerModel(String(c.req.query('model') || ''));
      if (model == 'claude') return c.json(result);
      await deps.tokenizers.load(model);
      for (const entry of entries) {
        if (!entry || !entry.text) continue;
        try {
          let tokens: number[] | null = null;
          const text = String(entry.text);
          if (text.trim().startsWith('[') && text.trim().endsWith(']')) {
            try {
              const json = JSON.parse(text);
              if (Array.isArray(json) && json.every(x => typeof x === 'number')) tokens = Array.from(new Uint32Array(json));
            } catch { /* not ids */ }
          }
          for (const token of tokens ?? await deps.tokenizers.encode(text, model)) result[token] = entry.value;
        } catch {
          console.warn('Tokenizer failed to encode:', entry.text);
        }
      }
      return c.json(result);
    } catch (error) {
      console.error(error);
      return c.json({});
    }
  });

  // ST's message count: OpenAI's per-message overheads for tiktoken models, the values joined for the others, a
  // guess from the length when counting fails
  app.post('/api/tokenizers/openai/count', async c => {
    const messages = await c.req.json().catch(() => null);
    if (!messages) return c.body(null, 400);
    try {
      const queryModel = String(c.req.query('model') || '');
      const model = getTokenizerModel(queryModel);
      if (JOINED_TOKENIZERS.has(model)) {
        const joined = (messages as any[]).flatMap(x => Object.values(x)).join('\n\n');
        return c.json({ token_count: (await deps.tokenizers.encode(joined, model)).length });
      }
      if (!isTiktokenModel(model) || SENTENCEPIECE_TOKENIZERS.has(model)) throw new Error(`No tiktoken encoding for ${model}`);
      const old = queryModel.includes('gpt-3.5-turbo-0301');
      const tokensPerName = old ? -1 : 1, tokensPerMessage = old ? 4 : 3, tokensPadding = 3;
      await deps.tokenizers.load(model);
      let count = 0;
      for (const msg of messages as any[]) {
        try {
          count += tokensPerMessage;
          for (const [key, value] of Object.entries(msg)) {
            if (typeof value !== 'string') throw new TypeError('not text');
            count += (await deps.tokenizers.encode(value, model)).length;
            if (key == 'name') count += tokensPerName;
          }
        } catch {
          console.warn('Error tokenizing message:', msg);
        }
      }
      count += tokensPadding;
      // ST: GPT-3.5 Turbo 0301 adds 7-9 tokens to every request
      if (old) count += 9;
      return c.json({ token_count: count });
    } catch (error) {
      console.error('An error counting tokens, using fallback estimation method', error);
      return c.json({ token_count: guesstimate(JSON.stringify(messages)) });
    }
  });

  // ---- assets (ST assets.js) ------------------------------------------------------------------------------------

  app.post('/api/assets/get', c => c.json(listAssets(library().root)));
  app.post('/api/assets/download', async c => {
    const b = await body(c);
    try {
      try { new URL(b.url); } catch {
        console.warn('Asset download failed: Must be a valid URL');
        return c.body(null, 400);
      }
      const url = String(b.url);
      const host = new URL(url).hostname;
      if (!deps.config.whitelistImportDomains.includes(host)) {
        console.error(`Received an import for "${host}", but site is not whitelisted. This domain must be added to the config key "whitelistImportDomains" to allow import from this source.`);
        return c.body(null, 404);
      }
      const category = assetCategory(b.category);
      if (category === null) {
        console.error('Bad request: unsupported asset category.');
        return c.body(null, 400);
      }
      ensureAssetFolders(path.join(library().root, 'assets'));
      const invalid = assetFileNameError(b.filename);
      if (invalid) return c.text(invalid, 400);
      const result = await downloadAsset(library().root, url, category, String(b.filename));
      if ('file' in result) return c.body(new Uint8Array(result.file), 200, { 'Content-Type': mime.lookup(String(b.filename)) || 'application/octet-stream' });
      return c.text('OK');
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  app.post('/api/assets/delete', async c => {
    const b = await body(c);
    const category = assetCategory(b.category);
    if (category === null) {
      console.error('Bad request: unsupported asset category.');
      return c.body(null, 400);
    }
    const invalid = assetFileNameError(b.filename);
    if (invalid) return c.text(invalid, 400);
    const file = path.join(library().root, 'assets', category, String(b.filename));
    try {
      if (!fs.existsSync(file)) {
        console.error('Asset not found.');
        return c.body(null, 400);
      }
      await fsp.unlink(file);
      return c.text('OK');
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  app.post('/api/assets/character', c => {
    const name = c.req.query('name');
    if (name === undefined) return c.body(null, 400);
    const category = assetCategory(c.req.query('category'));
    if (category === null) {
      console.error('Bad request: unsupported asset category.');
      return c.body(null, 400);
    }
    try {
      // the user's own character folder, else SillyTavern's that shows through
      const clean = sanitize(name);
      const own = characterAssets(library().dir('characters'), clean, category);
      return c.json(own.length || !library().source.available ? own : characterAssets(library().source.dir('characters'), clean, category));
    } catch (err) {
      console.error(err);
      return c.text('Internal Server Error', 500);
    }
  });

  // ---- themes, Quick Reply sets, MovingUI presets saved the ST way --------------------------------------------------

  /** ST's save of a named JSON file: the body as it came, under its name, in the user's `folder`. */
  const saveNamed = (folder: string) => async (c: any) => {
    const b = await body(c);
    if (!b.name) return c.body(null, 400);
    const dir = library().dir(folder);
    await fsp.mkdir(dir, { recursive: true });
    await writeFileAtomic(path.join(dir, sanitize(`${b.name}.json`)), JSON.stringify(b, null, 4), 'utf8');
    return c.text('OK');
  };
  app.post('/api/themes/save', saveNamed('themes'));
  app.post('/api/moving-ui/save', saveNamed('movingUI'));
  app.post('/api/themes/delete', async c => {
    const b = await body(c);
    if (!b.name) return c.body(null, 400);
    try {
      const file = path.join(library().dir('themes'), sanitize(`${b.name}.json`));
      if (!fs.existsSync(file)) {
        console.error('Theme file not found:', file);
        return c.body(null, 404);
      }
      await fsp.unlink(file);
      return c.text('OK');
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  // Quick Reply sets through the same storage as the page's own (normalized, with a backup of what they replace)
  app.post('/api/quick-replies/save', async c => {
    const b = await body(c);
    if (!b.name) return c.body(null, 400);
    await library().saveQuickReplySet(b);
    return c.text('OK');
  });
  app.post('/api/quick-replies/delete', async c => {
    const b = await body(c);
    if (!b.name) return c.body(null, 400);
    const name = sanitize(`${b.name}.json`).replace(/\.json$/, '');
    if (name && fs.existsSync(path.join(library().dir('QuickReplies'), `${name}.json`))) await library().deleteQuickReplySet(name);
    return c.text('OK');
  });

  // ---- recent chats (ST chats.js /recent) ------------------------------------------------------------------------

  app.post('/api/chats/recent', async c => {
    try {
      const b = await body(c);
      const lib = library();
      const pinned: Array<{ file_name?: string; avatar?: string; group?: string }> = Array.isArray(b.pinned) ? b.pinned : [];
      const all: Array<{ pngFile?: string; groupId?: string; filePath: string; mtime: number }> = [];
      const characterChats = async () => {
        for (const pngFile of await lib.cardFileNames()) {
          const dir = lib.chatDir(pngFile);
          if (!fs.existsSync(dir) || !(await fsp.stat(dir)).isDirectory()) continue;
          for (const file of (await fsp.readdir(dir)).filter(f => path.extname(f) === '.jsonl')) {
            const filePath = path.join(dir, file);
            all.push({ pngFile, filePath, mtime: (await fsp.stat(filePath)).mtimeMs });
          }
        }
      };
      const groupChats = async () => {
        for (const group of await lib.listGroups()) {
          for (const chat of group.chats) {
            const filePath = lib.groupChatFile(chat);
            if (!fs.existsSync(filePath)) continue;
            all.push({ groupId: group.id, filePath, mtime: (await fsp.stat(filePath)).mtimeMs });
          }
        }
      };
      const rootChats = async () => {
        const dir = lib.dir('chats');
        for (const entry of await fsp.readdir(dir, { withFileTypes: true })) {
          if (!entry.isFile() || path.extname(entry.name) !== '.jsonl') continue;
          const filePath = path.join(dir, entry.name);
          all.push({ filePath, mtime: (await fsp.stat(filePath)).mtimeMs });
        }
      };
      await Promise.allSettled([characterChats(), groupChats(), rootChats()]);
      const max = parseInt(b.max ?? Number.MAX_SAFE_INTEGER) + pinned.length;
      const isPinned = (f: typeof all[number]) => pinned.some(p => p.file_name === path.basename(f.filePath) && (p.avatar === f.pngFile || p.group === f.groupId));
      const recent = all.sort((a, b2) => {
        const pa = isPinned(a), pb = isPinned(b2);
        if (pa && !pb) return -1;
        if (!pa && pb) return 1;
        return b2.mtime - a.mtime;
      }).slice(0, max);
      const infos = await Promise.allSettled(recent.map(f => chatInfo(f.filePath, f.groupId ? { group: f.groupId } : { avatar: f.pngFile }, !!b.metadata)));
      return c.json(infos.filter(x => x.status === 'fulfilled').map(x => x.value).filter(i => i.file_name));
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });

  // ---- backgrounds' folders and the image metadata index (ST backgrounds.js /folders, image-metadata.js) ------------

  app.post('/api/backgrounds/folders', async c => {
    try {
      const index = await metadata.readMetadataIndex(library().root);
      const imageFolderMap: Record<string, string[]> = {};
      for (const [relativePath, meta] of Object.entries(index.images)) {
        if (Array.isArray(meta.folderIds) && meta.folderIds.length > 0) imageFolderMap[relativePath.split('/').pop() || relativePath] = meta.folderIds;
      }
      return c.json({ folders: index.folders || [], imageFolderMap });
    } catch (error) {
      console.error('[Backgrounds] Folders endpoint error:', error);
      return c.json({ error: 'Internal server error.' }, 500);
    }
  });

  const failed = (c: any, error: unknown, what: string, notFound = true) => {
    if (notFound && String((error as Error)?.message).includes('not found')) return c.json({ error: (error as Error).message }, 404);
    console.error(`[ImageMetadata] ${what} error:`, error);
    return c.json({ error: 'Internal server error.' }, 500);
  };
  app.post('/api/image-metadata/folders/get', async c => {
    try { return c.json((await metadata.readMetadataIndex(library().root)).folders || []); } catch (error) { return failed(c, error, 'Folders list', false); }
  });
  app.post('/api/image-metadata/folders/create', async c => {
    try {
      const { name } = await body(c);
      if (!name || typeof name !== 'string') return c.json({ error: '"name" is required.' }, 400);
      return c.json(await metadata.createFolder(library().root, name.trim()));
    } catch (error) { return failed(c, error, 'Folder create', false); }
  });
  app.post('/api/image-metadata/folders/set-thumbnails', async c => {
    try {
      const { updates } = await body(c);
      if (!Array.isArray(updates) || updates.some((u: any) => !u.id || typeof u.thumbnailFile !== 'string')) return c.json({ error: '"updates" must be an array of {id, thumbnailFile}.' }, 400);
      await metadata.setFolderThumbnailsBatch(library().root, updates);
      return c.json({ ok: true });
    } catch (error) { return failed(c, error, 'Folder set-thumbnails', false); }
  });
  app.post('/api/image-metadata/folders/update', async c => {
    try {
      const { id, ...updates } = await body(c);
      if (!id || typeof id !== 'string') return c.json({ error: '"id" is required.' }, 400);
      return c.json(await metadata.updateFolder(library().root, id, updates));
    } catch (error) { return failed(c, error, 'Folder update'); }
  });
  app.post('/api/image-metadata/folders/delete', async c => {
    try {
      const { id } = await body(c);
      if (!id || typeof id !== 'string') return c.json({ error: '"id" is required.' }, 400);
      await metadata.deleteFolder(library().root, id);
      return c.json({ ok: true });
    } catch (error) { return failed(c, error, 'Folder delete'); }
  });
  for (const [route, apply, notFound] of [['assign', metadata.assignImagesToFolder, true], ['unassign', metadata.unassignImagesFromFolder, false]] as const) {
    app.post(`/api/image-metadata/folders/${route}`, async c => {
      try {
        const { id, paths } = await body(c);
        if (!id || typeof id !== 'string') return c.json({ error: '"id" is required.' }, 400);
        if (!Array.isArray(paths)) return c.json({ error: '"paths" array is required.' }, 400);
        await apply(library().root, id, paths);
        return c.json({ ok: true });
      } catch (error) { return failed(c, error, `Folder ${route}`, notFound); }
    });
  }
  // an image's metadata by its path from the user's folder (`path`), or several (`paths`)
  app.post('/api/image-metadata', async c => {
    try {
      const { path: singlePath, paths, type } = await body(c);
      if (!singlePath && !paths) return c.json({ error: 'Either "path" or "paths" is required.' }, 400);
      const root = library().root;
      const outside = (p: string) => `Path "${p}" is outside the user data directory.`;
      if (singlePath && !paths) {
        if (!metadata.underRoot(root, String(singlePath))) throw new Error(outside(singlePath));
        if (!fs.existsSync(path.join(root, String(singlePath)))) return c.json({ error: 'File not found.' }, 404);
        const { results } = await metadata.getOrGenerateMetadataBatch(root, [String(singlePath)], type);
        const meta = results[String(singlePath)];
        return meta ? c.json(meta) : c.json({ error: 'Could not generate metadata for file.' }, 404);
      }
      if (Array.isArray(paths)) {
        const results: Record<string, unknown> = {};
        const valid: string[] = [];
        for (const p of paths.map(String)) {
          if (metadata.underRoot(root, p)) valid.push(p);
          else results[p] = { error: outside(p) };
        }
        const { results: batch } = await metadata.getOrGenerateMetadataBatch(root, valid, type);
        for (const p of valid) results[p] = batch[p] ?? { error: 'File not found or could not process.' };
        return c.json(results);
      }
      return c.json({ error: 'Invalid request format.' }, 400);
    } catch (error) {
      console.error('[ImageMetadata] API error:', error);
      return c.json({ error: 'Internal server error.' }, 500);
    }
  });
  app.post('/api/image-metadata/all', async c => {
    try {
      const prefix = String((await body(c)).prefix || '');
      const index = await metadata.readMetadataIndex(library().root);
      if (!prefix) return c.json(index);
      return c.json({ version: index.version, images: Object.fromEntries(Object.entries(index.images).filter(([key]) => key.startsWith(prefix))) });
    } catch (error) {
      console.error('[ImageMetadata] Failed to read metadata index:', error);
      return c.json({ error: 'Internal server error.' }, 500);
    }
  });
  app.post('/api/image-metadata/cleanup', async c => {
    try {
      const removed = await metadata.cleanupOrphanedMetadata(library().root);
      return c.json({ removed, count: removed.length });
    } catch (error) { return failed(c, error, 'Cleanup', false); }
  });

  // ---- character stats (ST stats.js) -------------------------------------------------------------------------------

  const statsArgs = () => [library().root, library().dir('chats')] as const;
  app.post('/api/stats/get', async c => c.json(await getStats(...statsArgs(), () => library().cardFileNames())));
  app.post('/api/stats/recreate', async c => {
    try {
      await recreateStats(...statsArgs(), await library().cardFileNames());
      return c.text('OK');
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  app.post('/api/stats/update', async c => {
    const stats = await c.req.json().catch(() => null);
    if (!stats || typeof stats !== 'object') return c.body(null, 400);
    await setStats(library().root, stats);
    return c.text('OK');
  });

  // ---- chat backups (ST backups.js), over myTavern's: each save's copy of a chat and the deleted chats -------------

  app.post('/api/backups/chat/get', async c => {
    try {
      const dir = currentUser().backupsDir;
      const files: string[] = [];
      const walk = async (sub: string) => {
        for (const entry of await fsp.readdir(path.join(dir, sub), { withFileTypes: true }).catch(() => [])) {
          const rel = path.join(sub, entry.name);
          if (entry.isDirectory()) await walk(rel);
          else if (entry.isFile() && path.extname(entry.name) === '.jsonl') files.push(rel);
        }
      };
      for (const kind of CHAT_BACKUP_KINDS) await walk(kind);
      // ST's own backups, when some were copied into the folder
      for (const entry of await fsp.readdir(dir, { withFileTypes: true }).catch(() => [])) {
        if (entry.isFile() && path.extname(entry.name) === '.jsonl' && entry.name.startsWith(BACKUP_PREFIX)) files.push(entry.name);
      }
      const models = [];
      for (const rel of files) {
        const info = await chatInfo(path.join(dir, rel));
        if (!info?.file_name) continue;
        const name = rel.includes(path.sep) ? backupName(rel) : rel;
        models.push({ ...info, file_name: name, file_id: name.replace(/\.jsonl$/, '') });
      }
      return c.json(models);
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  for (const route of ['delete', 'download'] as const) {
    app.post(`/api/backups/chat/${route}`, async c => {
      try {
        const { name } = await body(c);
        const file = backupFileOf(name);
        if (!file) {
          console.warn(`Attempt to ${route} non-chat backup file:`, name);
          return c.body(null, 400);
        }
        if (!fs.existsSync(file)) return c.body(null, 404);
        if (route === 'delete') {
          await fsp.unlink(file);
          return c.text('OK');
        }
        const shown = sanitize(String(name));
        return c.body(new Uint8Array(await fsp.readFile(file)), 200, { 'Content-Type': mime.lookup(shown) || 'application/octet-stream', 'Content-Disposition': `attachment; filename="${encodeURI(shown)}"` });
      } catch (error) {
        console.error(error);
        return c.text('Internal Server Error', 500);
      }
    });
  }

  // ---- model and credit lists (ST openrouter.js, nanogpt.js, openai.js) ----------------------------------------------

  const API_OPENROUTER = 'https://openrouter.ai/api/v1';
  const API_NANOGPT = 'https://nano-gpt.com/api';
  app.post('/api/openrouter/models/providers', async c => {
    try {
      const { model } = await body(c);
      const res = await fetch(`${API_OPENROUTER}/models/${model}/endpoints`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return c.json([]);
      const data: any = await res.json();
      return c.json((data?.data?.endpoints || []).map((e: any) => e.provider_name));
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  /** ST fetchModelsByModality */
  const modelsByModality = async (input: string, output: string, map: (m: any) => unknown) => {
    const res = await fetch(`${API_OPENROUTER}/models?output_modalities=${encodeURIComponent(output)}`, { headers: { Accept: 'application/json' } });
    if (!res.ok) { console.warn('OpenRouter API request failed', res.statusText); return []; }
    const data: any = await res.json();
    if (!Array.isArray(data?.data)) { console.warn('OpenRouter API response was not an array'); return []; }
    return data.data
      .filter((m: any) => Array.isArray(m?.architecture?.input_modalities) && m.architecture.input_modalities.includes(input))
      .filter((m: any) => Array.isArray(m?.architecture?.output_modalities) && m.architecture.output_modalities.includes(output))
      .sort((a: any, b2: any) => (a?.id && b2?.id ? a.id.localeCompare(b2.id) : 0))
      .map(map);
  };
  for (const [route, input, output, map] of [['multimodal', 'image', 'text', (m: any) => m.id], ['embedding', 'text', 'embeddings', (m: any) => ({ id: m.id, name: m.name })]] as const) {
    app.post(`/api/openrouter/models/${route}`, async c => {
      try { return c.json(await modelsByModality(input, output, map)); } catch (error) { console.error(error); return c.text('Internal Server Error', 500); }
    });
  }
  app.post('/api/openrouter/credits', async c => {
    try {
      const key = secret(SECRET_KEYS.OPENROUTER);
      if (!key) { console.warn('OpenRouter API key not found'); return c.body(null, 400); }
      const res = await fetch(`${API_OPENROUTER}/credits`, { headers: { Accept: 'application/json', Authorization: `Bearer ${key}` } });
      if (!res.ok) { console.warn('OpenRouter credits request failed', res.statusText); return c.text('Internal Server Error', 500); }
      const data: any = await res.json();
      const total = data.data?.total_credits ?? 0, usage = data.data?.total_usage ?? 0;
      return c.json({ remaining: total - usage, total_credits: total, total_usage: usage });
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  const parseNumber = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);
  const usage = (u: any) => (!u || typeof u !== 'object' ? null : { used: parseNumber(u.used), remaining: parseNumber(u.remaining), percentUsed: parseNumber(u.percentUsed), resetAt: parseNumber(u.resetAt) });
  app.post('/api/nanogpt/credits', async c => {
    try {
      const key = secret(SECRET_KEYS.NANOGPT);
      if (!key) { console.warn('NanoGPT API key not found'); return c.body(null, 400); }
      const headers = { Accept: 'application/json', 'x-api-key': key };
      const [balance, sub] = await Promise.allSettled([fetch(`${API_NANOGPT}/check-balance`, { method: 'POST', headers }), fetch(`${API_NANOGPT}/subscription/v1/usage`, { headers })]);
      if (balance.status !== 'fulfilled' || !balance.value.ok) { console.warn('NanoGPT balance request failed'); return c.text('Internal Server Error', 500); }
      const b: any = await balance.value.json();
      const result: any = { usd_balance: parseNumber(b.usd_balance), nano_balance: parseNumber(b.nano_balance), subscription: null };
      if (sub.status === 'fulfilled' && sub.value.ok) {
        const s: any = await sub.value.json();
        if (s.active) {
          result.subscription = {
            active: true, state: String(s.state || ''), allowOverage: Boolean(s.allowOverage), period: { currentPeriodEnd: String(s.period?.currentPeriodEnd || '') },
            limits: { weeklyInputTokens: parseNumber(s.limits?.weeklyInputTokens), dailyInputTokens: parseNumber(s.limits?.dailyInputTokens), dailyImages: parseNumber(s.limits?.dailyImages) },
            weekly_tokens: usage(s.weeklyInputTokens), daily_tokens: usage(s.dailyInputTokens), daily_images: usage(s.dailyImages),
          };
        }
      } else console.warn('NanoGPT subscription usage request failed');
      return c.json(result);
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  app.post('/api/nanogpt/models/providers', async c => {
    try {
      const { model } = await body(c);
      if (!model) return c.json({ supportsProviderSelection: false, providers: [] }, 400);
      const res = await fetch(`${API_NANOGPT}/models/${encodeURIComponent(model)}/providers`, { headers: { Accept: 'application/json' } });
      if (!res.ok) return c.json({ supportsProviderSelection: false, providers: [] });
      const data: any = await res.json();
      const providers = Array.isArray(data?.providers) ? data.providers.filter((p: any) => p?.available !== false).map((p: any) => p.provider).filter(Boolean) : [];
      return c.json({ supportsProviderSelection: Boolean(data?.supportsProviderSelection), providers });
    } catch (error) {
      console.error(error);
      return c.text('Internal Server Error', 500);
    }
  });
  /**
   * A model list behind a key (ST openai.js): the key's 400 when there is none, the upstream text with 500 when the
   * list fails, the list taken out of the answer.
   */
  const keyedList = (route: string, key: string, label: string, url: (b: Record<string, any>) => string | null, pick: (data: any) => unknown[] | undefined, headers: Record<string, string> = {}) => {
    app.post(route, async c => {
      try {
        const apiKey = secret(key);
        if (!apiKey) { console.warn(`No ${label} key found`); return c.body(null, 400); }
        const target = url(await body(c));
        if (!target) return c.body(null, 400);
        const res = await fetch(target, { headers: { Authorization: `Bearer ${apiKey}`, ...headers } });
        if (!res.ok) {
          const text = await res.text();
          console.warn(`${label} models request failed`, res.statusText, text);
          return c.text(text, 500);
        }
        const list = pick(await res.json());
        if (!Array.isArray(list)) { console.warn(`${label} models response invalid`); return c.text('Internal Server Error', 500); }
        return c.json(list);
      } catch (error) {
        console.error(`${label} models fetch failed`, error);
        return c.text('Internal Server Error', 500);
      }
    });
  };
  keyedList('/api/openai/electronhub/models', SECRET_KEYS.ELECTRONHUB, 'ElectronHub', () => 'https://api.electronhub.ai/v1/models', d => (d && Array.isArray(d.data) ? d.data : []));
  keyedList('/api/openai/chutes/models/embedding', SECRET_KEYS.CHUTES, 'Chutes embedding', () => 'https://api.chutes.ai/chutes/?template=embedding&include_public=true&limit=999', d => d?.items);
  keyedList('/api/openai/nanogpt/models/embedding', SECRET_KEYS.NANOGPT, 'NanoGPT embedding', () => 'https://nano-gpt.com/api/v1/embedding-models', d => d?.data, { 'Accept-Encoding': 'identity' });
  keyedList('/api/openai/siliconflow/models/embedding', SECRET_KEYS.SILICONFLOW, 'SiliconFlow embedding', b => (b.siliconflow_endpoint === 'cn' ? 'https://api.siliconflow.cn/v1/models?type=text&sub_type=embedding' : 'https://api.siliconflow.com/v1/models?type=text&sub_type=embedding'), d => d?.data);
  keyedList('/api/openai/workers-ai/models/embedding', SECRET_KEYS.WORKERS_AI, 'Workers AI embedding', b => {
    const accountId = String(b.workers_ai_account_id || '').trim();
    if (!accountId) { console.warn('No Workers AI account ID found'); return null; }
    return `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/models/search?task=Text+Embeddings&per_page=100`;
  }, d => (Array.isArray(d?.result) ? d.result.map((m: any) => ({ ...m, id: m.name })) : undefined));
}
