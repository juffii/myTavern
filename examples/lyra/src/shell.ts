/**
 * Bash: a command on the computer myTavern runs on (bash; Git Bash on Windows, PowerShell where there is
 * no bash), starting in the workspace (workspace/ of the file tree). myTavern asks the user before each
 * command unless the permission mode is bypass or the chat always allows commands, and runs none unless
 * config.json allows it (src/web/st/shell.ts, src/server/shell.ts). Playing a card is Eval's (eval.ts);
 * mt-eval, run here, opens a page like Eval's tab in a headless browser, for screenshots.
 */
import { ctx, type ShellResult } from './env';
import { ToolError } from './store';

const DEFAULT_TIMEOUT = 120_000;
const MAX_TIMEOUT = 600_000;

export function shellText(r: ShellResult): string {
  const secs = (r.ms / 1000).toFixed(1);
  const head = r.timedOut ? `Timed out: the process was killed (${r.shell}, ${secs}s)`
    : r.aborted ? `Aborted (${r.shell}, ${secs}s)`
    : `Exit code ${r.code ?? 'none'} (${r.shell}, ${secs}s)`;
  const lines = [head];
  if (r.stdout) lines.push('[stdout]', r.stdout.replace(/\s+$/, ''));
  if (r.stderr) lines.push('[stderr]', r.stderr.replace(/\s+$/, ''));
  if (!r.stdout && !r.stderr) lines.push('(no output)');
  return lines.join('\n');
}

const SHELL_OFF = 'commands are off: the user has to set "allowShell": true in config.json and restart myTavern. Playing a character card does not need it: use Eval. Tell them if you need commands for something else; do not work around it';

async function runBash({ command, timeout }: { command: string; timeout?: number; description?: string }): Promise<string> {
  const run = ctx().shell;
  if (!run) throw new ToolError('this version of myTavern cannot run commands');
  if (typeof command !== 'string' || !command.trim()) throw new ToolError('command is missing');
  const ms = Math.min(Math.max(Number(timeout) || DEFAULT_TIMEOUT, 1000), MAX_TIMEOUT);
  try {
    return shellText(await run(command, { timeout: ms }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/allowShell/.test(msg)) throw new ToolError(SHELL_OFF);
    throw err;
  }
}

const lines = (...parts: string[]) => parts.join('\n');

const BASH_DESCRIPTION = lines(
  'Runs a bash command on the computer myTavern runs on (Git Bash on Windows; PowerShell where there is no bash, as the result\'s first line says) and returns its output, error output and exit code.',
  '',
  'When to use:',
  '- Counting, cross-checking, finding things in bulk (the keys of dozens of entries, the sources of every regex, a variable across a whole book), and anything else you can write a script for.',
  'Not for:',
  '- Changing character cards, worldbooks or presets behind the file tools\' back: they check and normalize what they save, ask the user and keep the history. Do not write through the server API or edit the data folders directly. To change them with commands or scripts, work on a copy: Export, then Import.',
  '- Reading or searching the file tree: Read, Grep and Glob.',
  '- Playing a character card, its prompts, scripts and UIs: Eval. Only a screenshot needs mt-eval here (below).',
  '',
  'Environment:',
  '- Every command starts in the workspace (workspace/ in the file tree), so paths in commands are relative to it: workspace/notes.md in the file tree is notes.md in a command. cd, variables and background processes do not carry over to the next command. Chain steps with &&, or write a script into workspace/ with Write and run it.',
  '- The file tree is not on disk: character cards are PNG files and worldbooks JSON in myTavern\'s data. Export copies a character card, worldbook or preset into tree/ here as the files Read shows (without its line numbers) — tree/worldbooks/<book>/<entry>.md, tree/characters/<name>/scripts/<name>.js — for grep, node and your scripts; Import brings changes back.',
  '- SillyTavern\'s raw JSON: curl -s -u "$MYTAVERN_AUTH" "$MYTAVERN_URL/api/worlds/<book>". Routes and fields: the docs page Lyra/Shell and workspace.md. URL-encode names.',
  '- Other variables: MYTAVERN_ROOT (myTavern\'s folder; npx tsx can import its src/core modules), MYTAVERN_WORKSPACE.',
  '- Available: node, npx tsx, curl, grep, sed, awk, sort, diff, head. jq is not.',
  '- Node scripts in the workspace may use require or import alike (the workspace\'s package.json names no module type; leave it so). .mjs is always import, .cjs always require.',
  '',
  'Screenshots: mt-eval opens a page like your tab, in a headless browser (Chrome or Edge), runs code in it and can save a picture of it.',
  '- mt-eval --character <name> --preset <the play preset> [--start] [--width 390 --height 844] -e \'<code>\' --shot <file.png> [--selector <css>]',
  '- The code is the body of an async function with tab, ctx, TH and print(...), as in Eval; the file is relative to the workspace: look at it with Read workspace/<file.png>.',
  '- A picture shows how a UI looks; whether it overflows or is cut off, measure in Eval (scrollWidth against clientWidth).',
  '',
  'Usage:',
  '- The user sees each command and is asked before it runs, unless they chose bypass permissions or always allow commands in this chat. description is the short line they see; make each command one thing you can explain, and put longer logic in a script file. Do not delete or change files outside the workspace.',
  '- Output over 20000 characters is saved to workspace/tool-results/ and you get its start; past ~30000 characters per stream only the start and end are kept. Write large results to a file yourself and grep it.',
  '- timeout is in milliseconds: 120000 by default, at most 600000.',
);

export const SHELL_TOOLS = [
  {
    name: 'Bash', run: runBash,
    format: (a: any) => `Bash ${String(a.description || a.command || '').split('\n')[0].slice(0, 80)}`,
    description: BASH_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The command to run' },
        timeout: { type: 'integer', description: `Timeout in milliseconds; default ${DEFAULT_TIMEOUT}, at most ${MAX_TIMEOUT}` },
        description: { type: 'string', description: 'What the command does, in 5-10 words, shown to the user' },
      },
      required: ['command'],
    },
  },
];
