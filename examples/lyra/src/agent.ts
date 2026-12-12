/**
 * The agent tool: a subagent — a fresh conversation with Lyra's tools — does one task and reports back
 * (myTavern's runSubagent, core/session.ts). It works in the same chat: its writes are recorded on the
 * agent call and undone with it, it asks the same permissions, and it stops when the reply is stopped.
 * Its whole transcript is saved in the chat's scratch folder, under agents/.
 */
import { ctx, type SubagentCall, type SubagentStep } from './env';
import * as F from './format';
import { current, ToolError } from './store';
import { withOwnReads } from './reads';
import { disk, scratch } from './disk';
import { currentContext } from './context';

/** tools a subagent does not get: no subagents of its own, and the task list is Lyra's */
const NOT_FOR_SUBAGENTS = ['Agent', 'TodoWrite'];
const AGENTS_DIR = 'agents';
/** what of a call's arguments and result the transcript keeps */
const ARGS_MAX = 3000, RESULT_MAX = 6000;
const WRITING = new Set(['Write', 'Edit', 'Delete', 'Move', 'Import']);

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max)}\n… (${s.length} characters)` : s);
const argsText = (args: unknown) => (typeof args === 'string' ? args : JSON.stringify(args, null, 1) ?? '');

const SYSTEM = [
  'You are a subagent of Lyra, the assistant built into myTavern (a roleplay frontend compatible with SillyTavern). Lyra gave you one task. You have Lyra\'s tools: the file tree of character cards, worldbooks, presets and chats, slash commands, the web, and Bash on the user\'s computer, where mt-eval runs code in a sandboxed copy of the myTavern page.',
  '',
  '## How you work',
  '- Do the task you were given, completely, and nothing beyond it. You cannot ask Lyra or the user anything: when something is unclear, make the reasonable choice and say so in your report.',
  '- myTavern\'s docs are the worldbook worldbooks/Lyra/; their index is below. For myTavern\'s behavior, APIs, file formats and syntax they are the authority: read the relevant pages before you write, and do not make them up from memory.',
  '- When tool calls do not depend on each other\'s results, make them in the same step.',
  '- Verify what you did as far as the task calls for: the checks that come back with each saved file, and Bash with mt-eval for what they do not cover (the prompt a turn sends, a real turn, a UI). Do not present anything unverified as working.',
  '- Tools run under the user\'s permissions and may ask them first. When they deny something, the result gives their reason: adjust to it; do not try the same thing again or reach it another way.',
  '- Do not delete or rewrite what the user wrote unless the task says to.',
  '',
  '## Your report',
  'Your last message, the one without a tool call, is your report, and the only thing Lyra sees of your work. Say what you did; the files you created, changed or deleted; what you verified and how; what failed, what is left undone, and what you are unsure of. Be exact and brief: findings, paths and facts, not a story of your steps. Do not claim more than you did.',
].join('\n');

async function knowledgeIndex(): Promise<string> {
  try {
    const index = await current('worldbooks/Lyra/Index.txt');
    return index ? F.splitFile(index.text).body.trim() : '';
  } catch {
    return '';
  }
}

const stamp = () => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
const slug = (s: string) => s.replace(/[<>:"|?*\\/\s]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'task';

function transcript(description: string, prompt: string, steps: SubagentStep[], report: string): string {
  const out = [`# Subagent: ${description}`, '', '## Task', prompt, ''];
  steps.forEach((s, i) => {
    out.push(`## Step ${i + 1}`);
    if (s.text?.trim()) out.push(s.text.trim());
    for (const c of s.toolCalls ?? []) {
      out.push(`### ${c.name} (${c.status ?? 'completed'})`, '```', clip(argsText(c.args), ARGS_MAX), '```', '→', '```', clip(String(c.error ?? c.result ?? ''), RESULT_MAX), '```');
    }
    out.push('');
  });
  out.push('## Report', report || '(none)');
  return out.join('\n');
}

/** The paths the subagent's completed writing calls name. */
function changedPaths(steps: SubagentStep[]): string[] {
  const paths = new Set<string>();
  for (const c of steps.flatMap(s => s.toolCalls ?? [])) {
    if (!WRITING.has(c.name) || c.status !== 'completed' || /^Failed:/.test(String(c.result ?? ''))) continue;
    const a = (c.args ?? {}) as Record<string, unknown>;
    for (const p of [a.file_path, a.path, a.destination]) if (typeof p === 'string' && p) paths.add(c.name === 'Import' ? `${p} (import)` : p);
  }
  return [...paths];
}

async function runAgentTool({ description, prompt }: { description?: string; prompt: string }): Promise<string> {
  const run = ctx().runSubagent;
  if (!run) throw new ToolError('this version of myTavern cannot run subagents; update myTavern');
  if (typeof prompt !== 'string' || !prompt.trim()) throw new ToolError('prompt is missing: the subagent knows nothing of this conversation, so write the whole task');
  const title = String(description ?? '').trim() || prompt.trim().split('\n')[0].slice(0, 40);
  const index = await knowledgeIndex();
  // where Lyra works (the chat's folders, git, LYRA.md) is the subagent's too
  const system = [SYSTEM, currentContext(), index].filter(Boolean).join('\n\n');
  const calls: SubagentCall[] = [];
  const result = await withOwnReads(() => run({ system, prompt, exclude: NOT_FOR_SUBAGENTS, onCall: c => { if (!calls.includes(c)) calls.push(c); } }));
  const steps = result.steps;
  const report = result.text.trim();
  let saved = '';
  if (ctx().files) {
    try {
      const file = `${await scratch()}/${AGENTS_DIR}/${stamp()}-${slug(title)}.md`;
      await disk().write(file, transcript(title, prompt, steps, report));
      saved = file;
    } catch { /* the report still comes back */ }
  }
  const all = steps.flatMap(s => s.toolCalls ?? []);
  const failed = all.filter(c => c.status === 'failed' || /^Failed:/.test(String(c.result ?? ''))).length;
  const changed = changedPaths(steps);
  const tokens = result.usage.input || result.usage.output ? `, ${result.usage.input ?? 0} input and ${result.usage.output ?? 0} output tokens` : '';
  const facts = [
    `${steps.length} requests, ${all.length} tool calls${failed ? ` (${failed} failed)` : ''}${tokens}`,
    changed.length ? `Files it changed (read them again before you edit them): ${changed.join(', ')}` : 'It changed no files.',
    ...(saved ? [`Its whole transcript: ${saved}`] : []),
  ];
  const head = result.stopped ? 'The subagent was stopped before it finished; what it said last:' : !report ? 'The subagent ended without a report.' : '';
  return [head, report, '', `(Subagent "${title}": ${facts.join('. ')})`].filter((x, i) => x || i === 2).join('\n').trim();
}

const lines = (...parts: string[]) => parts.join('\n');

export const AGENT_TOOLS = [
  {
    name: 'Agent', run: runAgentTool,
    format: (a: any) => `Agent ${String(a.description ?? '').slice(0, 60)}`,
    description: lines(
      'Starts a subagent: a fresh conversation with your tools (except Agent and TodoWrite) that does one task and reports back. Only its final report comes into your context, so its reading, searching and trial and error do not fill yours.',
      '',
      'When to use:',
      '- A task with much reading and little to report: taking apart a large character or bundled script, finding everything that uses a variable across a book, reviewing a character card for problems.',
      '- A self-contained piece you can specify fully: a group of entries from an outline you agreed on, a UI from a written spec, a script from an interface you defined.',
      '- A fresh look: play-testing several turns and judging the results, or reviewing your own work without your assumptions.',
      'Not for: a few reads or one edit (do them yourself, it is cheaper), or work that needs the user to decide along the way.',
      '',
      'Usage:',
      '- The subagent knows nothing of this conversation. prompt is its whole brief: the goal; the files and paths; what the user decided and why; the constraints (style, language, formats, what not to touch); how to verify; what to put in the report. A short prompt gets shallow work.',
      '- It reads, writes, play-tests and runs commands under the same permissions, and may ask the user. What it changes is recorded on this call: undoing this reply undoes it too.',
      '- It runs until it finishes; you get its report, how many calls it made, the files it changed and where its transcript is. Its report is a claim: check what matters (read the files, try them in Bash) before telling the user it is done.',
      '- Files it changed must be read again before you edit them.',
      '- Several Agent calls in one step run one after another, not at once.',
      '- Each of its requests costs like yours: use it where it saves your context or gives a better result.',
    ),
    parameters: {
      type: 'object',
      properties: {
        description: { type: 'string', description: 'A short name for the task (3-6 words), shown to the user' },
        prompt: { type: 'string', description: 'The complete brief for the subagent' },
      },
      required: ['description', 'prompt'],
    },
  },
];
