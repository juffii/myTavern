/**
 * What a character card shows in the middle of a chat that has no messages yet: a line of text and prompts to
 * start from, in the card's `data.extensions.mytavern.new_chat`. It is not a greeting: nothing of it is part of the
 * chat or of the prompt, and it goes with the first message.
 *
 * The field is a text, or { text, prompts }, or one of those per language ({ en: …, "zh-cn": … }): the page's
 * language is taken, else its base language ("zh" for "zh-cn"), else English, else the first one there.
 */
export interface NewChatIntro {
  text: string;
  prompts: string[];
}

const MAX_TEXT = 600, MAX_PROMPTS = 6, MAX_PROMPT = 200;

function introOf(value: unknown): NewChatIntro | null {
  if (typeof value === 'string') return value.trim() ? { text: value.trim().slice(0, MAX_TEXT), prompts: [] } : null;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { text, prompts } = value as { text?: unknown; prompts?: unknown };
  if (text !== undefined && typeof text !== 'string') return null;
  if (prompts !== undefined && !Array.isArray(prompts)) return null;
  if (text === undefined && prompts === undefined) return null;
  const intro = {
    text: (text ?? '').trim().slice(0, MAX_TEXT),
    prompts: (prompts ?? []).filter((p): p is string => typeof p === 'string' && !!p.trim()).map(p => p.trim().slice(0, MAX_PROMPT)).slice(0, MAX_PROMPTS),
  };
  return intro.text || intro.prompts.length ? intro : null;
}

/** The intro of a card with these `data.extensions`, for a page in `language` ("zh-cn"); null when it has none. */
export function newChatIntro(extensions: unknown, language = 'en'): NewChatIntro | null {
  const field = (extensions as { mytavern?: { new_chat?: unknown } } | null | undefined)?.mytavern?.new_chat;
  const plain = introOf(field);
  if (plain || !field || typeof field !== 'object' || Array.isArray(field)) return plain;
  const byLanguage = new Map(Object.entries(field as Record<string, unknown>).map(([key, value]) => [key.toLowerCase(), value]));
  const wanted = language.toLowerCase();
  for (const key of [wanted, wanted.split('-')[0], 'en', ...byLanguage.keys()]) {
    const intro = introOf(byLanguage.get(key));
    if (intro) return intro;
  }
  return null;
}
