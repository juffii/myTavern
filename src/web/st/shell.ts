/**
 * Commands on this computer for AI tools (`ctx.shell`; the server runs them: server/shell.ts, when
 * config.json allows it). A command runs only from a tool call, when the tool's app is allowed to run
 * commands (st/permissions.ts: asked about until the user always allows the app).
 *
 * A command starts where the chat's last one ended, at first in the chat's working directory (else its
 * scratch folder), as Claude Code's Bash: `cd` carries over within the chat's folders, and a command that
 * ends outside them sends the next one back to the start.
 */
import type { ChatSession } from '@core/session';
import { SHELL, isWithinFolder } from '@core/agent/permissions';
import { api, checkAccess, type ShellResult } from '../api';
import { st } from './state';
import { chatFolders, chatId, FOLDERS_CHANGED, scratchOf } from './files';
import { eventSource } from './bus';

export type { ShellResult };

/** where each chat's next command starts */
const cwds = new WeakMap<ChatSession, string>();
// other folders: the next command starts anew
eventSource.on(FOLDERS_CHANGED, () => { if (st.session) cwds.delete(st.session); });

/** Run `command` (bash; PowerShell on Windows without Git Bash); timeout in ms. */
export async function shell(command: string, opts: { timeout?: number } = {}): Promise<ShellResult & { note?: string }> {
  const session = st.session;
  if (!session?.activeToolCall) throw new Error('Commands on this computer run only from an AI tool call');
  if (!String(command ?? '').trim()) throw new Error('command is required');
  await checkAccess(SHELL, 'run', command);
  const { cwd: working, dirs } = chatFolders(session);
  const scratch = await scratchOf(session);
  const start = working ?? scratch;
  const result: ShellResult & { note?: string } = await api.shell(command, { timeout: opts.timeout, cwd: cwds.get(session) ?? start, scratch }, session.generationSignal ?? undefined);
  if (result.cwd) {
    if ([start, ...dirs, scratch].some(d => isWithinFolder(result.cwd!, d))) cwds.set(session, result.cwd);
    else {
      cwds.set(session, start);
      result.note = `The shell's working directory was reset to ${start}: commands stay in the chat's folders.`;
    }
  }
  return result;
}

/** The folder the chat's next command starts in. */
export async function shellCwd(session: ChatSession): Promise<string> {
  return cwds.get(session) ?? chatFolders(session).cwd ?? await scratchOf(session);
}

/** A background task (server/shell.ts TaskInfo). */
export interface TaskInfo {
  id: string; command: string; description?: string; cwd: string; chat: string; output: string; started: number;
  status: 'running' | 'completed' | 'failed' | 'killed'; code?: number | null; ended?: number; notified: boolean;
  /** the notice the chat is sent when it ends (with the values filled in), when its app gave one */
  notice?: string;
}

/**
 * Background tasks (Claude Code's Bash run_in_background): a command left running, its output written
 * to a file in the chat's scratch folder. When it ends, the pages that have its chat open hear of it (the
 * event mytavern_task_ended); with `notify`, the chat is sent that text as the user's message (st/tasks.ts).
 */
export const tasks = {
  /**
   * Start `command` where the chat's next command would start; asked about like any command. `notify`:
   * what the chat is sent when it ends, with {id}, {status}, {code}, {output} (the output file) and
   * {summary} filled in: before the next step of a reply going on, else as a new reply.
   */
  async start(command: string, opts: { description?: string; notify?: string } = {}): Promise<TaskInfo> {
    const session = st.session;
    if (!session?.activeToolCall) throw new Error('Commands on this computer run only from an AI tool call');
    if (!String(command ?? '').trim()) throw new Error('command is required');
    await checkAccess(SHELL, 'run', command);
    const scratch = await scratchOf(session);
    const { task } = await api.startTask({
      command, description: opts.description, notify: opts.notify, cwd: await shellCwd(session), scratch,
      chat: chatId(session), avatar: session.character.avatar, file: session.file,
    });
    return task as TaskInfo;
  },
  /** The open chat's tasks, running and ended. */
  async list(): Promise<TaskInfo[]> {
    const session = st.session;
    if (!session) return [];
    return api.tasks(chatId(session));
  },
  /** Stop a running task (and every process it started). */
  async stop(id: string): Promise<boolean> {
    return (await api.stopTask(id)).ok;
  },
};
