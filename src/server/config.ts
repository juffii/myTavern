import fs from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  allowKeysExposure?: boolean;
  /**
   * let AI tools run commands on this computer (each asks the user first unless the permission mode is
   * bypass); off by default: any script in the page, a card's included, can reach the server. With user
   * accounts it is for admins only, as are the files and previews outside a user's own tool folders
   */
  allowShell: boolean;
  /** the shell commands run in; default bash (Git Bash on Windows), else PowerShell / sh */
  shellPath?: string;
  port: number;
  host: string;
  /**
   * password for the whole UI and API (HTTP basic auth, ST's basicAuthMode); a host that is not loopback needs
   * it or user accounts
   */
  auth?: { username: string; password: string };
  /**
   * optional SillyTavern user data directory, e.g. D:/SillyTavern/data/default-user: its characters,
   * world books and presets show in myTavern read-only
   */
  stDataDir: string;
  /** the data folder: each user's folder (default-user, an ST user directory) and what the server shares (caches, plugins) */
  dataDir: string;
  /**
   * terminal log of generations: summary = one line each, with the full prompt and response in the
   * user's logs/generations; full = the prompt and response in the terminal too; off = nothing
   */
  logGenerations: 'summary' | 'full' | 'off';
  /**
   * load SillyTavern server plugins from dataDir/plugins (ST's config.yaml key, off by default as there):
   * a plugin is any Node code, run with this server's rights
   */
  enableServerPlugins: boolean;
  /** pull Git-cloned server plugins before loading them (ST's key, on by default) */
  enableServerPluginsAutoUpdate: boolean;
  /**
   * ST's config.yaml `performance` keys. lazyLoadCharacters: the character list holds each card's list fields
   * only (ST's shallow characters) and the page reads a card in full when it opens it; off by default as in ST
   */
  performance: {
    lazyLoadCharacters: boolean;
    /**
     * ST's requestCompression: the page gzips the large bodies it saves (its settings) when they are between the
     * two sizes, written as in ST (`256kb`, `8mb`; 0 for no upper limit), and sends them as they are when the
     * compression takes longer than `timeout` milliseconds; off by default as in ST
     */
    requestCompression: { enabled: boolean; minPayloadSize: string | number; maxPayloadSize: string | number; timeout: number };
  };
  /**
   * ST's browserLaunch keys (browser-launch.ts): a server started by Start.bat or start.sh opens the app in a
   * browser once it listens. browser: 'default' or 'firefox', 'chrome', 'edge', 'brave'; hostname: 'auto' (the
   * address the server listens on, loopback for a wildcard) or the name to open; port: below 0 the server's own
   */
  browserLaunch: { enabled: boolean; browser: string; hostname: string; port: number };
  /**
   * ST's config.yaml `extensions` keys. autoUpdate: when the SillyTavern version myTavern follows changes (as an
   * ST update changes ST's), the page updates the enabled third-party extensions whose manifest has `auto_update`
   * from Git before loading them; on by default as in ST
   */
  extensions: {
    autoUpdate: boolean;
    /**
     * seconds a browser keeps the files of third-party extensions without asking the server again (after that it
     * still shows what it kept for a day while it asks in the background); 0: it asks at every load, as ST's does
     */
    cacheSeconds: number;
  };
  /**
   * ST's user accounts (config.yaml enableUserAccounts, off by default as there): each user signs in and has a
   * folder of its own, data/<handle>; off, every request is the default user's, as before accounts
   */
  enableUserAccounts: boolean;
  /**
   * ST's enableCorsProxy: `/proxy/<address>` hands a page's request to another site on to it, for extensions that
   * read sites which do not allow requests from other pages; off by default
   */
  enableCorsProxy: boolean;
  /** ST's enableDiscreetLogin: the login page does not list the users */
  enableDiscreetLogin: boolean;
  /**
   * ST's sessionTimeout, in seconds: a session ends that long after its last use; 0 ends it with the browser
   * session; negative never (400 days, the longest a cookie lives)
   */
  sessionTimeout: number;
  /** ST's perUserBasicAuth: with `auth` and accounts on, the basic-auth login is a user's handle and password */
  perUserBasicAuth: boolean;
  /**
   * ST's sso keys: sign in the user a trusted proxy names (Authelia's Remote-User, Authentik's
   * X-Authentik-Username); only requests from `trustedProxies` (IPs or CIDR, ['*'] for any) are believed
   */
  sso: { autheliaAuth: boolean; authentikAuth: boolean; trustedProxies: string[] };
  /** ST's rateLimiting keys: failed attempts per IP before 429 (0 = no limit) */
  rateLimiting: {
    preferRealIpHeader: boolean;
    basicAuthMaxAttempts: number;
    accountsLoginMaxAttempts: number;
    accountsRecoverMaxAttempts: number;
    accountsResetMaxAttempts: number;
  };
  /** ST's backups keys. allowFullDataBackup: a user may download a zip of its whole folder */
  backups: { allowFullDataBackup: boolean };
  /**
   * ST's privateAddressWhitelist keys (private-address.ts): with `enabled`, the server's own requests to a private
   * address (loopback, private networks, link-local) are refused unless it is in `allowedRanges` (IPs, CIDR or
   * wildcards; ST's default allows loopback); `allowUnresolvedHosts` lets a name that cannot be looked up through.
   * With accounts on, a user who is not an admin goes through the filter even when it is off.
   */
  privateAddressWhitelist: PrivateAddressWhitelist;
  /**
   * backup sync (src/server/sync). allowPrivateAddressesForUsers: with accounts on, users who are not admins may
   * sync with private and loopback addresses too (off: only admins may)
   */
  sync: { allowPrivateAddressesForUsers: boolean };
  /**
   * ST's whitelistImportDomains: the hosts ST's asset downloads (/api/assets/download) may fetch from; ST's
   * default list
   */
  whitelistImportDomains: string[];
}

export interface PrivateAddressWhitelist {
  enabled: boolean;
  allowUnresolvedHosts: boolean;
  log: { blockedRequests: boolean; allowedRequests: boolean };
  allowedRanges: string[];
}

/** A number from config.json, or the default when it is missing or not a number. */
const num = (value: unknown, fallback: number): number => (typeof value === 'number' && Number.isFinite(value) ? value : fallback);
/** An on/off override from the environment ('1' / '0'), else config.json's value, else the default. */
const flag = (env: string | undefined, value: unknown, fallback: boolean): boolean => (env === '1' ? true : env === '0' ? false : typeof value === 'boolean' ? value : fallback);

const ROOT = process.cwd();
// MYTAVERN_CONFIG: the config file elsewhere (a container keeps it on a volume)
const CONFIG_PATH = process.env.MYTAVERN_CONFIG ? path.resolve(ROOT, process.env.MYTAVERN_CONFIG) : path.join(ROOT, 'config.json');

const CANDIDATES = [
  process.env.ST_DATA_DIR,
  'D:/sillytavern/SillyTavern/data/default-user',
  'D:/SillyTavern/data/default-user',
  'C:/SillyTavern/data/default-user',
  path.join(ROOT, '..', 'SillyTavern', 'data', 'default-user'),
].filter(Boolean) as string[];

function detectSTDir(): string {
  for (const c of CANDIDATES) {
    if (fs.existsSync(path.join(c, 'characters'))) return path.resolve(c);
  }
  return '';
}

/** The server's options, from `configPath` (config.json; tests read their own) and the environment. */
export function loadConfig(configPath = CONFIG_PATH): ServerConfig {
  let file: Partial<ServerConfig> = {};
  if (fs.existsSync(configPath)) {
    try {
      file = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (err) {
      console.error('[config] config.json is not valid JSON, using defaults', err);
    }
  }
  const stDataDir = process.env.ST_DATA_DIR || file.stDataDir || detectSTDir();
  // MYTAVERN_USERNAME / MYTAVERN_PASSWORD: the password from the environment (a container's), over config.json's
  const auth = process.env.MYTAVERN_PASSWORD
    ? { username: process.env.MYTAVERN_USERNAME ?? '', password: process.env.MYTAVERN_PASSWORD }
    : file.auth?.password ? { username: String(file.auth.username ?? ''), password: String(file.auth.password) } : undefined;
  const cfg: ServerConfig = {
    allowKeysExposure: file.allowKeysExposure ?? false,
    // MYTAVERN_ALLOW_SHELL=1: the browser tests turn it on for their own server
    allowShell: process.env.MYTAVERN_ALLOW_SHELL === '1' || file.allowShell === true,
    ...(file.shellPath ? { shellPath: String(file.shellPath) } : {}),
    port: Number(process.env.MYTAVERN_PORT ?? file.port ?? 8100),
    // MYTAVERN_HOST: a container listens on 0.0.0.0 and publishes the port itself
    host: process.env.MYTAVERN_HOST || file.host || '127.0.0.1',
    // MYTAVERN_AUTH=off: the browser tests start their own local server
    ...(auth && process.env.MYTAVERN_AUTH !== 'off' ? { auth } : {}),
    stDataDir,
    dataDir: path.resolve(ROOT, process.env.MYTAVERN_DATA_DIR || file.dataDir || 'data'),
    logGenerations: (['summary', 'full', 'off'] as const).find(v => v === (process.env.MYTAVERN_LOG ?? file.logGenerations)) ?? 'summary',
    // MYTAVERN_SERVER_PLUGINS=1: the browser tests turn plugins on for their own server
    enableServerPlugins: process.env.MYTAVERN_SERVER_PLUGINS === '1' || file.enableServerPlugins === true,
    enableServerPluginsAutoUpdate: file.enableServerPluginsAutoUpdate !== false,
    // MYTAVERN_LAZY_CHARACTERS=1 / 0: a browser test picks the mode of its own server whatever config.json says
    performance: {
      lazyLoadCharacters: process.env.MYTAVERN_LAZY_CHARACTERS ? process.env.MYTAVERN_LAZY_CHARACTERS === '1' : file.performance?.lazyLoadCharacters === true,
      requestCompression: {
        enabled: flag(process.env.MYTAVERN_REQUEST_COMPRESSION, file.performance?.requestCompression?.enabled, false),
        minPayloadSize: file.performance?.requestCompression?.minPayloadSize ?? '256kb',
        maxPayloadSize: file.performance?.requestCompression?.maxPayloadSize ?? '8mb',
        timeout: num(file.performance?.requestCompression?.timeout, 4000),
      },
    },
    // MYTAVERN_BROWSER_LAUNCH=1 / 0 over config.json's browserLaunch.enabled
    browserLaunch: {
      enabled: flag(process.env.MYTAVERN_BROWSER_LAUNCH, file.browserLaunch?.enabled, true),
      browser: String(file.browserLaunch?.browser || 'default'),
      hostname: String(file.browserLaunch?.hostname || 'auto'),
      port: num(file.browserLaunch?.port, -1),
    },
    extensions: {
      autoUpdate: file.extensions?.autoUpdate !== false,
      cacheSeconds: Math.max(0, Math.floor(num(process.env.MYTAVERN_EXTENSION_CACHE ? Number(process.env.MYTAVERN_EXTENSION_CACHE) : file.extensions?.cacheSeconds, 600))),
    },
    // MYTAVERN_ACCOUNTS=1 / 0, MYTAVERN_DISCREET_LOGIN, MYTAVERN_PER_USER_BASIC_AUTH, MYTAVERN_SESSION_TIMEOUT: a test
    // server picks its own whatever config.json says
    enableUserAccounts: flag(process.env.MYTAVERN_ACCOUNTS, file.enableUserAccounts, false),
    enableDiscreetLogin: flag(process.env.MYTAVERN_DISCREET_LOGIN, file.enableDiscreetLogin, false),
    enableCorsProxy: flag(process.env.MYTAVERN_CORS_PROXY, file.enableCorsProxy, false),
    sessionTimeout: num(process.env.MYTAVERN_SESSION_TIMEOUT ? Number(process.env.MYTAVERN_SESSION_TIMEOUT) : file.sessionTimeout, -1),
    perUserBasicAuth: flag(process.env.MYTAVERN_PER_USER_BASIC_AUTH, file.perUserBasicAuth, false),
    sso: {
      autheliaAuth: file.sso?.autheliaAuth === true,
      authentikAuth: file.sso?.authentikAuth === true,
      trustedProxies: Array.isArray(file.sso?.trustedProxies) ? file.sso.trustedProxies.map(String) : ['::1', '127.0.0.1'],
    },
    rateLimiting: {
      preferRealIpHeader: file.rateLimiting?.preferRealIpHeader === true,
      basicAuthMaxAttempts: num(file.rateLimiting?.basicAuthMaxAttempts, 5),
      accountsLoginMaxAttempts: num(file.rateLimiting?.accountsLoginMaxAttempts, 5),
      accountsRecoverMaxAttempts: num(file.rateLimiting?.accountsRecoverMaxAttempts, 5),
      accountsResetMaxAttempts: num(file.rateLimiting?.accountsResetMaxAttempts, 5),
    },
    backups: { allowFullDataBackup: file.backups?.allowFullDataBackup !== false },
    // ST's defaults: off, unresolved names refused, blocked requests logged, loopback allowed
    privateAddressWhitelist: {
      enabled: file.privateAddressWhitelist?.enabled === true,
      allowUnresolvedHosts: file.privateAddressWhitelist?.allowUnresolvedHosts === true,
      log: {
        blockedRequests: file.privateAddressWhitelist?.log?.blockedRequests !== false,
        allowedRequests: file.privateAddressWhitelist?.log?.allowedRequests === true,
      },
      allowedRanges: Array.isArray(file.privateAddressWhitelist?.allowedRanges) ? file.privateAddressWhitelist.allowedRanges.map(String) : ['127.0.0.0/8', '::1/128'],
    },
    sync: { allowPrivateAddressesForUsers: file.sync?.allowPrivateAddressesForUsers === true },
    whitelistImportDomains: Array.isArray(file.whitelistImportDomains) ? file.whitelistImportDomains.map(String) : ['localhost', 'cdn.discordapp.com', 'files.catbox.moe', 'raw.githubusercontent.com'],
  };
  if (!fs.existsSync(configPath) && !process.env.ST_DATA_DIR) {
    // what the environment set for this run (the host, the password, the data folder) stays out of the file
    const { auth: _auth, ...written } = cfg;
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, JSON.stringify({ ...written, host: file.host || '127.0.0.1', dataDir: 'data' }, null, 2));
  }
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  return cfg;
}
