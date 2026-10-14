import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { serve } from '@hono/node-server';
import { streamSSE } from 'hono/streaming';
import { basicAuth } from 'hono/basic-auth';
import sharp from 'sharp';
import { createHash } from 'node:crypto';
import { HTTPException } from 'hono/http-exception';
import { loadConfig } from './config';
import { TokenizerService } from './tokenizers';
import { getTokenizerModel } from '../core/tokens';
import { PathError, contentTypeFor, safeJoin, sanitizeFileName } from './stdata';
import { NotText, listWorkspace, moveWorkspaceFile, readWorkspaceBytes, readWorkspaceFile, removeWorkspaceFile, runCommand, writeWorkspaceFile } from './shell';
import { Library } from './library';
import { SettingsStore, normalizeProfiles, type AppSettings } from './settings';
import { readCardFromPng, writeCardToPng } from './png';
import { normalizeCard } from '../core/st/card';
import { streamOpenAI, listOpenAIModels } from './llm/openai';
import { streamAnthropic, listAnthropicModels } from './llm/anthropic';
import { streamGemini, listGeminiModels } from './llm/gemini';
import { COMPLETION_SOURCES, inlineProfile, normalizeEndpoint, openRouterRouting, sourceOf, type InlineConnection } from '../core/llm/connections';
import { streamMock } from './llm/mock';
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../core/llm/types';
import type { Character, ChatHeader, ChatMessage } from '../core/st/types';
import { youtubeTranscript } from './transcript';
import { UsageLedger } from './usage';
import { PricingStore } from './pricing';
import { CacheRuleMonitor } from './cache-rule-monitor';
import { lookupCatalog, searchCatalog, type UsedModel } from '../core/context/pricing';
import { identifyConnection, priceProviders } from '../core/llm/connection-id';
import { setUserCacheRules } from '../core/context/cache-rules';
import { normalizeUserCacheRules } from '../core/context/cache-user-rules';
import { UsageCollector } from '../core/context/usage';
import { GenerationLog } from './log';
import { registerVectorRoutes } from './vectors';
import { ExtensionError, deleteExtension, discoverExtensions, extensionVersion, findLibBundle, installExtension, stModuleShim, updateExtension } from './extensions';
import { SpriteStore, spriteRoutes } from './sprites';
import { startBackupPruning } from './backups';

const config = loadConfig();
const backupRoot = path.join(config.dataDir, 'backups');
// myTavern's own data; SillyTavern's characters, world books and presets show through read-only
const library = new Library(path.join(config.dataDir, 'library'), backupRoot, config.stDataDir);
const settings = new SettingsStore(config.dataDir);
await settings.load(library.source);
setUserCacheRules(settings.data.cacheRules);
const chatBackupDir = path.join(backupRoot, 'chats');
startBackupPruning(backupRoot);
const extensionsDir = path.join(config.dataDir, 'extensions');
const usageLedger = new UsageLedger(path.join(config.dataDir, 'usage'));
const pricing = new PricingStore(config.dataDir);
const cacheRuleMonitor = new CacheRuleMonitor(config.dataDir);
cacheRuleMonitor.startAuto();
/** Models used in the last 30 days (the ones a "common models" sync prices), with the price providers of their connections. */
const usedModels = async (): Promise<UsedModel[]> => (await usageLedger.list(Date.now() - 30 * 86400000))
  .flatMap(r => [r.responseModel, r.model].filter((m): m is string => !!m && m !== 'mock').map(model => ({ model, providers: priceProviders(r.service, r.host) })));
pricing.startAuto(usedModels);
fs.mkdirSync(extensionsDir, { recursive: true });

const genLogDir = path.join(config.dataDir, 'logs', 'generations');
const genLog = config.logGenerations === 'off' ? null : new GenerationLog(config.logGenerations, genLogDir);
const app = new Hono();
const tokenizerService = new TokenizerService(config);

app.onError((err, c) => {
  if (err instanceof HTTPException) return err.getResponse();
  if (err instanceof PathError) return c.json({ error: err.message }, 400);
  if (err instanceof ExtensionError) return c.json({ error: err.message }, err.status);
  if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.json({ error: 'not found' }, 404);
  console.error('[server]', err);
  return c.json({ error: (err as Error).message }, 500);
});

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];
if (!config.auth && !LOOPBACK_HOSTS.includes(config.host)) {
  console.error(`config.json sets "host": "${config.host}", which lets other devices reach myTavern, but no password is set.
Add "auth": { "username": "...", "password": "..." } to config.json, or set "host" back to "127.0.0.1".`);
  process.exit(1);
}
// one password for the UI and the API; the browser remembers it for the whole site, frames included
if (config.auth) app.use('*', basicAuth({ username: config.auth.username, password: config.auth.password, realm: 'myTavern' }));

// only accept requests from the UI itself (blocks cross-site requests from other origins)
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/;
const sameOrigin = (origin: string, c: Context) => {
  try {
    const host = new URL(origin).host;
    return host === c.req.header('host') || host === c.req.header('x-forwarded-host');
  } catch { return false; }
};
app.use('/api/*', async (c, next) => {
  const origin = c.req.header('origin');
  if (origin && origin !== 'null' && !LOCAL_ORIGIN.test(origin) && !sameOrigin(origin, c)) {
    return c.json({ error: 'forbidden origin' }, 403);
  }
  await next();
});

// ---- static files -----------------------------------------------------------
app.route('/api/sprites', spriteRoutes(new SpriteStore(library.dir('characters'), config.stDataDir ? library.source.dir('characters') : undefined)));
app.get('/api/cache-rules/status', c => c.json(cacheRuleMonitor.status()));
app.post('/api/cache-rules/check', async c => c.json(await cacheRuleMonitor.check()));
app.patch('/api/cache-rules/status', async c => {
  const body = await c.req.json();
  if (typeof body.auto !== 'boolean') return c.json({ error: 'auto must be boolean' }, 400);
  return c.json(cacheRuleMonitor.setAuto(body.auto));
});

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
// third-party extensions: myTavern's own, independent of SillyTavern's extension folders
mount('/scripts/extensions/third-party', () => [extensionsDir], 'no-cache');
const shimResponse = (c: Context, code: string | null) => (code === null ? c.notFound() : c.body(code, 200, { 'Content-Type': TEXT_TYPES['.js'], 'Cache-Control': 'no-cache' }));
// ST's scripts: the modules extensions import are answered by myTavern (./extensions.ts); other files
// (templates, the stylesheets of ST's own extensions) are served as they are
app.get('/scripts/*', async c => {
  const rel = decodeURIComponent(new URL(c.req.url).pathname.slice('/scripts/'.length));
  const file = stPublic() ? resolveUnder(path.join(stPublic(), 'scripts'), rel) : null;
  if (!file) return c.notFound();
  if (/\.m?js$/i.test(rel)) return shimResponse(c, await stModuleShim(file, `scripts/${rel}`));
  return (await sendFile(c, file, 'max-age=3600')) ?? c.notFound();
});
app.get('/script.js', async c => shimResponse(c, stPublic() ? await stModuleShim(path.join(stPublic(), 'script.js'), 'script.js') : null));
app.get('/lib.js', async c => {
  const bundle = await findLibBundle([config.stDataDir && path.join(path.dirname(config.stDataDir), '_webpack'), ...(config.stRootDir ? ['data', 'dist'].map(dir => path.join(config.stRootDir, dir, '_webpack')) : [])]);
  if (bundle) return (await sendFile(c, bundle, 'no-cache')) ?? c.notFound();
  return shimResponse(c, stPublic() ? await stModuleShim(path.join(stPublic(), 'lib.js'), 'lib.js') : null);
});
app.get('/style.css', async c => (await sendFile(c, stPublic() && path.join(stPublic(), 'style.css'), 'max-age=3600')) ?? c.text('', 404));
// user content at ST's URLs
mount('/characters', () => [library.dir('characters'), library.source.dir('characters')]);
mount('/User Avatars', () => [library.dir('User Avatars')]);
mount('/backgrounds', () => [library.dir('backgrounds')], 'max-age=3600');
mount('/user/images', () => [library.dir(path.join('user', 'images'))]);
mount('/user/files', () => [library.dir(path.join('user', 'files'))]);

// card art is often several MB; lists and chat show it small, so send a resized copy (cached on disk)
const THUMB_BOX = { avatar: [400, 600], persona: [400, 600], bg: [480, 270] } as const;
const thumbDir = path.join(config.dataDir, '_cache', 'thumbnails');
async function sendThumbnail(c: Context, full: string | null, box: readonly [number, number]): Promise<Response | null> {
  if (!full) return null;
  let stat;
  try { stat = await fsp.stat(full); } catch { return null; }
  if (!stat.isFile()) return null;
  const cached = path.join(thumbDir, `${createHash('sha1').update(`${full}|${stat.size}|${stat.mtimeMs}|${box}`).digest('hex')}.webp`);
  try {
    return c.body(await fsp.readFile(cached), 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=300' });
  } catch { /* not made yet */ }
  try {
    // read it ourselves: sharp keeps the files it opens, and Windows then cannot delete or replace them
    const buf = await sharp(await fsp.readFile(full)).rotate().resize(box[0], box[1], { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    await fsp.mkdir(thumbDir, { recursive: true });
    await fsp.writeFile(cached, buf);
    return c.body(buf, 200, { 'Content-Type': 'image/webp', 'Cache-Control': 'max-age=300' });
  } catch {
    return sendFile(c, full); // an image sharp cannot read goes out as is
  }
}
app.get('/thumbnail', async c => {
  const type = c.req.query('type') ?? 'avatar';
  const file = c.req.query('file') ?? '';
  const full = type === 'persona' ? safeJoin(library.dir('User Avatars'), file) : type === 'bg' ? safeJoin(library.dir('backgrounds'), file) : library.avatarPath(file);
  // full=1: the original image, for copying it (duplicate persona, character to persona)
  const send = (p: string | null) => (c.req.query('full') ? sendFile(c, p) : sendThumbnail(c, p, THUMB_BOX[type as keyof typeof THUMB_BOX] ?? THUMB_BOX.avatar));
  // a persona without an image (e.g. one made before its image was uploaded) gets ST's default
  const res = (await send(full)) ?? (type === 'persona' && stPublic() ? await send(path.join(stPublic(), 'img', 'user-default.png')) : null);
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
// lets the browser count tokens itself: over a remote link every server round trip freezes the page
for (const [route, sentencePiece] of [['json', false], ['model', true]] as const) {
  app.get(`/api/tokenizers/:tokenizer/${route}`, async c => {
    const name = c.req.param('tokenizer');
    if (getTokenizerModel(name) !== name) return c.json({ error: 'Unknown tokenizer' }, 400);
    const file = await tokenizerService.browserFile(name, sentencePiece);
    return (await sendFile(c, file, 'private, max-age=86400')) ?? c.json({ error: 'not available in the browser' }, 404);
  });
}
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
    if (p.baseUrl && norm(p.baseUrl) === norm(baseUrl)) return settings.resolveKey(p);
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
    if (body?.chat_completion_source === 'makersuite') {
      const models = await listGeminiModels({ id: '', name: '', provider: 'gemini', source: 'makersuite', baseUrl: url, model: '' }, key);
      return c.json({ data: models.map(id => ({ id })) });
    }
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
  if (source === 'mock' || source === 'claude' || source === 'makersuite') {
    const controller = new AbortController(); c.req.raw.signal.addEventListener('abort', () => controller.abort());
    const endpoint = source === 'mock' ? { url: '', key: null } : await resolveSTEndpoint(body);
    const provider = source === 'mock' ? 'mock' : source === 'claude' ? 'anthropic' : 'gemini';
    const profile: ConnectionProfile = { ...(selected ?? {}), id: selected?.id ?? '', name: 'Custom request', provider, source, baseUrl: endpoint.url, model: body.model ?? selected?.model ?? '' };
    const request: LLMRequest = { ...body, model: profile.model, web_search: !!body.enable_web_search, use_sysprompt: body.use_sysprompt !== false, request_images: !!body.request_images, messages: (body.messages ?? []).map((m: any) => ({ ...m, content: typeof m.content === 'string' ? m.content : '', ...(Array.isArray(m.content) ? { blocks: m.content } : {}), tool_calls: m.tool_calls?.map((t: any) => ({ id: t.id, name: t.function?.name ?? t.name, arguments: t.function?.arguments ?? t.arguments })) })), tools: body.tools?.map((t: any) => t.function ?? t) };
    const events = () => recorded(streamFor(profile, endpoint.key, request, controller.signal), profile, request, { source: 'st-api' }, controller.signal);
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
  if (source === 'openrouter') {
    // ST chat-completions.js: OpenRouter's samplers, transforms and routing
    for (const k of ['min_p', 'top_a', 'repetition_penalty']) if (body[k] !== undefined) out[k] = body[k];
    if (body.middleout === 'on') out.transforms = ['middle-out'];
    else if (body.middleout === 'off') out.transforms = [];
    if (body.enable_web_search) out.plugins = [{ id: 'web' }];
    Object.assign(out, openRouterRouting({
      openrouterUseFallback: !!body.use_fallback, openrouterAllowFallbacks: body.allow_fallbacks ?? true,
      openrouterProviders: Array.isArray(body.provider) ? body.provider : [], openrouterQuantizations: Array.isArray(body.quantizations) ? body.quantizations : [],
    }));
  }
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  const log = genLog?.start({ source: 'st-api', provider: 'passthrough', model: String(out.model ?? ''), messages: Array.isArray(out.messages) ? out.messages : [], tools: out.tools as unknown[] | undefined });
  const res = await fetch(`${url}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify(out),
    signal: controller.signal,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    log?.event({ type: 'error', message: `${res.status} ${text.slice(0, 500)}` });
    log?.end(false);
    return c.json({ error: { message: `${res.status} ${text.slice(0, 500)}` } }, res.status as any);
  }
  // the body streams straight through, so only the request is logged
  log?.end(false, true);
  return new Response(res.body, { status: 200, headers: { 'Content-Type': res.headers.get('content-type') ?? 'application/json' } });
});

app.post('/api/worldinfo/get', async c => {
  const { name } = await c.req.json<{ name: string }>();
  const w = await library.getWorld(name);
  return c.json(w ?? {});
});
app.post('/api/worldinfo/edit', async c => {
  const { name, data } = await c.req.json<{ name: string; data: any }>();
  await library.saveWorld(name, data);
  return c.json({ ok: true });
});
app.post('/api/worldinfo/list', async c => c.json((await library.listWorlds()).map(n => ({ file_id: n, name: n }))));
app.post('/api/characters/all', async c => c.json(await library.listCharacters()));
app.post('/api/characters/get', async c => {
  const { avatar_url } = await c.req.json<{ avatar_url: string }>();
  return c.json(await library.readRawCard(avatar_url));
});
// a chat as ST's JSONL lines: [header, ...messages]; {} when there is none
app.post('/api/chats/get', async c => {
  const { avatar_url, file_name } = await c.req.json<{ avatar_url?: string; file_name?: string }>();
  if (!avatar_url || !file_name) return c.json({});
  try {
    const { header, messages } = await library.readChat(String(avatar_url), String(file_name).replace(/\.jsonl$/, ''));
    return c.json([header, ...messages]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.json({});
    throw err;
  }
});
app.post('/api/chats/save', async c => {
  const { avatar_url, file_name, chat } = await c.req.json<{ avatar_url?: string; file_name?: string; chat?: unknown }>();
  if (!avatar_url || !file_name) return c.json({ error: 'avatar_url and file_name required' }, 400);
  if (!Array.isArray(chat) || !chat.length) return c.json({ error: "The request's body.chat is not an array." }, 400);
  const [header, ...messages] = chat as [ChatHeader, ...ChatMessage[]];
  await library.writeChat(String(avatar_url), String(file_name).replace(/\.jsonl$/, ''), header, messages, chatBackupDir);
  return c.json({ ok: true });
});
// files and images extensions store, served back under /user/files and /user/images
const assetName = (name: string) => !!name && !name.startsWith('.') && !/[\\/:*?"<>|\x00-\x1f]/.test(name);
app.post('/api/files/upload', async c => {
  const { name, data } = await c.req.json<{ name?: string; data?: string }>();
  if (!name) return c.text('No upload name specified', 400);
  if (!data) return c.text('No upload data specified', 400);
  if (!assetName(name)) return c.text('Invalid file name', 400);
  const dir = library.dir(path.join('user', 'files'));
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, name), Buffer.from(data, 'base64'));
  return c.json({ path: `user/files/${name}` });
});
const MEDIA_EXTENSIONS = ['bmp', 'png', 'jpg', 'webp', 'jpeg', 'jfif', 'gif', 'mp4', 'avi', 'mov', 'wmv', 'flv', 'webm', '3gp', 'mkv', 'mpg', 'mp3', 'wav', 'ogg', 'flac', 'aac', 'm4a', 'aiff'];
app.post('/api/images/upload', async c => {
  const { image, format, ch_name, filename } = await c.req.json<{ image?: string; format?: string; ch_name?: string; filename?: string }>();
  if (!image) return c.json({ error: 'No image data provided' }, 400);
  if (!MEDIA_EXTENSIONS.includes(String(format))) return c.json({ error: 'Invalid image format' }, 400);
  const file = sanitizeFileName(`${filename ? String(filename).replace(/\.[^.]+$/, '') : Date.now()}.${format}`);
  const folder = ch_name ? sanitizeFileName(String(ch_name)) : '';
  const dir = path.join(library.dir(path.join('user', 'images')), folder);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, file), Buffer.from(image, 'base64'));
  return c.json({ path: ['user', 'images', folder, file].filter(Boolean).join('/') });
});
// remove a stored image or file: `path` as the upload returned it, and only under that folder
for (const [route, folder] of [['/api/images/delete', 'images'], ['/api/files/delete', 'files']] as const) {
  app.post(route, async c => {
    const { path: rel } = await c.req.json<{ path?: string }>();
    const prefix = `user/${folder}/`;
    const clean = decodeURIComponent(String(rel ?? '')).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean.startsWith(prefix)) return c.text('Invalid path', 400);
    const full = resolveUnder(library.dir(path.join('user', folder)), clean.slice(prefix.length));
    if (!full || !clean.slice(prefix.length)) return c.text('Invalid path', 400);
    try {
      await fsp.unlink(full);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.text('File not found', 404);
      throw err;
    }
    return c.body(null, 200);
  });
}
// ST's settings.json and the lists that come with it, rebuilt from myTavern's settings
app.post('/api/settings/get', async c => {
  const s = settings.data;
  const wi = s.worldInfo;
  const presetNames = await library.listPresets();
  const presets = await Promise.all(presetNames.map(async name => JSON.stringify((await library.getPreset(name)) ?? {})));
  const stSettings = {
    username: s.personas.find(p => p.avatar === s.personaAvatar)?.name ?? 'User',
    user_avatar: s.personaAvatar,
    main_api: 'openai',
    power_user: s.powerUser,
    extension_settings: s.extensionSettings,
    tags: s.tags ?? [],
    tag_map: s.tagMap ?? {},
    world_info_settings: {
      world_info: { globalSelect: s.globalLorebooks, charLore: s.charLore },
      world_info_depth: wi.depth, world_info_min_activations: wi.minActivations, world_info_min_activations_depth_max: wi.minActivationsDepthMax,
      world_info_budget: wi.budgetPercent, world_info_include_names: wi.includeNames, world_info_recursive: wi.recursive, world_info_overflow_alert: !!wi.overflowAlert,
      world_info_case_sensitive: wi.caseSensitive, world_info_match_whole_words: wi.matchWholeWords, world_info_character_strategy: wi.characterStrategy,
      world_info_budget_cap: wi.budgetCap, world_info_use_group_scoring: wi.useGroupScoring, world_info_max_recursion_steps: wi.maxRecursionSteps,
    },
  };
  return c.json({
    settings: JSON.stringify(stSettings),
    world_names: await library.listWorlds(),
    openai_settings: presets, openai_setting_names: presetNames,
    koboldai_settings: [], koboldai_setting_names: [], novelai_settings: [], novelai_setting_names: [], textgenerationwebui_presets: [], textgenerationwebui_preset_names: [],
    themes: [], movingUIPresets: [], quickReplyPresets: [], instruct: [], context: [], sysprompt: [], reasoning: [],
    enable_extensions: true, enable_extensions_auto_update: false, enable_accounts: false,
  });
});
// ST importFromExternalUrl: download a character card or a lorebook from a direct link
app.post('/api/content/importURL', async c => {
  const { url } = await c.req.json<{ url?: string }>();
  let target: URL;
  try { target = new URL(String(url ?? '')); } catch { return c.text('Invalid URL', 400); }
  if (!['http:', 'https:'].includes(target.protocol)) return c.text('Only HTTP and HTTPS URLs are allowed', 400);
  const res = await fetch(target, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) return c.text(`Download failed: HTTP ${res.status}`, 502);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > 50 * 1024 * 1024) return c.text('File too large', 413);
  const isPng = buf.subarray(1, 4).toString('latin1') === 'PNG';
  let kind = isPng ? 'character' : '';
  if (!kind) {
    try {
      const json = JSON.parse(buf.toString('utf8'));
      kind = json?.entries && !json?.spec ? 'lorebook' : 'character';
    } catch {
      return c.text('The link is not a character card (PNG/JSON) or a lorebook (JSON)', 415);
    }
  }
  const base = sanitizeFileName(decodeURIComponent(target.pathname.split('/').pop() || 'import').replace(/\.[^.]+$/, '')) || 'import';
  const fileName = `${base}.${isPng ? 'png' : 'json'}`;
  return c.body(buf, 200, { 'Content-Type': isPng ? 'image/png' : 'application/json', 'X-Custom-Content-Type': kind, 'Content-Disposition': `attachment; filename="${encodeURIComponent(fileName)}"` });
});
app.post('/api/chats/export', async c => {
  const body = await c.req.json<any>();
  const avatar = String(body.avatar_url ?? '');
  const file = String(body.file ?? '').replace(/\.jsonl$/, '');
  const raw = await library.readChatRaw(avatar, file);
  if (body.format === 'txt') {
    const lines = raw.split('\n').filter(Boolean).slice(1).map(l => JSON.parse(l)).filter((m: any) => !m.is_system);
    return c.json({ message: 'ok', result: lines.map((m: any) => `${m.name}: ${m.mes}`).join('\n\n') });
  }
  return c.json({ message: 'ok', result: raw });
});

// ---- commands and the workspace (shell.ts) -------------------------------------

const workspaceDir = path.join(config.dataDir, 'workspace');

app.post('/api/shell', async c => {
  if (!config.allowShell) return c.json({ error: 'Running commands is off. To allow it, set "allowShell": true in config.json and restart myTavern.' }, 403);
  const body = await c.req.json().catch(() => ({}));
  const command = String(body?.command ?? '');
  if (!command.trim()) return c.json({ error: 'command is required' }, 400);
  await fsp.mkdir(workspaceDir, { recursive: true });
  const root = process.cwd();
  // forward slashes: bash reads "D:\myTavern" in an unquoted word or a heredoc as "D:myTavern"
  const slash = (p: string) => p.replace(/\\/g, '/');
  const result = await runCommand(command, {
    cwd: workspaceDir,
    timeout: Number(body?.timeout) || undefined,
    signal: c.req.raw.signal,
    shellPath: config.shellPath,
    env: {
      MYTAVERN_ROOT: slash(root),
      MYTAVERN_DATA: slash(path.resolve(config.dataDir)),
      MYTAVERN_LIBRARY: slash(path.resolve(config.dataDir, 'library')),
      MYTAVERN_WORKSPACE: slash(path.resolve(workspaceDir)),
      MYTAVERN_URL: new URL(c.req.url).origin,
      MYTAVERN_AUTH: config.auth ? `${config.auth.username}:${config.auth.password}` : '',
      PATH: [path.join(root, 'scripts', 'bin'), path.join(root, 'node_modules', '.bin'), process.env.PATH ?? process.env.Path ?? ''].join(path.delimiter),
      LANG: process.env.LANG || 'C.UTF-8',
    },
  });
  return c.json(result);
});

app.get('/api/workspace', async c => c.json({ dir: workspaceDir, files: await listWorkspace(workspaceDir) }));
app.get('/api/workspace/file', async c => {
  try {
    const text = await readWorkspaceFile(workspaceDir, c.req.query('path') ?? '');
    return text === null ? c.json({ error: 'not found' }, 404) : c.text(text);
  } catch (err) {
    if (err instanceof NotText) return c.json({ error: err.message }, 415);
    throw err;
  }
});
// the file as it is, with its type: pictures for tools that show them to the model
app.get('/api/workspace/raw', async c => {
  const rel = c.req.query('path') ?? '';
  const buf = await readWorkspaceBytes(workspaceDir, rel);
  if (!buf) return c.json({ error: 'not found' }, 404);
  return c.body(new Uint8Array(buf), 200, { 'Content-Type': contentTypeFor(rel), 'Cache-Control': 'no-cache' });
});
app.put('/api/workspace/file', async c => {
  await writeWorkspaceFile(workspaceDir, c.req.query('path') ?? '', await c.req.text());
  return c.json({ ok: true });
});
app.delete('/api/workspace/file', async c => c.json({ ok: await removeWorkspaceFile(workspaceDir, c.req.query('path') ?? '') }));
app.post('/api/workspace/move', async c => {
  const body = await c.req.json().catch(() => ({}));
  await moveWorkspaceFile(workspaceDir, String(body?.from ?? ''), String(body?.to ?? ''));
  return c.json({ ok: true });
});

// ---- bootstrap ---------------------------------------------------------------

app.get('/api/bootstrap', async c => {
  return c.json({
    st: { available: library.source.available, dir: config.stDataDir, root: config.stRootDir },
    settings: await settings.publicView(),
    characters: await library.listCharacters(),
    groups: await library.listGroups(),
    presets: await library.listPresets(),
    worlds: await library.listWorlds(),
    userAvatars: await library.listUserAvatars(),
    stUserName: 'User',
  });
});

// ---- characters ----------------------------------------------------------------

app.get('/api/characters', async c => c.json(await library.listCharacters()));
app.post('/api/characters/:avatar/rename', async c => {
  const avatar = c.req.param('avatar'), { name, chats = false } = await c.req.json();
  const next = await library.renameCharacter(avatar, String(name), !!chats);
  if (next !== avatar) {
    const data = settings.data;
    const moveKey = (map: Record<string, any> | undefined) => { if (map?.[avatar] !== undefined) { map[next] = map[avatar]; delete map[avatar]; } };
    moveKey(data.characterVars); moveKey(data.extensionSettings.quickReplyV2?.characterConfigs); moveKey(data.tagMap);
    for (const key of ['trustedScripts', 'allowedRegex'] as const) data[key] = data[key].map(a => a === avatar ? next : a);
    for (const persona of data.personas) for (const link of persona.connections ?? []) if (link.type === 'character' && link.id === avatar) link.id = next;
    data.charLore = data.charLore.map(link => link.name === avatar.replace(/\.[^.]+$/, '') ? { ...link, name: next.replace(/\.[^.]+$/, '') } : link);
    settings.update({ characterVars: data.characterVars, extensionSettings: data.extensionSettings, tagMap: data.tagMap, trustedScripts: data.trustedScripts, allowedRegex: data.allowedRegex, personas: data.personas, charLore: data.charLore });
  }
  return c.json({ avatar: next, settings: await settings.publicView() });
});

app.get('/api/groups', async c => c.json(await library.listGroups()));
app.post('/api/groups', async c => {
  const body = await c.req.json(); const id = crypto.randomUUID(), chatId = crypto.randomUUID();
  const group = { ...body, id, name: String(body.name || 'New Group'), members: body.members ?? [], disabled_members: [], activation_strategy: Number(body.activation_strategy ?? 0), generation_mode: Number(body.generation_mode ?? 0), chat_id: chatId, chats: [chatId] };
  await library.saveGroup(group); return c.json(group);
});
app.put('/api/groups/:id', async c => { const group = { ...(await c.req.json()), id: c.req.param('id') }; await library.saveGroup(group); return c.json(group); });
app.delete('/api/groups/:id', async c => { await library.deleteGroup(c.req.param('id'), c.req.query('chats') !== '0'); return c.json({ ok: true }); });
app.get('/api/groups/:id/chats', async c => c.json(await library.listGroupChats(c.req.param('id'))));
app.get('/api/groups/:id/chats/:file', async c => c.json(await library.readGroupChat(c.req.param('id'), c.req.param('file'))));
app.get('/api/groups/:id/chats/:file/export', async c => {
  const chat = await library.readGroupChat(c.req.param('id'), c.req.param('file'));
  const txt = c.req.query('format') === 'txt';
  const body = txt ? chat.messages.filter(m => !m.is_system).map(m => `${m.name}: ${m.mes}`).join('\n\n') : [chat.header, ...chat.messages].map(x => JSON.stringify(x)).join('\n');
  return c.body(body, 200, { 'Content-Type': txt ? 'text/plain' : 'application/jsonl', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(c.req.param('file'))}.${txt ? 'txt' : 'jsonl'}` });
});
app.put('/api/groups/:id/chats/:file', async c => { const body = await c.req.json(); if (!body.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400); await library.writeGroupChat(c.req.param('id'), c.req.param('file'), body.header, body.messages); return c.json({ ok: true }); });
app.post('/api/groups/:id/chats/:file/rename', async c => { const { name } = await c.req.json(); return c.json({ file: await library.renameGroupChat(c.req.param('id'), c.req.param('file'), name) }); });
app.delete('/api/groups/:id/chats/:file', async c => { await library.deleteGroupChat(c.req.param('id'), c.req.param('file')); return c.json({ ok: true }); });

app.get('/api/characters/:avatar', async c => c.json(await library.getCharacter(c.req.param('avatar'))));

app.get('/api/characters/:avatar/raw', async c => c.json(await library.readRawCard(c.req.param('avatar'))));

app.put('/api/characters/:avatar', async c => {
  const character = await c.req.json<Character>();
  if (!character?.data?.name) return c.json({ error: 'character name is required' }, 400);
  await library.saveCharacter(c.req.param('avatar'), character);
  return c.json(await library.getCharacter(c.req.param('avatar')));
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
  const avatar = await library.createCharacter(character, image);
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
  const avatar = await library.createCharacter(character, image);
  // embedded world book: ST offers to import it; the client decides
  return c.json({ avatar, name: character.name, hasBook: !!character.data.character_book?.entries?.length });
});

app.post('/api/characters/:avatar/duplicate', async c => c.json({ avatar: await library.duplicateCharacter(c.req.param('avatar')) }));

app.put('/api/characters/:avatar/image', async c => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return c.json({ error: 'no file' }, 400);
  await library.replaceCharacterImage(c.req.param('avatar'), Buffer.from(await file.arrayBuffer()));
  return c.json({ ok: true });
});

app.delete('/api/characters/:avatar', async c => {
  await library.deleteCharacter(c.req.param('avatar'), c.req.query('chats') === '1');
  return c.json({ ok: true });
});

app.get('/api/characters/:avatar/image', async c => {
  const res = await sendFile(c, library.avatarPath(c.req.param('avatar')), 'no-cache');
  return res ?? c.text('not found', 404);
});

app.get('/api/characters/:avatar/export', async c => {
  const avatar = c.req.param('avatar');
  const format = c.req.query('format') ?? 'png';
  const name = encodeURIComponent(avatar.replace(/\.png$/i, ''));
  // the card carries its linked world book as it is now, even if the book changed after the card was saved
  const raw = await library.readRawCard(avatar);
  await library.embedWorldBook(raw?.data);
  if (format === 'json') {
    return c.body(JSON.stringify(raw, null, 4), 200, { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.json` });
  }
  const buf = new Uint8Array(writeCardToPng(await fsp.readFile(library.avatarPath(avatar)), raw));
  return c.body(buf, 200, { 'Content-Type': 'image/png', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.png` });
});

// ---- user avatars / personas / backgrounds ----------------------------------------------

app.get('/api/user-avatars', async c => c.json(await library.listUserAvatars()));
app.get('/api/user-avatars/:file', async c => {
  const res = await sendFile(c, library.userAvatarPath(c.req.param('file')), 'no-cache');
  return res ?? c.text('not found', 404);
});
app.post('/api/user-avatars', async c => {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return c.json({ error: 'no file' }, 400);
  const wanted = String(form.name || `${Date.now()}-${file.name ?? 'avatar.png'}`);
  return c.json({ file: await library.saveUserAvatar(wanted, Buffer.from(await file.arrayBuffer())) });
});
app.delete('/api/user-avatars/:file', async c => {
  await library.deleteUserAvatar(c.req.param('file'));
  return c.json({ ok: true });
});

/** Installed extensions with their manifests, and installing / updating / deleting them from Git. */
app.get('/api/extensions', async c => c.json(await discoverExtensions(extensionsDir)));
app.post('/api/extensions/install', async c => {
  const { url, branch } = await c.req.json<{ url?: string; branch?: string }>();
  return c.json(await installExtension(extensionsDir, String(url ?? ''), String(branch ?? '').trim()));
});
app.get('/api/extensions/:folder/version', async c => c.json(await extensionVersion(extensionsDir, c.req.param('folder'), c.req.query('fetch') === '1')));
app.post('/api/extensions/:folder/update', async c => c.json(await updateExtension(extensionsDir, c.req.param('folder'))));
app.delete('/api/extensions/:folder', async c => {
  await deleteExtension(extensionsDir, c.req.param('folder'));
  return c.json({ ok: true });
});

app.get('/api/backgrounds', async c => c.json(await library.listBackgrounds()));
app.get('/api/themes', async c => c.json(await library.listJsonDir('themes')));
app.put('/api/themes/:name', async c => {
  const dir = library.dir('themes');
  await fsp.mkdir(dir, { recursive: true });
  const name = sanitizeFileName(c.req.param('name'));
  await fsp.writeFile(safeJoin(dir, `${name}.json`), JSON.stringify({ ...(await c.req.json()), name }, null, 4));
  return c.json({ name });
});
app.delete('/api/themes/:name', async c => {
  await fsp.rm(safeJoin(library.dir('themes'), `${sanitizeFileName(c.req.param('name'))}.json`), { force: true });
  return c.json({ ok: true });
});
app.get('/api/quick-replies', async c => c.json(await library.listJsonDir('QuickReplies')));
app.post('/api/quick-replies', async c => c.json(await library.saveQuickReplySet(await c.req.json(), true)));
app.put('/api/quick-replies/:name', async c => {
  const body = await c.req.json();
  return c.json(await library.saveQuickReplySet({ ...body, name: c.req.param('name') }));
});
app.post('/api/quick-replies/:name/rename', async c => {
  const body = await c.req.json();
  if (typeof body?.name !== 'string') return c.json({ error: 'name required' }, 400);
  return c.json(await library.renameQuickReplySet(c.req.param('name'), body.name));
});
app.delete('/api/quick-replies/:name', async c => {
  await library.deleteQuickReplySet(c.req.param('name'));
  return c.json({ ok: true });
});

// ---- chats -------------------------------------------------------------------------------

app.get('/api/characters/:avatar/chats', async c => c.json(await library.listChats(c.req.param('avatar'))));

// ST usage stats over myTavern's chats (Persona Management → Usage Stats)
app.get('/api/stats', async c => c.json(await library.usageStats()));
app.get('/api/recent-chats', async c => c.json(await library.recentChats(Math.min(1000, Math.max(1, Number(c.req.query('limit')) || 15)))));

app.get('/api/chats/:avatar/:file', async c => c.json(await library.readChat(c.req.param('avatar'), c.req.param('file'))));

app.put('/api/chats/:avatar/:file', async c => {
  const body = await c.req.json<{ header: ChatHeader; messages: ChatMessage[] }>();
  if (!body?.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400);
  await library.writeChat(c.req.param('avatar'), c.req.param('file'), body.header, body.messages, chatBackupDir);
  return c.json({ ok: true });
});

app.post('/api/chats/:avatar/:file/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ file: await library.renameChat(c.req.param('avatar'), c.req.param('file'), name) });
});

app.get('/api/chats/:avatar/:file/export', async c => {
  const raw = await library.readChatRaw(c.req.param('avatar'), c.req.param('file'));
  const name = encodeURIComponent(c.req.param('file'));
  if (c.req.query('format') === 'txt') {
    const msgs = raw.split('\n').filter(Boolean).slice(1).map(l => JSON.parse(l)).filter((m: any) => !m.is_system);
    const text = msgs.map((m: any) => `${m.name}: ${m.mes}`).join('\n\n');
    return c.body(text, 200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.txt` });
  }
  return c.body(raw, 200, { 'Content-Type': 'application/jsonl', 'Content-Disposition': `attachment; filename*=UTF-8''${name}.jsonl` });
});

app.delete('/api/chats/:avatar/:file', async c => {
  await library.deleteChat(c.req.param('avatar'), c.req.param('file'));
  return c.json({ ok: true });
});

// ---- lore & presets -------------------------------------------------------------------

app.get('/api/worlds', async c => c.json(await library.listWorlds()));
app.get('/api/worlds/:name', async c => {
  const w = await library.getWorld(c.req.param('name'));
  return w ? c.json(w) : c.json({ error: 'not found' }, 404);
});
app.put('/api/worlds/:name', async c => {
  await library.saveWorld(c.req.param('name'), await c.req.json());
  return c.json({ ok: true });
});
app.post('/api/worlds/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await library.renameWorld(c.req.param('name'), name) });
});
app.delete('/api/worlds/:name', async c => {
  await library.deleteWorld(c.req.param('name'));
  return c.json({ ok: true });
});

app.get('/api/presets', async c => c.json(await library.listPresets()));
app.get('/api/templates/:kind', async c => {
  const kind = c.req.param('kind'); if (!['instruct', 'context', 'reasoning', 'sysprompt', 'movingUI'].includes(kind)) return c.json({ error: 'unknown template kind' }, 400);
  // SillyTavern's templates show through; a myTavern copy of the same name wins
  const own = await library.listJsonDir(kind), theirs = library.source.available ? await library.source.listJsonDir(kind) : [];
  return c.json([...own, ...theirs.filter(t => !own.some(o => o.name === t.name))]);
});
app.get('/api/presets/:name', async c => {
  const p = await library.getPreset(c.req.param('name'));
  return p ? c.json(p) : c.json({ error: 'not found' }, 404);
});
app.put('/api/presets/:name', async c => c.json({ name: await library.savePreset(c.req.param('name'), await c.req.json()) }));
app.post('/api/presets/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await library.renamePreset(c.req.param('name'), name) });
});
app.delete('/api/presets/:name', async c => {
  await library.deletePreset(c.req.param('name'));
  return c.json({ ok: true });
});

// ---- settings ---------------------------------------------------------------------------

app.get('/api/settings', async c => c.json(await settings.publicView()));

app.patch('/api/settings', async c => {
  const patch = await c.req.json<Partial<AppSettings>>();
  delete (patch as any).version;
  delete patch.proxyPresets;
  delete patch.vectorKeyRefs;
  if (patch.profiles) {
    // keep server-side key references; the browser never sees or sets them
    patch.profiles = settings.mergeProfiles(patch.profiles);
  }
  if (patch.cacheRules !== undefined) patch.cacheRules = normalizeUserCacheRules(patch.cacheRules);
  settings.update(patch);
  if (patch.cacheRules !== undefined) setUserCacheRules(settings.data.cacheRules);
  if (!settings.data.profiles.some(p => p.id === settings.data.activeProfile)) settings.update({ activeProfile: settings.data.profiles[0].id });
  return c.json(await settings.publicView());
});


app.post('/api/profiles/:id/key', async c => {
  const { key, name, source } = await c.req.json<{ key: string; name?: string; source?: string }>();
  if (!findProfile(c.req.param('id'))) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(findProfile(c.req.param('id'))!).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.setKey(c.req.param('id'), String(key ?? '').trim(), name);
  return c.json(await settings.publicView());
});

app.post('/api/secrets/stscript', async c => {
  const { key, action, value = '', id = '', label = '', empty = false } = await c.req.json();
  if (!['id', 'write', 'delete', 'rename', 'read'].includes(action)) return c.json({ error: 'Unknown secret action' }, 400);
  if (action === 'read' && !config.allowKeysExposure) return c.json({ value: '' });
  const active = findProfile(settings.data.activeProfile);
  const resolvedKey = key || (active ? `api_key_${sourceOf(active).id}` : '');
  const result = await settings.manageScriptSecret(resolvedKey, action, String(value).trim(), String(id).trim(), String(label).trim(), !!empty);
  return c.json({ value: result, settings: action === 'read' ? undefined : await settings.publicView() });
});

app.get('/api/profiles/:id/keys', async c => {
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (c.req.query('source') && sourceOf(p).id !== c.req.query('source')) return c.json({ error: 'Connection source changed' }, 409);
  return c.json(await settings.listKeys(c.req.param('id'), config.allowKeysExposure));
});
app.get('/api/profiles/:id/keys/:keyId/value', async c => {
  if (!config.allowKeysExposure) return c.json({ error: 'Key exposure is disabled (allowKeysExposure in config.json)' }, 403);
  const value = await settings.keyValue(c.req.param('id'), c.req.param('keyId'));
  return value === null ? c.json({ error: 'unknown API key' }, 404) : c.json({ value });
});
app.post('/api/profiles/:id/keys/:keyId', async c => {
  const { action, name, source } = await c.req.json<{ action: 'select' | 'delete' | 'rename'; name?: string; source?: string }>();
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  if (!['select', 'delete', 'rename'].includes(action)) return c.json({ error: 'unknown key action' }, 400);
  await settings.manageKey(c.req.param('id'), c.req.param('keyId'), action, name);
  return c.json(await settings.publicView());
});
app.post('/api/profiles/:id/copy-keys', async c => {
  const { from } = await c.req.json<{ from: string }>();
  settings.copyKeys(from, c.req.param('id'));
  return c.json(await settings.publicView());
});
app.post('/api/profiles/:id/proxy-password', async c => {
  const { password, source } = await c.req.json<{ password: string; source?: string }>();
  const p = findProfile(c.req.param('id'));
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.setProxyPassword(c.req.param('id'), String(password ?? ''));
  return c.json(await settings.publicView());
});
app.post('/api/proxy-presets', async c => {
  const { profileId, name, source } = await c.req.json<{ profileId: string; name: string; source?: string }>();
  const p = findProfile(profileId);
  if (!p) return c.json({ error: 'unknown connection profile' }, 404);
  if (source && sourceOf(p).id !== source) return c.json({ error: 'Connection source changed' }, 409);
  settings.saveProxy(profileId, name);
  return c.json(await settings.publicView());
});
app.delete('/api/proxy-presets/:id', async c => {
  settings.deleteProxy(c.req.param('id'));
  return c.json(await settings.publicView());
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

function listModels(profile: ConnectionProfile, key: string | null, signal: AbortSignal): Promise<string[]> {
  if (profile.provider === 'anthropic') return listAnthropicModels(profile, key, signal);
  if (profile.provider === 'gemini') return listGeminiModels(profile, key, signal);
  return listOpenAIModels(profile, key, signal);
}

function streamFor(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  switch (profile.provider) {
    case 'anthropic':
      return streamAnthropic(profile, key, req, signal);
    case 'gemini':
      return streamGemini(profile, key, req, signal);
    case 'mock':
      return streamMock(req, signal);
    default:
      return streamOpenAI(profile, key, req, signal);
  }
}

/** Pass a provider stream through while recording its usage in the ledger. */
async function* recorded(events: AsyncGenerator<LLMStreamEvent>, profile: ConnectionProfile, req: LLMRequest, meta: { source?: string; chat?: string; character?: string } | undefined, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const collector = new UsageCollector();
  const log = genLog?.start({ source: meta?.source ?? 'chat', provider: profile.source ?? profile.provider, model: req.model || profile.model, profile: profile.name, messages: req.messages, tools: req.tools });
  try {
    for await (const ev of events) {
      collector.event(ev);
      log?.event(ev);
      yield ev;
    }
  } catch (err) {
    collector.event({ type: 'error', message: (err as Error).message });
    log?.event({ type: 'error', message: (err as Error).message });
    throw err;
  } finally {
    log?.end(signal.aborted);
    const str = (v: unknown, n = 200) => (typeof v === 'string' && v ? v.slice(0, n) : undefined);
    const connection = identifyConnection(profile, req.model || profile.model);
    void usageLedger.append(collector.record({
      source: str(meta?.source, 40) ?? 'chat', profileId: profile.id, profile: profile.name, provider: profile.source ?? profile.provider,
      ...(connection.service !== 'unknown' ? { service: connection.service } : {}), ...(connection.host ? { host: connection.host } : {}),
      model: req.model || profile.model, chat: str(meta?.chat), character: str(meta?.character),
    }, signal.aborted));
  }
}

app.get('/api/usage', async c => {
  const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
  return c.json(await usageLedger.list(num(c.req.query('from')) ?? 0, num(c.req.query('to')) ?? Infinity));
});
app.delete('/api/usage', async c => {
  const before = Number(c.req.query('before'));
  return c.json({ removed: await usageLedger.clear(Number.isFinite(before) && before > 0 ? before : undefined) });
});

app.get('/api/pricing', c => c.json({ pricing: pricing.data, path: pricing.file }));
app.put('/api/pricing', async c => c.json({ pricing: await pricing.save(await c.req.json()), path: pricing.file }));
app.post('/api/pricing/reload', c => c.json({ pricing: pricing.reload(), path: pricing.file }));
app.post('/api/pricing/sync', async c => {
  try {
    return c.json({ ...(await pricing.sync(await usedModels())), path: pricing.file });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});
app.post('/api/pricing/open', c => {
  pricing.openFolder();
  return c.json({ ok: true });
});
/** models.dev models matching every word of `q` (provider/id or name), the makers' own listings first. */
app.get('/api/pricing/catalog', async c => {
  const terms = (c.req.query('q') ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const limit = Math.min(500, Number(c.req.query('limit')) || 100);
  try {
    const models = await pricing.catalogModels();
    return c.json(models.filter(m => terms.every(t => `${m.provider}/${m.id} ${m.name}`.toLowerCase().includes(t))).slice(0, limit));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

/** Paginated catalog for the pricing picker; the array endpoint above remains compatible. */
app.get('/api/pricing/catalog/search', async c => {
  try {
    return c.json(searchCatalog(await pricing.catalogModels(), c.req.query('q'), c.req.query('provider'),
      Number(c.req.query('offset') ?? 0), Number(c.req.query('limit') ?? 50)));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

/**
 * Pictures in a request (ST inline images): links to files this server keeps become data URLs the
 * provider can read, and a model models.dev lists without image input gets the text alone.
 */
const IMAGE_FOLDERS: Array<[string, () => string]> = [
  ['user/images/', () => library.dir(path.join('user', 'images'))],
  ['user/files/', () => library.dir(path.join('user', 'files'))],
  ['characters/', () => library.dir('characters')],
  ['User Avatars/', () => library.dir('User Avatars')],
  ['backgrounds/', () => library.dir('backgrounds')],
  ['img/', () => stPublic() && path.join(stPublic(), 'img')],
];
async function localImage(url: string): Promise<string | null> {
  let rel = url;
  try {
    const parsed = new URL(url, 'http://local/');
    if (parsed.host !== 'local' && !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) return null;
    rel = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
  } catch { return null; }
  const folder = IMAGE_FOLDERS.find(([prefix]) => rel.startsWith(prefix));
  const base = folder?.[1]();
  const full = base ? resolveUnder(base, rel.slice(folder![0].length)) : null;
  if (!full) return null;
  try {
    return `data:${contentTypeFor(full)};base64,${(await fsp.readFile(full)).toString('base64')}`;
  } catch { return null; }
}
/** Inline media parts (ST's), the models.dev modality that reads them, and the sources ST sends each to. */
const MEDIA_PARTS = {
  image_url: { modality: 'image', noun: 'picture(s)', sources: null },
  video_url: { modality: 'video', noun: 'video(s)', sources: ['makersuite', 'openrouter', 'zai'] },
  audio_url: { modality: 'audio', noun: 'audio clip(s)', sources: ['makersuite', 'openrouter', 'openai', 'custom'] },
} as const;
type MediaPart = keyof typeof MEDIA_PARTS;
const isMedia = (b: Record<string, any>): b is Record<string, any> & { type: MediaPart } => !!b && b.type in MEDIA_PARTS;

/**
 * A message's pictures, video and audio as the API takes them: local files inlined as data URLs; media the
 * connection (ST's sources per kind) or the model (models.dev modalities) cannot take left out, with a note.
 */
async function prepareMedia(profile: ConnectionProfile, req: LLMRequest): Promise<LLMRequest> {
  if (!req.messages.some(m => m.blocks?.some(isMedia))) return req;
  const model = req.model || profile.model;
  const { service, host } = identifyConnection(profile, model);
  const source = sourceOf(profile).id;
  const catalog = await pricing.catalogModels().catch(() => []);
  const entry = priceProviders(service, host).map(p => lookupCatalog(model, catalog, p)).find(Boolean) ?? lookupCatalog(model, catalog);
  const reason = (type: MediaPart): string | null => {
    const kind = MEDIA_PARTS[type];
    if (kind.sources && !(kind.sources as readonly string[]).includes(source)) return `this connection cannot send ${kind.modality}`;
    if (entry?.inputModalities && !entry.inputModalities.includes(kind.modality)) return `this model cannot read ${kind.modality}`;
    return null;
  };
  for (const type of Object.keys(MEDIA_PARTS) as MediaPart[]) {
    const why = req.messages.some(m => m.blocks?.some(b => b?.type === type)) ? reason(type) : null;
    if (why) console.log(`[llm] ${model}: ${why}; sending the text of messages with it`);
  }
  const messages = await Promise.all(req.messages.map(async m => {
    if (!m.blocks?.some(isMedia)) return m;
    const blocks: Array<Record<string, any>> = [];
    const notes: string[] = [];
    const left = new Map<MediaPart, { count: number; why: string }>();
    const leaveOut = (type: MediaPart, why: string) => left.set(type, { count: (left.get(type)?.count ?? 0) + 1, why });
    for (const b of m.blocks) {
      if (!isMedia(b)) { blocks.push(b); continue; }
      const why = reason(b.type);
      if (why) { leaveOut(b.type, why); continue; }
      const url = String(b[b.type]?.url ?? '');
      if (/^data:/i.test(url)) { blocks.push(b); continue; }
      const inline = await localImage(url);
      if (inline) blocks.push({ ...b, [b.type]: { ...b[b.type], url: inline } });
      else if (/^https?:\/\//i.test(url) && !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])[:/]/i.test(url)) blocks.push(b);
      else { console.warn(`[llm] media file not found, left out: ${url}`); leaveOut(b.type, 'the file was not found'); }
    }
    // the model reads the text alone: say what it is missing, so it does not take a picture as seen
    for (const [type, { count, why }] of left) notes.push(`[${count} ${MEDIA_PARTS[type].noun} left out: ${why}]`);
    const note = notes.length ? `\n${notes.join('\n')}` : '';
    if (blocks.some(isMedia)) return note ? { ...m, content: m.content + note, blocks: [...blocks, { type: 'text', text: note.trim() }] } : { ...m, blocks };
    return { ...m, content: m.content + note, blocks: undefined };
  }));
  return { ...req, messages };
}

const biasCache = new Map<string, Record<string, number>>();
/** ST /api/backends/chat-completions/bias: the bias entries as token ids of the model's tokenizer (none for Claude). */
async function withLogitBias(profile: ConnectionProfile, req: LLMRequest): Promise<LLMRequest> {
  if (!req.bias_entries?.length) return req;
  const { bias_entries: entries, ...rest } = req;
  const tokenizer = getTokenizerModel(req.model || profile.model, sourceOf(profile).id);
  if (tokenizer === 'claude') return rest;
  const cacheKey = JSON.stringify([tokenizer, entries]);
  let bias = biasCache.get(cacheKey);
  if (!bias) {
    bias = {};
    for (const entry of entries) {
      try {
        for (const id of await biasTokens(entry.text, tokenizer)) bias[id] = entry.value;
      } catch {
        console.warn(`[llm] tokenizer failed to encode the logit bias entry: ${entry.text}`);
      }
    }
    if (biasCache.size > 50) biasCache.clear();
    biasCache.set(cacheKey, bias);
  }
  return { ...rest, logit_bias: { ...bias, ...(req.logit_bias ?? {}) } };
}
/** ST getEntryTokens: token ids written as a JSON array, else the text's tokens. */
async function biasTokens(text: string, tokenizer: string): Promise<number[]> {
  const trimmed = text.trim();
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const ids = JSON.parse(trimmed);
      if (Array.isArray(ids) && ids.every(x => typeof x === 'number')) return ids;
    } catch { /* text after all */ }
  }
  return tokenizerService.encode(text, tokenizer);
}

app.post('/api/llm/stream', async c => {
  const body = await c.req.json<{ profileId?: string; connection?: InlineConnection; request: LLMRequest; useSaved?: boolean; meta?: { source?: string; chat?: string; character?: string } }>();
  // an inline connection brings its own endpoint and key (Tavern Helper's custom_api, the context manager's own connection)
  const inline = body.connection && typeof body.connection === 'object' ? body.connection : null;
  const profile = inline ? inlineProfile(inline) : body.useSaved ? settings.savedProfile(body.profileId || settings.data.activeProfile) : findProfile(body.profileId);
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  const key = inline ? String(inline.key ?? '').trim() || null : await settings.resolveKey(profile);
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  return streamSSE(c, async stream => {
    stream.onAbort(() => controller.abort());
    try {
      const request = await withLogitBias(profile, await prepareMedia(profile, body.request));
      for await (const ev of recorded(streamFor(profile, key, request, controller.signal), profile, body.request, body.meta, controller.signal)) {
        await stream.writeSSE({ data: JSON.stringify(ev) });
      }
    } catch (err) {
      if (!controller.signal.aborted) await stream.writeSSE({ data: JSON.stringify({ type: 'error', message: (err as Error).message }) });
    }
  });
});

/** Models of an inline connection. */
app.post('/api/llm/models', async c => {
  const { connection } = await c.req.json<{ connection?: InlineConnection }>();
  if (!connection || typeof connection !== 'object') return c.json({ error: 'connection missing' }, 400);
  const profile = inlineProfile(connection);
  if (profile.provider === 'mock') return c.json(['mock']);
  try {
    const key = String(connection.key ?? '').trim() || null;
    return c.json(await listModels(profile, key, c.req.raw.signal));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

app.get('/api/llm/models', async c => {
  const profile = findProfile(c.req.query('profileId'));
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  if (profile.provider === 'mock') return c.json(['mock']);
  try {
    const key = await settings.resolveKey(profile);
    return c.json(await listModels(profile, key, c.req.raw.signal));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

// ---- OpenRouter (ST /api/openrouter) --------------------------------------------------------------

const OPENROUTER_API = 'https://openrouter.ai/api/v1';
let openRouterModels: { at: number; list: unknown[] } | null = null;

/** The public model list with names, context and prices (ST's model_openrouter_select), cached for an hour. */
app.get('/api/llm/openrouter/models', async c => {
  if (!openRouterModels || Date.now() - openRouterModels.at > 3600_000) {
    try {
      const res = await fetch(`${OPENROUTER_API}/models`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      const j: any = await res.json();
      if (!Array.isArray(j?.data)) throw new Error('Invalid model list response');
      openRouterModels = { at: Date.now(), list: j.data.filter((m: any) => typeof m?.id === 'string').map((m: any) => ({
        id: m.id, name: typeof m.name === 'string' ? m.name : m.id, context_length: m.context_length,
        pricing: { prompt: m.pricing?.prompt, completion: m.pricing?.completion },
      })) };
    } catch (err) {
      if (!openRouterModels) return c.json({ error: (err as Error).message }, 502);
    }
  }
  return c.json(openRouterModels!.list);
});

/** Endpoints serving a model (ST /api/openrouter/models/providers), with the tag provider.order takes; [] when unknown. */
app.get('/api/llm/openrouter/providers', async c => {
  const model = c.req.query('model') ?? '';
  if (!model.includes('/')) return c.json([]);
  try {
    const res = await fetch(`${OPENROUTER_API}/models/${model.split('/').map(encodeURIComponent).join('/')}/endpoints`, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) return c.json([]);
    const j: any = await res.json();
    const endpoints: Array<{ name: string; tag: string }> = [];
    for (const e of j?.data?.endpoints ?? []) {
      if (typeof e?.provider_name !== 'string') continue;
      const tag = typeof e.tag === 'string' && e.tag ? e.tag : e.provider_name;
      if (!endpoints.some(x => x.tag === tag)) endpoints.push({ name: e.provider_name, tag });
    }
    return c.json(endpoints);
  } catch {
    return c.json([]);
  }
});

/** Remaining credits of the connection's key (ST /api/openrouter/credits). */
app.get('/api/llm/openrouter/credits', async c => {
  const profile = findProfile(c.req.query('profileId'));
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  const key = await settings.resolveKey(profile);
  if (!key) return c.json({ error: 'OpenRouter API key not found' }, 400);
  try {
    const res = await fetch(`${OPENROUTER_API}/credits`, { headers: { Accept: 'application/json', Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) return c.json({ error: `${res.status} ${res.statusText}` }, 502);
    const j: any = await res.json();
    const total = Number(j?.data?.total_credits ?? 0), usage = Number(j?.data?.total_usage ?? 0);
    return c.json({ remaining: total - usage, total_credits: total, total_usage: usage });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});

// ---- Vector Storage (ST /api/vector) --------------------------------------------------------------

registerVectorRoutes(app, settings, config);

// ---- myTavern UI (production build) ------------------------------------------------------------

const webDir = path.resolve('dist/web');
if (fs.existsSync(webDir)) {
  app.get('*', async (c, next) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname);
    if (rel.startsWith('/api/')) return next();
    const res = await sendFile(c, resolveUnder(webDir, rel), rel.startsWith('/mt-assets/') ? 'max-age=31536000, immutable' : 'no-cache');
    return res ?? next();
  });
  // an unknown API path is an error, not the app page (a page parsed as JSON hides the real problem)
  app.get('*', c => (c.req.path.startsWith('/api/') ? c.json({ error: `unknown API ${c.req.path}` }, 404) : c.html(fs.readFileSync(path.join(webDir, 'index.html'), 'utf8'))));
}

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, info => {
  console.log(`myTavern server on http://${config.host}:${info.port}${config.auth ? ' (password required)' : ''}`);
  console.log(`myTavern data: ${library.root}`);
  console.log(library.source.available ? `SillyTavern characters, world books and presets (read-only): ${config.stDataDir}` : 'SillyTavern data directory not found — set stDataDir in config.json');
  console.log(`Generation log: ${config.logGenerations}${config.logGenerations === 'off' ? '' : `, full prompts in ${genLogDir}`} (logGenerations in config.json: summary / full / off)`);
  console.log(config.stRootDir ? `SillyTavern install: ${config.stRootDir}` : 'SillyTavern install not found — set stRootDir in config.json (needed for the UI stylesheets)');
});
server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${config.port} is already in use - is myTavern already running? Close it or change "port" in config.json.`
    : `[server] ${err.message}`);
  process.exit(1);
});
