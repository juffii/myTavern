import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { applyPatch, PatchError, type PatchOp } from '../core/json-patch';
import path from 'node:path';
import { Hono, type Context } from 'hono';
import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { streamSSE } from 'hono/streaming';
import { compress } from 'hono/compress';
import sharp from 'sharp';
import sanitizeFilenamePackage from 'sanitize-filename';
import writeFileAtomic from 'write-file-atomic';
import { createHash } from 'node:crypto';
import { brotliCompress as zlibBrotliCompress, constants as zlibConstants } from 'node:zlib';
import { promisify } from 'node:util';
import { HTTPException } from 'hono/http-exception';
import { loadConfig } from './config';
import { TokenizerService } from './tokenizers';
import { getTokenizerModel } from '../core/tokens';
import { BACKGROUND_FILE, PathError, contentTypeFor, safeJoin, sanitizeFileName } from './stdata';
import { SEARCH_KEYS, SEARCH_PROVIDERS, SearchError, isSavedSearxng, providerRequests, searxngPage, visit, webSearch, type SearchProvider } from './search';
import { runCommand, taskNotice } from './shell';
import { absolute, isWithin, moveOldWorkspace, registerFileRoutes, scratchDir, slashPath, stat as statPath } from './files';
import { type AppSettings } from './settings';
import { readCardFromPng, writeCardToPng } from './png';
import { normalizeCard } from '../core/st/card';
import { humanizedDateTime } from '../core/st/chat';
import { charaFormatData, flattenChubChat, formFields, importJsonChat, isChatHeader } from './st-characters';
import { cardFormat, importCardFile } from './card-import';
import { ContentError, importFromUrl, importFromUuid } from './content-import';
import { streamOpenAI, listOpenAIModels } from './llm/openai';
import { streamAnthropic, listAnthropicModels } from './llm/anthropic';
import { streamGemini, listGeminiModels } from './llm/gemini';
import { COMPLETION_SOURCES, inlineProfile, normalizeEndpoint, sourceOf, type InlineConnection } from '../core/llm/connections';
import { fromSTWire, placeCacheBreakpoints, restoreRequest, stableStringify, wireFingerprint } from '../core/llm/st-wire';
import { streamMock } from './llm/mock';
import type { ConnectionProfile, LLMRequest, LLMStreamEvent } from '../core/llm/types';
import type { Character, ChatFile, ChatHeader, ChatMessage } from '../core/st/types';
import { youtubeTranscript } from './transcript';
import { PricingStore } from './pricing';
import { CacheRuleMonitor } from './cache-rule-monitor';
import { lookupCatalog, searchCatalog, type UsedModel } from '../core/context/pricing';
import { endpointService, identifyConnection, priceProviders } from '../core/llm/connection-id';
import { opencodeHeaders } from './client-id';
import { useUserCacheRules } from '../core/context/cache-rules';
import { postProcess, type PostProcessing } from '../core/prompt/postprocess';
import { normalizeUserCacheRules } from '../core/context/cache-user-rules';
import { UsageCollector } from '../core/context/usage';
import { registerVectorRoutes } from './vectors';
import { foldersOf } from '../core/worldinfo/folders';
import { ExtensionError, deleteExtension, discoverExtensions, extensionVersion, installExtension, stExtensionVersion, stModuleShim, updateExtension } from './extensions';
import { stLibBundle, stModelCatalog, stVersion } from './st';
import { spriteRoutes } from './sprites';
import { startBackupPruning } from './backups';
import { HeadlessBrowser } from './browser';
import { registerGenerationRoutes } from './generations';
import type { JobSpec } from '../core/generation-job';
import { PAGE_HEADER, registerLiveRoutes } from './live';
import { applySettingChanges, cardFile, fileVersion, patchDoc, presetFile, savedVersion, settingHashes, worldFile, type PatchAnswer } from './versioned';
import { batchCards, cardBatchLines, ndjsonResponse } from './card-batch';
import { attachPreviewSockets, registerPreviewRedirect, registerPreviewRoutes } from './preview';
import { ServerPlugins } from './plugins';
import express from 'express';
import { mountSTSecrets } from './st-secrets';
import { MigrationError, moveToUserFolder } from './user-migration';
import { DEFAULT_USER_HANDLE, closeUser, currentUser, forward, initUsers, openUser, openedUser, openedUsers, userByToken } from './user-context';
import { HANDLE, UserStore, getCookieSecret, normalizeIp, basicCredentials, verifySecuritySettings } from './users';
import { basicAuthMiddleware, basicAuthPasses, liveTag, loginWall, rawRequestUser, registerAccountRoutes, registerPublicAccountRoutes, sessionMiddleware, tokenUser, userMiddleware, type AccountsDeps } from './accounts';
import { UsageLedger } from './usage';
import { applySTImport, planSTImport } from './st-import';
import { createImageGenerationRouter } from './image-generation';
import { RESPONSE_ALREADY_SENT } from '@hono/node-server/utils/response';

const config = loadConfig();
// before anything opens a file in the data folder: an earlier version's data moves into the default user's folder
try {
  moveToUserFolder(config.dataDir);
} catch (err) {
  if (!(err instanceof MigrationError)) throw err;
  console.error(err.message);
  process.exit(1);
}
await moveOldWorkspace(config.dataDir, path.join(config.dataDir, DEFAULT_USER_HANDLE));
// the user records (users.ts, ST's _storage), with the default user when there are none
const accounts = config.enableUserAccounts;
const userStore = new UserStore(config.dataDir);
await userStore.init();
// ST's verifySecuritySettings: a server other devices reach needs the site password, or accounts whose admins
// all have passwords
const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '::1'];
{
  const check = verifySecuritySettings({
    listen: !LOOPBACK_HOSTS.includes(config.host), host: config.host, basicAuth: !!config.auth, accounts,
    perUserBasicAuth: config.perUserBasicAuth, users: accounts ? await userStore.all() : [],
  });
  for (const warning of check.warnings) console.warn(warning);
  if (check.errors.length) {
    for (const error of check.errors) console.error(error);
    process.exit(1);
  }
}
// the headless browser of the previews' screenshots (browser.ts), which every user's previews share
const browser = new HeadlessBrowser({ dataDir: config.dataDir, auth: config.auth });
initUsers({ config, browser, accounts });
// the default user is opened before the server listens: its first opening installs the built-ins
const defaultUser = await openUser(DEFAULT_USER_HANDLE);
// Each user's library, settings, … (user-context.ts): these stand for the requesting user's, so the routes
// below are written as for one user
const library = forward(u => u.library);
const settings = forward(u => u.settings);
const usageLedger = forward(u => u.usageLedger);
const live = forward(u => u.live);
const generations = forward(u => u.generations);
const tasks = forward(u => u.tasks);
// the prompt-cache rules the LLM adapters apply are the requesting user's
useUserCacheRules(() => currentUser().cacheRules);
/**
 * Every user that has a folder, by handle: with accounts, each user record's (read from the records, without
 * opening the users), else the users opened (the default user).
 */
const userHandles = async (): Promise<string[]> => (accounts
  ? (await userStore.handles()).filter(h => HANDLE.test(h) && fs.existsSync(path.join(config.dataDir, h)))
  : openedUsers().map(u => u.handle));
startBackupPruning(async () => (await userHandles()).map(h => path.join(config.dataDir, h, 'backups')));
/** ST's global third-party extensions: every user has them, after the user's own of the same name */
const globalExtensionsDir = path.join(config.dataDir, '_extensions');
fs.mkdirSync(globalExtensionsDir, { recursive: true });
const pricing = new PricingStore(config.dataDir);
const cacheRuleMonitor = new CacheRuleMonitor(config.dataDir);
cacheRuleMonitor.startAuto();
/**
 * Models used in the last 30 days by any user (the ones a "common models" sync prices: the price file is the
 * server's), with the price providers of their connections.
 */
const ledgerOf = (handle: string) => openedUser(handle)?.usageLedger ?? new UsageLedger(path.join(config.dataDir, handle, 'usage'));
const usedModels = async (): Promise<UsedModel[]> => (await Promise.all((await userHandles()).map(h => ledgerOf(h).list(Date.now() - 30 * 86400000)))).flat()
  .flatMap(r => [r.responseModel, r.model].filter((m): m is string => !!m && m !== 'mock').map(model => ({ model, providers: priceProviders(r.service, r.host) })));
pricing.startAuto(usedModels);
// SillyTavern server plugins (ST's plugin-loader.js), loaded before the server listens, as in ST
const serverPlugins = new ServerPlugins(path.join(config.dataDir, 'plugins'), {
  enabled: config.enableServerPlugins,
  autoUpdate: config.enableServerPluginsAutoUpdate,
  user: () => currentUser().stUser,
});
await serverPlugins.load();

// ST's image generation routes (express routers, like the server plugins), as the requesting user
const imageGeneration = express();
imageGeneration.disable('x-powered-by');
imageGeneration.use(createImageGenerationRouter(() => ({ ...currentUser().stUser, secrets: currentUser().stSecrets })));
imageGeneration.use((_req, res) => { res.sendStatus(404); });
/** the paths ST's image generation routers answer */
const IMAGE_GENERATION_PATHS = /^\/api\/(sd\/|openai\/generate-(image|video)$|google\/generate-(image|video)$|openrouter\/(models\/image|image\/generate)$)/;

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

// MYTAVERN_WEB_DIR: a build elsewhere (a test measuring a change builds its own, leaving dist/web alone)
const webDir = path.resolve(process.env.MYTAVERN_WEB_DIR || 'dist/web');
const publicDir = path.resolve('public');
const isFile = (full: string | null) => { try { return !!full && fs.statSync(full).isFile(); } catch { return false; } };
/** What the accounts work with (accounts.ts). */
const accountsDeps: AccountsDeps = {
  config,
  store: userStore,
  secret: accounts ? getCookieSecret(config.dataDir) : '',
  openUser,
  closeUser,
  openedUser,
  userByToken,
  // ST's reset-step2: the folder wiped, then given what a new user gets by opening it again
  resetUser: async handle => {
    await closeUser(handle);
    await fsp.rm(path.join(config.dataDir, handle), { recursive: true, force: true, maxRetries: 3 });
    await openUser(handle);
  },
  // the next step's login page: in the build (vite copies public/), else in public/
  loginPage: () => [path.join(webDir, 'login.html'), path.join(publicDir, 'login.html')].find(isFile) ?? null,
  // without a user: the page's own files (the build's, public/'s), never the app's page or a user's files
  publicFile: urlPath => {
    if (urlPath.startsWith('/api/') || urlPath.startsWith('/preview/') || urlPath.startsWith('/scripts/extensions/third-party/')) return false;
    let rel: string;
    try { rel = decodeURIComponent(urlPath); } catch { return false; }
    if (/(^|\/)index\.html$/i.test(rel)) return false;
    return [webDir, publicDir].some(base => isFile(resolveUnder(base, rel)));
  },
};
/** Whether the request's user may do what only admins may with accounts (everyone may without them). */
const isAdmin = () => !accounts || !!currentUser().profile.admin;
const ADMINS_ONLY = 'Only an admin may do this';
// ST's basicAuthMode: one password for the UI and the API (the browser remembers it for the whole site, frames
// included), or each user's own with perUserBasicAuth
if (config.auth) app.use('*', basicAuthMiddleware(accountsDeps));
// the page's JavaScript is what a remote link waits for (SSE is left alone)
const gzip = compress({ encoding: 'gzip' });
// server plugins write their own responses (express), which nothing here may wrap
// nor a port preview's (preview.ts), which may stream
app.use('*', (c, next) => (c.req.path.startsWith('/api/plugins/') || c.req.path.startsWith('/preview/port/') || IMAGE_GENERATION_PATHS.test(c.req.path) ? next() : gzip(c, next)));
registerPreviewRedirect(app);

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

/**
 * The user a request is for (accounts.ts, user-context.ts): the session, the user it names (or an internal
 * token's, or the default user without accounts), then the login page and what it calls, which need no user,
 * then the wall: everything after it runs as the request's user, the routes' own code and what it leaves running.
 */
app.use('*', sessionMiddleware(accountsDeps));
app.use('*', userMiddleware(accountsDeps));
registerPublicAccountRoutes(app, accountsDeps);
app.get('/csrf-token', c => c.json({ token: 'disabled' }));
app.use('*', loginWall(accountsDeps));
registerAccountRoutes(app, accountsDeps);

// what one page changed, for the others (live.ts): before the routes, to see the settings changes
registerLiveRoutes(app, live, liveTag);
// chat replies the server receives to the end, whether or not their page is still there (generations.ts):
// before the chat routes, whose saves it refuses while another page's reply is written
registerGenerationRoutes(app, generations, PAGE_HEADER);
// the pages of the chats' folders and of ports on this computer (preview.ts)
/** what allowShell opens, for whom: everyone without accounts, admins with them */
const shellAllowed = () => config.allowShell && isAdmin();
const shellHow = () => (!config.allowShell ? 'set "allowShell": true in config.json and restart myTavern' : 'only an admin may use them');
const previewOptions = {
  previews: () => currentUser().previews, allowed: shellAllowed, how: shellHow, auth: config.auth,
  // a port preview's WebSocket: as an HTTP request would be let through (basic auth, the user, allowShell for admins)
  authorize: async (req: import('node:http').IncomingMessage): Promise<null | '401 Unauthorized' | '403 Forbidden'> => {
    const header = (name: string) => { const v = req.headers[name]; return Array.isArray(v) ? v[0] : v; };
    const byToken = tokenUser(accountsDeps, normalizeIp(req.socket.remoteAddress), header);
    if (config.auth && !byToken && !(await basicAuthPasses(accountsDeps, basicCredentials(header('authorization'))))) return '401 Unauthorized';
    const user = await rawRequestUser(accountsDeps, req);
    if (!user || !config.allowShell || (accounts && !user.profile.admin)) return '403 Forbidden';
    return null;
  },
};
registerPreviewRoutes(app, browser, previewOptions);

// ---- static files -----------------------------------------------------------
app.route('/api/sprites', spriteRoutes(forward(u => u.sprites)));
app.get('/api/cache-rules/status', c => c.json(cacheRuleMonitor.status()));
// checking the official pages and turning the automatic checks on and off is the server's, for admins
app.post('/api/cache-rules/check', async c => (isAdmin() ? c.json(await cacheRuleMonitor.check()) : c.json({ error: ADMINS_ONLY }, 403)));
app.patch('/api/cache-rules/status', async c => {
  if (!isAdmin()) return c.json({ error: ADMINS_ONLY }, 403);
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

/**
 * A file, tagged by its time and size: a browser that has it gets a 304 (a `no-cache` file is asked about on
 * every load, and over a remote link an extension's MB would otherwise come again each time).
 */
async function sendFile(c: Context, full: string | null, cache = 'max-age=300', encoded?: { encoding: string; of: string }, salt = ''): Promise<Response | null> {
  if (!full) return null;
  try {
    const stat = await fsp.stat(full);
    if (!stat.isFile()) return null;
    // `salt`: a user's file is tagged apart from another user's (userSalt)
    const tag = `W/"${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}${salt}"`;
    // `encoded`: `full` is the compressed copy of the file `of`; the gzip middleware leaves an encoded response alone
    const headers = { 'Cache-Control': cache, ETag: tag, 'Last-Modified': stat.mtime.toUTCString(), ...(encoded ? { 'Content-Encoding': encoded.encoding, Vary: 'Accept-Encoding' } : {}) };
    if (c.req.header('if-none-match') === tag) return c.body(null, 304, headers);
    const buf = await fsp.readFile(full);
    return c.body(buf, 200, { ...headers, 'Content-Type': typeOf(encoded?.of ?? full) });
  } catch {
    return null;
  }
}

/** Whether the request's Accept-Encoding takes `encoding` (one named with q=0 is refused). */
const acceptsEncoding = (c: Context, encoding: string) =>
  (c.req.header('accept-encoding') ?? '').split(',').some(part => { const [name, ...params] = part.trim().toLowerCase().split(';'); return name === encoding && !params.some(p => /^\s*q=0(\.0*)?\s*$/.test(p)); });

/**
 * A built file with the copies the build compressed beside it (vite.config.ts precompress): the smallest the
 * browser accepts, else the file itself, which the gzip middleware compresses as it goes.
 */
async function sendBuiltFile(c: Context, full: string | null, cache: string): Promise<Response | null> {
  if (full && !c.req.header('range')) {
    for (const [encoding, ext] of [['br', '.br'], ['gzip', '.gz']]) {
      const res = acceptsEncoding(c, encoding) ? await sendFile(c, full + ext, cache, { encoding, of: full }) : null;
      if (res) return res;
    }
  }
  return sendFile(c, full, cache);
}

/**
 * The code that turns files into JSON (normalizeCard and the like), hashed as the server starts: a copy a browser
 * keeps stays good over restarts and goes when this code changes.
 */
const SERVER_CODE = (() => {
  const hash = createHash('sha1');
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|js|json)$/.test(entry.name)) hash.update(entry.name).update(fs.readFileSync(full));
    }
  };
  for (const dir of ['src/server', 'src/core']) walk(path.resolve(dir));
  return hash.digest('base64url').slice(0, 12);
})();
/**
 * What tells the requesting user's copies from another's in a browser both use: with accounts, a hash of its
 * handle in every version and ETag of a user's files, so one user's cached copy is never confirmed for another;
 * nothing without accounts, which keeps the browsers' caches as they were.
 */
const userSalt = (): string => (accounts ? `.${createHash('sha1').update(currentUser().handle).digest('base64url').slice(0, 8)}` : '');
/**
 * How long a browser may keep a user's file without asking: with accounts, not at all (two users of one browser
 * ask for the same URLs, and the HTTP cache would hand the next one the last one's pictures; the salted ETag
 * still makes the asking a 304); without accounts, as before.
 */
const userCacheControl = (cache: string): string => (accounts ? 'private, no-cache' : cache);
/** SERVER_CODE with the requesting user's salt: the `code` of the versions of its files (versioned.ts). */
const userCode = (): string => SERVER_CODE + userSalt();
/**
 * JSON read from `file`, or 304 when the browser's copy (public/sw.js) is still right: a large card costs a
 * remote link megabytes and the server a full PNG read.
 */
async function jsonFromFile(c: Context, file: string | null, read: () => Promise<unknown>): Promise<Response> {
  // the file's version (versioned.ts), which the page names when it saves a change to what it read
  const version = await fileVersion(file, userCode());
  const tag = version ? `W/"${version}"` : null;
  const headers: Record<string, string> = tag ? { ETag: tag, 'Cache-Control': 'no-cache' } : {};
  if (tag && c.req.header('if-none-match') === tag) return c.body(null, 304, headers);
  const value = await read();
  return value === null ? c.json({ error: 'not found' }, 404) : c.json(value as object, 200, headers);
}

/** Mount a directory at a URL prefix (ST-compatible paths). */
function mount(prefix: string, dirs: () => string[], cache?: string) {
  const urlPrefix = prefix.split('/').map(encodeURIComponent).join('/');
  // the router matches the decoded path ("/User Avatars/…" for a request of "/User%20Avatars/…"): a prefix
  // with a space is registered as it is written, and as it is encoded for a router that does not decode
  app.on('GET', [...new Set([`${prefix}/*`, `${urlPrefix}/*`])], async c => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname).slice(prefix.length);
    for (const d of dirs()) {
      if (!d) continue;
      const res = await sendFile(c, resolveUnder(d, rel), userCacheControl(cache ?? 'max-age=300'), undefined, userSalt());
      if (res) return res;
    }
    // Missing extension scripts must never become the SPA's index.html.
    return c.notFound();
  });
}

// third-party extensions, independent of SillyTavern's extension folders: the user's own, then the global ones (as ST serves them)
mount('/scripts/extensions/third-party', () => [currentUser().extensionsDir, globalExtensionsDir], 'no-cache');
const LARGE_SHIM = 200_000;
const brotliCompress = promisify(zlibBrotliCompress);
/** by ETag: the two forms of the library bundle */
const shimBrotli = new Map<string, Promise<Uint8Array<ArrayBuffer>>>();
/** A module the server writes (ST's lib.js bundle, the stand-ins for ST's modules), tagged by its content. */
const shimResponse = async (c: Context, code: string | null) => {
  if (code === null) return c.notFound();
  const headers = { 'Cache-Control': 'no-cache', ETag: `W/"${createHash('sha1').update(code).digest('base64url')}"` };
  if (c.req.header('if-none-match') === headers.ETag) return c.body(null, 304, headers);
  // the library bundle is a megabyte: compressed once and kept, as the build does for the page's scripts
  if (code.length > LARGE_SHIM && acceptsEncoding(c, 'br')) {
    let packed = shimBrotli.get(headers.ETag);
    if (!packed) {
      packed = brotliCompress(code, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: zlibConstants.BROTLI_MAX_QUALITY, [zlibConstants.BROTLI_PARAM_SIZE_HINT]: Buffer.byteLength(code) } }).then(buffer => new Uint8Array(buffer));
      shimBrotli.set(headers.ETag, packed);
      packed.catch(() => shimBrotli.delete(headers.ETag));
    }
    const body = await packed.catch(() => null);
    if (body) return c.body(body, 200, { ...headers, 'Content-Type': TEXT_TYPES['.js'], 'Content-Encoding': 'br', Vary: 'Accept-Encoding' });
  }
  return c.body(code, 200, { ...headers, 'Content-Type': TEXT_TYPES['.js'] });
};
// the ST modules extensions import are answered by myTavern (./extensions.ts)
/** the built-in extensions ported from ST (their code, templates and styles), at ST's URLs */
const publicScripts = path.resolve('public/scripts');
app.get('/scripts/*', async (c, next) => {
  const rel = decodeURIComponent(new URL(c.req.url).pathname.slice('/scripts/'.length));
  const own = resolveUnder(publicScripts, rel);
  if (own && fs.existsSync(own) && fs.statSync(own).isFile()) return (await sendFile(c, own, 'no-cache')) ?? next();
  return /\.m?js$/i.test(rel) ? shimResponse(c, stModuleShim(`scripts/${rel}`)) : next();
});
app.get('/script.js', c => shimResponse(c, stModuleShim('script.js')));
app.get('/lib.js', async c => {
  try {
    // `?standalone`: every library bundled, for a document without the app's page (st/index.ts PAGE_LIBS)
    return shimResponse(c, await stLibBundle(c.req.query('standalone') !== undefined));
  } catch (error) {
    console.error('[lib.js] bundling failed; extensions get only the libraries the page itself has', error);
    return shimResponse(c, stModuleShim('lib.js'));
  }
});
// user content at ST's URLs
mount('/characters', () => [library.dir('characters'), library.source.dir('characters')]);
mount('/User Avatars', () => [library.dir('User Avatars')]);
mount('/backgrounds', () => [library.dir('backgrounds')], 'max-age=3600');
// ST's res.sendFile default: asked about on every load (304 when unchanged), since these files get overwritten
mount('/user/images', () => [library.dir(path.join('user', 'images'))], 'public, max-age=0');
mount('/user/files', () => [library.dir(path.join('user', 'files'))], 'public, max-age=0');

// card art is often several MB; lists and chat show it small, so send a resized copy (cached on disk). The
// cache is the server's: a copy is named by its image's full path, so two users' images never share one
const THUMB_BOX = { avatar: [400, 600], persona: [400, 600], bg: [480, 270] } as const;
const thumbDir = path.join(config.dataDir, '_cache', 'thumbnails');
async function sendThumbnail(c: Context, full: string | null, box: readonly [number, number]): Promise<Response | null> {
  if (!full) return null;
  let stat;
  try { stat = await fsp.stat(full); } catch { return null; }
  if (!stat.isFile()) return null;
  const key = createHash('sha1').update(`${full}|${stat.size}|${stat.mtimeMs}|${box}`).digest('hex');
  const cached = path.join(thumbDir, `${key}.webp`);
  // tagged by the source image and the size: a page refreshing an avatar it shows (public/sw.js) gets a 304
  const headers = { 'Content-Type': 'image/webp', 'Cache-Control': userCacheControl('max-age=300'), ETag: `W/"t${key.slice(0, 20)}"` };
  if (c.req.header('if-none-match') === headers.ETag) return c.body(null, 304, headers);
  try {
    return c.body(await fsp.readFile(cached), 200, headers);
  } catch { /* not made yet */ }
  try {
    // read it ourselves: sharp keeps the files it opens, and Windows then cannot delete or replace them
    const buf = await sharp(await fsp.readFile(full)).rotate().resize(box[0], box[1], { fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer();
    await fsp.mkdir(thumbDir, { recursive: true });
    await fsp.writeFile(cached, buf);
    return c.body(buf, 200, headers);
  } catch {
    return sendFile(c, full, userCacheControl('max-age=300')); // an image sharp cannot read goes out as is
  }
}
app.get('/thumbnail', async c => {
  const type = c.req.query('type') ?? 'avatar';
  const file = c.req.query('file') ?? '';
  const full = type === 'persona' ? safeJoin(library.dir('User Avatars'), file) : type === 'bg' ? safeJoin(library.dir('backgrounds'), file) : library.avatarPath(file);
  // full=1: the original image, for copying it (duplicate persona, character to persona)
  const send = (p: string | null) => (c.req.query('full') ? sendFile(c, p, userCacheControl('max-age=300')) : sendThumbnail(c, p, THUMB_BOX[type as keyof typeof THUMB_BOX] ?? THUMB_BOX.avatar));
  // a persona without an image (e.g. one made before its image was uploaded) gets ST's default
  const res = (await send(full)) ?? (type === 'persona' ? await send(path.resolve('public/img/user-default.png')) : null);
  return res ?? c.text('not found', 404);
});

// ---- ST-compatible endpoints used directly by card scripts ---------------------------

// ST's ping; `?extend=1` keeps the session alive (its cookie is written again)
app.post('/api/ping', c => {
  const session = c.get('session');
  if (c.req.query('extend') && session) session.touch = Date.now();
  return c.body(null, 204);
});
app.post('/api/search/transcript', async c => {
  try { const { id, lang, json } = await c.req.json(); const result = await youtubeTranscript(String(id ?? ''), String(lang ?? '')); return json ? c.json(result) : c.text(result.transcript); }
  catch (error) { return c.json({ error: (error as Error).message }, 400); }
});
// ST's search routes (src/endpoints/search.js), and myTavern's web search over the provider in the settings
const searchFailed = (c: any, err: unknown) => c.json({ error: (err as Error).message }, err instanceof SearchError ? err.status : 500);
const searchKey = (provider: SearchProvider) => SEARCH_KEYS[provider] ? settings.manageScriptSecret(SEARCH_KEYS[provider]!, 'read', '', '', '', false) : Promise.resolve('');
app.post('/api/search/visit', async c => {
  try {
    const { url, html = true } = await c.req.json();
    const page = await visit(String(url ?? ''));
    const headers = { 'X-Final-Url': encodeURI(page.url), 'Cache-Control': 'no-store' };
    if (html) {
      if (!page.contentType.includes('text/html')) return c.json({ error: `The page is ${page.contentType || 'of no declared type'}, not HTML` }, 415);
      return c.body(page.body.toString('utf8'), 200, { ...headers, 'Content-Type': 'text/html; charset=utf-8' });
    }
    return c.body(new Uint8Array(page.body), 200, { ...headers, 'Content-Type': page.contentType || 'application/octet-stream' });
  } catch (err) { return searchFailed(c, err); }
});
app.post('/api/search/searxng', async c => {
  try {
    const { baseUrl, query, preferences, categories } = await c.req.json();
    if (!baseUrl || !query) return c.json({ error: 'baseUrl and query are required' }, 400);
    // the saved instance may be on the user's own network; any other address must be a public site
    const trusted = isSavedSearxng(String(baseUrl), settings.data.webSearch?.searxngUrl);
    return c.text(await searxngPage(String(baseUrl), String(query), preferences, categories, trusted));
  } catch (err) { return searchFailed(c, err); }
});
for (const provider of ['tavily', 'serper', 'serpapi', 'zai'] as const) {
  app.post(`/api/search/${provider}`, async c => {
    try {
      const body = await c.req.json();
      const key = await searchKey(provider);
      if (!key) return c.json({ error: `No ${provider} key` }, 400);
      if (!body.query) return c.json({ error: 'query is required' }, 400);
      const query = String(body.query);
      const data = provider === 'tavily' ? await providerRequests.tavily(key, query, !!body.include_images)
        : provider === 'serper' ? await providerRequests.serper(key, query, !!body.images)
          : await providerRequests[provider](key, query);
      return c.json(data);
    } catch (err) { return searchFailed(c, err); }
  });
}
app.post('/api/search/web', async c => {
  try {
    const { query } = await c.req.json();
    const s = settings.data.webSearch ?? {};
    const provider = (SEARCH_PROVIDERS as readonly string[]).includes(String(s.provider)) ? s.provider as SearchProvider : 'duckduckgo';
    return c.json(await webSearch(provider, String(query ?? ''), { key: await searchKey(provider), searxngUrl: s.searxngUrl }));
  } catch (err) { return searchFailed(c, err); }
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
/** Report the SillyTavern version myTavern follows: scripts gate features on it. */
app.get('/version', c => {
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
  'opencode-go': 'https://opencode.ai/inference/go/openai/v1',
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
  // ST readSecret(…, secret_id): without a reverse proxy, the saved key the request names
  const named = !body?.reverse_proxy && body?.secret_id ? await settings.keyById(String(body.secret_id)) : null;
  const key = body?.proxy_password || named || (await keyForUrl(url));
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
    const res = await fetch(`${url}/models`, { headers: { ...(endpointService(url) === 'opencode-go' ? opencodeHeaders() : {}), ...(key ? { Authorization: `Bearer ${key}` } : {}) } });
    if (!res.ok) return c.json({ error: true, message: `${res.status}`, data: [] });
    const j: any = await res.json();
    return c.json({ ...j, data: j.data ?? (j.models ?? []).map((m: any) => ({ id: m.id ?? m.name })) });
  } catch (err) {
    return c.json({ error: true, message: (err as Error).message, data: [] });
  }
});

app.post('/api/backends/chat-completions/generate', async c => {
  const body = await c.req.json<any>();
  // myTavern's own page: an ST-shaped body the page built, possibly rewritten by an ST extension
  if (body?.mytavern?.request) return stWireGenerate(c, body);
  return stApiGenerate(c, body);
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
// ST's character endpoints (src/endpoints/characters.js processCharacter): each card in full, or shallow
// under performance.lazyLoadCharacters as there; /get always in full
const lazyCharacters = config.performance.lazyLoadCharacters;
app.post('/api/characters/all', async c => c.json(await library.stCharacters({ shallow: lazyCharacters })));
app.post('/api/characters/get', async c => {
  const { avatar_url } = await c.req.json<{ avatar_url?: string }>().catch(() => ({ avatar_url: undefined }));
  if (!avatar_url || avatar_url !== sanitizeFileName(avatar_url)) return c.body(null, 400);
  if (!fs.existsSync(library.avatarPath(avatar_url))) return c.body(null, 404);
  return c.json(await library.stCharacter(avatar_url));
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
// ST's chat import (src/endpoints/chats.js): an ST .jsonl chat (Chub's flattened), or another frontend's .json
// one, written as new chats of the character `avatar_url`
app.post('/api/chats/import', async c => {
  const form = await c.req.parseBody();
  const avatar = String(form.avatar_url ?? '');
  const buf = await formFile(form.avatar);
  if (!avatar || avatar !== sanitizeFileName(avatar) || !buf) return c.body(null, 400);
  const characterName = sanitizeFileName(String(form.character_name ?? '')) || 'Character';
  const userName = sanitizeFileName(String(form.user_name ?? '')) || 'User';
  const dir = library.chatDir(avatar);
  const fileNames: string[] = [];
  const write = async (text: string) => {
    const fileName = `${characterName} - ${humanizedDateTime()} imported.jsonl`;
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(safeJoin(dir, fileName), text, 'utf8');
    fileNames.push(fileName);
  };
  try {
    const data = buf.toString('utf8');
    if (form.file_type === 'json') {
      const chats = importJsonChat(userName, characterName, JSON.parse(data));
      if (!chats) { console.error('Incorrect chat format .json'); return c.json({ error: true }); }
      for (const chat of chats) await write(chat);
      return c.json({ res: true, fileNames });
    }
    if (form.file_type === 'jsonl') {
      const rows = data.split('\n');
      if (!isChatHeader(rows[0])) { console.error('Incorrect chat format .jsonl'); return c.json({ error: true }); }
      let flattened = data;
      try { flattened = flattenChubChat(rows); } catch (err) { console.warn('Failed to flatten Chub Chat data: ', err); }
      await write(flattened);
      return c.json({ res: true, fileNames });
    }
    return c.body(null, 200);
  } catch (err) {
    console.error(err);
    return c.json({ error: true });
  }
});
// ST's group chat import: an ST .jsonl chat, written as a new group chat file named after the time; the page
// adds it to the group (ST's importGroupChat)
app.post('/api/chats/group/import', async c => {
  const buf = await formFile((await c.req.parseBody()).avatar);
  if (!buf) return c.body(null, 400);
  try {
    const name = humanizedDateTime();
    const dir = library.dir('group chats');
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(safeJoin(dir, `${name}.jsonl`), buf);
    return c.json({ res: name });
  } catch (err) {
    console.error(err);
    return c.json({ error: true });
  }
});
/** ST's formatBytes (the `bytes` package): 512B, 1.5KB, 2MB. */
const formatBytes = (n: number): string => {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${Number(n.toFixed(2))}${units[i]}`;
};
// ST's chat list of a character: { file_name, file_id } with `simple`, else ST's chat info fields
app.post('/api/characters/chats', async c => {
  const { avatar_url, simple } = await c.req.json<{ avatar_url?: string; simple?: boolean }>();
  if (!avatar_url) return c.json({ error: true }, 400);
  const chats = await library.listChats(String(avatar_url));
  return c.json(chats.map(chat => (simple
    ? { file_name: `${chat.file}.jsonl`, file_id: chat.file }
    : { file_id: chat.file, file_name: `${chat.file}.jsonl`, file_size: formatBytes(chat.size), chat_items: chat.messageCount, mes: chat.lastMessage || '[The chat is empty]', last_mes: chat.lastDate })));
});
// ST's group chat by its id (the chat's file name): the JSONL lines, [] when there is none
app.post('/api/chats/group/get', async c => {
  const { id } = await c.req.json<{ id?: string }>();
  if (!id) return c.json({ error: 'id required' }, 400);
  const group = (await library.listGroups()).find(g => g.chats.includes(String(id)));
  if (!group) return c.json([]);
  try {
    const { header, messages } = await library.readGroupChat(group.id, String(id));
    return c.json([header, ...messages]);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return c.json([]);
    throw err;
  }
});
app.post('/api/chats/save', async c => {
  const { avatar_url, file_name, chat } = await c.req.json<{ avatar_url?: string; file_name?: string; chat?: unknown }>();
  if (!avatar_url || !file_name) return c.json({ error: 'avatar_url and file_name required' }, 400);
  if (!Array.isArray(chat) || !chat.length) return c.json({ error: "The request's body.chat is not an array." }, 400);
  const [header, ...messages] = chat as [ChatHeader, ...ChatMessage[]];
  await library.writeChat(String(avatar_url), String(file_name).replace(/\.jsonl$/, ''), header, messages, currentUser().chatBackupDir);
  return c.json({ ok: true });
});
// files and images extensions store, served back under /user/files and /user/images
const assetName = (name: string) => !!name && !name.startsWith('.') && !/[\\/:*?"<>|\x00-\x1f]/.test(name);
/** ST constants.js UNSAFE_EXTENSIONS: files under /user/files are served back, so these never get there */
const UNSAFE_EXTENSIONS = ['.php', '.exe', '.com', '.dll', '.pif', '.application', '.gadget', '.msi', '.jar', '.cmd', '.bat', '.reg', '.sh', '.py', '.js', '.jse', '.jsp', '.pdf', '.html', '.htm', '.hta', '.vb', '.vbs', '.vbe', '.cpl', '.msc', '.scr', '.sql', '.iso', '.img', '.dmg', '.ps1', '.ps1xml', '.ps2', '.ps2xml', '.psc1', '.psc2', '.msh', '.msh1', '.msh2', '.mshxml', '.msh1xml', '.msh2xml', '.scf', '.lnk', '.inf', '.doc', '.docm', '.docx', '.dot', '.dotm', '.dotx', '.xls', '.xlsm', '.xlsx', '.xlt', '.xltm', '.xltx', '.xlam', '.ppt', '.pptm', '.pptx', '.pot', '.potm', '.potx', '.ppam', '.ppsx', '.ppsm', '.pps', '.sldx', '.sldm', '.ws'];
/** ST /api/files/sanitize-filename: the name the npm sanitize-filename package makes of it */
app.post('/api/files/sanitize-filename', async c => {
  const { fileName } = await c.req.json<{ fileName?: unknown }>();
  const name = String(fileName ?? '');
  if (!name || fileName === undefined) return c.text('No fileName specified', 400);
  return c.json({ fileName: sanitizeFilenamePackage(name) });
});
/** ST /api/files/verify: which of the attachment URLs still have their file */
app.post('/api/files/verify', async c => {
  const { urls } = await c.req.json<{ urls?: unknown }>();
  if (!Array.isArray(urls)) return c.text('No URLs specified', 400);
  const filesDir = library.dir(path.join('user', 'files'));
  const verified: Record<string, boolean> = {};
  for (const url of urls) {
    const rel = String(url).replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rel.startsWith('user/files/')) continue;
    const full = resolveUnder(filesDir, rel.slice('user/files/'.length));
    if (!full) continue;
    verified[String(url)] = fs.existsSync(full);
  }
  return c.json(verified);
});
app.post('/api/files/upload', async c => {
  const { name, data } = await c.req.json<{ name?: string; data?: string }>();
  if (!name) return c.text('No upload name specified', 400);
  if (!data) return c.text('No upload data specified', 400);
  if (!assetName(name)) return c.text('Invalid file name', 400);
  if (UNSAFE_EXTENSIONS.includes(path.extname(name).toLowerCase())) return c.text('Forbidden file extension.', 400);
  const dir = library.dir(path.join('user', 'files'));
  await fsp.mkdir(dir, { recursive: true });
  // ST writes uploads atomically (temporary file, then rename): a reader never sees half a file
  await writeFileAtomic(path.join(dir, name), Buffer.from(data, 'base64'));
  // ST clientRelativePath: the path from the user root, with its leading slash
  return c.json({ path: `/user/files/${name}` });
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
  return c.json({ path: `/${['user', 'images', folder, file].filter(Boolean).join('/')}` });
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
    currentVersion: s.currentVersion,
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
    enable_extensions: true, enable_extensions_auto_update: config.extensions.autoUpdate, enable_accounts: accounts,
  });
});
// ST's "Import content from external URL" (content-import.ts): a character card or a lorebook from a site ST
// knows, by link (importURL) or by ID (importUUID), or a direct link; the page imports the file it gets
for (const [route, fetchContent] of [['/api/content/importURL', importFromUrl], ['/api/content/importUUID', importFromUuid]] as const) {
  app.post(route, async c => {
    const { url } = await c.req.json<{ url?: unknown }>().catch(() => ({ url: undefined }));
    if (!url || typeof url !== 'string') return c.body(null, 400);
    try {
      const { result, type } = await fetchContent(url.trim(), () => library.defaultAvatar());
      return c.body(new Uint8Array(result.buffer), 200, {
        'Content-Type': result.fileType,
        'Content-Disposition': `attachment; filename="${encodeURI(result.fileName)}"`,
        'X-Custom-Content-Type': type,
      });
    } catch (err) {
      console.error('Importing custom content failed', err);
      return c.text((err as Error).message || 'Importing custom content failed', err instanceof ContentError ? err.status : 500);
    }
  });
}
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

// ---- commands (shell.ts) and files on this computer (files.ts) -----------------------------------

registerFileRoutes(app, { root: () => currentUser().root, allowed: shellAllowed, restricted: () => !isAdmin(), how: shellHow });

/**
 * Background tasks (Bash run_in_background), each user's own (user-context.ts). When one ends and its app gave
 * a notice for it, the chat is sent the notice through the pages that have it open (st/tasks.ts), the first to
 * claim it. The pages hear of every end (the workbench lists the tasks; apps get the event mytavern_task_ended).
 */
app.get('/api/tasks', c => c.json(tasks.list(c.req.query('chat')).map(t => ({ ...t, ...(t.status !== 'running' && taskNotice(t) ? { notice: taskNotice(t) } : {}) }))));
app.post('/api/tasks/:id/stop', c => c.json({ ok: tasks.stop(c.req.param('id')) }));
app.post('/api/tasks/:id/claim', c => c.json({ claimed: tasks.claim(c.req.param('id')) }));

app.post('/api/shell', async c => {
  if (!config.allowShell) return c.json({ error: 'Running commands is off. To allow it, set "allowShell": true in config.json and restart myTavern.' }, 403);
  if (!isAdmin()) return c.json({ error: 'Running commands is for admins only.' }, 403);
  const body = await c.req.json().catch(() => ({}));
  const command = String(body?.command ?? '');
  if (!command.trim()) return c.json({ error: 'command is required' }, 400);
  // the folder it starts in (the page gives the chat's working directory or scratch folder); a chat's scratch folder is made on demand
  const user = currentUser();
  let cwd: string;
  try {
    cwd = absolute(body?.cwd || scratchDir(user.root, '_'));
  } catch (err) {
    return c.json({ error: (err as Error).message }, 400);
  }
  if (isWithin(cwd, slashPath(path.resolve(user.root, 'scratch')))) await fsp.mkdir(cwd, { recursive: true });
  if ((await statPath(cwd))?.type !== 'dir') return c.json({ error: `no such folder: ${cwd}` }, 400);
  const root = process.cwd();
  // forward slashes: bash reads "D:\myTavern" in an unquoted word or a heredoc as "D:myTavern"
  const slash = (p: string) => p.replace(/\\/g, '/');
  const env = {
      MYTAVERN_ROOT: slash(root),
      // both the user's folder: what a command looks for there (cards, settings, extensions, the tools'
      // folders, mt-eval's sessions) is the user's; the rest of the data folder is the server's caches
      MYTAVERN_DATA: slash(path.resolve(user.root)),
      MYTAVERN_LIBRARY: slash(path.resolve(user.root)),
      ...(typeof body?.scratch === 'string' && body.scratch ? { MYTAVERN_SCRATCH: slash(body.scratch) } : {}),
      MYTAVERN_URL: new URL(c.req.url).origin,
      // the site password, while there are no accounts (with them a user's commands sign in by the token)
      MYTAVERN_AUTH: config.auth && !accounts ? `${config.auth.username}:${config.auth.password}` : '',
      // the user's internal token: a request from this computer with it (header X-MyTavern-Token) is the user's
      MYTAVERN_TOKEN: user.token,
      PATH: [path.join(root, 'scripts', 'bin'), path.join(root, 'node_modules', '.bin'), process.env.PATH ?? process.env.Path ?? ''].join(path.delimiter),
      LANG: process.env.LANG || 'C.UTF-8',
  };
  if (body?.background) {
    if (typeof body.scratch !== 'string' || typeof body.chat !== 'string') return c.json({ error: 'a background command needs its chat and scratch folder' }, 400);
    const task = tasks.start(command, {
      cwd, env, shellPath: config.shellPath, scratch: absolute(body.scratch), chat: body.chat,
      avatar: typeof body.avatar === 'string' ? body.avatar : undefined, file: typeof body.file === 'string' ? body.file : undefined,
      description: typeof body.description === 'string' ? body.description : undefined,
      notify: typeof body.notify === 'string' && body.notify.trim() ? body.notify : undefined,
    });
    return c.json({ task });
  }
  const result = await runCommand(command, { cwd, trackCwd: true, timeout: Number(body?.timeout) || undefined, signal: c.req.raw.signal, shellPath: config.shellPath, env });
  return c.json(result);
});

// ---- bootstrap ---------------------------------------------------------------

/**
 * The extension scripts and stylesheets and the ST modules they import that the user's last startup loaded
 * (in any browser: which extensions are on is the user's setting). A browser opening the app for the first time
 * asks for them all at once, instead of one import after another.
 */
const STARTUP_MODULE = /^\/(lib\.js|script\.js|scripts\/[^?#]+\.(m?js|css))$/;
const THIRD_PARTY_URL = '/scripts/extensions/third-party/';
/** An extension's update renames its bundled files: one that is gone would be asked for at every startup, for a 404. */
const startupModuleExists = (p: string): boolean => {
  if (!p.startsWith(THIRD_PARTY_URL)) return true;
  try {
    const rel = decodeURIComponent(p.slice(THIRD_PARTY_URL.length));
    return [currentUser().extensionsDir, globalExtensionsDir].some(dir => { const full = resolveUnder(dir, rel); return !!full && fs.existsSync(full); });
  } catch {
    return false;
  }
};
const readStartupModules = async (): Promise<string[]> => {
  try {
    const list = JSON.parse(await fsp.readFile(currentUser().startupModulesFile, 'utf8'));
    return Array.isArray(list) ? list.filter((p: unknown) => typeof p === 'string' && STARTUP_MODULE.test(p) && startupModuleExists(p)) : [];
  } catch {
    return [];
  }
};
app.put('/api/startup-modules', async c => {
  const body = await c.req.json().catch(() => null);
  const list = Array.isArray(body) ? [...new Set(body.filter((p: unknown) => typeof p === 'string' && STARTUP_MODULE.test(p) && startupModuleExists(p)))].slice(0, 300) : null;
  if (!list) return c.json({ error: 'a list of paths' }, 400);
  await fsp.writeFile(currentUser().startupModulesFile, JSON.stringify(list));
  return c.json({ ok: true });
});

/**
 * JSON with a validator: the browser keeps it and asks with `no-cache` (index.html), and an unchanged body is a
 * 304 it answers from its copy. `tag` from what the body is made of, or else from the body itself.
 */
async function taggedJson(c: Context, body: () => Promise<string>, tag?: string): Promise<Response> {
  const text = tag ? null : await body();
  tag ??= `W/"${createHash('sha1').update(userSalt()).update(text!).digest('base64url')}"`;
  const headers = { ETag: tag, 'Cache-Control': 'no-cache' };
  if (c.req.header('if-none-match') === tag) return c.body(null, 304, headers);
  return c.body(text ?? await body(), 200, { ...headers, 'Content-Type': 'application/json; charset=utf-8' });
}

app.get('/api/bootstrap', async c => taggedJson(c, async () => JSON.stringify({
    // the machine owner's SillyTavern folder: its place is for admins (only the default user's library shows it)
    st: { available: library.source.available, dir: isAdmin() ? config.stDataDir : '' },
    // who is signed in, and whether as an admin (what the page may offer: commands, files, global extensions)
    account: { enabled: accounts, handle: currentUser().handle, name: currentUser().profile.name, admin: isAdmin() },
    settings: await settings.publicView(),
    // without the cards: the page reads each on its own, or with lazy loading the ones it opens
    characters: await library.listCharacters({ shallow: lazyCharacters }),
    lazyLoadCharacters: lazyCharacters,
    // config.json extensions.autoUpdate (ST's): third-party extensions are updated when the followed ST version changes
    enableExtensionsAutoUpdate: config.extensions.autoUpdate,
    startupModules: await readStartupModules(),
    groups: await library.listGroups(),
    presets: await library.listPresets(),
    worlds: await library.listWorlds(),
    userAvatars: await library.listUserAvatars(),
    stUserName: 'User',
  })));

// ---- characters ----------------------------------------------------------------

app.get('/api/characters', async c => c.json(await library.listCharacters({ shallow: lazyCharacters })));
// many cards in one request, each `unchanged` or as /api/characters/:avatar reads it (card-batch.ts); one path
// segment after /api/characters, so the /api/characters/:avatar/… routes never take it
app.post('/api/characters/batch', async c => {
  const cards = batchCards(await c.req.json().catch(() => null));
  if (!Array.isArray(cards)) return c.json(cards, 400);
  return ndjsonResponse(cardBatchLines(currentUser().library, userCode(), cards), c.req.header('accept-encoding'));
});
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
app.get('/api/groups/:id/chats/:file', async c => withChatVersion(c.json(await library.readGroupChat(c.req.param('id'), c.req.param('file'))), library.groupChatFile(c.req.param('file'))));
app.patch('/api/groups/:id/chats/:file', c => {
  const id = c.req.param('id'), file = c.req.param('file');
  return patchChatFile(c, library.groupChatFile(file), () => library.readGroupChat(id, file), (header, messages) => library.writeGroupChat(id, file, header, messages));
});
app.get('/api/groups/:id/chats/:file/export', async c => {
  const chat = await library.readGroupChat(c.req.param('id'), c.req.param('file'));
  const txt = c.req.query('format') === 'txt';
  const body = txt ? chat.messages.filter(m => !m.is_system).map(m => `${m.name}: ${m.mes}`).join('\n\n') : [chat.header, ...chat.messages].map(x => JSON.stringify(x)).join('\n');
  return c.body(body, 200, { 'Content-Type': txt ? 'text/plain' : 'application/jsonl', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(c.req.param('file'))}.${txt ? 'txt' : 'jsonl'}` });
});
app.put('/api/groups/:id/chats/:file', async c => { const body = await c.req.json(); if (!body.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400); await library.writeGroupChat(c.req.param('id'), c.req.param('file'), body.header, body.messages); return c.json({ ok: true, version: await chatVersion(library.groupChatFile(c.req.param('file'))) }); });
app.post('/api/groups/:id/chats/:file/rename', async c => { const { name } = await c.req.json(); return c.json({ file: await library.renameGroupChat(c.req.param('id'), c.req.param('file'), name) }); });
app.delete('/api/groups/:id/chats/:file', async c => { await library.deleteGroupChat(c.req.param('id'), c.req.param('file')); return c.json({ ok: true }); });

app.get('/api/characters/:avatar', c => jsonFromFile(c, library.avatarPath(c.req.param('avatar')), () => library.getCharacter(c.req.param('avatar'))));

app.get('/api/characters/:avatar/raw', async c => c.json(await library.readRawCard(c.req.param('avatar'))));

const cardDoc = (avatar: string) => cardFile(currentUser().library, userCode(), avatar);
const patchAnswer = (c: Context, answer: PatchAnswer) => c.json(answer.body, answer.status);

/**
 * `?reply=version`: the page has the card it sent, so it is told the version and what reading it back
 * changed (versioned.ts) instead of being sent the whole card again, its embedded book and all.
 */
app.put('/api/characters/:avatar', async c => {
  const character = await c.req.json<Character>();
  if (!character?.data?.name) return c.json({ error: 'character name is required' }, 400);
  await library.saveCharacter(c.req.param('avatar'), character);
  if (c.req.query('reply') === 'version') return c.json({ ok: true, ...(await savedVersion(cardDoc(c.req.param('avatar')), character)) });
  return c.json(await library.getCharacter(c.req.param('avatar')));
});
/** A change to a card (versioned.ts): `{ base, ops }`, answered `{ ok, version, fix }` or 409. */
app.patch('/api/characters/:avatar', async c => patchAnswer(c, await patchDoc(cardDoc(c.req.param('avatar')), await c.req.json().catch(() => null))));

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

/** A card file from an import form (PNG with embedded data, or JSON); a PNG is also the picture. */
async function readImportedCard(c: Context): Promise<{ raw: any; name: string; image?: Buffer } | null> {
  const form = await c.req.parseBody();
  const file = form.file;
  if (!file || typeof file === 'string') return null;
  const buf = Buffer.from(await file.arrayBuffer());
  const name = file.name ?? 'card';
  if (/\.png$/i.test(name) || buf.subarray(1, 4).toString('latin1') === 'PNG') return { raw: readCardFromPng(buf), name, image: buf };
  return { raw: JSON.parse(buf.toString('utf8')), name };
}

/** ST applyAvatarCropResize: the picture as a PNG, cut to `crop` and, with want_resize, scaled to ST's avatar size. */
async function avatarPng(image: Buffer, cropJson?: string): Promise<Buffer> {
  let crop: any;
  try { crop = cropJson ? JSON.parse(cropJson) : undefined; } catch { crop = undefined; }
  let img = sharp(image);
  if (crop && typeof crop === 'object' && [crop.x, crop.y, crop.width, crop.height].every(x => typeof x === 'number')) {
    img = img.extract({ left: Math.round(crop.x), top: Math.round(crop.y), width: Math.round(crop.width), height: Math.round(crop.height) });
    if (crop.want_resize) img = img.resize(512, 768, { fit: 'cover' });
  }
  return img.png().toBuffer();
}
/** An uploaded file of a multipart form, as bytes. */
const formFile = async (value: unknown): Promise<Buffer | undefined> =>
  value && typeof value === 'object' && 'arrayBuffer' in value && (value as File).size > 0 ? Buffer.from(await (value as File).arrayBuffer()) : undefined;

// ST's character form (src/endpoints/characters.js), which extensions post themselves (Tavern Helper's
// createCharacter / replaceCharacter): multipart fields as charaFormatData reads them
app.post('/api/characters/create', async c => {
  const body = formFields(await c.req.parseBody({ all: true }));
  body.ch_name = sanitizeFileName(String(body.ch_name ?? ''));
  const char = await charaFormatData(body, name => library.getWorld(name));
  const name = body.file_name ? sanitizeFileName(String(body.file_name)) : library.freeCardName(String(body.ch_name));
  const upload = await formFile(body.avatar);
  const image = upload ? await avatarPng(upload, c.req.query('crop')).catch(() => undefined) : undefined;
  return c.text(await library.writeRawCard(name, char, image ?? await library.defaultAvatar()));
});
app.post('/api/characters/edit', async c => {
  const body = formFields(await c.req.parseBody({ all: true }));
  if (body.ch_name === '' || body.ch_name === undefined || body.ch_name === '.') return c.text('Error: invalid name.', 400);
  const avatar = String(body.avatar_url ?? '');
  if (!avatar || avatar !== sanitizeFileName(avatar) || !fs.existsSync(library.avatarPath(avatar))) return c.text('Bad Request', 400);
  const char = await charaFormatData(body, name => library.getWorld(name));
  char.chat = body.chat;
  char.create_date = body.create_date;
  const upload = await formFile(body.avatar);
  const image = upload ? await avatarPng(upload, c.req.query('crop')).catch(() => undefined) : undefined;
  await library.writeRawCard(avatar.replace(/\.png$/i, ''), char, image);
  return c.body(null, 200);
});

/**
 * Import a card file: PNG, JSON, YAML, CHARX or BYAF (card-import.ts, ST's importers). ST's form (`avatar`,
 * `file_type`, `preserved_name` to write over that card, `user_name`) answers { file_name } as ST does;
 * myTavern's own (`file`, its format by its extension) answers what it imported.
 */
app.post('/api/characters/import', async c => {
  const form = await c.req.parseBody();
  const stForm = form.file_type !== undefined;
  const upload = stForm ? form.avatar : form.file;
  const buf = await formFile(upload);
  if (!buf) return stForm ? c.body(null, 400) : c.json({ error: 'no file' }, 400);
  const format = stForm ? String(form.file_type) : cardFormat((upload as File).name ?? '', buf);
  const preservedName = stForm ? String(form.preserved_name ?? '') : '';
  try {
    const { avatar, character } = await importCardFile(library, buf, format, { preservedName, userName: String(form.user_name ?? '') });
    if (stForm) return c.json({ file_name: avatar.replace(/\.png$/i, '') });
    // embedded world book: ST offers to import it; the client decides
    return c.json({ avatar, name: character.name, hasBook: !!character.data.character_book?.entries?.length });
  } catch (err) {
    console.error(err);
    return stForm ? c.json({ error: true }) : c.json({ error: (err as Error).message }, 400);
  }
});

/**
 * Import a card file over an existing card: the file name and the chats stay; a JSON card keeps the
 * old picture. Saving embeds the card's linked world book as it is in the library, so a caller that
 * updates the book too saves the book first. `?backup=0`: no backup of the card it replaces.
 */
app.post('/api/characters/:avatar/import', async c => {
  const avatar = c.req.param('avatar');
  if (!fs.existsSync(library.avatarPath(avatar))) return c.json({ error: `no character "${avatar}"` }, 404);
  const card = await readImportedCard(c);
  if (!card) return c.json({ error: 'no file' }, 400);
  const character = normalizeCard(card.raw, avatar);
  const backup = c.req.query('backup') !== '0';
  await library.saveCharacter(avatar, character, { backup });
  if (card.image) await library.replaceCharacterImage(avatar, card.image, { backup });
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
  const res = await sendFile(c, library.avatarPath(c.req.param('avatar')), 'no-cache', undefined, userSalt());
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
// ST's persona picture endpoints (src/endpoints/avatars.js), which extensions call themselves (Tavern Helper's personas)
app.post('/api/avatars/get', async c => c.json(await library.listUserAvatars()));
app.post('/api/avatars/upload', async c => {
  const form = await c.req.parseBody();
  const buf = await formFile(form.avatar);
  if (!buf) return c.body(null, 400);
  const overwrite = form.overwrite_name ? String(form.overwrite_name) : '';
  if (overwrite && overwrite !== sanitizeFileName(overwrite)) return c.body(null, 400);
  try {
    const image = await avatarPng(buf, c.req.query('crop'));
    return c.json({ path: await library.saveUserAvatar(overwrite || `${Date.now()}.png`, image) });
  } catch (err) {
    console.error('Error uploading user avatar:', err);
    return c.text('Is not a valid image', 400);
  }
});
app.post('/api/avatars/delete', async c => {
  const { avatar } = await c.req.json<{ avatar?: string }>().catch(() => ({ avatar: undefined }));
  if (!avatar) return c.body(null, 400);
  if (avatar !== sanitizeFileName(avatar)) return c.body(null, 403);
  if (!fs.existsSync(library.userAvatarPath(avatar))) return c.body(null, 404);
  await library.deleteUserAvatar(avatar);
  return c.json({ result: 'ok' });
});
app.get('/api/user-avatars/:file', async c => {
  const res = await sendFile(c, library.userAvatarPath(c.req.param('file')), 'no-cache', undefined, userSalt());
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

/** Installed extensions with their manifests (the user's, then the global ones), and installing / updating / deleting them from Git. */
app.get('/api/extensions', async c => c.json(await discoverExtensions(currentUser().extensionsDir, globalExtensionsDir)));
/**
 * The folder that holds the extension `folder`: the user's, else the global one when only that has it, as ST
 * serves them. ST's `global` names the global one.
 */
const extensionsRoot = (folder: string, global = false): string => {
  const own = currentUser().extensionsDir;
  if (global) return globalExtensionsDir;
  return !fs.existsSync(path.join(own, folder)) && fs.existsSync(path.join(globalExtensionsDir, folder)) ? globalExtensionsDir : own;
};

// ---- SillyTavern server plugins: their routers answer /api/plugins/<id>/… ------------------------
// where the plugins are on this computer is for admins: the others see them by name
app.get('/api/server-plugins', c => {
  const state = serverPlugins.state();
  if (isAdmin()) return c.json(state);
  const hide = (text: string) => text.split(state.dir).join('plugins');
  return c.json({ ...state, dir: '', plugins: state.plugins.map(p => ({ ...p, ...(p.error ? { error: hide(p.error) } : {}) })) });
});
// ---- ST's secrets and image generation (/api/secrets/…, /api/sd/…, …-generate-image) ------------------
mountSTSecrets(app, () => currentUser().stSecrets, config);
app.on(['GET', 'POST'], ['/api/sd/*', '/api/openai/generate-image', '/api/openai/generate-video', '/api/google/generate-image', '/api/google/generate-video', '/api/openrouter/models/image', '/api/openrouter/image/generate'], c => {
  const { incoming, outgoing } = c.env as { incoming: import('node:http').IncomingMessage; outgoing: import('node:http').ServerResponse };
  imageGeneration(incoming as any, outgoing as any);
  return RESPONSE_ALREADY_SENT;
});
app.all('/api/plugins/*', c => {
  const { incoming, outgoing } = c.env as { incoming: import('node:http').IncomingMessage; outgoing: import('node:http').ServerResponse };
  serverPlugins.handle(incoming, outgoing);
  return RESPONSE_ALREADY_SENT;
});
// ST's `global`: into the extensions every user has, which only an admin may install (ST's check and message)
app.post('/api/extensions/install', async c => {
  const { url, branch, global } = await c.req.json<{ url?: string; branch?: string; global?: unknown }>();
  if (global && !isAdmin()) {
    console.error(`User ${currentUser().handle} does not have permission to install global extensions.`);
    return c.text('Forbidden: No permission to install global extensions.', 403);
  }
  return c.json(await installExtension(global ? globalExtensionsDir : currentUser().extensionsDir, String(url ?? ''), String(branch ?? '').trim()));
});
app.get('/api/extensions/:folder/version', async c => c.json(await extensionVersion(extensionsRoot(c.req.param('folder')), c.req.param('folder'), c.req.query('fetch') === '1')));
// ST's update check, which extensions themselves call (xiaobaix does on load): body
// { extensionName: '/LittleWhiteBox', global }, answered with ST's { currentBranchName, currentCommitHash, isUpToDate, remoteUrl }
app.post('/api/extensions/version', async c => {
  const body = await c.req.json<{ extensionName?: unknown; global?: unknown }>().catch(() => null);
  // ST's clients pass the folder with a leading slash; an empty name is a bad request, as in ST
  const raw = String(body?.extensionName ?? '').replace(/^\/+/, '').trim();
  if (!raw) return c.text('Bad Request: A valid extensionName is required in the request body.', 400);
  const folder = sanitizeFileName(raw);
  return c.json(await stExtensionVersion(extensionsRoot(folder, body?.global === true), folder));
});
/**
 * The folder ST's extension endpoints name in { extensionName, global }: ST's clients pass it with a leading
 * slash. With the folder holding it.
 */
async function stExtensionFolder(c: Context): Promise<{ folder: string; root: string; global: boolean } | null> {
  const body = await c.req.json<{ extensionName?: unknown; global?: unknown }>().catch(() => null);
  if (typeof body?.extensionName !== 'string') return null;
  const folder = sanitizeFileName(body.extensionName.replace(/^\/+/, '').trim());
  return folder ? { folder, root: extensionsRoot(folder, body.global === true), global: !!body.global } : null;
}
/**
 * ST's check before changing a global extension: only an admin may (its 403 text). A user's own extension of
 * the same name is the user's to change; one only in the global folder (extensionsRoot's fallback) is global.
 */
const globalRefusal = (c: Context, root: string, what: string): Response | null => {
  if (root !== globalExtensionsDir || isAdmin()) return null;
  console.error(`User ${currentUser().handle} does not have permission to ${what} global extensions.`);
  return c.text(`Forbidden: No permission to ${what} global extensions.`, 403);
};
/** An extension's folder as the response names it: where it is on this computer is for admins. */
const shownPath = (full: string): string => (isAdmin() ? full : path.relative(config.dataDir, full).replaceAll('\\', '/'));
const BAD_EXTENSION_NAME = 'Bad Request: A valid extensionName is required in the request body.';
// ST's update and delete (src/endpoints/extensions.js), which extensions call themselves (Tavern Helper's updateExtension)
app.post('/api/extensions/update', async c => {
  const named = await stExtensionFolder(c);
  if (!named) return c.text(BAD_EXTENSION_NAME, 400);
  const refused = globalRefusal(c, named.root, 'update');
  if (refused) return refused;
  const extensionPath = path.join(named.root, named.folder);
  if (!fs.existsSync(extensionPath)) return c.text(`Directory does not exist at ${shownPath(extensionPath)}`, 404);
  const updated = await updateExtension(named.root, named.folder);
  return c.json({ shortCommitHash: updated.commit, extensionPath: shownPath(extensionPath), isUpToDate: updated.isUpToDate, remoteUrl: updated.remoteUrl });
});
app.post('/api/extensions/delete', async c => {
  const named = await stExtensionFolder(c);
  if (!named) return c.text(BAD_EXTENSION_NAME, 400);
  const refused = globalRefusal(c, named.root, 'delete');
  if (refused) return refused;
  const extensionPath = path.join(named.root, named.folder);
  if (!fs.existsSync(extensionPath)) return c.text(`Directory does not exist at ${shownPath(extensionPath)}`, 404);
  await deleteExtension(named.root, named.folder);
  return c.text(`Extension has been deleted at ${shownPath(extensionPath)}`);
});
app.post('/api/extensions/:folder/update', async c => {
  const root = extensionsRoot(c.req.param('folder'));
  return globalRefusal(c, root, 'update') ?? c.json(await updateExtension(root, c.req.param('folder')));
});
app.delete('/api/extensions/:folder', async c => {
  const root = extensionsRoot(c.req.param('folder'));
  const refused = globalRefusal(c, root, 'delete');
  if (refused) return refused;
  await deleteExtension(root, c.req.param('folder'));
  return c.json({ ok: true });
});

app.get('/api/backgrounds', async c => c.json(await library.listBackgrounds()));
// ST's gallery endpoints, which extensions call themselves (e.g. to install the wallpapers they ship)
app.post('/api/backgrounds/all', async c => {
  const images = await library.listBackgrounds();
  return c.json({ images: images.map(filename => ({ filename, isAnimated: /\.(gif|mp4|webm)$/i.test(filename) })), config: { width: THUMB_BOX.bg[0], height: THUMB_BOX.bg[1] } });
});
app.post('/api/backgrounds/upload', async c => {
  const file = (await c.req.parseBody()).avatar; // ST's upload field name
  if (!file || typeof file === 'string' || !BACKGROUND_FILE.test(file.name)) return c.text('Bad Request', 400);
  return c.text(await library.saveBackground(file.name, Buffer.from(await file.arrayBuffer())));
});
// ST's delete ({ bg }) and rename ({ old_bg, new_bg }), answered 'ok' or 400 as ST does
app.post('/api/backgrounds/delete', async c => {
  const { bg } = await c.req.json<{ bg?: unknown }>().catch(() => ({ bg: undefined }));
  if (typeof bg !== 'string' || !bg) return c.body(null, 400);
  if (bg !== sanitizeFilenamePackage(bg)) return c.body(null, 403);
  return (await library.deleteBackground(bg)) ? c.text('ok') : c.body(null, 400);
});
app.post('/api/backgrounds/rename', async c => {
  const body = await c.req.json<{ old_bg?: unknown; new_bg?: unknown }>().catch(() => ({ old_bg: undefined, new_bg: undefined }));
  const from = sanitizeFilenamePackage(String(body.old_bg ?? '')), to = sanitizeFilenamePackage(String(body.new_bg ?? ''));
  if (!from || !to) return c.body(null, 400);
  return (await library.renameBackground(from, to)) ? c.text('ok') : c.body(null, 400);
});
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

// tagged by the file: opening a chat this browser read before and that did not change since is a 304
/**
 * A chat file's version: its time and size, which every write changes ('' when there is no file). The page
 * gets it with the chat (X-Chat-Version) and from every save, and names it when it saves a change.
 */
const chatVersion = async (file: string): Promise<string> => {
  const stat = await fsp.stat(file).catch(() => null);
  return stat ? `${stat.mtimeMs.toString(36)}-${stat.size.toString(36)}` : '';
};
const withChatVersion = async (res: Response, file: string): Promise<Response> => {
  res.headers.set('X-Chat-Version', await chatVersion(file));
  return res;
};
/**
 * Saving a change to a chat (core/json-patch.ts): { base, ops }, the operations on { header, messages } as
 * version `base` has it. Any other version on disk, or operations that do not fit, answer 409: the page then
 * sends the whole chat, as it always did.
 */
async function patchChatFile(c: Context, file: string, read: () => Promise<ChatFile>, write: (header: ChatHeader, messages: ChatMessage[]) => Promise<void>): Promise<Response> {
  const body = await c.req.json<{ base?: string; ops?: PatchOp[] }>();
  const version = await chatVersion(file);
  if (!version || body?.base !== version || !Array.isArray(body.ops)) return c.json({ error: 'another version', version }, 409);
  const chat = await read();
  let next: { header: ChatHeader; messages: ChatMessage[] };
  try {
    next = applyPatch({ header: chat.header, messages: chat.messages }, body.ops);
  } catch (err) {
    if (err instanceof PatchError) return c.json({ error: err.message, version }, 409);
    throw err;
  }
  if (!next.header || typeof next.header !== 'object' || !Array.isArray(next.messages)) return c.json({ error: 'header and messages required', version }, 409);
  await write(next.header, next.messages);
  return c.json({ ok: true, version: await chatVersion(file) });
}

app.get('/api/chats/:avatar/:file', async c => {
  const file = library.chatFile(c.req.param('avatar'), c.req.param('file'));
  return withChatVersion(await jsonFromFile(c, file, () => library.readChat(c.req.param('avatar'), c.req.param('file'))), file);
});

app.put('/api/chats/:avatar/:file', async c => {
  const body = await c.req.json<{ header: ChatHeader; messages: ChatMessage[] }>();
  if (!body?.header || !Array.isArray(body.messages)) return c.json({ error: 'header and messages required' }, 400);
  await library.writeChat(c.req.param('avatar'), c.req.param('file'), body.header, body.messages, currentUser().chatBackupDir);
  return c.json({ ok: true, version: await chatVersion(library.chatFile(c.req.param('avatar'), c.req.param('file'))) });
});

app.patch('/api/chats/:avatar/:file', c => {
  const avatar = c.req.param('avatar'), file = c.req.param('file');
  return patchChatFile(c, library.chatFile(avatar, file), () => library.readChat(avatar, file), (header, messages) => library.writeChat(avatar, file, header, messages, currentUser().chatBackupDir));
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
// Which books have folders, for the World Info tree: the page need not download every book (MB each) to draw
// its arrows. A book is read again only when its file changed. What is known is kept per user: two users may
// have books of the same name.
app.get('/api/world-folders', async c => {
  const { worldFolders } = currentUser();
  const out: Record<string, boolean> = {};
  for (const name of await library.listWorlds()) {
    const file = library.worldFile(name);
    const stat = file ? await fsp.stat(file).catch(() => null) : null;
    const stamp = stat ? `${file}:${stat.mtimeMs}:${stat.size}` : null;
    let known = stamp ? worldFolders.get(name) : undefined;
    if (!known || known.stamp !== stamp) {
      const book = await library.getWorld(name).catch(() => null);
      known = { stamp: stamp ?? '', folders: foldersOf(Object.values(book?.entries ?? {})).length > 0 };
      if (stamp) worldFolders.set(name, known);
    }
    out[name] = known.folders;
  }
  return c.json(out);
});
app.get('/api/worlds/:name', c => jsonFromFile(c, library.worldFile(c.req.param('name')), () => library.getWorld(c.req.param('name'))));
const worldDoc = (name: string, backup: boolean) => worldFile(currentUser().library, userCode(), name, backup);
/**
 * `?backup=0`: no backup of the book it replaces (a build tool installing its card again and again).
 * `?reply=version`: also the version saved, for the page's next save to be a change (versioned.ts).
 */
app.put('/api/worlds/:name', async c => {
  const name = c.req.param('name'), backup = c.req.query('backup') !== '0', book = await c.req.json();
  await library.saveWorld(name, book, { backup });
  return c.json(c.req.query('reply') === 'version' ? { ok: true, ...(await savedVersion(worldDoc(name, backup), book)) } : { ok: true });
});
/** A change to a world book (versioned.ts): `{ base, ops }`, answered `{ ok, version, fix }` or 409. */
app.patch('/api/worlds/:name', async c => patchAnswer(c, await patchDoc(worldDoc(c.req.param('name'), c.req.query('backup') !== '0'), await c.req.json().catch(() => null))));
app.post('/api/worlds/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await library.renameWorld(c.req.param('name'), name) });
});
app.delete('/api/worlds/:name', async c => {
  await library.deleteWorld(c.req.param('name'));
  return c.json({ ok: true });
});

app.get('/api/presets', async c => c.json(await library.listPresets()));
// ST's openai_settings: every chat completion preset, which extensions read and change in place. Apart from
// the bootstrap, which the first screen waits for: presets can be MB and the page needs them only after it
app.get('/api/preset-data', async c => {
  // tagged by the files' names, times and sizes (and the code that reads them): an unchanged set is a 304
  // without reading and completing every preset again
  const tag = `W/"${createHash('sha1').update(userCode()).update(await library.presetStamp()).digest('base64url')}"`;
  return taggedJson(c, async () => JSON.stringify(await library.allPresets()), tag);
});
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
const presetDoc = (name: string) => presetFile(currentUser().library, userCode(), name);
/** `?reply=version`: also the version saved, for the page's next save to be a change (versioned.ts). */
app.put('/api/presets/:name', async c => {
  const preset = await c.req.json();
  const name = await library.savePreset(c.req.param('name'), preset);
  return c.json(c.req.query('reply') === 'version' && name === c.req.param('name') ? { name, ...(await savedVersion(presetDoc(name), preset)) } : { name });
});
/** A change to a preset file (versioned.ts): `{ base, ops }`, answered `{ ok, version, fix }` or 409. */
app.patch('/api/presets/:name', async c => patchAnswer(c, await patchDoc(presetDoc(c.req.param('name')), await c.req.json().catch(() => null))));
app.post('/api/presets/:name/rename', async c => {
  const { name } = await c.req.json<{ name: string }>();
  return c.json({ name: await library.renamePreset(c.req.param('name'), name) });
});
app.delete('/api/presets/:name', async c => {
  await library.deletePreset(c.req.param('name'));
  return c.json({ ok: true });
});

// ---- settings ---------------------------------------------------------------------------

// ?keys=a,b: only those settings (a page taking in what another page saved)
app.get('/api/settings', async c => {
  const view = await settings.publicView();
  const keys = c.req.query('keys');
  return c.json(keys === undefined ? view : Object.fromEntries(keys.split(',').filter(k => k in view).map(k => [k, (view as any)[k]])));
});

// Re-importing from SillyTavern (st-import.ts): GET says what would be added and overwritten (settings.json
// only); POST, once the user confirmed, reads settings.json and secrets.json again and applies it
async function stImportPlan() {
  return planSTImport(await library.source.rawSettings(), settings.data.profiles.map(p => p.name), await library.listPresets());
}
app.get('/api/st-import', async c => {
  if (!isAdmin()) return c.json({ error: ADMINS_ONLY }, 403);
  if (!library.source.available) return c.json({ error: 'No SillyTavern data folder is configured' }, 404);
  return c.json((await stImportPlan()).preview);
});
app.post('/api/st-import', async c => {
  if (!isAdmin()) return c.json({ error: ADMINS_ONLY }, 403);
  if (!library.source.available) return c.json({ error: 'No SillyTavern data folder is configured' }, 404);
  const plan = await stImportPlan();
  const { profiles, secrets, patch } = applySTImport(plan, await library.source.rawSecrets());
  // persona pictures myTavern does not have yet (its own of the same name are kept)
  for (const persona of plan.personas) {
    try {
      const theirs = safeJoin(library.source.dir('User Avatars'), persona.avatar);
      if (fs.existsSync(theirs) && !fs.existsSync(library.userAvatarPath(persona.avatar))) await library.saveUserAvatar(persona.avatar, await fsp.readFile(theirs));
    } catch (err) {
      console.warn(`[st-import] persona picture ${persona.avatar} not copied:`, (err as Error).message);
    }
  }
  settings.addSecrets(secrets);
  settings.update({ ...patch, profiles: [...settings.data.profiles, ...profiles] });
  // the other pages read the settings again rather than saving their old copy back
  live.publish('settings', { keys: ['profiles', ...Object.keys(patch)] }, c.req.header(PAGE_HEADER));
  return c.json({ added: profiles.map(p => p.name), keys: Object.keys(secrets).length, settings: await settings.publicView() });
});

app.patch('/api/settings', async c => saveSettingsPatch(c, await c.req.json<Partial<AppSettings>>()));
/**
 * Settings of which some are saved as changes (versioned.ts applySettingChanges): `{ set, changes }`, `set`
 * whole values as PATCH /api/settings takes them, `changes` by key `{ base, ops }`. When any change does not
 * fit the value the server has, nothing is saved: 409 with those keys, and the page sends them whole.
 */
app.patch('/api/settings/changes', async c => {
  const body = await c.req.json<{ set?: Partial<AppSettings>; changes?: unknown }>().catch(() => null);
  const result = applySettingChanges(settings.data as unknown as Record<string, unknown>, body?.changes);
  if ('conflict' in result) return c.json({ error: 'another version', keys: result.conflict }, 409);
  const set = body?.set && typeof body.set === 'object' ? body.set : {};
  return saveSettingsPatch(c, { ...set, ...result.values } as Partial<AppSettings>, Object.keys(result.values));
});
/** `changed`: the settings saved as changes, of which the answer gives the hashes as now kept. */
async function saveSettingsPatch(c: Context, patch: Partial<AppSettings>, changed: string[] = []): Promise<Response> {
  delete (patch as any).version;
  delete patch.proxyPresets;
  delete patch.vectorKeyRefs;
  if (patch.profiles) {
    // keep server-side key references; the browser never sees or sets them
    patch.profiles = settings.mergeProfiles(patch.profiles);
  }
  if (patch.cacheRules !== undefined) patch.cacheRules = normalizeUserCacheRules(patch.cacheRules);
  settings.update(patch);
  if (patch.cacheRules !== undefined) currentUser().updateCacheRules();
  if (!settings.data.profiles.some(p => p.id === settings.data.activeProfile)) settings.update({ activeProfile: settings.data.profiles[0].id });
  // ?reply=profiles: the page has everything it sent; it only takes the profiles back (their key references)
  const view = await settings.publicView();
  const hashes = changed.length ? { hashes: settingHashes(settings.data as unknown as Record<string, unknown>, changed) } : {};
  return c.json(c.req.query('reply') === 'profiles' ? { profiles: view.profiles, ...hashes } : { ...view, ...hashes });
}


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

// ST's own model choices, including labels and order, rather than invented IDs.
app.get('/api/llm/catalog', c => {
  return c.json(Object.fromEntries(COMPLETION_SOURCES.map(source => [source.id, stModelCatalog[source.id === 'makersuite' ? 'google' : source.id] ?? []])));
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
  // the requesting user's log and ledger, taken now: the stream may outlast the request (a background reply)
  const user = currentUser();
  const log = user.genLog?.start({ source: meta?.source ?? 'chat', provider: profile.source ?? profile.provider, model: req.model || profile.model, profile: profile.name, messages: req.messages, tools: req.tools });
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
    void user.usageLedger.append(collector.record({
      source: str(meta?.source, 40) ?? 'chat', profileId: profile.id, profile: profile.name, provider: profile.source ?? profile.provider,
      ...(connection.service !== 'unknown' ? { service: connection.service } : {}), ...(connection.host ? { host: connection.host } : {}),
      model: req.model || profile.model, chat: str(meta?.chat), character: str(meta?.character),
    }, signal.aborted));
  }
}

/** One provider event as an OpenAI-style chunk; ST extensions rewrite exactly this shape. */
function wireChunk(ev: LLMStreamEvent): Record<string, unknown> {
  switch (ev.type) {
    case 'text':
      return { choices: [{ index: 0, delta: { content: ev.delta }, finish_reason: null }] };
    case 'reasoning':
      return { choices: [{ index: 0, delta: { reasoning_content: ev.delta }, finish_reason: null }] };
    case 'signature':
      return { choices: [{ index: 0, delta: { signature: ev.delta }, finish_reason: null }] };
    case 'tool_call':
      return { choices: [{ index: 0, delta: { tool_calls: [{ index: ev.index, ...(ev.id ? { id: ev.id } : {}) , type: 'function', function: { ...(ev.name ? { name: ev.name } : {}), ...(ev.argsDelta !== undefined ? { arguments: ev.argsDelta } : {}) } }] }, finish_reason: null }] };
    case 'image':
      return { choices: [], mytavern: { type: 'image', url: ev.url } };
    case 'usage': {
      const { type: _t, ...usage } = ev;
      return { choices: [], mytavern: { type: 'usage', ...usage } };
    }
    case 'done':
      return { choices: [], mytavern: { type: 'done', finishReason: ev.finishReason ?? 'stop' } };
    case 'error':
      // the provider's status lets the agent loop fall back to text tools on a 400/422
      return { error: { message: ev.message, ...(ev.status ? { status: ev.status } : {}) } };
  }
}

/** An ST-style chunk for callers outside myTavern's page: OpenAI's stream shape, nothing of myTavern's own. */
function plainChunk(ev: LLMStreamEvent): Record<string, unknown> | null {
  switch (ev.type) {
    case 'done':
      return { choices: [{ index: 0, delta: {}, finish_reason: ev.finishReason ?? 'stop' }] };
    case 'usage':
      return { choices: [], usage: { prompt_tokens: ev.input, completion_tokens: ev.output } };
    case 'image':
      return null;
    default:
      return wireChunk(ev);
  }
}

/**
 * Run `request` through the provider's adapter (cache rules, reasoning, post-processing), logged and
 * recorded in the usage ledger, and answer in ST's wire form: streamed as SSE chunks, or one message.
 * `own` is myTavern's page, which also gets usage, pictures and the finish reason in `mytavern` fields.
 */
/**
 * A comment line now and then while the provider is silent (a long think before the first token, or a provider
 * asked not to stream): a proxy in front, Cloudflare's tunnel above all, answers 524 after 100 s without a byte.
 * SSE readers skip comment lines. Returns what stops it.
 */
const STREAM_KEEPALIVE_MS = 20_000;
function keepStreamAlive(stream: { write(data: string): Promise<unknown> }): () => void {
  const timer = setInterval(() => void stream.write(': keepalive\n\n').catch(() => {}), STREAM_KEEPALIVE_MS);
  return () => clearInterval(timer);
}

async function runGeneration(c: Context, profile: ConnectionProfile, key: string | null, request: LLMRequest, source: { source?: string; chat?: string; character?: string }, streamed: boolean, own: boolean, job?: JobSpec): Promise<Response> {
  if (job) return runJob(c, profile, key, request, source, streamed, job);
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  const signal = controller.signal;
  const prepare = async () => withLogitBias(profile, await prepareMedia(profile, request));

  if (streamed) {
    return streamSSE(c, async stream => {
      stream.onAbort(() => controller.abort());
      const stopKeepalive = keepStreamAlive(stream);
      try {
        const prepared = await prepare();
        for await (const ev of recorded(streamFor(profile, key, prepared, signal), profile, prepared, source, signal)) {
          const chunk = own ? wireChunk(ev) : plainChunk(ev);
          if (chunk) await stream.writeSSE({ data: JSON.stringify(chunk) });
        }
      } catch (err) {
        if (!signal.aborted) await stream.writeSSE({ data: JSON.stringify({ error: { message: (err as Error).message } }) });
      } finally {
        stopKeepalive();
      }
      await stream.writeSSE({ data: '[DONE]' });
    });
  }
  const answer = new Answer();
  try {
    const prepared = await prepare();
    for await (const ev of recorded(streamFor(profile, key, prepared, signal), profile, prepared, source, signal)) {
      answer.add(ev);
      if (answer.error) return c.json({ error: answer.error }, 502);
    }
  } catch (err) {
    return c.json({ error: { message: (err as Error).message } }, 502);
  }
  return c.json(answer.body(own));
}

/** A whole answer made of a provider's events, for a request that did not ask to stream. */
class Answer {
  private content = '';
  private reasoning = '';
  private signature = '';
  private finish = 'stop';
  private calls: any[] = [];
  private images: string[] = [];
  private usage: Record<string, unknown> | undefined;
  /** the provider's error, which is the answer */
  error: { message: string; status?: number } | undefined;

  add(ev: LLMStreamEvent): void {
    if (this.error) return;
    if (ev.type === 'text') this.content += ev.delta;
    else if (ev.type === 'reasoning') this.reasoning += ev.delta;
    else if (ev.type === 'signature') this.signature += ev.delta;
    else if (ev.type === 'image') this.images.push(ev.url);
    else if (ev.type === 'usage') { const { type: _t, ...rest } = ev; this.usage = { ...this.usage, ...rest }; }
    else if (ev.type === 'done') this.finish = ev.finishReason ?? 'stop';
    else if (ev.type === 'error') this.error = { message: ev.message, ...(ev.status ? { status: ev.status } : {}) };
    else if (ev.type === 'tool_call') {
      const call = (this.calls[ev.index] ??= { id: ev.id, type: 'function', function: { name: '', arguments: '' } });
      if (ev.id) call.id = ev.id;
      call.function.name += ev.name ?? '';
      call.function.arguments += ev.argsDelta ?? '';
    }
  }

  body(own: boolean): Record<string, unknown> {
    const { content, reasoning, signature, usage, images } = this;
    const calls = this.calls.filter(Boolean);
    return {
      choices: [{ index: 0, message: { role: 'assistant', content, ...(reasoning ? { reasoning_content: reasoning } : {}), ...(signature ? { signature } : {}), ...(calls.length ? { tool_calls: calls } : {}) }, finish_reason: calls.length ? 'tool_calls' : this.finish }],
      ...(usage ? { usage: { prompt_tokens: usage.input, completion_tokens: usage.output } } : {}),
      ...(own && (usage || images.length) ? { mytavern: { ...(usage ? { usage } : {}), ...(images.length ? { images } : {}) } } : {}),
    };
  }
}

/**
 * A chat reply's step (core/generation-job.ts): the answer is received to the end and kept as a job
 * (generations.ts), whether or not the page that asked is still there; that page is sent it while it is.
 * Only its stop (POST /api/generations/:id/stop) or the job's removal ends the request early.
 */
async function runJob(c: Context, profile: ConnectionProfile, key: string | null, request: LLMRequest, source: { source?: string; chat?: string; character?: string }, streamed: boolean, spec: JobSpec): Promise<Response> {
  const controller = new AbortController();
  // the requesting user's jobs: the answer is received on after the request has gone
  const { generations } = currentUser();
  const job = generations.start(spec, controller);
  if (typeof job === 'string') return c.json({ error: { message: job, status: 409 } }, 409);
  const signal = controller.signal;
  const answer = new Answer();
  const received = (async () => {
    try {
      const prepared = await withLogitBias(profile, await prepareMedia(profile, request));
      for await (const ev of recorded(streamFor(profile, key, prepared, signal), profile, prepared, source, signal)) {
        if (!streamed) answer.add(ev);
        generations.push(job, JSON.stringify(wireChunk(ev)));
      }
    } catch (err) {
      if (!signal.aborted) {
        if (!streamed) answer.add({ type: 'error', message: (err as Error).message });
        generations.push(job, JSON.stringify({ error: { message: (err as Error).message } }));
      }
    }
    generations.end(job, signal.aborted ? 'stopped' : 'done');
  })();
  if (!streamed) {
    await received;
    return answer.error ? c.json({ error: answer.error }, 502) : c.json(answer.body(true));
  }
  return streamSSE(c, async stream => {
    const gone = stream.aborted ? Promise.resolve() : new Promise<void>(resolve => stream.onAbort(resolve));
    const stopKeepalive = keepStreamAlive(stream);
    try {
      await generations.follow(job, 0, chunk => stream.writeSSE({ data: chunk }), gone);
    } finally {
      stopKeepalive();
    }
    if (!stream.aborted) await stream.writeSSE({ data: '[DONE]' });
  });
}

/** The adapter an ST chat_completion_source goes through. */
const providerOfSource = (source: string): ConnectionProfile['provider'] =>
  source === 'claude' ? 'anthropic' : source === 'makersuite' ? 'gemini' : source === 'mock' ? 'mock' : 'openai';

/**
 * An ST-shaped request from outside myTavern's own page (an extension, a card's script, Tavern Helper's
 * raw generation): it runs as myTavern's own requests do, through the provider's adapter with the cache
 * rules, and its reply and usage are logged. The active connection's settings (headers, body extras, its
 * key) apply when the request goes to the active connection's endpoint; prompt post-processing is the
 * request's own (custom_prompt_post_processing), as in ST.
 */
async function stApiGenerate(c: Context, body: any): Promise<Response> {
  const active = findProfile();
  const source = String(body.chat_completion_source ?? (active ? sourceOf(active).id : 'custom'));
  const endpoint = source === 'mock' ? { url: '', key: null } : await resolveSTEndpoint({ ...body, chat_completion_source: source });
  if (source !== 'mock' && !endpoint.url) return c.json({ error: { message: 'no endpoint' } }, 400);
  const norm = (u: string) => u.replace(/\/+$/, '').toLowerCase();
  const same = !!active && (source === 'mock' ? active.provider === 'mock' : norm(active.baseUrl) === norm(endpoint.url));
  const profile: ConnectionProfile = {
    ...(same ? active : {}),
    id: same ? active!.id : '',
    name: same ? active!.name : 'Custom request',
    provider: providerOfSource(source),
    source,
    baseUrl: endpoint.url,
    model: String(body.model ?? (same ? active!.model : '')),
    // ST chat-completions.js: OpenRouter's routing comes in the body
    ...(source === 'openrouter' ? {
      openrouterUseFallback: !!body.use_fallback, openrouterAllowFallbacks: body.allow_fallbacks ?? true,
      openrouterProviders: Array.isArray(body.provider) ? body.provider : [], openrouterQuantizations: Array.isArray(body.quantizations) ? body.quantizations : [],
    } : {}),
  };
  const key = endpoint.key ?? (same ? await settings.resolveKey(active!) : null);
  const request = fromSTWire(body);
  // ST chat-completions.js: the request's own prompt post-processing (none when it names none), never the connection's
  if (typeof body.custom_prompt_post_processing === 'string' && body.custom_prompt_post_processing) {
    // the breakpoints fromSTWire placed come off first: messages are not merged across one, and they are placed anew
    request.messages = placeCacheBreakpoints(postProcess(request.messages.map(({ cache: _cache, cacheShort: _short, ...m }) => m), body.custom_prompt_post_processing as PostProcessing, { charName: String(body.char_name || ''), userName: String(body.user_name || '') }, true));
  }
  if (request.max_tokens === undefined && typeof body.max_completion_tokens === 'number') request.max_tokens = body.max_completion_tokens;
  if (body.enable_web_search) request.web_search = true;
  if (body.use_sysprompt === false) request.use_sysprompt = false;
  if (body.request_images) request.request_images = true;
  if (body.middleout === 'on' || body.middleout === 'off') request.middleout = body.middleout;
  return runGeneration(c, profile, key, request, { source: 'st-api' }, body.stream === true, false);
}

/**
 * myTavern's own page generation, in ST's wire form: the body may have been rewritten by an ST
 * extension patching window.fetch. A fingerprint match means nobody touched it, so the untouched
 * request (with cache hints, reasoning signatures and per-message extras) is what runs.
 */
async function stWireGenerate(c: Context, body: any): Promise<Response> {
  const meta = body?.mytavern ?? {};
  const profile = meta.useSaved ? settings.savedProfile(meta.profileId || settings.data.activeProfile) : findProfile(meta.profileId);
  if (!profile) return c.json({ error: { message: 'unknown connection profile' } }, 400);
  const key = await settings.resolveKey(profile);
  const { mytavern: _meta, chat_completion_source: _source, ...wire } = body;
  // (a page loaded before the fingerprint became a hash still sends the body's text)
  const untouched = typeof meta.fingerprint === 'string' && (wireFingerprint(wire) === meta.fingerprint || stableStringify(wire) === meta.fingerprint);
  // the page leaves out of `request` what the wire form holds exactly (slimRequest): put back before either use
  const original = restoreRequest(meta.request ?? {}, untouched ? meta.fromWire : undefined, wire);
  const request: LLMRequest = untouched ? original : fromSTWire(wire, original);
  const source = { source: meta.meta?.source ?? 'chat', chat: meta.meta?.chat, character: meta.meta?.character };
  return runGeneration(c, profile, key, request, source, wire.stream !== false, true, jobSpec(meta.job));
}

/** The job a chat reply step's request names (core/generation-job.ts), when it is one. */
function jobSpec(job: any): JobSpec | undefined {
  if (!job || typeof job !== 'object') return undefined;
  const ok = typeof job.id === 'string' && /^[\w-]{8,64}$/.test(job.id) && typeof job.chat === 'string' && job.chat
    && typeof job.page === 'string' && job.resume && typeof job.resume === 'object';
  return ok ? { id: job.id, chat: job.chat, page: job.page, resume: job.resume } : undefined;
}

app.get('/api/usage', async c => {
  const num = (v?: string) => (v && Number.isFinite(Number(v)) ? Number(v) : undefined);
  return c.json(await usageLedger.list(num(c.req.query('from')) ?? 0, num(c.req.query('to')) ?? Infinity));
});
app.delete('/api/usage', async c => {
  const before = Number(c.req.query('before'));
  return c.json({ removed: await usageLedger.clear(Number.isFinite(before) && before > 0 ? before : undefined) });
});

// the price file is the server's: everyone reads it, admins write it and see where it is
const pricingPath = () => (isAdmin() ? pricing.file : '');
app.get('/api/pricing', c => c.json({ pricing: pricing.data, path: pricingPath() }));
app.put('/api/pricing', async c => (isAdmin() ? c.json({ pricing: await pricing.save(await c.req.json()), path: pricingPath() }) : c.json({ error: ADMINS_ONLY }, 403)));
app.post('/api/pricing/reload', c => c.json({ pricing: pricing.reload(), path: pricingPath() }));
app.post('/api/pricing/sync', async c => {
  if (!isAdmin()) return c.json({ error: ADMINS_ONLY }, 403);
  try {
    return c.json({ ...(await pricing.sync(await usedModels())), path: pricingPath() });
  } catch (err) {
    return c.json({ error: (err as Error).message }, 502);
  }
});
app.post('/api/pricing/open', c => {
  if (!isAdmin()) return c.json({ error: ADMINS_ONLY }, 403);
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
  ['img/', () => path.resolve('public/img')],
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

/** An inline connection's key: its own, or that of the connection profile it names. */
async function inlineKey(c: InlineConnection): Promise<string | null> {
  const own = String(c.key ?? '').trim();
  if (own) return own;
  const profile = typeof c.keyProfile === 'string' && c.keyProfile ? settings.savedProfile(c.keyProfile) : undefined;
  return profile ? settings.resolveKey(profile) : null;
}

app.post('/api/llm/stream', async c => {
  const body = await c.req.json<{ profileId?: string; connection?: InlineConnection; request: LLMRequest; useSaved?: boolean; meta?: { source?: string; chat?: string; character?: string } }>();
  // an inline connection brings its own endpoint and key (Tavern Helper's custom_api, the context manager's own connection)
  const inline = body.connection && typeof body.connection === 'object' ? body.connection : null;
  const profile = inline ? inlineProfile(inline) : body.useSaved ? settings.savedProfile(body.profileId || settings.data.activeProfile) : findProfile(body.profileId);
  if (!profile) return c.json({ error: 'unknown connection profile' }, 400);
  const key = inline ? await inlineKey(inline) : await settings.resolveKey(profile);
  const controller = new AbortController();
  c.req.raw.signal.addEventListener('abort', () => controller.abort());
  return streamSSE(c, async stream => {
    stream.onAbort(() => controller.abort());
    const stopKeepalive = keepStreamAlive(stream);
    try {
      const request = await withLogitBias(profile, await prepareMedia(profile, body.request));
      for await (const ev of recorded(streamFor(profile, key, request, controller.signal), profile, body.request, body.meta, controller.signal)) {
        await stream.writeSSE({ data: JSON.stringify(ev) });
      }
    } catch (err) {
      if (!controller.signal.aborted) await stream.writeSSE({ data: JSON.stringify({ type: 'error', message: (err as Error).message }) });
    } finally {
      stopKeepalive();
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
    const key = await inlineKey(connection);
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

registerVectorRoutes(app, settings, config, () => currentUser().vectors);

// ---- myTavern UI (production build) ------------------------------------------------------------

if (fs.existsSync(webDir)) {
  app.get('*', async (c, next) => {
    const rel = decodeURIComponent(new URL(c.req.url).pathname);
    if (rel.startsWith('/api/')) return next();
    const full = resolveUnder(webDir, rel);
    const res = rel.startsWith('/mt-assets/') ? await sendBuiltFile(c, full, 'max-age=31536000, immutable') : await sendFile(c, full, 'no-cache');
    // a file of public/ that a build from before it lacks (the login page's stylesheet: loginPage falls back to
    // public/login.html the same way)
    return res ?? (await sendFile(c, resolveUnder(publicDir, rel), 'no-cache')) ?? next();
  });
  // an unknown API path is an error, not the app page (a page parsed as JSON hides the real problem)
  app.get('*', c => (c.req.path.startsWith('/api/') ? c.json({ error: `unknown API ${c.req.path}` }, 404) : c.html(fs.readFileSync(path.join(webDir, 'index.html'), 'utf8'))));
}

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, info => {
  // the headless browser's pages open the app where it listens (a wildcard host is reached on loopback)
  browser.setBase(`http://${['0.0.0.0', '::', ''].includes(config.host) ? '127.0.0.1' : config.host.includes(':') ? `[${config.host}]` : config.host}:${info.port}`);
  console.log(`myTavern server on http://${config.host}:${info.port}${config.auth ? ' (password required)' : ''}`);
  console.log(`myTavern data: ${defaultUser.root}`);
  if (defaultUser.library.source.available) console.log(`SillyTavern characters, world books and presets (read-only): ${config.stDataDir}`);
  console.log(`Generation log: ${config.logGenerations}${config.logGenerations === 'off' ? '' : `, full prompts in ${defaultUser.genLogDir}`} (logGenerations in config.json: summary / full / off)`);
});
if (config.enableServerPlugins) {
  // ST's exitProcess: the plugins' exit functions run before the process ends
  let exiting = false;
  const exitProcess = async () => {
    if (exiting) return;
    exiting = true;
    await serverPlugins.exit();
    process.exit();
  };
  process.on('SIGINT', exitProcess);
  process.on('SIGTERM', exitProcess);
}
attachPreviewSockets(server as Server, previewOptions);
server.on('error', (err: NodeJS.ErrnoException) => {
  console.error(err.code === 'EADDRINUSE'
    ? `Port ${config.port} is already in use - is myTavern already running? Close it or change "port" in config.json.`
    : `[server] ${err.message}`);
  process.exit(1);
});
