/**
 * ST scripts/utils.js text extraction for attachments: PDF (pdf.js), EPUB (epub.js), HTML (Readability),
 * Markdown, and Office documents through ST's `office` server plugin. The libraries load on first use.
 */
import DOMPurify from 'dompurify';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { getBase64Async } from './util';

/** ST collapseNewlines */
function collapseNewlines(value: string): string {
  return value.replaceAll(/\n+/g, '\n');
}

/** ST postProcessText */
export function postProcessText(text: string, collapse = true): string {
  text = text.replace(/\r/g, '');
  text = text.replace(/\t/g, ' ');
  text = text.replace(/ /g, ' ');
  if (collapse) {
    text = collapseNewlines(text);
    text = text.split('\n').map(l => l.trim()).filter(Boolean).join('\n');
  } else {
    text = text.replace(/\n{4,}/g, '\n\n\n\n');
    text = text.split('\n').map(l => (/^\s+$/.test(l) ? '' : l)).join('\n');
  }
  text = text.replace(/ {2,}/g, ' ');
  return text.trim();
}

/** ST getReadableText: the article text of a document (Readability), else the text of `textSelector`. */
export async function getReadableText(document: Document, textSelector = 'body'): Promise<string> {
  if (isProbablyReaderable(document)) {
    const article = new Readability(document).parse();
    return postProcessText(article?.textContent ?? '', false);
  }
  const elements = document.querySelectorAll(textSelector);
  return postProcessText(Array.from(elements).map(e => e.textContent).join('\n'));
}

/** ST getFileBuffer */
export async function getFileBuffer(file: Blob): Promise<ArrayBuffer> {
  return file.arrayBuffer();
}

let pdfjs: Promise<typeof import('pdfjs-dist')> | null = null;
function loadPdf(): Promise<typeof import('pdfjs-dist')> {
  return pdfjs ??= (async () => {
    const lib = await import('pdfjs-dist');
    const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
    lib.GlobalWorkerOptions.workerSrc = worker.default;
    return lib;
  })();
}

export async function extractTextFromPDF(blob: Blob): Promise<string> {
  const lib = await loadPdf();
  const buffer = await getFileBuffer(blob);
  const pdf = await lib.getDocument(buffer).promise;
  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    pages.push(textContent.items.map((item: any) => item.str).join(' '));
  }
  return postProcessText(pages.join('\n'));
}

export async function extractTextFromHTML(blob: Blob, textSelector = 'body'): Promise<string> {
  const html = await blob.text();
  const document = new DOMParser().parseFromString(DOMPurify.sanitize(html), 'text/html');
  return getReadableText(document, textSelector);
}

export async function extractTextFromMarkdown(blob: Blob): Promise<string> {
  return postProcessText(await blob.text(), false);
}

export async function extractTextFromEpub(blob: Blob): Promise<string> {
  // epub.js reads the zip through the JSZip global, as ST loads them
  if (!('JSZip' in window)) (window as any).JSZip = (await import('jszip')).default;
  const ePub = (await import('epubjs')).default as any;
  const book = ePub(blob);
  await book.ready;
  const sectionPromises: Array<Promise<string>> = [];
  book.spine.each((section: any) => {
    sectionPromises.push((async () => {
      const chapter = await book.load(section.href);
      if (!(chapter instanceof Document) || !chapter.body?.textContent) return '';
      return chapter.body.textContent.trim();
    })());
  });
  const content = await Promise.all(sectionPromises);
  return postProcessText(content.filter(text => text).join('\n'), false);
}

/** ST extractTextFromOffice: through the `office` server plugin (/api/plugins/office). */
export async function extractTextFromOffice(blob: Blob): Promise<string> {
  const available = await fetch('/api/plugins/office/probe', { method: 'POST' }).then(r => r.ok, () => false);
  if (!available) throw new Error('Importing Office documents requires a server plugin. Please refer to the documentation for more information.');
  const base64 = await getBase64Async(blob as File);
  const response = await fetch('/api/plugins/office/parse', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: base64 }) });
  if (!response.ok) throw new Error('Failed to parse the Office document');
  return postProcessText(await response.text(), false);
}
