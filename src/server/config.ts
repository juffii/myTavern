import fs from 'node:fs';
import path from 'node:path';

export interface ServerConfig {
  allowKeysExposure?: boolean;
  port: number;
  host: string;
  /** SillyTavern user data directory, e.g. D:/SillyTavern/data/default-user */
  stDataDir: string;
  /** SillyTavern installation root (contains public/); its stylesheets, fonts and libraries are served to the UI */
  stRootDir: string;
  /** myTavern's own data (settings, backups) */
  dataDir: string;
  /** write chats back into the ST directory (otherwise into dataDir/chats) */
  writeToST: boolean;
}

const ROOT = process.cwd();
const CONFIG_PATH = path.join(ROOT, 'config.json');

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

const isSTRoot = (dir: string) => !!dir && fs.existsSync(path.join(dir, 'public', 'style.css'));

/** `<root>/data/<user>` → `<root>`; also tries the usual install locations. */
function detectSTRoot(dataDir: string): string {
  const candidates = [
    dataDir && path.resolve(dataDir, '..', '..'),
    dataDir && path.resolve(dataDir, '..'),
    'D:/sillytavern/SillyTavern',
    'D:/SillyTavern',
    'C:/SillyTavern',
    path.join(ROOT, '..', 'SillyTavern'),
  ].filter(Boolean) as string[];
  for (const c of candidates) if (isSTRoot(c)) return path.resolve(c);
  return '';
}

export function loadConfig(): ServerConfig {
  let file: Partial<ServerConfig> = {};
  if (fs.existsSync(CONFIG_PATH)) {
    try {
      file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    } catch (err) {
      console.error('[config] config.json is not valid JSON, using defaults', err);
    }
  }
  const stDataDir = process.env.ST_DATA_DIR || file.stDataDir || detectSTDir();
  const stRootDir = process.env.ST_ROOT_DIR || (isSTRoot(file.stRootDir ?? '') ? file.stRootDir! : detectSTRoot(stDataDir));
  const cfg: ServerConfig = {
    allowKeysExposure: file.allowKeysExposure ?? false,
    port: Number(process.env.MYTAVERN_PORT ?? file.port ?? 8100),
    host: file.host ?? '127.0.0.1',
    stDataDir,
    stRootDir,
    dataDir: path.resolve(ROOT, process.env.MYTAVERN_DATA_DIR || file.dataDir || 'data'),
    writeToST: file.writeToST ?? true,
  };
  if (!fs.existsSync(CONFIG_PATH) && !process.env.ST_DATA_DIR) {
    fs.writeFileSync(CONFIG_PATH, JSON.stringify({ ...cfg, dataDir: 'data' }, null, 2));
  }
  fs.mkdirSync(cfg.dataDir, { recursive: true });
  return cfg;
}
