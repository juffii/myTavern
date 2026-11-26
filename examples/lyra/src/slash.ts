/** SlashCommand: slash commands (STscript) run in the open page, as typed into the input box. */
import { ctx } from './env';
import { ToolError } from './store';

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}\n… (${text.length} characters; the first ${max} are shown)` : text);
const lines = (...parts: string[]) => parts.join('\n');

async function slashCommand({ command }: { command: string }): Promise<string> {
  const text = String(command ?? '').trim();
  if (!text.startsWith('/')) throw new ToolError('command is a slash command (STscript) starting with /; join several with |');
  const r = await ctx().executeSlashCommandsWithOptions(text, { handleParserErrors: false, handleExecutionErrors: false });
  if (r.isError) throw new ToolError(r.errorMessage || 'the command failed');
  if (r.isAborted) return `The command was aborted${r.abortReason ? `: ${r.abortReason}` : ''}`;
  const pipe = r.pipe === undefined || r.pipe === null ? '' : typeof r.pipe === 'string' ? r.pipe : JSON.stringify(r.pipe);
  return pipe ? `Done. Result:\n${clip(pipe, 8000)}` : 'Done (no result)';
}

export const SLASH_TOOLS = [
  {
    name: 'SlashCommand', run: slashCommand,
    format: (a: any) => `SlashCommand ${String(a.command ?? '').slice(0, 60)}`,
    description: lines(
      'Runs slash commands (STscript) in the open page, as if typed into the input box, and returns the result.',
      '',
      'When to use: settings-like things: switching the preset (/preset), switching global worldbooks (/world), reading or setting variables, running Quick Replies. Command syntax: the docs page Scripting/STscript.md.',
      '',
      '- Commands start with /; join several with |.',
      '- Switching the user\'s preset or global worldbooks changes their setup: say so, and switch back when you are done unless they want it kept.',
    ),
    parameters: { type: 'object', properties: { command: { type: 'string', description: 'Commands starting with /, joined with |' } }, required: ['command'] },
  },
] as const;
