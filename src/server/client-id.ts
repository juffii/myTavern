import pkg from '../../package.json';

/** How myTavern names itself to APIs that ask a client to identify itself rather than send a generic HTTP-library name. */
export const USER_AGENT = `myTavern/${pkg.version}`;

/**
 * OpenCode (opencode.ai/docs/go) asks for the client's own User-Agent and a stable `x-opencode-session`
 * per conversation; a request without the session is refused (400 MissingSessionID). The session is
 * left out where none is needed (model lists).
 */
export function opencodeHeaders(session?: string): Record<string, string> {
  return { 'User-Agent': USER_AGENT, ...(session ? { 'x-opencode-session': session } : {}) };
}
