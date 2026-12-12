/**
 * Where Lyra works, put before the chat's first message when it opens, as Claude Code's environment and
 * CLAUDE.md are: the chat's folders, the platform and date, the git state of the working directory, and
 * the instructions in LYRA.md files — her home's (the user's, for every chat) and the working directory's
 * (AGENTS.md when it has none). Read when the chat opens and kept as it was while the chat goes on: a
 * prompt that changed mid-chat would lose the prompt cache of everything after it.
 */
import { ctx, g, type GitInfo } from './env';
import { home } from './disk';

const CONTEXT_PROMPT = 'lyra-context';
let shown = '';

/** What the open chat was given of where Lyra works, for a subagent to be given too. */
export const currentContext = (): string => shown;
/** characters of one LYRA.md that go into the context */
const INSTRUCTIONS_MAX = 20000;

/** Text that is sent as written: a macro or an EJS tag in it would run. */
export const inert = (text: string) => text.replaceAll('{{', '{ {').replaceAll('<%', '< %');

async function firstFile(dir: string, names: string[]): Promise<{ file: string; text: string } | null> {
  const f = ctx().files!;
  for (const name of names) {
    const file = `${dir}/${name}`;
    const text = (await f.read(file).catch(() => null))?.trim();
    if (!text) continue;
    return { file, text: text.length > INSTRUCTIONS_MAX ? `${text.slice(0, INSTRUCTIONS_MAX)}\n… (${text.length} characters; read the rest with Read)` : text };
  }
  return null;
}

function gitLines(git: GitInfo): string[] {
  return [
    '<git-status>',
    `The git state of ${git.root} when this chat opened; it does not change while the chat goes on.`,
    `Current branch: ${git.branch}`,
    ...(git.main ? [`Main branch (usually the base of pull requests): ${git.main}`] : []),
    `Status:\n${git.status || '(clean)'}`,
    ...(git.commits ? [`Recent commits:\n${git.commits}`] : []),
    '</git-status>',
  ];
}

export async function showContext(): Promise<void> {
  const f = ctx().files;
  if (!f) {
    shown = '';
    g.uninjectPrompts([CONTEXT_PROMPT]);
    return;
  }
  const { cwd, dirs, scratch } = await f.folders().catch(() => ({ cwd: null, dirs: [] as string[], scratch: null }));
  const h = await home().catch(() => null);
  const windows = /^[A-Za-z]:/.test(scratch ?? h ?? '');
  const [git, own, local] = await Promise.all([
    cwd ? f.git(cwd).catch(() => null) : null,
    h ? firstFile(h, ['LYRA.md']) : null,
    cwd ? firstFile(cwd, ['LYRA.md', 'AGENTS.md']) : null,
  ]);
  const lines = [
    '<environment>',
    `Working directory: ${cwd ?? 'none (the user has opened no folder for this chat)'}`,
    ...(dirs.length ? [`Additional working directories: ${dirs.join(', ')}`] : []),
    ...(cwd ? [`Is a git repository: ${git ? 'yes' : 'no'}`] : []),
    ...(scratch ? [`Scratch folder of this chat: ${scratch}`] : []),
    ...(h ? [`Your home: ${h}`] : []),
    `Platform: ${windows ? 'Windows (Bash runs Git Bash, or PowerShell where there is none)' : 'Linux or macOS'}`,
    `Today's date: ${new Date().toISOString().slice(0, 10)}`,
    '</environment>',
    ...(git ? gitLines(git) : []),
    ...(own ? ['<instructions>', `${own.file}: the user's instructions for you, in every chat:`, own.text, '</instructions>'] : []),
    ...(local ? ['<instructions>', `${local.file}: instructions for working in ${cwd} (they take precedence over the user's general ones where they differ):`, local.text, '</instructions>'] : []),
  ];
  shown = inert(lines.join('\n'));
  g.injectPrompts([{ id: CONTEXT_PROMPT, position: 'in_chat', depth: 9999, role: 'system', should_scan: false, content: shown }]);
}
