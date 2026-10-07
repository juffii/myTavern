/** ST command models used by extension registrations and script editor metadata. */
import type { StscriptCommandDefinition } from './stscript-model';

export const ARGUMENT_TYPE = {
  STRING: 'string', NUMBER: 'number', RANGE: 'range', BOOLEAN: 'bool', VARIABLE_NAME: 'varname',
  CLOSURE: 'closure', SUBCOMMAND: 'subcommand', LIST: 'list', DICTIONARY: 'dictionary',
} as const;

export const enumTypes = {
  enum: 'enum', command: 'command', namedArgument: 'namedArgument', variable: 'variable',
  qr: 'qr', macro: 'macro', number: 'number', name: 'name',
  getBasedOnIndex(index = 0): string { return ['enum', 'command', 'namedArgument', 'variable', 'qr', 'macro', 'number', 'name'][index % 8]; },
};

export class SlashCommandEnumValue {
  constructor(
    public value: string, public description: string | null = null, public type: string = 'enum',
    public typeIcon = '◊', public matchProvider: ((input: string) => boolean) | null = null,
    public valueProvider: ((input: string) => string) | null = null, public makeSelectable = false,
  ) { this.type ??= 'enum'; }
  toString(): string { return this.value; }
}

type ArgumentProps = Omit<Partial<SlashCommandArgument>, 'typeList' | 'enumList'> & { typeList?: string | string[]; enumList?: string | SlashCommandEnumValue | Array<string | SlashCommandEnumValue> };
export class SlashCommandArgument {
  typeList: string[];
  enumList: SlashCommandEnumValue[];
  static fromProps(props: ArgumentProps): SlashCommandArgument {
    return new SlashCommandArgument(props.description, props.typeList ?? ARGUMENT_TYPE.STRING, props.isRequired,
      props.acceptsMultiple, props.defaultValue ?? null, props.enumList, props.enumProvider, props.forceEnum);
  }
  constructor(
    public description = '', types: string | string[] = [], public isRequired = false, public acceptsMultiple = false,
    public defaultValue: unknown = null, enums: string | SlashCommandEnumValue | Array<string | SlashCommandEnumValue> = [],
    public enumProvider: ((executor: any, scope: any) => SlashCommandEnumValue[]) | null = null, public forceEnum = false,
  ) {
    this.typeList = Array.isArray(types) ? types : [types];
    this.enumList = (Array.isArray(enums) ? enums : [enums]).map(value => value instanceof SlashCommandEnumValue ? value : typeof value === 'object' && value ? Object.assign(new SlashCommandEnumValue(String((value as any).value)), value) : new SlashCommandEnumValue(value));
    if (!this.enumList.length && this.typeList.length === 1 && this.typeList[0] === ARGUMENT_TYPE.BOOLEAN) {
      this.enumList = ['true', 'false'].map(value => new SlashCommandEnumValue(value));
    }
  }
}

export class SlashCommandNamedArgument extends SlashCommandArgument {
  [key: string]: unknown;
  aliasList: string[];
  static override fromProps(props: ArgumentProps & { name?: string; aliasList?: string | string[] }): SlashCommandNamedArgument {
    return new SlashCommandNamedArgument(props.name ?? '', props.description, props.typeList ?? ARGUMENT_TYPE.STRING,
      props.isRequired, props.acceptsMultiple, props.defaultValue ?? null, props.enumList, props.aliasList, props.enumProvider, props.forceEnum);
  }
  constructor(
    public name: string, description = '', types: string | string[] = [], isRequired = false, acceptsMultiple = false,
    defaultValue: unknown = null, enums: string | SlashCommandEnumValue | Array<string | SlashCommandEnumValue> = [],
    aliases: string | string[] = [], enumProvider: ((executor: any, scope: any) => SlashCommandEnumValue[]) | null = null, forceEnum = false,
  ) {
    super(description, types, isRequired, acceptsMultiple, defaultValue, enums, enumProvider, forceEnum);
    this.aliasList = Array.isArray(aliases) ? aliases : [aliases];
  }
}

export class SlashCommand implements StscriptCommandDefinition {
  [key: string]: unknown;
  helpCache: Record<string, HTMLElement> = {};
  helpDetailsCache: Record<string, DocumentFragment> = {};
  renderHelpItem(key = this.name): HTMLElement {
    if (this.helpCache[key]) return this.helpCache[key];
    const li = document.createElement('li'); li.className = 'item';
    const type = document.createElement('span'); type.className = 'type monospace'; type.textContent = '[/]'; li.append(type);
    const specs = document.createElement('span'); specs.className = 'specs'; li.append(specs);
    const name = document.createElement('span'); name.className = 'name monospace'; name.textContent = `/${key}`; specs.append(name);
    const body = document.createElement('span'); body.className = 'body'; specs.append(body);
    const args = document.createElement('span'); args.className = 'arguments'; body.append(args);
    for (const arg of this.namedArgumentList) {
      const node = document.createElement('span'); node.className = 'argument monospace'; node.textContent = `${arg.isRequired ? '' : '['}${arg.name}=${arg.defaultValue ?? arg.typeList?.join('|') ?? 'value'}${arg.isRequired ? '' : ']'}`; args.append(node, ' ');
    }
    for (const arg of this.unnamedArgumentList) {
      const node = document.createElement('span'); node.className = 'argument monospace'; node.textContent = `${arg.isRequired ? '' : '['}${arg.typeList?.join('|') || 'text'}${arg.acceptsMultiple ? '…' : ''}${arg.isRequired ? '' : ']'}`; args.append(node, ' ');
    }
    const help = document.createElement('span'); help.className = 'help'; help.innerHTML = this.helpString; body.append(help);
    this.helpCache[key] = li; return li;
  }
  renderHelpDetails(key = this.name): DocumentFragment {
    if (this.helpDetailsCache[key]) return this.helpDetailsCache[key].cloneNode(true) as DocumentFragment;
    const fragment = document.createDocumentFragment();
    const heading = document.createElement('h3'); heading.textContent = `/${key}`; fragment.append(heading);
    const help = document.createElement('div'); help.innerHTML = this.helpString; fragment.append(help);
    for (const arg of [...this.namedArgumentList, ...this.unnamedArgumentList]) {
      const row = document.createElement('div'); row.className = 'argument';
      const label = document.createElement('strong'); label.textContent = `${'name' in arg ? arg.name : 'text'} (${arg.typeList?.join(', ') || 'string'})${arg.isRequired ? ' *' : ''}`;
      row.append(label, document.createElement('br'), arg.description || '');
      if (arg.defaultValue != null) row.append(` Default: ${String(arg.defaultValue)}`);
      if (arg.enumList?.length) row.append(` Values: ${arg.enumList.map(v => v.value).join(', ')}`);
      fragment.append(row);
    }
    if (this.aliases.length) { const aliases = document.createElement('p'); aliases.textContent = `Aliases: ${this.aliases.map(a => `/${a}`).join(', ')}`; fragment.append(aliases); }
    if (this.returns) { const returns = document.createElement('p'); returns.textContent = `Returns: ${this.returns}`; fragment.append(returns); }
    this.helpDetailsCache[key] = fragment.cloneNode(true) as DocumentFragment; return fragment;
  }
  name = '';
  callback?: (named: Record<string, any>, unnamed: any) => unknown;
  aliases: string[] = [];
  splitUnnamedArgument = false;
  splitUnnamedArgumentCount?: number;
  rawQuotes = false;
  namedArgumentList: SlashCommandNamedArgument[] = [];
  unnamedArgumentList: SlashCommandArgument[] = [];
  helpString = '';
  returns = '';
  isExtension = false;
  isThirdParty = false;
  source = '';
  static fromProps(props: Partial<SlashCommand>): SlashCommand { return Object.assign(new this(), props); }
}
