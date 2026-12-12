/**
 * /init, as Claude Code's: sends a message asking Lyra to look through the chat's working directory and
 * write its LYRA.md, the instructions later chats there start with (context.ts).
 */
import { ctx } from './env';
import { workingDirectory } from './disk';

const lines = (...parts: string[]) => parts.join('\n');

export const INIT_PROMPT = lines(
  'Please analyze this folder (the working directory) and create a LYRA.md file in it, which will be given to you in later chats that work here.',
  '',
  'What to add:',
  '1. Commands that will be commonly used, such as how to build, lint, run the tests and start a dev server. Include the commands needed to develop here, such as how to run a single test, and how to open the work in the preview.',
  '2. High-level architecture and structure, so that a later chat can be productive sooner. Focus on the "big picture" that takes reading several files to understand.',
  '',
  'Usage notes:',
  '- If there is already a LYRA.md, suggest improvements to it.',
  '- When you make the first LYRA.md, do not repeat yourself, and do not include obvious instructions like "provide helpful error messages to users" or generic development practices.',
  '- Avoid listing every component or file that can easily be found.',
  '- If there is an AGENTS.md, a CLAUDE.md, Cursor rules (.cursor/rules/ or .cursorrules) or Copilot rules (.github/copilot-instructions.md), include their important parts.',
  '- If there is a README.md, include its important parts.',
  '- Do not make up information such as "Common development tasks", "Tips for development" or "Support and documentation" unless the files you read say so.',
  '- Begin the file with:',
  '',
  '```',
  '# LYRA.md',
  '',
  'This file guides Lyra when she works in this folder.',
  '```',
);

let alive = true;

export function installInit(): void {
  const st = ctx();
  if (!st.registerSlashCommand) return;
  // a command stays registered after the script ends (another character card's chat): it says so then
  window.addEventListener('pagehide', () => { alive = false; });
  st.registerSlashCommand('init', async () => {
    if (!alive) throw new Error('/init belongs to Lyra: open a chat with her');
    if (!workingDirectory()) throw new Error('/init writes the working directory\'s LYRA.md: open a folder for this chat first (Agent panel, Working directory)');
    // sent as if typed (the prompt holds no | or {{, which STscript would read)
    await ctx().executeSlashCommandsWithOptions(`/send ${INIT_PROMPT} | /trigger`);
    return '';
  });
}
