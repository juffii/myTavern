/** Display-only tokens: highlighting and completion never evaluate macros or execute commands. */
export interface ScriptToken { kind: 'text' | 'command' | 'macro' | 'string' | 'attr' | 'number' | 'literal' | 'comment' | 'punctuation'; text: string }

export function tokenizeScript(text: string): ScriptToken[] {
  const tokens: ScriptToken[] = [];
  const add = (kind: ScriptToken['kind'], value: string) => {
    if (tokens.at(-1)?.kind === kind) tokens[tokens.length - 1].text += value;
    else tokens.push({ kind, text: value });
  };
  let i = 0, commandExpected = true, closureHeader = true;
  const headers: boolean[] = [];
  while (i < text.length) {
    const rest = text.slice(i);
    if (rest.startsWith('\\')) { add('text', text.slice(i, i + 2)); i += 2; commandExpected = closureHeader; continue; }
    if (rest.startsWith('{{')) {
      let end = i + 2, depth = 1;
      while (end < text.length && depth) {
        if (text.startsWith('{{', end)) { depth++; end += 2; }
        else if (text.startsWith('}}', end)) { depth--; end += 2; }
        else end++;
      }
      add('macro', text.slice(i, end)); i = end; commandExpected = closureHeader; continue;
    }
    if (rest.startsWith('{:') || rest.startsWith(':}')) {
      add('punctuation', rest.slice(0, 2));
      if (rest.startsWith('{:')) { headers.push(closureHeader); closureHeader = true; }
      else closureHeader = headers.pop() ?? false;
      commandExpected = closureHeader; i += 2; continue;
    }
    if (text[i] === '|') { add('punctuation', '|'); i++; commandExpected = true; continue; }
    if (commandExpected && rest.startsWith('/*')) {
      let end = i + 2, depth = 1;
      while (end < text.length && depth) {
        if (text[end] === '\\') end += 2;
        else if (text.startsWith('/*', end)) { depth++; end += 2; }
        else if (text.startsWith('*|', end)) { depth--; end += 2; }
        else end++;
      }
      add('comment', text.slice(i, end)); i = end; continue;
    }
    if (commandExpected && (rest.startsWith('//') || rest.startsWith('/#'))) {
      let end = i + 2;
      while (end < text.length && text[end] !== '|') { end += text[end] === '\\' ? 2 : 1; }
      add('comment', text.slice(i, end)); i = end; continue;
    }
    if (commandExpected && text[i] === '/') {
      const name = rest.match(/^\/[\w:-]*/)![0];
      add('command', name); i += name.length; commandExpected = false; closureHeader = false; continue;
    }
    if (text[i] === '"' || text[i] === "'") {
      const quote = text[i]; let end = i + 1;
      while (end < text.length) {
        if (text[end] === '\\') { end += 2; continue; }
        if (text[end++] === quote) break;
      }
      add('string', text.slice(i, end)); i = end; commandExpected = closureHeader; continue;
    }
    if (i === 0 || /[\s=]/.test(text[i - 1])) {
      const match = rest.match(/^[\w-]+(?==)/) ?? rest.match(/^-?\d+(?:\.\d+)?\b/) ?? rest.match(/^(?:true|false|null)\b/);
      if (match) {
        const value = match[0];
        add(text[i + value.length] === '=' ? 'attr' : /^-?\d/.test(value) ? 'number' : 'literal', value);
        i += value.length; commandExpected = closureHeader; continue;
      }
    }
    add('text', text[i]); if (!/\s/.test(text[i])) commandExpected = closureHeader; i++;
  }
  return tokens;
}

export function commandCompletion(text: string, caret: number, names: string[]): { start: number; end: number; names: string[] } | undefined {
  let offset = 0;
  for (const token of tokenizeScript(text)) {
    const end = offset + token.text.length;
    if (token.kind === 'command' && caret > offset && caret <= end) {
      const prefix = text.slice(offset + 1, caret).toLowerCase();
      return { start: offset + 1, end, names: names.filter(name => name.startsWith(prefix)).sort().slice(0, 20) };
    }
    offset = end;
  }
}

export function indentScript(text: string, start: number, end: number, outdent = false, tabSize = 4): { text: string; start: number; end: number } {
  if (!outdent && !text.slice(start, end).includes('\n')) return { text: `${text.slice(0, start)}\t${text.slice(end)}`, start: start + 1, end: start + 1 };
  const first = start === 0 ? 0 : text.lastIndexOf('\n', start - 1) + 1;
  const lastPosition = end > start && text[end - 1] === '\n' ? end - 1 : end;
  const nextNewline = text.indexOf('\n', lastPosition);
  const last = nextNewline < 0 ? text.length : nextNewline;
  const block = text.slice(first, last).split('\n');
  let firstDelta = 0, totalDelta = 0;
  const updated = block.map((line, i) => {
    const remove = outdent ? line.startsWith('\t') ? 1 : Math.min(line.match(/^ */)![0].length, tabSize) : 0;
    const delta = outdent ? -remove : 1;
    if (i === 0) firstDelta = delta;
    totalDelta += delta;
    return outdent ? line.slice(remove) : `\t${line}`;
  }).join('\n');
  return { text: text.slice(0, first) + updated + text.slice(last), start: Math.max(first, start + firstDelta), end: Math.max(first, end + totalDelta) };
}
