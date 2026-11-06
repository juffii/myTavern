/**
 * The shell tool: a command on the computer myTavern runs on (bash; Git Bash on Windows), starting in
 * the workspace (workspace/ of the file tree). myTavern asks the user before each command unless the
 * permission mode is bypass or the chat always allows commands, and runs none unless config.json
 * allows it (src/web/st/shell.ts, src/server/shell.ts).
 */
import { ctx, type ShellResult } from './env';
import { ToolError } from './store';

const MAX_TIMEOUT = 600;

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

async function runShell({ command, timeout }: { command: string; timeout?: number }): Promise<string> {
  const run = ctx().shell;
  if (!run) throw new ToolError('this version of myTavern cannot run commands');
  if (typeof command !== 'string' || !command.trim()) throw new ToolError('command is missing');
  const secs = Math.min(Math.max(Number(timeout) || 120, 1), MAX_TIMEOUT);
  try {
    return shellText(await run(command, { timeout: secs * 1000 }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/allowShell/.test(msg)) throw new ToolError('commands are off: the author has to set "allowShell": true in config.json and restart myTavern. Tell them; do not work around it');
    throw err;
  }
}

const lines = (...parts: string[]) => parts.join('\n');

const SHELL_DESCRIPTION = lines(
  'Runs a bash command on the computer myTavern runs on (Git Bash on Windows) and returns its output, error output and exit code.',
  '',
  'When to use:',
  '- Before stating a conclusion — "this overflows on a phone", "this entry is activated by recursion", "the update failed because the reply was cut off" — look with a command, then say it. Use it for any check the other tools do not cover.',
  '- Counting, cross-checking, finding things in bulk (the keys of dozens of entries, the sources of every regex, a variable across a whole book).',
  '- What UIs, Tavern Helper scripts, MVU and EJS actually do in the page: mt-eval, below.',
  'Not for:',
  '- Changing cards, worldbooks or presets: use the file tools, which check and normalize what they save. Do not write through the server API or edit the data folders directly.',
  '- Reading one file of the file tree: read_file.',
  '',
  'Environment:',
  '- Every command starts in the workspace (workspace/ in the file tree), so paths in commands are relative to it: workspace/notes.md in the file tree is notes.md in a command. cd, variables and background processes do not carry over to the next command. Chain steps with &&, or write a script into workspace/ with write_file and run it.',
  '- Reading data: curl -s -u "$MYTAVERN_AUTH" "$MYTAVERN_URL/api/worlds/<book>". The routes: /api/worlds/<book>, /api/characters/<file name, such as X.png>, /api/presets/<preset>, and /api/worlds and /api/characters for the lists. They return SillyTavern\'s raw JSON (entry fields: comment, content, key, keysecondary, constant, disable, position (4 = at depth), depth, order, excludeRecursion, preventRecursion). URL-encode names.',
  '- Other variables: MYTAVERN_ROOT (myTavern\'s folder; npx tsx can import its src/core modules), MYTAVERN_WORKSPACE.',
  '- Available: node, npx tsx, curl, grep, sed, awk, sort, diff, head. jq is not.',
  '- playtest and preview_prompt save their full results to workspace/playtest/<card>/ — in a command, playtest/<card>/turn-N.txt and playtest/<card>/preview.txt. grep or diff them.',
  '',
  'mt-eval: runs JavaScript in a read-only copy of the myTavern page (the playtest sandbox; writes stay in memory) and prints what it returns.',
  '- mt-eval --card <card> --preset <the play preset> --start [--width 390 --height 844] -e \'<code>\'   (or a .js file instead of -e)',
  '- The code is the body of an async function with ctx (SillyTavern.getContext()), TH (the Tavern Helper functions), sandbox.preview(input) (the next prompt, free), sandbox.send(input) (a real request), sandbox.start({ greeting, variables }), and print(...). Whatever it returns is printed (objects as JSON).',
  '- Messages are #chat .mes elements (mesid is the message number); UIs are same-origin iframes in them: read f.contentDocument. To measure a layout, compare an element\'s scrollWidth with its clientWidth.',
  '- A UI usually renders only in an AI reply. Without spending a request, add one with TH.createChatMessages([{ role: "assistant", message: "…" }]) (it stays in the sandbox) and wait a few seconds.',
  '- --card and --preset take names (characters/<card> and presets/<preset> work too). --shot <file.png> [--selector <css>] saves a screenshot (relative to the workspace, like every path in a command); look at it with read_file workspace/<file.png>. To check a layout precisely (overflow, sizes), measure it as well: a picture shows how it looks, numbers show where it breaks.',
  '- More: the knowledge base Tools/Shell and workspace.md.',
  '',
  'Usage:',
  '- The author sees each command in full and is asked before it runs, unless they chose bypass permissions or always allow commands in this chat. Make each command one thing you can explain; put longer logic in a script file. Do not delete or change files outside the workspace.',
  '- Output over 20000 characters is saved to workspace/tool-results/ and you get its start; past ~30000 characters per stream only the start and end are kept. Write large results to a file yourself and grep it. The timeout is 120 seconds by default, at most 600.',
);

export const SHELL_TOOLS = [
  {
    name: 'shell', run: runShell,
    format: (a: any) => `shell ${String(a.command ?? '').split('\n')[0].slice(0, 80)}`,
    description: SHELL_DESCRIPTION,
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'The bash command' },
        timeout: { type: 'integer', description: `Timeout in seconds; default 120, at most ${MAX_TIMEOUT}` },
      },
      required: ['command'],
    },
  },
];
