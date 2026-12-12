/**
 * What apps may do (web/st/permissions.ts). While an AI tool call runs, what it asks of the app is
 * counted to the app that registered the tool (a character card's scripts, an extension): reading or
 * changing a world book, preset or character card, running a slash command, changing or deleting the
 * chat's messages, files and commands on this computer, the web. An app keeps what the user always allows
 * it, in the settings; anything else waits for the user to allow it (for this reply, or always for the app)
 * or deny it, and a denied access fails with a message the model reads. How an app asks beyond that (its
 * own modes and rules) is its own policy.
 */
import type { PermissionAccess, PermissionKind, PermissionTarget } from '../st/types';

export type { PermissionAccess as Access, PermissionKind, PermissionTarget };
/** the shell: running a command on this computer (one grant covers every command) */
export const SHELL: PermissionTarget = { kind: 'shell', name: '' };

/** Whether the folder or file `path` is `folder` or under it (slash paths; a drive letter compares without case). */
export function isWithinFolder(path: string, folder: string): boolean {
  const norm = (s: string) => {
    const t = s.replaceAll('\\', '/').replace(/\/+$/, '');
    return /^[a-zA-Z]:/.test(t) ? t.toLowerCase() : t;
  };
  const a = norm(path), b = norm(folder);
  return !!b && (a === b || a.startsWith(`${b}/`));
}

/**
 * Access an app is always allowed. `name` '*' covers every one of the kind (every lorebook, any site, any
 * folder), `kind` '*' every kind, `access` '*' every access: all three, full trust.
 */
export interface Grant { kind: PermissionKind | '*'; name: string; access: PermissionAccess | '*' }

/** An app's entry in the settings (`appPermissions`): its name when last seen, and its grants. */
export interface AppPermissions { name: string; grants: Grant[] }

/** the chat's own messages */
export const CHAT_MESSAGES: PermissionTarget = { kind: 'messages', name: '' };
/** every access of every kind */
export const FULL_ACCESS: Grant = { kind: '*', name: '*', access: '*' };

const same = (a: Pick<Grant, 'kind' | 'name'>, b: Pick<Grant, 'kind' | 'name'>) => a.kind === b.kind && a.name === b.name;
/** Whether `has` covers `wants`: changing a book, preset or card includes reading it. */
export const includes = (has: PermissionAccess | '*', wants: PermissionAccess) => has === '*' || has === wants || (has === 'write' && wants === 'read');

/** a grant for a folder covers everything under it; '*' every name, or every kind */
function covers(g: Grant, target: PermissionTarget): boolean {
  if (g.kind !== '*' && g.kind !== target.kind) return false;
  if (g.name === '*') return true;
  return target.kind === 'files' ? isWithinFolder(target.name, g.name) : g.name === target.name;
}

export function isGranted(grants: Grant[] | undefined, target: PermissionTarget, access: PermissionAccess): boolean {
  return !!grants?.some(g => covers(g, target) && includes(g.access, access));
}

/** `grants` with `access` to `target` added (name '*': all of the kind); one that the new one includes goes. */
export function addGrant(grants: Grant[] = [], target: Pick<Grant, 'kind' | 'name'>, access: PermissionAccess): Grant[] {
  const grant: Grant = { kind: target.kind, name: target.name, access };
  const wider = (a: Grant, b: Grant) => (a.kind === '*' || a.kind === b.kind) && (a.name === '*' || same(a, b) || (a.kind === 'files' && b.kind === 'files' && isWithinFolder(b.name, a.name))) && (a.access === '*' || a.access === b.access || (a.access === 'write' && b.access === 'read'));
  if (grants.some(g => wider(g, grant))) return grants;
  return [...grants.filter(g => !wider(grant, g)), grant];
}

export const KIND_NAMES: Record<PermissionKind, string> = { world: 'lorebook', preset: 'preset', character: 'character card', command: 'slash command', messages: 'messages', shell: 'shell', web: 'website', plugin: 'server plugin', files: 'folder' };

/** searching the web (one grant covers every search) */
export const WEB_SEARCH: PermissionTarget = { kind: 'web', name: '' };

/** What the access is, for the model: "change the lorebook "Dragons"". */
export function describeAccess(target: PermissionTarget, access: PermissionAccess): string {
  if (target.kind === 'messages') return `${access === 'delete' ? 'delete' : 'change'} messages of this chat`;
  if (target.kind === 'command') return `run the slash command /${target.name}`;
  if (target.kind === 'shell') return 'run commands on this computer';
  if (target.kind === 'plugin') return `call the server plugin "${target.name}"`;
  if (target.kind === 'web') return target.name ? `read pages from ${target.name}` : 'search the web';
  if (target.kind === 'files') return `${access === 'read' ? 'read' : 'change'} files in ${target.name}`;
  if (target.kind === 'character' && !target.name) return 'create a character card';
  if (target.kind === 'character' && target.name === '*') return 'change every character card';
  if (target.kind === 'world' && !target.name) return 'create a lorebook';
  if (target.kind === 'character' && access === 'run') return `play-test the character card "${target.name}" (run its scripts and send its prompts to the AI)`;
  return `${access === 'read' ? 'read' : 'change'} the ${KIND_NAMES[target.kind]} "${target.name}"`;
}

/** The error a denied access fails with, for the model. */
export function deniedMessage(target: PermissionTarget, access: PermissionAccess, reason?: string): string {
  const said = reason?.trim();
  return `The user did not allow this tool to ${describeAccess(target, access)}.${said ? ` The user said: ${said}` : ''}`;
}

/** The error an access fails with when no page can ask the user (a tool's own tab), for the model. */
export function unaskedMessage(target: PermissionTarget, access: PermissionAccess): string {
  return `This tool may not ${describeAccess(target, access)} here: the user has not allowed it, and cannot be asked from this page.`;
}

/** What the model is told when the user applied only some parts of a write (`left`: what they did not apply). */
export function partialMessage(target: PermissionTarget, left: string, reason?: string): string {
  const said = reason?.trim();
  return `[The user reviewed this change to the ${KIND_NAMES[target.kind]} "${target.name}" and applied only part of it. Not applied, left as it was: ${left}.${said ? ` The user said: ${said}` : ''} Read it again before changing it further.]`;
}

const API_KINDS: Record<string, PermissionKind> = { worlds: 'world', presets: 'preset', characters: 'character' };
/** SillyTavern's card endpoints that name the card in the body (`avatar_url`), and what they do to it */
const ST_CARD_ROUTES: Record<string, PermissionAccess> = { get: 'read', export: 'read', edit: 'write', 'edit-avatar': 'write', 'edit-attribute': 'write', rename: 'write', delete: 'write' };
/** SillyTavern's preset endpoints that name the preset in the body (`name`) and change it */
const ST_PRESET_WRITES = ['save', 'delete'];

/**
 * The world book, preset or card a request to the app's server reads or writes (`path` without the
 * origin; `body` the JSON sent, or a form's text fields as JSON, for SillyTavern's endpoints that name it
 * there), or none.
 */
export function accessOfRequest(method: string, path: string, body?: string): { target: PermissionTarget; access: PermissionAccess } | undefined {
  const m = method.toUpperCase();
  let seg: string[];
  try {
    seg = path.split('?')[0].split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return undefined;
  }
  if (seg[0] !== 'api') return undefined;
  if (seg[1] === 'shell') return { target: SHELL, access: 'run' };
  // files on this computer (server/files.ts), by the folder of the path in the query or the body
  if (seg[1] === 'files') {
    let json: Record<string, unknown> = {};
    try { json = body ? JSON.parse(body) : {}; } catch { /* not JSON */ }
    const query = new URLSearchParams(path.split('?')[1] ?? '');
    const at = String(query.get('path') ?? json.path ?? json.from ?? '');
    const folder = (p: string) => p.replaceAll('\\', '/').replace(/\/[^/]*$/, '') || p;
    const read = m === 'GET' || seg[2] === 'glob' || seg[2] === 'grep';
    return { target: { kind: 'files', name: read && (seg[2] === 'list' || seg[2] === 'glob' || seg[2] === 'grep') ? at : folder(at) }, access: read ? 'read' : 'write' };
  }
  // a SillyTavern server plugin's routes (/api/plugins/<id>/…): any code on this computer
  if (seg[1] === 'plugins' && seg[2]) return { target: { kind: 'plugin', name: seg[2] }, access: 'run' };
  // ST's search routes: a page of a site (visit, a YouTube transcript), or a search
  if (seg[1] === 'search' && m === 'POST' && seg[2]) {
    if (seg[2] === 'transcript') return { target: { kind: 'web', name: 'www.youtube.com' }, access: 'read' };
    if (seg[2] !== 'visit') return { target: WEB_SEARCH, access: 'read' };
    let host = '';
    try { host = new URL(String(JSON.parse(body ?? '{}').url ?? '')).hostname; } catch { /* not a URL: the server refuses it */ }
    return { target: { kind: 'web', name: host }, access: 'read' };
  }
  // ST's asset download: a file from a site, into the user's assets
  if (seg[1] === 'assets' && seg[2] === 'download' && m === 'POST') {
    let host = '';
    try { host = new URL(String(JSON.parse(body ?? '{}').url ?? '')).hostname; } catch { /* not a URL: the server refuses it */ }
    return { target: { kind: 'web', name: host }, access: 'read' };
  }
  const kind = API_KINDS[seg[1]];
  const stRoute = m === 'POST' && seg.length === 3;
  const stCard = kind === 'character' && stRoute && (seg[2] in ST_CARD_ROUTES || seg[2] === 'merge-attributes');
  if (seg[1] === 'worldinfo' || stCard || (kind === 'preset' && stRoute && ST_PRESET_WRITES.includes(seg[2]))) {
    let json: Record<string, unknown> | undefined;
    try { json = body ? JSON.parse(body) : undefined; } catch { /* not JSON */ }
    // ST's merge: one card (`avatar`), or with `avatars` the ones listed, every card when the list is empty
    if (kind === 'character' && seg[2] === 'merge-attributes') {
      const avatars = Array.isArray(json?.avatars) ? json?.avatars as unknown[] : null;
      return { target: { kind, name: avatars ? (avatars.length === 1 ? String(avatars[0]) : '*') : String(json?.avatar ?? '') }, access: 'write' };
    }
    if (kind === 'character') return { target: { kind, name: String(json?.avatar_url ?? '') }, access: ST_CARD_ROUTES[seg[2]] };
    // ST's instruct, context, system prompt and reasoning templates (other `apiId`s) are not presets of the app
    if (kind === 'preset') return json?.apiId === 'openai' ? { target: { kind, name: String(json?.name ?? '') }, access: 'write' } : undefined;
    if (seg[2] === 'get' || seg[2] === 'edit' || seg[2] === 'delete') return { target: { kind: 'world', name: String(json?.name ?? '') }, access: seg[2] === 'get' ? 'read' : 'write' };
    // a book imported from a file is named after the file, which the form's text does not carry
    if (seg[2] === 'import') return { target: { kind: 'world', name: '' }, access: 'write' };
    return undefined;
  }
  if (!kind) return undefined;
  // a new card (created, imported, or a copy of one)
  if (kind === 'character' && m === 'POST' && (seg.length === 2 || (seg.length === 3 && (seg[2] === 'import' || seg[2] === 'create' || seg[2] === 'duplicate')) || seg[3] === 'duplicate')) return { target: { kind, name: '' }, access: 'write' };
  // the lists of names, and many cards at once: ST's /all and /chats, the page's batch (server/card-batch.ts);
  // ST's preset restore only reads the preset SillyTavern ships
  if (seg.length < 3 || (kind === 'character' && (seg[2] === 'all' || ((seg[2] === 'batch' || seg[2] === 'chats') && seg.length === 3)))) return undefined;
  if (kind === 'preset' && stRoute && seg[2] === 'restore') return undefined;
  const target = { kind, name: seg[2] };
  const sub = seg[3];
  if (m === 'GET') return sub === undefined || sub === 'raw' || sub === 'export' ? { target, access: 'read' } : undefined;
  return sub === undefined || sub === 'rename' || sub === 'image' || sub === 'import' ? { target, access: 'write' } : undefined;
}
