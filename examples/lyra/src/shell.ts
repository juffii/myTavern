/**
 * Bash: a command on the computer myTavern runs on (bash; Git Bash on Windows, PowerShell where there is
 * no bash), starting where the chat's last command ended — at first in its working directory, else its
 * scratch folder. Lyra's permission mode and rules decide whether a command is asked about
 * (permissions.ts); myTavern asks too until the user allows Lyra commands, and runs none unless
 * config.json allows it (src/web/st/shell.ts, src/server/shell.ts). A command can be left running in the
 * background; when it ends, myTavern sends the chat the <task-notification> given here, and TaskStop stops it. Playing a card is Eval's (eval.ts); mt-eval, run
 * here, opens a page like Eval's tab in a headless browser, for screenshots.
 */
import { ctx, type ShellResult } from './env';
import { ToolError } from './store';

const DEFAULT_TIMEOUT = 120_000;

/** What the chat is sent when a background command ends, as Claude Code tells it (myTavern fills in the values). */
const TASK_NOTIFICATION = [
  '<task-notification>',
  '<task-id>{id}</task-id>',
  '<output-file>{output}</output-file>',
  '<status>{status}</status>',
  '<summary>{summary}</summary>',
  '</task-notification>',
  'Read the output file to see what it printed.',
].join('\n');
const MAX_TIMEOUT = 600_000;

export function shellText(r: ShellResult & { note?: string }): string {
  const secs = (r.ms / 1000).toFixed(1);
  const head = r.timedOut ? `Timed out: the process was killed (${r.shell}, ${secs}s)`
    : r.aborted ? `Aborted (${r.shell}, ${secs}s)`
    : `Exit code ${r.code ?? 'none'} (${r.shell}, ${secs}s)`;
  const lines = [head];
  if (r.stdout) lines.push('[stdout]', r.stdout.replace(/\s+$/, ''));
  if (r.stderr) lines.push('[stderr]', r.stderr.replace(/\s+$/, ''));
  if (!r.stdout && !r.stderr) lines.push('(no output)');
  if (r.note) lines.push(r.note);
  return lines.join('\n');
}

const SHELL_OFF = 'commands are off: the user has to set "allowShell": true in config.json and restart myTavern. Playing a character card does not need it: use Eval. Tell them if you need commands for something else; do not work around it';
/** with user accounts, the server's refusal to a user who is not an admin ("Running commands is for admins only.") */
const SHELL_NOT_ADMIN = 'commands on this computer are for admins only, and the myTavern account signed in is not an admin, so this account cannot run them. Playing a character card does not need them: use Eval. Tell the user if you need commands for something else (an admin of their myTavern can run them); do not work around it';

const shellError = (err: unknown): Error => {
  const msg = err instanceof Error ? err.message : String(err);
  if (/for admins only|only an admin/.test(msg)) return new ToolError(SHELL_NOT_ADMIN);
  return /allowShell/.test(msg) ? new ToolError(SHELL_OFF) : err instanceof Error ? err : new Error(msg);
};

async function runBash({ command, timeout, description, run_in_background: background }: { command: string; timeout?: number; description?: string; run_in_background?: boolean }): Promise<string> {
  const st = ctx();
  if (!st.shell) throw new ToolError('this version of myTavern cannot run commands');
  if (typeof command !== 'string' || !command.trim()) throw new ToolError('command is missing');
  try {
    if (background) {
      if (!st.tasks) throw new ToolError('this version of myTavern cannot run commands in the background; update myTavern');
      const task = await st.tasks.start(command, { description, notify: TASK_NOTIFICATION });
      return `Command running in background with ID: ${task.id}. Output is being written to: ${task.output}\nYou will be told when it ends; Read the file to see what it printed so far.`;
    }
    const ms = Math.min(Math.max(Number(timeout) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);
    return shellText(await st.shell(command, { timeout: ms }));
  } catch (err) {
    throw shellError(err);
  }
}

async function stopTask({ task_id: id }: { task_id: string }): Promise<string> {
  const tasks = ctx().tasks;
  if (!tasks) throw new ToolError('this version of myTavern has no background commands');
  if (typeof id !== 'string' || !id.trim()) throw new ToolError('task_id is missing');
  const known = (await tasks.list()).find(t => t.id === id.trim());
  if (!known) throw new ToolError(`no background command of this chat has the ID ${id}`);
  if (known.status !== 'running') return `${id} is no longer running (${known.status}${known.code != null ? `, exit code ${known.code}` : ''}). Its output: ${known.output}`;
  if (!(await tasks.stop(known.id))) throw new ToolError(`${id} could not be stopped`);
  return `Stopped ${id} (${known.description || known.command.split('\n')[0].slice(0, 80)}) and the processes it started. Its output: ${known.output}`;
}

const lines = (...parts: string[]) => parts.join('\n');

const BASH_DESCRIPTION = lines(
  'Runs a bash command on the computer myTavern runs on (Git Bash on Windows; PowerShell where there is no bash, as the result\'s first line says) and returns its output, error output and exit code.',
  '',
  'When to use:',
  '- Running programs: builds, tests, package managers (npm, pip), git, a dev server; counting, cross-checking and finding things in bulk; anything you can write a script for.',
  'Not for:',
  '- Reading, searching or changing files: Read, Grep, Glob, Edit and Write do that (they show the user diffs and keep the file history), not cat, grep, find, sed or echo >.',
  '- Changing character cards, worldbooks or presets behind the file tools\' back: they check and normalize what they save, ask the user and keep the history. Do not write through the server API or edit the data folders directly. To change them with commands or scripts, work on a copy: Export, then Import.',
  '- Playing a character card, its prompts, scripts and UIs, or trying a page you wrote (with url, a picture with screenshot): Eval. Only a picture of a played card needs mt-eval here (below).',
  '',
  'Where commands run:',
  '- The chat\'s first command starts in its working directory, or in its scratch folder when it has none. cd carries over to the next command while it stays in the chat\'s folders (the working directory, the directories added to it, the scratch folder); a command that ends elsewhere sends the next one back to the start, and the result says so. Variables do not carry over: chain steps with &&, or write a script with Write and run it.',
  '- The file tree is not on disk: character cards are PNG files and worldbooks JSON in myTavern\'s data. Export copies a character card, worldbook or preset into a folder (the scratch folder\'s tree/ unless you give one) as the files Read shows (without its line numbers), for grep, node and your scripts; Import brings changes back.',
  '- SillyTavern\'s raw JSON: curl -s -H "X-MyTavern-Token: $MYTAVERN_TOKEN" "$MYTAVERN_URL/api/worlds/<book>". Routes and fields: the docs page Lyra/Files and commands.md. URL-encode names.',
  '- Other variables: MYTAVERN_SCRATCH (the chat\'s scratch folder), MYTAVERN_ROOT (myTavern\'s folder; npx tsx can import its src/core modules), MYTAVERN_DATA and MYTAVERN_LIBRARY (the user\'s folder in myTavern\'s data, data/default-user).',
  '- Available: node, npx tsx, curl, grep, sed, awk, sort, diff, head, and what the user has installed (git, python…). Check with command -v before relying on anything else.',
  '- Node scripts in the scratch folder may use require or import alike (its package.json names no module type; leave it so). .mjs is always import, .cjs always require.',
  '',
  'In the background:',
  '- run_in_background: true starts the command and returns at once, with its ID and the file its output goes to: for a dev server, a watcher, a long build or test run. Read that file to see what it has printed. When the command ends you are told in a <task-notification> message; do not wait for it with sleep or poll it. TaskStop stops it.',
  '- A command that runs until it is stopped (a server, a watcher) must run in the background: otherwise it is killed at the timeout and the reply waits until then.',
  '',
  'Pictures of a played card: mt-eval opens a page like your tab, in a headless browser (Chrome or Edge), runs code in it and can save a picture of it. (A page you wrote: Eval with url and screenshot.)',
  '- mt-eval --character <name> --preset <the play preset> [--start] [--width 390 --height 844] -e \'<code>\' --shot <file.png> [--selector <css>]',
  '- The code is the body of an async function with tab, ctx, TH and print(...), as in Eval; the file is relative to where the command runs: look at it with Read and its absolute path.',
  '- A picture shows how a UI looks; whether it overflows or is cut off, measure in Eval (scrollWidth against clientWidth).',
  '',
  'Usage:',
  '- The user sees each command and is asked before it runs, unless they chose bypass permissions or always allow commands in this chat. description is the short line they see; make each command one thing you can explain, and put longer logic in a script file.',
  '- Change nothing the task does not need. Before anything hard to undo (deleting files, git reset or push --force, uninstalling), ask the user. Commit, push or open pull requests only when they ask.',
  '- Output over 20000 characters is saved to the chat\'s scratch folder and you get its start; past ~30000 characters per stream only the start and end are kept. Write large results to a file yourself and grep it.',
  '- timeout is in milliseconds: 120000 by default, at most 600000.',
);

export const SHELL_TOOLS = [
  {
    name: 'Bash', run: runBash,
    format: (a: any) => `Bash ${a.run_in_background ? '(background) ' : ''}${String(a.description || a.command || '').split('\n')[0].slice(0, 80)}`,
    description: BASH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to run' },
        timeout: { type: 'integer', description: `Timeout in milliseconds; default ${DEFAULT_TIMEOUT}, at most ${MAX_TIMEOUT}` },
        description: { type: 'string', description: 'What the command does, in 5-10 words, shown to the user' },
        run_in_background: { type: 'boolean', description: 'Start it and return at once; you are told when it ends' },
      },
      required: ['command'],
    },
  },
  {
    name: 'TaskStop', run: stopTask,
    format: (a: any) => `TaskStop ${a.task_id ?? ''}`,
    description: lines(
      'Stops a command running in the background (Bash with run_in_background), and every process it started.',
      '',
      '- task_id is the ID Bash gave when it started the command.',
      '- Stop what you started when it is no longer needed, such as a dev server after the testing is done, unless the user wants it left running.',
    ),
    parameters: { type: 'object', properties: { task_id: { type: 'string', description: 'The ID of the background command' } }, required: ['task_id'] },
  },
];
