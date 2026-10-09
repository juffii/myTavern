import fs from 'node:fs/promises';
import path from 'node:path';
import { STData } from '../../src/server/stdata';
import { normalizeCard, normalizeWorldEntry } from '../../src/core/st/card';
const root = path.resolve('data/browser-refactor/st');
await fs.mkdir(root, { recursive: true });
// myTavern's own data (chats, copies of changed world books) starts over with the fixture
await fs.rm(path.resolve('data/browser-refactor/app/library'), { recursive: true, force: true });
const data = new STData(root);
if (!(await data.listCharacters()).length) await data.createCharacter(normalizeCard({ name: 'RefactorTest', description: 'Test character.', first_mes: 'Hello.', extensions: { world: 'TestWorld' } }, 'RefactorTest.png'));
await data.saveWorld('TestWorld', { entries: {
  '0': normalizeWorldEntry({ uid: 0, constant: true, position: 4, content: 'BLUE_BEFORE' }, 0),
  '1': normalizeWorldEntry({ uid: 1, key: ['dragon'], position: 0, content: 'GREEN_SNAPSHOT' }, 1),
} });
await data.savePreset('Default', {
  prompts: [{ identifier: 'main', content: 'Roleplay as {{char}}.', role: 'system' }, { identifier: 'charDescription', marker: true }, { identifier: 'chatHistory', marker: true }, { identifier: 'tail', role: 'system', content: 'PRESET_TAIL {{lastUserMessage}}', mytavern: { anchor: 'input' } }],
  prompt_order: [{ character_id: 100001, order: ['main', 'charDescription', 'chatHistory', 'tail'].map(identifier => ({ identifier, enabled: true })) }],
  openai_max_context: 16000, openai_max_tokens: 1000,
});
console.log('Isolated fixture ready');
