/**
 * An entry's type is the extension its title ends with, as Windows reads a file name: "规则.md" is
 * Markdown, "变量结构.yaml" YAML; a title without one of these extensions is plain text. A text type
 * only tells editors and tools what the content is: activation and the prompt send it as text.
 *
 * An image entry ("立绘.png") keeps its picture in `mytavern.image` (a data URL) and a caption in its
 * content: it activates like any entry, and the picture goes with the user message it is placed in
 * (core/prompt). SillyTavern reads only the caption.
 */
import type { WorldEntry } from '../st/types';

export const TEXT_TYPES = ['txt', 'md', 'json', 'yaml', 'html', 'xml'] as const;
export const IMAGE_TYPES = ['png', 'jpg', 'webp', 'gif'] as const;
export const ENTRY_TYPES = [...TEXT_TYPES, ...IMAGE_TYPES] as const;
export type EntryType = (typeof ENTRY_TYPES)[number];
const ALIASES: Record<string, EntryType> = { yml: 'yaml', htm: 'html', markdown: 'md', jpeg: 'jpg' };
const MIME: Record<(typeof IMAGE_TYPES)[number], string> = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

/** The known extension a name ends with ("yml" counts as yaml, "jpeg" as jpg), or null. */
export function extensionOf(name: string): string | null {
  const m = /\.([a-z]+)$/i.exec(name ?? '');
  if (!m) return null;
  const ext = m[1].toLowerCase();
  return (ENTRY_TYPES as readonly string[]).includes(ext) || ext in ALIASES ? ext : null;
}

export function entryType(name: string): EntryType {
  const ext = extensionOf(name);
  return !ext ? 'txt' : ((ALIASES[ext] ?? ext) as EntryType);
}

export const isImageType = (type: EntryType): type is (typeof IMAGE_TYPES)[number] => (IMAGE_TYPES as readonly string[]).includes(type);
export const imageMime = (type: (typeof IMAGE_TYPES)[number]): string => MIME[type];
/** The image type of a MIME type (image/jpeg → jpg), or null. */
export const imageTypeOfMime = (mime: string): (typeof IMAGE_TYPES)[number] | null =>
  (Object.entries(MIME).find(([, m]) => m === mime)?.[0] as (typeof IMAGE_TYPES)[number] | undefined) ?? null;

/** An image entry's picture (a data URL), or null for a text entry or one with no picture. */
export function entryImage(entry: { comment?: string; mytavern?: unknown }): string | null {
  if (!isImageType(entryType(entry.comment ?? ''))) return null;
  const image = (entry.mytavern as { image?: unknown } | undefined)?.image;
  return typeof image === 'string' && image.startsWith('data:image/') ? image : null;
}

export function setEntryImage(entry: { [key: string]: unknown; mytavern?: unknown }, image: string | null): void {
  const own = { ...(entry.mytavern as Record<string, unknown> | undefined) };
  if (image) own.image = image;
  else delete own.image;
  if (Object.keys(own).length) entry.mytavern = own;
  else delete entry.mytavern;
}

/** What an image entry sends as text: its caption, or its name when it has none. */
export const imageCaption = (entry: Pick<WorldEntry, 'comment' | 'content'>): string => (entry.content ?? '').trim() || entry.comment;

/** An entry's file name: its title when that ends with a known extension, else the title + ".txt". */
export const entryFileName = (title: string): string => (extensionOf(title) ? title : `${title}.txt`);

/** The title for a file name: ".txt" is left off (plain text needs no extension); other extensions stay. */
export const entryTitle = (fileName: string): string => (/\.txt$/i.test(fileName) ? fileName.slice(0, -4) : fileName);
