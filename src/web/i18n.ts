/**
 * UI strings come from SillyTavern's own locale files (public/locales/<lang>.json), looked up by the
 * same data-i18n keys ST's index.html uses, so every label reads exactly as it does in ST.
 * The language is picked the way ST's i18n.js does: localStorage `language`, then the browser.
 */
let dict: Record<string, string> = {};
let lang = 'en';

export async function loadLocale(): Promise<void> {
  let wanted = 'en';
  try {
    wanted = String(localStorage.getItem('language') || navigator.language || 'en').toLowerCase();
  } catch {
    wanted = String(navigator.language || 'en').toLowerCase();
  }
  try {
    const langs: Array<{ lang: string }> = await fetch('/locales/lang.json').then(r => r.json());
    const match = langs.find(l => l.lang === wanted) ?? langs.find(l => l.lang.split('-')[0] === wanted.split('-')[0]);
    if (!match) return;
    dict = await fetch(`/locales/${match.lang}.json`).then(r => r.json());
    lang = match.lang;
  } catch {
    dict = {};
  }
}

export const currentLanguage = () => lang;

/** ST's text for a data-i18n key; `fallback` (the English text in ST's markup) when the locale has none. */
export function t(key: string, fallback?: string): string {
  return dict[key] ?? fallback ?? key;
}

/** ST `t` template tag / translate(): `${}` placeholders are kept as ${0}, ${1}… in locale keys. */
export function translate(text: string): string {
  return dict[text] ?? text;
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
