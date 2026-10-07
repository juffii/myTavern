/** Value operations with SillyTavern's STscript argument and result semantics. */
export function parseNumericSeries(value: string | string[] | number, resolve: (name: string) => unknown): number[] {
  if (typeof value === 'number') return [value];
  let values: unknown[] = Array.isArray(value) ? value : value.split(' ');
  if (values.length === 1 && typeof values[0] === 'string') {
    if (values[0].startsWith('[')) {
      try { const parsed = JSON.parse(values[0]); values = Array.isArray(parsed) ? parsed : []; } catch { values = []; }
    } else values = values[0].split(' ');
  }
  return values.map(value => typeof value === 'string' ? value.trim() : value).filter(value => value !== '')
    .map(value => Number.isNaN(Number(value)) ? Number(resolve(String(value))) : Number(value)).filter(value => !Number.isNaN(value));
}

export function scriptRegex(pattern: string): RegExp {
  if (!pattern) throw new Error("Argument of 'pattern=' cannot be empty");
  // ST accepts plain patterns as well as slash-delimited expressions.
  const match = pattern.match(/(\/?)(.+)\1([a-z]*)/i);
  try {
    if (!match) throw new Error();
    if (match[3] && !/^(?!.*?(.).*?\1)[gmixXsuUAJ]+$/.test(match[3])) return new RegExp(pattern);
    return new RegExp(match[2], match[3]);
  } catch { throw new Error("The value of 'pattern' argument is not a valid regular expression."); }
}

export function arrayWrap(text: string, stringify = true): string {
  if (text === '') return '[]';
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) return text;
    if (parsed !== null && typeof parsed === 'object' || !stringify) return JSON.stringify([parsed]);
  } catch { /* Wrap literal text. */ }
  return JSON.stringify([text]);
}
export function arrayUnwrap(text: string): string {
  try { const parsed = JSON.parse(text); if (Array.isArray(parsed)) { const value = parsed[0] ?? ''; return typeof value === 'object' ? JSON.stringify(value) : String(value); } } catch { /* Keep literal text. */ }
  return text;
}

export function trimToStartSentence(text: string): string {
  let first = text.indexOf('.'), skip = false;
  for (const punctuation of ['!', '?', '\n']) {
    const position = text.indexOf(punctuation);
    if (position > 0 && position < first) { first = position; skip = punctuation === '\n'; }
  }
  return first > 0 ? text.substring(first + (skip ? 1 : 2)) : text;
}
export function trimToEndSentence(text: string): string {
  const characters = Array.from(text);
  const punctuation = new Set(['.', '!', '?', '*', '"', ')', '}', '`', ']', '$', '。', '！', '？', '”', '）', '】', '’', '」', '_']);
  for (let i = characters.length - 1; i >= 0; i--) {
    const emoji = /\p{Emoji_Presentation}|\p{Extended_Pictographic}/u.test(characters[i]);
    if (punctuation.has(characters[i]) || emoji) return characters.slice(0, !emoji && i > 0 && /\s/.test(characters[i - 1]) ? i : i + 1).join('').trimEnd();
  }
  return text.trimEnd();
}
