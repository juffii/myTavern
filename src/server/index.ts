import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { serve } from '@hono/node-server';
import { streamSSE } from 'hono/streaming';
import { loadConfig } from './config';
import { TokenizerService } from './tokenizers';
import { getTokenizerModel } from '../core/tokens';
import { PathError, STData, contentTypeFor, safeJoin, sanitizeFileName } from './stdata';
import { SettingsStore, normalizeProfiles, type AppSettings } from './settings';
import { readCardFromPng } from './png';
import { normalizeCard } from '../core/st/card';
import { streamOpenAI, listOpenAIModels } from './llm/openai';
import { streamAnthropic, listAnthropicModels } from './llm/anthropic';
import { COMPLETION_SOURCES, normalizeEndpoint, sourceOf } from '../core/llm/connections';
import { streamMock } from './llm/mock';
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../core/llm/types';
import type { Character, ChatHeader, ChatMessage } from '../core/st/types';
import { youtubeTranscript } from './transcript';

const config = loadConfig();
const backupRoot = path.join(config.dataDir, 'backups');
const st = new STData(config.stDataDir, backupRoot);
const settings = new SettingsStore(config.dataDir);
await settings.load(st);
const chatBackupDir = path.join(backupRoot, 'chats');

const app = new Hono();
const tokenizerService = new TokenizerService(config);

app.onError((err, c) => {
  if (err instanceof PathError) return c.json({ error: err.message }, 400);
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.json({ error: 'not found' }, 404);
  console.error('[server]', err);
  return c.json({ error: (err as Error).message }, 500);
});

// only accept requests from the local UI (blocks cross-site requests from other origins)
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
app.use('/api/*', async (c, next) => {
  const origin = c.req.header('origin');
  if (origin && origin !== 'null' && !LOCAL_ORIGIN.test(origin) && config.host === '127.0.0.1') {
    return c.json({ error: 'forbidden origin' }, 403);
  }
  await next();
});

// ---- static files -----------------------------------------------------------

const TEXT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.ico': 'image/x-icon',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
};
const typeOf = (file: string) => TEXT_TYPES[path.extname(file).toLowerCase()] ?? contentTypeFor(file);

/** Resolve `rel` (URL path, already decoded) under `base` without escaping it. */
function resolveUnder(base: string, rel: string): string | null {
  const full = path.resolve(base, '.' + path.posix.normalize('/' + rel));
  if (full !== path.resolve(base) && !full.startsWith(path.resolve(base) + path.sep)) return null;
  return full;
}

async function sendFile(c: Context, full: string | null, cache = 'max-age=300'): Promise<Response | null> {
  if (!full) return null;
  try {
    const stat = await fsp.stat(full);
    if (!stat.isFile()) return null;
    const buf = await fsp.readFile(full);
    return c.body(buf, 200, { 'Content-Type': typeOf(full), 'Cache-Control': cache });
  } catch {
    return null;
  }
}

/** Mount a directory at a URL prefix (ST-compatible paths). */
function mount(prefix: string, dirs: () => string[], cache?: string) {
  const urlPrefix = prefix.split('/').map(encodeURIComponent).join('/');
  app.get(`${urlPrefix}/*`, async c => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname.slice(urlPrefix.length));
    for (const d of dirs()) {
      if (!d) continue;
      const res = await sendFile(c, resolveUnder(d, rel), cache);
      if (res) return res;
    }
    // Missing extension scripts must never become the SPA's index.html.
    return c.notFound();
  });
}

const stPublic = () => (config.stRootDir ? path.join(config.stRootDir, 'public') : '');
// SillyTavern's own front-end assets: stylesheets, fonts, icons, libraries
for (const p of ['/css', '/webfonts', '/img', '/lib', '/locales', '/sounds']) mount(p, () => [stPublic() && path.join(stPublic(), p.slice(1))], 'max-age=3600');
// extensions: user-installed (data/<user>/extensions) first, then global ones
mount('/scripts/extensions/third-party', () => [st.dir('extensions'), stPublic() && path.join(stPublic(), 'scripts', 'extensions', 'third-party')], 'max-age=3600');
// ST's built-in extensions (quick-reply / regex stylesheets and templates)
mount('/scripts/extensions', () => [stPublic() && path.join(stPublic(), 'scripts', 'extensions')], 'max-age=3600');
app.get('/style.css', async c => (await sendFile(c, stPublic() && path.join(stPublic(), 'style.css'), 'max-age=3600')) ?? c.text('', 404));
// user content at ST's URLs
mount('/characters', () => [st.dir('characters')]);
mount('/User Avatars', () => [st.dir('User Avatars')]);
mount('/backgrounds', () => [st.dir('backgrounds')], 'max-age=3600');
mount('/user/images', () => [st.dir(path.join('user', 'images'))]);
mount('/user/files', () => [st.dir(path.join('user', 'files'))]);

app.get('/thumbnail', async c => {
  const type = c.req.query('type') ?? 'avatar';
  const file = c.req.query('file') ?? '';
  const dir = type === 'persona' ? 'User Avatars' : type === 'bg' ? 'backgrounds' : 'characters';
  const res = await sendFile(c, safeJoin(st.dir(dir), file));
  return res ?? c.text('not found', 404);
});

// ---- ST-compatible endpoints used directly by card scripts ---------------------------

app.get('/csrf-token', c => c.json({ token: 'disabled' }));
app.post('/api/ping', c => c.body(null, 204));
app.post('/api/search/transcript', async c => {
  try { const { id, lang, json } = await c.req.json(); const result = await youtubeTranscript(String(id ?? ''), String(lang ?? '')); return json ? c.json(result) : c.text(result.transcript); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
app.post('/api/tokenizers/:tokenizer/encode', async c => {
  const body = await c.req.json();
  const name = c.req.param('tokenizer');
  const model = getTokenizerModel(name === 'openai' ? c.req.query('model') ?? '' : name);
  if (name !== 'openai' && model !== name) return c.json({ error: 'Unknown tokenizer' }, 400);
  if (typeof body.text !== 'string') return c.json({ error: 'text must be a string' }, 400);
  const ids = await tokenizerService.encode(body.text, model);
  return c.json({ ids, count: ids.length });
});
app.post('/api/tokenizers/:tokenizer/decode', async c => {
  const body = await c.req.json();
  const name = c.req.param('tokenizer');
  const model = getTokenizerModel(name === 'openai' ? c.req.query('model') ?? '' : name);
  if (name !== 'openai' && model !== name) return c.json({ error: 'Unknown tokenizer' }, 400);
  if (!Array.isArray(body.ids) || !body.ids.every((id: unknown) => typeof id === 'number' && Number.isInteger(id) && id >= 0)) return c.json({ error: 'ids must contain nonnegative integers' }, 400);
  return c.json({ text: await tokenizerService.decode(body.ids, model) });
});
/** Report the installed SillyTavern's version: scripts gate features on it. */
let stVersion: string | null = null;
app.get('/version', async c => {
  if (stVersion === null) {
    try {
      stVersion = JSON.parse(await fsp.readFile(path.join(config.stRootDir, 'package.json'), 'utf8')).version ?? '1.18.0';
    } catch {
      stVersion = '1.18.0';
    }
  }
  return c.json({ agent: `SillyTavern:${stVersion}:myTavern`, pkgVersion: stVersion, gitRevision: null, gitBranch: null });
});

/** Key for a base URL: only keys whose endpoint matches are ever attached to outgoing requests. */
async function keyForUrl(baseUrl: string): Promise<string | null> {
  const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
  for (const p of settings.data.profiles) {
    if (p.baseUrl && norm(p.baseUrl) === norm(baseUrl)) return settings.resolveKey(p, st);
  }
  if (st.available) {
    const s = await st.settingsSummary();
    if (s.connection.customUrl && norm(s.connection.customUrl) === norm(baseUrl)) return st.secret('api_key_custom');
  }
  return null;
}

const SOURCE_URLS: Record<string, string> = {
  claude: 'https://api.anthropic.com',
  openai: 'https://api.openai.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  deepseek: 'https://api.deepseek.com/v1',
  makersuite: 'https://generativelanguage.googleapis.com/v1beta/openai',
  siliconflow: 'https://api.siliconflow.cn/v1',
  moonshot: 'https://api.moonshot.cn/v1',
  xai: 'https://api.x.ai/v1',
  zai: 'https://open.bigmodel.cn/api/paas/v4',
};

/** Base URL / key for an ST-style chat completion body (`chat_completion_source`, `custom_url`, `reverse_proxy`, `proxy_password`). */
async function resolveSTEndpoint(body: any): Promise<{ url: string; key: string | null }> {
  const source = String(body?.chat_completion_source ?? 'custom');
  let url = String(body?.reverse_proxy || (source === 'custom' ? body?.custom_url ?? '' : SOURCE_URLS[source] ?? ''));
  if (!url) {
    // fall back to the active connection
    const p = settings.data.profiles.find(x => x.id === settings.data.activeProfile);
    url = p?.baseUrl ?? '';
  }
  const key = body?.proxy_password || (await keyForUrl(url));
  return { url: url.replace(/\/+$/, ''), key };
}

app.post('/api/backends/chat-completions/status', async c => {
  const body = await c.req.json().catch(() => ({}));
  const { url, key } = await resolveSTEndpoint(body);
  if (!url) return c.json({ error: true, data: [] });
  try {
    const res = await fetch(`${url}/models`, { headers: key ? { Authorization: `Bearer ${key}` } : {} });
    if (!res.ok) return c.json({ error: true, message: `${res.status}`, data: [] });
    const j: any = await res.json();
    return c.json({ ...j, data: j.data ?? (j.models ?? []).map((m: any) => ({ id: m.id ?? m.name })) });
  } catch (err) {
    return c.json({ error: true, message: (err as Error).message, data: [] });
  }
});

app.post('/api/backends/chat-completions/generate', async c => {
  const body = await c.req.json<any>();
  const selected = findProfile(), source = body.chat_completion_source ?? (selected && sourceOf(selected).id);
  if (source === 'mock' || source === 'claude') {
    const controller = new AbortController(); c.req.raw.signal.addEventListener('abort', () => controller.abort());
    const endpoint = source === 'claude' ? await resolveSTEndpoint(body) : { url: '', key: null };
    const profile: ConnectionProfile = { ...(selected ?? {}), id: selected?.id ?? '', name: 'Custom request', provider: source === 'mock' ? 'mock' : 'anthropic', source, baseUrl: endpoint.url, model: body.model ?? selected?.model ?? '' };
    const request: LLMRequest = { ...body, model: profile.model, messages: (body.messages ?? []).map((m: any) => ({ ...m, content: typeof m.content === 'string' ? m.content : '', ...(Array.isArray(m.content) ? { blocks: m.content } : {}), tool_calls: m.tool_calls?.map((t: any) => ({ id: t.id, name: t.function?.name ?? t.name, arguments: t.function?.arguments ?? t.arguments })) })), tools: body.tools?.map((t: any) => t.function ?? t) };
    const events = () => streamFor(profile, endpoint.key, request, controller.signal);
    if (body.stream) return streamSSE(c, async stream => {
      stream.onAbort(() => controller.abort());
      for await (const ev of events()) {
        const delta = ev.type === 'text' ? { content: ev.delta } : ev.type === 'reasoning' ? { reasoning_content: ev.delta } : ev.type === 'signature' ? { signature: ev.delta } : ev.type === 'tool_call' ? { tool_calls: [{ index: ev.index, id: ev.id, type: 'function', function: { name: ev.name, arguments: ev.argsDelta } }] } : {};
        await stream.writeSSE({ data: JSON.stringify(ev.type === 'error' ? { error: { message: ev.message } } : { choices: [{ index: 0, delta, finish_reason: ev.type === 'done' ? ev.finishReason ?? 'stop' : null }] }) });
      }
      await stream.writeSSE({ data: '[DONE]' });
    });
    let content = '', reasoning = ''; const tools: any[] = [];
    for await (const ev of events()) {
      if (ev.type === 'error') return c.json({ error: { message: ev.message } }, 502);
      if (ev.type === 'text') content += ev.delta;
      if (ev.type === 'reasoning') reasoning += ev.delta;
      if (ev.type === 'tool_call') { const tool = tools[ev.index] ??= { id: ev.id, type: 'function', function: { name: '', arguments: '' } }; if (ev.id) tool.id = ev.id; tool.function.name += ev.name ?? ''; tool.function.arguments += ev.argsDelta ?? ''; }
    }
    return c.json({ choices: [{ index: 0, message: { role: 'assistant', content, reasoning_content: reasoning, ...(tools.length ? { tool_calls: tools } : {}) }, finish_reason: tools.length ? 'tool_calls' : 'stop' }] });
  }
  const { url, key } = await resolveSTEndpoint(body);
  if (!url) return c.json({ error: { message: 'no endpoint' } }, 400);
  const passthrough = ['model', 'messages', 'temperature', 'max_tokens', 'top_p', 'top_k', 'frequency_penalty', 'presence_penalty', 'stop', 'stream', 'seed', 'n', 'tools', 'tool_choice', 'logit_bias', 'reasoning_effort', 'response_format'];
  const out: Record<string, unknown> = {};
  for (const k of passthrough) if (body[k] !== undefined) out[k] = body[k];
  if (body.max_completion_tokens && !out.max_tokens) out.max_tokens = body.max_completion_tokens;
  if (body.json_schema) out.response_format = { type: 'json_schema', json_schema: body.json_schema };
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(out),
    signal: controller.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    return c.json({ error: { message: `${res.status} ${text.slice(0, 500)}` } }, res.status as any);
  }
  return new Response(res.body, { status: 200, headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/json' } });
});

app.post('/api/worldinfo/get', async c => {
  const { name } = await c.req.json<{ name: string }>();
  const w = await st.getWorld(name);
  return c.json(w ?? {});
});
app.post('/api/worldinfo/edit', async c => {
  const { name, data } = await c.req.json<{ name: string; data: any }>();
  await st.saveWorld(name, data);
  return c.json({ ok: true });
});
app.post('/api/worldinfo/list', async c => c.json((await st.listWorlds()).map(n => ({ file_id: n, name: n }))));
app.post('/api/characters/all', async c => c.json(await st.listCharacters()));
app.post('/api/characters/get', async c => {
  const { avatar_url } = await c.req.json<{ avatar_url: string }>();
  return c.json(await st.readRawCard(avatar_url));
});
app.post('/api/chats/export', async c => {
  const body = await c.req.json<any>();
  const avatar = String(body.avatar_url ?? '');
  const file = String(body.file ?? '').replace(/\.jsonl$/, '');
  const raw = await st.readChatRaw(avatar, file);
  if (body.format === 'txt') {
    const lines = raw.split('\n').filter(Boolean).slice(1).map(l => JSON.parse(l)).filter((m: any) => !m.is_system);
    return c.json({ message: 'ok', result: lines.map((m: any) => `${m.name}: ${m.mes}`).join('\n\n') });
  }
  return c.json({ message: 'ok', result: raw });
});

// ---- bootstrap ---------------------------------------------------------------

app.get('/api/bootstrap', async c => {
  return c.json({
    st: { available: st.available, dir: config.stDataDir, root: config.stRootDir },
    settings: await settings.publicView(st),
    characters: st.available ? await st.listCharacters() : [],
    groups: st.available ? await st.listGroups() : [],
    presets: st.available ? await st.listPresets() : [],
    worlds: st.available ? await st.listWorlds() : [],
    userAvatars: st.available ? await st.listUserAvatars() : [],
    stUserName: st.available ? (await st.settingsSummary()).userName : 'User',
  });
});

// ---- characters ----------------------------------------------------------------

app.get('/api/characters', async c => c.json(await st.listCharacters()));
app.post('/api/characters/:avatar/rename', async c => {
  const avatar = c.req.param('avatar'), { name, chats = false } = await c.req.json();
  const next = await st.renameCharacter(avatar, String(name), !!chats);
  if (next !== avatar) {
    const data = settings.data;
    const moveKey = (map: Record<string, any> | undefined) => { if (map?.[avatar] !== undefined) { map[next] = map[avatar]; delete map[avatar]; } };
    moveKey(data.characterVars); moveKey(data.extensionSettings.quickReplyV2?.characterConfigs); moveKey(data.tagMap);
    for (const key of ['trustedScripts', 'allowedRegex'] as const) data[key] = data[key].map(a => a === avatar ? next : a);
    for (const persona of data.personas) for (const link of persona.connections ?? []) if (link.type === 'character' && link.id === avatar) link.id = next;
    data.charLore = data.charLore.map(link => link.name === avatar.replace(/\.[^.]+$/, '') ? { ...link, name: next.replace(/\.[^.]+$/, '') } : link);
    settings.update({ characterVars: data.characterVars, extensionSettings: data.extensionSettings, tagMap: data.tagMap, trustedScripts: data.trustedScripts, allowedRegex: data.allowedRegex, personas: data.personas, charLore: data.charLore });
  }
  return c.json({ avatar: next, settings: await settings.publicView(st) });
});

app.get('/api/groups', async c => c.json(await st.listGroups()));
app.post('/api/groups', async c => {
  const body = await c.req.json(); const id = crypto.randomUUID(), chatId = crypto.randomUUID();
  const group = { ...body, id, name: String(body.name || 'New Group'), members: body.members ?? [], disabled_members: [], activation_strategy: Number(body.activation_strategy ?? 0), generation_mode: Number(body.generation_mode ?? 0), chat_id: chatId, chats: [chatId] };
  await st.saveGroup(group); return c.json(group);
});
app.put('/api/groups/:id', async c => { const group = { ...(await c.req.json()), id: c.req.param('id') }; await st.saveGroup(group); return c.json(group); });
app.delete('/api/groups/:id', async c => { await st.deleteGroup(c.req.param('id'), c.req.query('chats') !== '0'); return c.json({ ok: true }); });
app.get('/api/groups/:id/chats', async c => c.json(await st.listGroupChats(c.req.param('id'))));
app.get('/api/groups/:id/chats/:file', async c => c.json(await st.readGroupChat(c.req.param('id'), c.req.param('file'))));
app.get('/api/groups/:id/chats/:file/export', async c => {
  const chat = await st.readGroupChat(c.req.param('id'), c.req.param('file'));
  const txt = c.req.query('format') === 'txt';
  const body = txt ? chat.messages.filter(m => !m.is_system).map(m => `${m.name}: ${m.mes}`).join('\n\n') : [chat.header, ...chat.messages].map(x => JSON.stringify(x)).join('\n');
  return c.body(body, 200, { 'Content-Type': txt ? 'text/plain' : 'application/jsonl', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(c.req.param('file'))}.${txt ? 'txt' : 'jsonl'}` });
});
app.put('/api/groups/:id/chats/:file', async c => { const body = await c.req.json(); if (!body.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400); await st.writeGroupChat(c.req.param('id'), c.req.param('file'), body.header, body.messages); return c.json({ ok: true }); });
app.post('/api/groups/:id/chats/:file/rename', async c => { const { name } = await c.req.json(); return c.json({ file: await st.renameGroupChat(c.req.param('id'), c.req.param('file'), name) }); });
app.delete('/api/groups/:id/chats/:file', async c => { await st.deleteGroupChat(c.req.param('id'), c.req.param('file')); return c.json({ ok: true }); });

app.get('/api/characters/:avatar', async c => c.json(await st.getCharacter(c.req.param('avatar'))));

app.get('/api/characters/:avatar/raw', async c => c.json(await st.readRawCard(c.req.param('avatar'))));

app.put('/api/characters/:avatar', async c => {
  const character = await c.req.json<Character>();
  if (!character?.data?.name) return c.json({ error: 'character name is required' }, 400);
  await st.saveCharacter(c.req.param('avatar'), character);
  return c.json(await st.getCharacter(c.req.param('avatar')));
});

app.post('/api/characters', async c => {
  const ctype = c.req.header('content-type') ?? '';
  let character: Character;
  let image: Buffer | undefined;
  if (ctype.includes('multipart/form-data')) {
    const form = await c.req.parseBody();
    character = JSON.parse(String(form.character ?? '{}'));
    const file = form.avatar;
    if (file && typeof file !== 'string') image = Buffer.from(await file.arrayBuffer());
  } else {
    character = await c.req.json<Character>();
  }
  if (!character?.data?.name) return c.json({ error: 'character name is required' }, 400);
  const avatar = await st.createCharacter(character, image);
  return c.json({ avatar });
});

/** Import a card file (PNG with embedded data, or JSON). */
app.post('/api/characters/import', async c => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return c.json({ error: 'no file' }, 400);
  const buf = Buffer.from(await file.arrayBuffer());
  const name = file.name ?? 'card';
  let raw: any;
  let image: Buffer | undefined;
  if (/\.png$/i.test(name) || buf.subarray(1, 4).toString('latin1') === 'PNG') {
    raw = readCardFromPng(buf);
    image = buf;
  } else {
    raw = JSON.parse(buf.toString('utf8'));
  }
  const character = normalizeCard(raw, name);
  const avatar = await st.createCharacter(character, image);
  // embedded world book: ST offers to import it; the client decides
  return c.json({ avatar, name: character.name, hasBook: !!character.data.character_book?.entries?.length });
});

app.post('/api/characters/:avatar/duplicate', async c => c.json({ avatar: await st.duplicateCharacter(c.req.param('avatar')) }));

app.put('/api/characters/:avatar/image', async c => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return c.json({ error: 'no file' }, 400);
  await st.replaceCharacterImage(c.req.param('avatar'), Buffer.from(await file.arrayBuffer()));
  return c.json({ ok: true });
});

app.delete('/api/characters/:avatar', async c => {
  await st.deleteCharacter(c.req.param('avatar'), c.req.query('chats') === '1');
  return c.json({ ok: true });
});

app.get('/api/characters/:avatar/image', async c => {
  const res = await sendFile(c, st.avatarPath(c.req.param('avatar')), 'no-cache');
  return res ?? c.text('not found', 404);
});

app.get('/api/characters/:avatar/export', async c => {
  const avatar = c.req.param('avatar');
  const format = c.req.query('format') ?? 'png';
  const name = encodeURIComponent(avatar.replace(/\.png$/i, ''));
  if (format === 'json') {
    const raw = await st.readRawCard(avatar);
    return c.body(JSON.stringify(raw, null, 4), 200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.json` });
  }
  const buf = await fsp.readFile(st.avatarPath(avatar));
  return c.body(buf, 200, { 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.png` });
});

// ---- user avatars / personas / backgrounds ----------------------------------------------

app.get('/api/user-avatars', async c => c.json(await st.listUserAvatars()));
app.get('/api/user-avatars/:file', async c => {
  const res = await sendFile(c, st.userAvatarPath(c.req.param('file')), 'no-cache');
  return res ?? c.text('not found', 404);
});
app.post('/api/user-avatars', async c => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return c.json({ error: 'no file' }, 400);
  const wanted = String(form.name || `${Date.now()}-${file.name ?? 'avatar.png'}`);
  return c.json({ file: await st.saveUserAvatar(wanted, Buffer.from(await file.arrayBuffer())) });
});
app.delete('/api/user-avatars/:file', async c => {
  await st.deleteUserAvatar(c.req.param('file'));
  return c.json({ ok: true });
});

/** Installed ST extensions with their manifests (built-in, global third-party, user). */
app.get('/api/extensions', async c => {
  const roots: Array<[string, 'system' | 'global' | 'local']> = [];
  if (stPublic()) {
    roots.push([path.join(stPublic(), 'scripts', 'extensions'), 'system']);
    roots.push([path.join(stPublic(), 'scripts', 'extensions', 'third-party'), 'global']);
  }
  if (st.available) roots.push([st.dir('extensions'), 'local']);
  const out: Array<{ folder: string; type: string; manifest: Record<string, unknown> }> = [];
  for (const [root, type] of roots) {
    let names: string[] = [];
    try {
      names = await fsp.readdir(root);
    } catch {
      continue;
    }
    for (const folder of names) {
      try {
        const manifest = JSON.parse(await fsp.readFile(path.join(root, folder, 'manifest.json'), 'utf8'));
        out.push({ folder, type, manifest: { display_name: manifest.display_name, version: manifest.version, author: manifest.author, homePage: manifest.homePage } });
      } catch {
        /* not an extension folder */
      }
    }
  }
  return c.json(out);
});

app.get('/api/backgrounds', async c => c.json(await st.listBackgrounds()));
app.get('/api/themes', async c => c.json(await st.listJsonDir('themes')));
app.put('/api/themes/:name', async c => {
  const dir = st.dir('themes');
  await fsp.mkdir(dir, { recursive: true });
  const name = sanitizeFileName(c.req.param('name'));
  await fsp.writeFile(safeJoin(dir, `${name}.json`), JSON.stringify({ ...(await c.req.json()), name }, null, 4));
  return c.json({ name });
});
app.delete('/api/themes/:name', async c => {
  await fsp.rm(safeJoin(st.dir('themes'), `${sanitizeFileName(c.req.param('name'))}.json`), { force: true });
  return c.json({ ok: true });
});
app.get('/api/quick-replies', async c => c.json(await st.listJsonDir('QuickReplies')));
app.post('/api/quick-replies', async c => c.json(await st.saveQuickReplySet(await c.req.json(), true)));
app.put('/api/quick-replies/:name', async c => {
  const body = await c.req.json();
  return c.json(await st.saveQuickReplySet({ ...body, name: c.req.param('name') }));
});
app.post('/api/quick-replies/:name/rename', async c => {
  const body = await c.req.json();
  if (typeof body?.name !== 'string') return c.json({ error: 'name required' }, 400);
  return c.json(await st.renameQuickReplySet(c.req.param('name'), body.name));
});
app.delete('/api/quick-replies/:name', async c => {
  await st.deleteQuickReplySet(c.req.param('name'));
  return c.json({ ok: true });
});

// ---- chats -------------------------------------------------------------------------------

app.get('/api/characters/:avatar/chats', async c => c.json(await st.listChats(c.req.param('avatar'))));

app.get('/api/recent-chats', async c => c.json(st.available ? await st.recentChats(Math.min(1000, Math.max(1, Number(c.req.query('limit')) || 15))) : []));

app.get('/api/chats/:avatar/:file', async c => c.json(await st.readChat(c.req.param('avatar'), c.req.param('file'))));

app.put('/api/chats/:avatar/:file', async c => {
  const body = await c.req.json<{ header: ChatHeader; messages: ChatMessage[] }>();
  if (!body?.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400);
  await st.writeChat(c.req.param('avatar'), c.req.param('file'), body.header, body.messages, chatBackupDir);
  return c.json({ ok: true });
});

app.post('/api/chats/:avatar/:file/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ file: await st.renameChat(c.req.param('avatar'), c.req.param('file'), name) });
});

app.get('/api/chats/:avatar/:file/export', async c => {
  const raw = await st.readChatRaw(c.req.param('avatar'), c.req.param('file'));
  const name = encodeURIComponent(c.req.param('file'));
  if (c.req.query('format') === 'txt') {
    const msgs = raw.split('\n').filter(Boolean).slice(1).map(l => JSON.parse(l)).filter((m: any) => !m.is_system);
    const text = msgs.map((m: any) => `${m.name}: ${m.mes}`).join('\n\n');
    return c.body(text, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.txt` });
  }
  return c.body(raw, 200, { 'Content-Type': 'application/jsonl', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.jsonl` });
});

app.delete('/api/chats/:avatar/:file', async c => {
  await st.deleteChat(c.req.param('avatar'), c.req.param('file'));
  return c.json({ ok: true });
});

// ---- lore & presets -------------------------------------------------------------------

app.get('/api/worlds', async c => c.json(await st.listWorlds()));
app.get('/api/worlds/:name', async c => {
  const w = await st.getWorld(c.req.param('name'));
  return w ? c.json(w) : c.json({ error: 'not found' }, 404);
});
app.put('/api/worlds/:name', async c => {
  await st.saveWorld(c.req.param('name'), await c.req.json());
  return c.json({ ok: true });
});
app.post('/api/worlds/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await st.renameWorld(c.req.param('name'), name) });
});
app.delete('/api/worlds/:name', async c => {
  await st.deleteWorld(c.req.param('name'));
  return c.json({ ok: true });
});

app.get('/api/presets', async c => c.json(await st.listPresets()));
app.get('/api/templates/:kind', async c => {
  const kind = c.req.param('kind'); if (!['instruct', 'context', 'reasoning', 'sysprompt', 'movingUI'].includes(kind)) return c.json({ error: 'unknown template kind' }, 400);
  return c.json(await st.listJsonDir(kind));
});
app.get('/api/presets/:name', async c => {
  const p = await st.getPreset(c.req.param('name'));
  return p ? c.json(p) : c.json({ error: 'not found' }, 404);
});
app.put('/api/presets/:name', async c => c.json({ name: await st.savePreset(c.req.param('name'), await c.req.json()) }));
app.post('/api/presets/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await st.renamePreset(c.req.param('name'), name) });
});
app.delete('/api/presets/:name', async c => {
  await st.deletePreset(c.req.param('name'));
  return c.json({ ok: true });
});

// ---- settings ---------------------------------------------------------------------------

app.get('/api/settings', async c => c.json(await settings.publicView(st)));

app.patch('/api/settings', async c => {
  const patch = await c.req.json<Partial<AppSettings>>();
  delete (patch as any).version;
  delete patch.proxyPresets;
  if (patch.profiles) {
    // keep server-side key references; the browser never sees or sets them
    patch.profiles = settings.mergeProfiles(patch.profiles);
  }
  settings.update(patch);
  if (!settings.data.profiles.some(p => p.id === settings.data.activeProfile)) settings.update({ activeProfile: settings.data.profiles[0].id });
  return c.json(await settings.publicView(st));
});

app.post('/api/settings/reimport', async c => {
  if (!st.available) return c.json({ error: 'SillyTavern data directory not found' }, 400);
  await settings.reimport(st);
  return c.json(await settings.publicView(st));
});

app.post('/api/profiles/:id/key', async c => {
  const { key, name, source } = await c.req.json<{ key: string; name?: string; source?: string }>();
  if (!findProfile(c.req.param('id'))) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(findProfile(c.req.param('id'))!).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.setKey(c.req.param('id'), String(key ?? '').trim(), name);
  return c.json(await settings.publicView(st));
});

app.post('/api/secrets/stscript', async c => {
  const { key, action, value = '', id = '', label = '', empty = false } = await c.req.json();
  if (!['id', 'write', 'delete', 'rename', 'read'].includes(action)) return c.json({ error: 'Unknown secret action' }, 400);
  if (action === 'read' && !config.allowKeysExposure) return c.json({ value: '' });
  const active = findProfile(settings.data.activeProfile);
  const resolvedKey = key || (active ? `api_key_${sourceOf(active).id}` : '');
  const result = await settings.manageScriptSecret(resolvedKey, action, String(value).trim(), String(id).trim(), String(label).trim(), !!empty, st);
  return c.json({ value: result, settings: action === 'read' ? undefined : await settings.publicView(st) });
});

app.get('/api/profiles/:id/keys', async c => {
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (c.req.query('source') && sourceOf(p).id !== c.req.query('source')) return c.json({ error: 'Connection source changed' }, 409);
  return c.json(await settings.listKeys(c.req.param('id'), st));
});
app.post('/api/profiles/:id/keys/:keyId', async c => {
  const { action, name, source } = await c.req.json<{ action: 'select' | 'delete' | 'rename'; name?: string; source?: string }>();
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  if (!['select', 'delete', 'rename'].includes(action)) return c.json({ error: 'unknown key action' }, 400);
  await settings.manageKey(c.req.param('id'), c.req.param('keyId'), action, name, st);
  return c.json(await settings.publicView(st));
});
app.post('/api/profiles/:id/copy-keys', async c => {
  const { from } = await c.req.json<{ from: string }>();
  settings.copyKeys(from, c.req.param('id'));
  return c.json(await settings.publicView(st));
});
app.post('/api/profiles/:id/proxy-password', async c => {
  const { password, source } = await c.req.json<{ password: string; source?: string }>();
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.setProxyPassword(c.req.param('id'), String(password ?? ''));
  return c.json(await settings.publicView(st));
});
app.post('/api/proxy-presets', async c => {
  const { profileId, name, source } = await c.req.json<{ profileId: string; name: string; source?: string }>();
  const p = findProfile(profileId);
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.saveProxy(profileId, name);
  return c.json(await settings.publicView(st));
});
app.delete('/api/proxy-presets/:id', async c => {
  settings.deleteProxy(c.req.param('id'));
  return c.json(await settings.publicView(st));
});

// Use the installed ST's own model choices, including labels and order, rather than inventing IDs.
app.get('/api/llm/catalog', c => {
  const file = path.join(config.stRootDir, 'public/index.html');
  const html = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const catalog: Record<string, Array<{ id: string; name: string }>> = {};
  for (const source of COMPLETION_SOURCES) {
    const modelId = source.id === 'makersuite' ? 'google' : source.id;
    const select = html.match(new RegExp(`<select[^>]*id="model_${modelId}_select"[^>]*>([\\s\\S]*?)</select>`));
    catalog[source.id] = [...(select?.[1] ?? '').matchAll(/<option[^>]*value="([^"]+)"[^>]*>([\s\S]*?)<\/option>/g)]
      .map(m => ({ id: m[1], name: m[2].replace(/<[^>]+>/g, '').trim() }))
      .filter(m => m.id !== 'custom' && !m.id.startsWith('---'));
  }
  return c.json(catalog);
});

// ---- LLM proxy ----------------------------------------------------------------------------

function findProfile(id?: string): (ConnectionProfile & { keyRef?: string }) | undefined {
  const p = settings.data.profiles.find(p => p.id === (id || settings.data.activeProfile));
  return p ? { ...p, baseUrl: normalizeEndpoint(p.baseUrl), model: p.model.trim() } : undefined;
}

function streamFor(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  switch (profile.provider) {
    case 'anthropic':
      return streamAnthropic(profile, key, req, signal);
    case 'mock':
      return streamMock(req, signal);
    default:
      return streamOpenAI(profile, key, req, signal);
  }
}

app.post('/api/llm/stream', async c => {
  const body = await c.req.json<{ profileId?: string; request: LLMRequest; useSaved?: boolean }>();
  const profile = body.useSaved ? settings.savedProfile(body.profileId || settings.data.activeProfile) : findProfile(body.profileId);
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  const key = await settings.resolveKey(profile, st);
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  return streamSSE(c, async stream => {
    stream.onAbort(() => controller.abort());
    try {
      for await (const ev of streamFor(profile, key, body.request, controller.signal)) {
        await stream.writeSSE({ data: JSON.stringify(ev) });
      }
    } catch (err) {
      if (!controller.signal.aborted) await stream.writeSSE({ data: JSON.stringify({ type: 'error', message: (err as Error).message }) });
    }
  });
});

app.get('/api/llm/models', async c => {
  const profile = findProfile(c.req.query('profileId'));
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  if (profile.provider === 'mock') return c.json(['mock']);
  try {
    const key = await settings.resolveKey(profile, st);
    return c.json(profile.provider === 'anthropic'
      ? await listAnthropicModels(profile, key, c.req.raw.signal)
      : await listOpenAIModels(profile, key, c.req.raw.signal));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

// ---- myTavern UI (production build) ------------------------------------------------------------

const webDir = path.resolve('dist/web');
if (fs.existsSync(webDir)) {
  app.get('*', async (c, next) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname);
    if (rel.startsWith('/api/')) return next();
    const res = await sendFile(c, resolveUnder(webDir, rel), rel.startsWith('/mt-assets/') ? 'max-age=31536000, immutable' : 'no-cache');
    return res ?? next();
  });
  app.get('*', c => c.html(fs.readFileSync(path.join(webDir, 'index.html'), 'utf8')));
}

serve({ fetch: app.fetch, port: config.port, hostname: config.host }, info => {
  console.log(`myTavern server on http://${config.host}:${info.port}`);
  console.log(st.available ? `SillyTavern data: ${config.stDataDir}` : 'SillyTavern data directory not found — set stDataDir in config.json');
  console.log(config.stRootDir ? `SillyTavern install: ${config.stRootDir}` : 'SillyTavern install not found — set stRootDir in config.json (needed for the UI stylesheets)');
});
