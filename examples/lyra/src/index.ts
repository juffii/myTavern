/** Lyra's tool script: registers the tools once the iframe is ready. */
import { g } from './env';
import { install } from './tools';

g.$(() => install());
