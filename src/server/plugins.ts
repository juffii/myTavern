/**
 * SillyTavern server plugins, loaded the way ST's `src/plugin-loader.js` loads them: every file or
 * folder in the plugins directory (`data/plugins`) is a module exporting `info` ({ id, name,
 * description }), `init(router)` and optionally `exit()`; a folder is entered through its
 * package.json `main`, else index.js / index.cjs / index.mjs. `init` gets a real express Router whose
 * routes are served under `/api/plugins/<id>`, behind ST's own body parsers (JSON and urlencoded,
 * 500 MB) and with ST's `request.user` ({ profile, directories }) of the requesting user. Loading
 * needs `enableServerPlugins` in config.json (off by default, as in ST); with
 * `enableServerPluginsAutoUpdate` (on by default) Git clones are pulled before loading.
 *
 * myTavern's server is Hono, so the requests under `/api/plugins/` are handed, untouched, to one
 * express app that holds every plugin router (`handlePluginRequest`).
 */
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';
import { execFile } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import express from 'express';
import type { PluginStatus, PluginsState } from '../core/st/extensions';

export type { PluginStatus, PluginsState };

/** ST's USER_DIRECTORY_TEMPLATE (src/constants.js). */
export const USER_DIRECTORY_TEMPLATE = Object.freeze({
  root: '',
  thumbnails: 'thumbnails',
  thumbnailsBg: 'thumbnails/bg',
  thumbnailsAvatar: 'thumbnails/avatar',
  thumbnailsPersona: 'thumbnails/persona',
  worlds: 'worlds',
  user: 'user',
  avatars: 'User Avatars',
  userImages: 'user/images',
  groups: 'groups',
  groupChats: 'group chats',
  chats: 'chats',
  characters: 'characters',
  backgrounds: 'backgrounds',
  novelAI_Settings: 'NovelAI Settings',
  koboldAI_Settings: 'KoboldAI Settings',
  openAI_Settings: 'OpenAI Settings',
  textGen_Settings: 'TextGen Settings',
  themes: 'themes',
  movingUI: 'movingUI',
  extensions: 'extensions',
  instruct: 'instruct',
  context: 'context',
  quickreplies: 'QuickReplies',
  assets: 'assets',
  comfyWorkflows: 'user/workflows',
  files: 'user/files',
  vectors: 'vectors',
  backups: 'backups',
  sysprompt: 'sysprompt',
  reasoning: 'reasoning',
});
export type UserDirectories = Record<keyof typeof USER_DIRECTORY_TEMPLATE, string>;

/** ST's DEFAULT_USER (src/constants.js), the user every request has while accounts are off. */
export const DEFAULT_USER = Object.freeze({ handle: 'default-user', name: 'User', created: Date.now(), password: '', admin: true, enabled: true, salt: '' });

/** ST's `getUserDirectories`: a user's folder (`data/<handle>`) is an ST user directory. */
export function userDirectories(userRoot: string): UserDirectories {
  const dirs = {} as UserDirectories;
  for (const [key, rel] of Object.entries(USER_DIRECTORY_TEMPLATE)) dirs[key as keyof UserDirectories] = path.join(userRoot, rel);
  return dirs;
}

/** ST's `request.user`: the user's profile and directories. */
export interface STRequestUser {
  profile: { handle: string; name: string; admin?: boolean; [key: string]: unknown };
  directories: UserDirectories;
}

const isCommonJS = (file: string) => path.extname(file) === '.js' || path.extname(file) === '.cjs';
const isESModule = (file: string) => path.extname(file) === '.mjs';
const isValidPluginID = (id: string) => /^[a-z0-9_-]+$/.test(id);

function git(args: string[], cwd: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile('git', args, { cwd, timeout: 5 * 60_000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } }, (err, stdout, stderr) => {
      if (err) reject(Object.assign(new Error(String(stderr || err.message).trim()), { code: (err as NodeJS.ErrnoException).code }));
      else resolve(String(stdout).trim());
    });
  });
}

export class ServerPlugins {
  readonly app = express();
  private readonly loaded = new Map<string, unknown>();
  private readonly exitHooks: Array<() => unknown> = [];
  private readonly statuses: PluginStatus[] = [];

  constructor(
    readonly dir: string,
    /** `user`: the requesting user, read as the request comes in */
    private readonly options: { enabled: boolean; autoUpdate: boolean; user: () => STRequestUser },
  ) {
    // ST's global middleware in front of every route: setUserDataMiddleware and the body parsers. The user is
    // set first, while the request is still in the call that hands it over: a parser's callback comes from
    // the socket, where the server no longer knows whose request it is
    this.app.disable('x-powered-by');
    this.app.use((req, _res, next) => {
      (req as any).user = options.user();
      next();
    });
    this.app.use(express.json({ limit: '500mb' }));
    this.app.use(express.urlencoded({ extended: true, limit: '500mb' }));
  }

  state(): PluginsState {
    return { enabled: this.options.enabled, dir: this.dir, plugins: this.statuses.map(s => ({ ...s })) };
  }

  /**
   * ST's `loadPlugins`: nothing when disabled, the directory is missing or empty. The directory is made
   * first, with the package.json ST ships in its plugins folder (`"type": "commonjs"`), so a plugin's .js
   * file is CommonJS there as in ST, not an ES module like the rest of myTavern.
   */
  async load(): Promise<void> {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const pkg = path.join(this.dir, 'package.json');
      if (!fs.existsSync(pkg)) fs.writeFileSync(pkg, `${JSON.stringify({ name: 'sillytavern-plugins', type: 'commonjs' }, null, 4)}\n`);
      if (!this.options.enabled) return;
      if (!fs.existsSync(this.dir)) return;
      const files = fs.readdirSync(this.dir);
      if (files.length === 0) return;
      await this.update();
      for (const file of files) {
        const full = path.join(this.dir, file);
        if (fs.statSync(full).isDirectory()) {
          await this.loadFromDirectory(full);
          continue;
        }
        if (!isCommonJS(file) && !isESModule(file)) continue;
        await this.loadFromFile(full);
      }
      if (this.loaded.size > 0) {
        console.log(`${this.loaded.size} server plugin(s) are currently loaded. Make sure you know exactly what they do, and only install plugins from trusted sources!`);
      }
    } catch (error) {
      console.error('Plugin loading failed.', error);
    }
  }

  /** ST's cleanup: every plugin's `exit` at once. */
  async exit(): Promise<void> {
    await Promise.all(this.exitHooks.map(async fn => {
      try { await fn(); } catch (error) { console.error('Plugin exit failed', error); }
    }));
  }

  /** Serves a request under /api/plugins/ with the plugin routers (as `app.use` in ST would). */
  handle(req: IncomingMessage, res: ServerResponse): void {
    this.app(req as any, res as any);
  }

  private status(file: string): PluginStatus {
    const rel = path.relative(this.dir, file).split(path.sep)[0];
    let s = this.statuses.find(x => x.file === rel);
    if (!s) this.statuses.push(s = { file: rel, loaded: false });
    return s;
  }

  private fail(file: string, message: string): false {
    console.error(message);
    const s = this.status(file);
    if (!s.loaded) s.error = message;
    return false;
  }

  private async loadFromDirectory(dir: string): Promise<void> {
    const files = fs.readdirSync(dir);
    if (files.length === 0) return;
    const packageJson = path.join(dir, 'package.json');
    if (fs.existsSync(packageJson)) {
      if (await this.loadFromPackage(packageJson)) return;
    }
    for (const name of ['index.js', 'index.cjs', 'index.mjs']) {
      const file = path.join(dir, name);
      if (fs.existsSync(file)) {
        if (await this.loadFromFile(file)) return;
      }
    }
    const s = this.status(dir);
    if (!s.loaded && !s.error) s.error = 'No entry file (package.json "main", index.js, index.cjs or index.mjs)';
  }

  private async loadFromPackage(packageJsonPath: string): Promise<boolean> {
    try {
      const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, 'utf8'));
      if (packageJson.main) return await this.loadFromFile(path.join(path.dirname(packageJsonPath), packageJson.main));
    } catch (error) {
      return this.fail(packageJsonPath, `Failed to load plugin from ${packageJsonPath}: ${error}`);
    }
    return false;
  }

  private async loadFromFile(file: string): Promise<boolean> {
    try {
      const plugin = await import(url.pathToFileURL(file).toString());
      console.log(`Initializing plugin from ${file}`);
      return await this.initPlugin(file, plugin);
    } catch (error) {
      return this.fail(file, `Failed to load plugin from ${file}: ${error}`);
    }
  }

  private async initPlugin(file: string, plugin: any): Promise<boolean> {
    const info = plugin.info || plugin.default?.info;
    if (typeof info !== 'object' || !info) return this.fail(file, 'Failed to load plugin module; plugin info not found');
    for (const field of ['id', 'name', 'description']) {
      if (typeof info[field] !== 'string') return this.fail(file, `Failed to load plugin module; plugin info missing field '${field}'`);
    }
    const init = plugin.init || plugin.default?.init;
    if (typeof init !== 'function') return this.fail(file, 'Failed to load plugin module; no init function');
    const { id } = info;
    if (!isValidPluginID(id)) return this.fail(file, `Failed to load plugin module; invalid plugin ID '${id}'`);
    if (this.loaded.has(id)) return this.fail(file, `Failed to load plugin module; plugin ID '${id}' is already in use`);

    // the plugin registers its API routes under /api/plugins/[plugin ID] through a router
    const router = express.Router();
    await init(router);
    this.loaded.set(id, plugin);
    const routes = router.stack.length > 0;
    if (routes) this.app.use(`/api/plugins/${id}`, router);
    const exit = plugin.exit || plugin.default?.exit;
    if (typeof exit === 'function') this.exitHooks.push(exit);
    const s = this.status(file);
    Object.assign(s, { id, name: info.name, description: info.description, loaded: true, routes });
    delete s.error;
    return true;
  }

  /** ST's `updatePlugins`: `git pull` in each plugin folder that is a Git clone behind its upstream. */
  private async update(): Promise<void> {
    if (!this.options.autoUpdate) return;
    const directories = fs.readdirSync(this.dir)
      .filter(file => !file.startsWith('.'))
      .filter(file => fs.statSync(path.join(this.dir, file)).isDirectory());
    if (directories.length === 0) return;
    console.log('Auto-updating server plugins... Set enableServerPluginsAutoUpdate: false in config.json to disable this feature.');
    try {
      await git(['--version'], this.dir);
    } catch {
      console.error('Git is not installed. Please install Git to enable auto-updating of server plugins.');
      return;
    }
    let pluginsToUpdate = 0;
    for (const directory of directories) {
      const pluginPath = path.join(this.dir, directory);
      try {
        // only the root of a repository (ST: CheckRepoActions.IS_REPO_ROOT)
        const top = await git(['rev-parse', '--show-toplevel'], pluginPath).catch(() => '');
        if (!top || path.resolve(top).toLowerCase() !== path.resolve(pluginPath).toLowerCase()) continue;
        await git(['fetch'], pluginPath);
        const commitHash = await git(['rev-parse', 'HEAD'], pluginPath);
        const trackingBranch = await git(['rev-parse', '--abbrev-ref', '@{u}'], pluginPath);
        const behind = Number(await git(['rev-list', '--count', `${commitHash}..${trackingBranch}`], pluginPath));
        if (!behind) continue;
        pluginsToUpdate++;
        await git(['pull'], pluginPath);
        const latestCommit = await git(['rev-parse', 'HEAD'], pluginPath);
        console.log(`Plugin ${directory} updated to commit ${latestCommit}`);
      } catch (error) {
        console.error(`Failed to update plugin ${directory}: ${(error as Error).message}`);
      }
    }
    if (pluginsToUpdate === 0) console.log('All plugins are up to date.');
  }
}
