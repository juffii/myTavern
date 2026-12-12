/**
 * UI strings come from SillyTavern's own locale files (./locales/<lang>.json, written by
 * scripts/sync-st.ts), looked up by the same data-i18n keys ST's index.html uses, so every label reads
 * exactly as it does in ST. The language is picked the way ST's i18n.js does: localStorage
 * `language`, then the browser.
 */
import languages from './locales/lang.json';

let dict: Record<string, string> = {};
let lang = 'en';
/** the languages besides English: those myTavern has its own strings for */
export const LANGUAGES: Array<{ lang: string; display: string }> = languages;
const stLocales = import.meta.glob<Record<string, string>>('./locales/*-*.json', { import: 'default' });
/**
 * myTavern's own strings (src/web/strings/<lang>.json) for UI that ST has no locale key for; ST's text wins.
 * Loaded with the language's ST file: only the chosen language is downloaded, and English downloads neither.
 */
const own = import.meta.glob<Record<string, string>>('./strings/*.json', { import: 'default' });

export async function loadLocale(): Promise<void> {
  let wanted = 'en';
  try {
    wanted = String(localStorage.getItem('language') || navigator.language || 'en').toLowerCase();
  } catch {
    wanted = String(navigator.language || 'en').toLowerCase();
  }
  try {
    const match = LANGUAGES.find(l => l.lang === wanted) ?? LANGUAGES.find(l => l.lang.split('-')[0] === wanted.split('-')[0]);
    if (!match) return;
    const [stStrings, ownStrings] = await Promise.all([stLocales[`./locales/${match.lang}.json`](), own[`./strings/${match.lang}.json`]?.() ?? {}]);
    dict = { ...stStrings };
    lang = match.lang;
    for (const [key, value] of Object.entries(ownStrings)) if (!(key in dict)) dict[key] = value;
  } catch {
    dict = {};
  }
}

export const currentLanguage = () => lang;

/**
 * ST's text for a data-i18n key; `fallback` (the English text in ST's markup) when the locale has none.
 * Also usable as ST's `t` template tag: t`Floor ${n}` looks up "Floor ${0}" and fills it in.
 */
export function t(key: string, fallback?: string): string;
export function t(strings: TemplateStringsArray, ...values: unknown[]): string;
export function t(key: string | TemplateStringsArray, ...rest: unknown[]): string {
  if (typeof key !== 'string') return translateTemplate(key, ...rest);
  return dict[key] ?? (rest[0] as string | undefined) ?? key;
}

/** ST `t` template tag / translate(): `${}` placeholders are kept as ${0}, ${1}… in locale keys. */
export function translate(text: string): string {
  return dict[text] ?? text;
}

/** ST i18n.js `t`: a template tag (or plain string) looked up with `${n}` placeholders, then filled in. */
export function translateTemplate(strings: TemplateStringsArray | string, ...values: unknown[]): string {
  if (typeof strings === 'string') return translate(strings);
  const key = strings.reduce((out, s, i) => out + s + (i < values.length ? `\${${i}}` : ''), '');
  return translate(key).replace(/\$\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
}

/** ST addLocaleData: extension strings for a locale; only the page's language is kept. */
export function addLocaleData(locale: string, data: Record<string, string>): void {
  if (String(locale).toLowerCase() !== lang.toLowerCase() || !data || typeof data !== 'object') return;
  for (const [key, value] of Object.entries(data)) if (!(key in dict) && typeof value === 'string') dict[key] = value;
}

/** ST applyLocale: `data-i18n="key"` sets the text, `[attr]key` an attribute; parts are `;`-separated. */
export function applyLocale(root: ParentNode = document): void {
  for (const el of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    for (const part of (el.dataset.i18n ?? '').split(';')) {
      const m = part.match(/^\[([^\]]+)\](.+)$/);
      if (m) {
        if (dict[m[2]]) el.setAttribute(m[1], dict[m[2]]);
      } else if (part && dict[part]) el.textContent = dict[part];
    }
  }
}
