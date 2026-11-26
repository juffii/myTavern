/**
 * Every tiktoken encoding at once, for Node (the server, tests). They are about 4 MB of tables,
 * so the page never imports this: it loads the one encoding it needs (web/st/tokenizer-load.ts).
 */
import * as cl100k from 'gpt-tokenizer/encoding/cl100k_base';
import * as o200k from 'gpt-tokenizer/encoding/o200k_base';
import * as r50k from 'gpt-tokenizer/encoding/r50k_base';
import { registerTiktoken } from './tokens';

registerTiktoken('gpt-4o', o200k);
registerTiktoken('gpt2', r50k);
for (const model of ['gpt-4', 'gpt-3.5-turbo', 'gpt-3.5-turbo-0301']) registerTiktoken(model, cl100k);
