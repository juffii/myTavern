/** Syntax objects used by the adapted SillyTavern parser, independent of the browser runtime. */
export interface StscriptCommandDefinition {
  name: string;
  aliases?: string[];
  splitUnnamedArgument?: boolean;
  splitUnnamedArgumentCount?: number;
  rawQuotes?: boolean;
  unnamedArgumentList?: unknown[];
  namedArgumentList?: Array<{ name: string; acceptsMultiple?: boolean; defaultValue?: unknown; [key: string]: unknown }>;
  [key: string]: unknown;
}
export const PARSER_FLAG = { STRICT_ESCAPING: 1, REPLACE_GETVAR: 2 } as const;
export class StscriptParserError extends Error {
  constructor(message: string, public text = '', public index = 0) { super(`${message} (line ${text.slice(0, index).split('\n').length})`); this.name = 'SlashCommandParserError'; }
}
export class SyntaxScope {
  variableNames: string[] = [];
  constructor(public parent?: SyntaxScope) {}
  getCopy(): SyntaxScope { const copy = new SyntaxScope(this.parent); copy.variableNames = [...this.variableNames]; return copy; }
}
export class SyntaxArgument {
  start = 0;
  end = 0;
  name = '';
  value: string | SyntaxClosure = '';
}
export class SyntaxCommand {
  end = 0;
  name = '';
  command?: StscriptCommandDefinition;
  namedArgumentList: SyntaxArgument[] = [];
  unnamedArgumentList: SyntaxArgument[] = [];
  injectPipe = true;
  startUnnamedArgs = 0;
  endUnnamedArgs = 0;
  startNamedArgs = 0;
  endNamedArgs = 0;
  parserFlags: Record<number, boolean> = {};
  constructor(public start = 0) {}
}
export class SyntaxBreak extends SyntaxCommand {}
export class SyntaxBreakpoint extends SyntaxCommand {}
export class SyntaxClosure {
  scope: SyntaxScope;
  argumentList: SyntaxArgument[] = [];
  executorList: SyntaxCommand[] = [];
  executeNow = false;
  start = 0;
  rawText = '';
  fullText = '';
  parserContext = '';
  abortController: unknown;
  debugController: unknown;
  constructor(parent?: SyntaxScope) { this.scope = new SyntaxScope(parent); }
}
