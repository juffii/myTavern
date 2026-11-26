/**
 * What the AI may do, kept per chat. While a tool call runs, the app checks what it asks of the app
 * (web/st/permissions.ts): reading or changing a world book, preset or character card, running a
 * slash command, changing or deleting the chat's messages. A chat keeps what the user always allows
 * in it; anything else waits for the user to allow it (for this reply, or always in the chat) or
 * deny it, and a denied access fails with a message the model reads.
 */
import type { PermissionAccess, PermissionKind, PermissionTarget } from '../st/types';

export type { PermissionAccess as Access, PermissionKind, PermissionTarget };
/**
 * ask: before access the chat does not allow yet; allow: tool calls do anything without asking but
 * run commands on this computer; bypass: commands too
 */
export type PermissionMode = 'ask' | 'allow' | 'bypass';
/** the shell: running a command on this computer (one grant covers every command) */
export const SHELL: PermissionTarget = { kind: 'shell', name: '' };

/** Whether `mode` lets a tool call reach `target` without asking (what the chat allows aside). A server
 *  plugin runs any code on this computer, so it is asked for like the shell. */
export function allowedByMode(mode: PermissionMode | undefined, target: PermissionTarget): boolean {
  return mode === 'bypass' || (mode === 'allow' && target.kind !== 'shell' && target.kind !== 'plugin');
}
/** Access a chat always allows. */
export interface Grant extends PermissionTarget { access: PermissionAccess }

/** where a chat keeps its grants: `chat_metadata[GRANTS_KEY]` */
export const GRANTS_KEY = 'mytavern_permissions';
/** the chat's own messages */
export const CHAT_MESSAGES: PermissionTarget = { kind: 'messages', name: '' };

const same = (a: PermissionTarget, b: PermissionTarget) => a.kind === b.kind && a.name === b.name;
/** Whether `has` covers `wants`: changing a book, preset or card includes reading it. */
export const includes = (has: PermissionAccess, wants: PermissionAccess) => has === wants || (has === 'write' && wants === 'read');

export function isGranted(grants: Grant[] | undefined, target: PermissionTarget, access: PermissionAccess): boolean {
  return !!grants?.some(g => same(g, target) && includes(g.access, access));
}

/** `grants` with `access` to `target` added; one that includes another replaces it. */
export function addGrant(grants: Grant[] = [], target: PermissionTarget, access: PermissionAccess): Grant[] {
  if (isGranted(grants, target, access)) return grants;
  return [...grants.filter(g => !(same(g, target) && includes(access, g.access))), { kind: target.kind, name: target.name, access }];
}

const KIND_NAMES: Record<PermissionKind, string> = { world: 'lorebook', preset: 'preset', character: 'character card', command: 'slash command', messages: 'messages', shell: 'shell', web: 'website', plugin: 'server plugin' };

/** searching the web (one grant covers every search) */
export const WEB_SEARCH: PermissionTarget = { kind: 'web', name: '' };

/** What the access is, for the model: "change the lorebook "Dragons"". */
export function describeAccess(target: PermissionTarget, access: PermissionAccess): string {
  if (target.kind === 'messages') return `${access === 'delete' ? 'delete' : 'change'} messages of this chat`;
  if (target.kind === 'command') return `run the slash command /${target.name}`;
  if (target.kind === 'shell') return 'run commands on this computer';
  if (target.kind === 'plugin') return `call the server plugin "${target.name}"`;
  if (target.kind === 'web') return target.name ? `read pages from ${target.name}` : 'search the web';
  if (target.kind === 'character' && !target.name) return 'create a character card';
  if (target.kind === 'character' && access === 'run') return `play-test the character card "${target.name}" (run its scripts and send its prompts to the AI)`;
  return `${access === 'read' ? 'read' : 'change'} the ${KIND_NAMES[target.kind]} "${target.name}"`;
}

/** The error a denied access fails with, for the model. */
export function deniedMessage(target: PermissionTarget, access: PermissionAccess, reason?: string): string {
  const said = reason?.trim();
  return `The user did not allow this tool to ${describeAccess(target, access)}.${said ? ` The user said: ${said}` : ''}`;
}

/** What the model is told when the user applied only some parts of a write (`left`: what they did not apply). */
export function partialMessage(target: PermissionTarget, left: string, reason?: string): string {
  const said = reason?.trim();
  return `[The user reviewed this change to the ${KIND_NAMES[target.kind]} "${target.name}" and applied only part of it. Not applied, left as it was: ${left}.${said ? ` The user said: ${said}` : ''} Read it again before changing it further.]`;
}

/** The error a synchronous read fails with while it waits for the user (it cannot wait itself). */
export function pendingMessage(target: PermissionTarget, access: PermissionAccess): string {
  return `This tool needs the user's permission to ${describeAccess(target, access)}. The user has been asked; call the tool again after they answer.`;
}

const API_KINDS: Record<string, PermissionKind> = { worlds: 'world', presets: 'preset', characters: 'character' };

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
  const kind = API_KINDS[seg[1]];
  if (seg[1] === 'worldinfo' || (kind === 'character' && (seg[2] === 'get' || seg[2] === 'edit') && seg.length === 3)) {
    let json: Record<string, unknown> | undefined;
    try { json = body ? JSON.parse(body) : undefined; } catch { /* not JSON */ }
    if (kind === 'character') return { target: { kind, name: String(json?.avatar_url ?? '') }, access: seg[2] === 'get' ? 'read' : 'write' };
    if (seg[2] === 'get' || seg[2] === 'edit') return { target: { kind: 'world', name: String(json?.name ?? '') }, access: seg[2] === 'get' ? 'read' : 'write' };
    return undefined;
  }
  if (!kind) return undefined;
  // a new card (created, imported, or a copy of one)
  if (kind === 'character' && m === 'POST' && (seg.length === 2 || (seg.length === 3 && (seg[2] === 'import' || seg[2] === 'create')) || seg[3] === 'duplicate')) return { target: { kind, name: '' }, access: 'write' };
  // the lists of names
  if (seg.length < 3 || (kind === 'character' && seg[2] === 'all')) return undefined;
  const target = { kind, name: seg[2] };
  const sub = seg[3];
  if (m === 'GET') return sub === undefined || sub === 'raw' || sub === 'export' ? { target, access: 'read' } : undefined;
  return sub === undefined || sub === 'rename' || sub === 'image' || sub === 'import' ? { target, access: 'write' } : undefined;
}
