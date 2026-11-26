/**
 * Commands on this computer and the workspace, for AI tools (`ctx.shell`, `ctx.workspace`; the server
 * runs them: server/shell.ts, when config.json allows it). A command runs only from a tool call and
 * after the user allows it: the permission modes ask and allow both ask for every command unless the
 * chat always allows commands; bypass does not ask. Workspace files are the tools' own (scripts,
 * notes): read and written without asking.
 */
import { SHELL } from '@core/agent/permissions';
import { api, checkAccess, type ShellResult, type WorkspaceFile } from '../api';
import { st } from './state';

export type { ShellResult, WorkspaceFile };

/** Run `command` in the workspace (bash; PowerShell on Windows without Git Bash); timeout in ms. */
export async function shell(command: string, opts: { timeout?: number } = {}): Promise<ShellResult> {
  const session = st.session;
  if (!session?.activeToolCall) throw new Error('Commands on this computer run only from an AI tool call');
  if (!String(command ?? '').trim()) throw new Error('command is required');
  await checkAccess(SHELL, 'run', command);
  return api.shell(command, opts.timeout, session.generationSignal ?? undefined);
}

export const workspace = {
  /** the folder on this computer, and its files: all of them, or those under `dir`; `skip` leaves folders out by path */
  list: (opts: { dir?: string; skip?: string[] } = {}): Promise<{ dir: string; files: WorkspaceFile[] }> => api.workspaceFiles(opts),
  read: (path: string): Promise<string | null> => api.workspaceRead(path),
  /** a picture (or any file) as a data URL, for a tool to return to the model; null when there is none */
  dataUrl: (path: string): Promise<string | null> => api.workspaceDataUrl(path),
  write: async (path: string, text: string): Promise<void> => { await api.workspaceWrite(path, text); },
  remove: async (path: string): Promise<boolean> => (await api.workspaceRemove(path)).ok,
  move: async (from: string, to: string): Promise<void> => { await api.workspaceMove(from, to); },
};
