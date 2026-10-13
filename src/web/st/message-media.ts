/**
 * Pictures, videos, audio and files attached to chat messages, kept as ST 1.19 keeps them:
 * `extra.media` ({ url, type, title?, source? }[]) shown as a list or a gallery (`extra.media_display`,
 * `extra.media_index`), and `extra.files` ({ url, name, size, text? }[]). Rendering and the per-item
 * actions follow ST's appendMediaToMessage and scripts/chats.js.
 */
import type { ChatMessage } from '@core/st/types';
import { st, powerUser } from './state';
import { eventSource, event_types } from './bus';
import { Popup, POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup';
import { escapeHtml } from './util';
import { t } from '../i18n';

export const MEDIA_TYPE = { IMAGE: 'image', VIDEO: 'video', AUDIO: 'audio' } as const;
export const MEDIA_DISPLAY = { LIST: 'list', GALLERY: 'gallery' } as const;
export const MEDIA_SOURCE = { API: 'api', UPLOAD: 'upload', GENERATED: 'generated', CAPTIONED: 'captioned' } as const;

export interface MediaAttachment { url: string; type?: string; title?: string; source?: string }
export interface FileAttachment { url: string; name?: string; size?: number; text?: string; created?: number }

// ---- migration ------------------------------------------------------------------------------------

const isPlainProperty = (obj: object, name: string) => {
  const d = Object.getOwnPropertyDescriptor(obj, name);
  return !!d && !!d.enumerable && !!d.configurable && !!d.writable;
};

/** Keep `extra.<plain>` readable for old code: a non-enumerable getter over the first matching array item. */
function addArrayAutoWrapper(obj: any, plain: string, array: string, filter: (v: any) => boolean = () => true, map: (v: any) => any = v => v): void {
  if (typeof Object.getOwnPropertyDescriptor(obj, plain)?.get === 'function') return;
  Object.defineProperty(obj, plain, {
    get() {
      const items = Array.isArray(this[array]) ? this[array].filter(filter).map(map) : [];
      return items.length ? items[0] : undefined;
    },
    // setting it would be ambiguous, as in ST: write to the array instead
    set() { console.warn(`[myTavern] '${plain}' of a message is read-only; change '${array}' instead`); },
    enumerable: false,
    configurable: false,
  });
}

/**
 * ST ensureMessageMediaIsArray: moves `extra.image`, `extra.image_swipes`, `extra.video` and `extra.file`
 * (chats from before ST 1.19, and older myTavern ones with `extra.images`) into the arrays.
 */
export function ensureMessageMediaIsArray(mes: any): void {
  const extra = mes?.extra;
  if (!extra || typeof extra !== 'object') return;
  if (isPlainProperty(extra, 'file')) {
    if (!Array.isArray(extra.files)) extra.files = [];
    const file = extra.file;
    delete extra.file;
    if (file) extra.files.push(file);
  }
  const addMedia = (type: string, url: unknown) => {
    if (typeof url !== 'string' || !url) return;
    if (!Array.isArray(extra.media)) extra.media = [];
    if (!extra.media.some((m: MediaAttachment) => m.url === url)) extra.media.push({ type, url });
  };
  if (Array.isArray(extra.image_swipes)) {
    for (const url of extra.image_swipes) addMedia(MEDIA_TYPE.IMAGE, url);
    if (extra.image_swipes.length) extra.media_display = MEDIA_DISPLAY.GALLERY;
    delete extra.image_swipes;
  }
  if (Array.isArray(extra.images)) {
    for (const url of extra.images) addMedia(MEDIA_TYPE.IMAGE, url);
    delete extra.images;
  }
  if (isPlainProperty(extra, 'image')) {
    const image = extra.image;
    delete extra.image;
    addMedia(MEDIA_TYPE.IMAGE, image);
    if (extra.media_display === MEDIA_DISPLAY.GALLERY && Array.isArray(extra.media)) {
      const selected = extra.media.findIndex((m: MediaAttachment) => m.url === image);
      if (selected > -1) extra.media_index = selected;
    }
  }
  if (isPlainProperty(extra, 'video')) {
    const video = extra.video;
    delete extra.video;
    addMedia(MEDIA_TYPE.VIDEO, video);
  }
  addArrayAutoWrapper(extra, 'file', 'files');
  addArrayAutoWrapper(extra, 'image', 'media', m => (m.type ?? MEDIA_TYPE.IMAGE) === MEDIA_TYPE.IMAGE, m => m.url);
  addArrayAutoWrapper(extra, 'video', 'media', m => m.type === MEDIA_TYPE.VIDEO, m => m.url);
}

/** Migrate a message and the extras of all its swipes. */
export function migrateMessageMedia(mes: ChatMessage): void {
  ensureMessageMediaIsArray(mes);
  for (const info of (mes as any).swipe_info ?? []) ensureMessageMediaIsArray(info);
}

export function getMediaDisplay(mes: any): string {
  const value = mes?.extra?.media_display || powerUser().media_display || MEDIA_DISPLAY.LIST;
  return Object.values(MEDIA_DISPLAY).includes(value) ? value : MEDIA_DISPLAY.LIST;
}
export function getMediaIndex(mes: any): number {
  if (!Array.isArray(mes?.extra?.media)) return 0;
  const value = Number(mes.extra.media_index);
  return Number.isNaN(value) || value < 0 || value >= mes.extra.media.length ? 0 : value;
}

// ---- rendering ------------------------------------------------------------------------------------

const CONTROLS = () => `<div title="${t('Enlarge')}" class="right_menu_button fa-lg fa-solid fa-magnifying-glass mes_media_enlarge"></div>
  <div title="${t('Delete')}" class="right_menu_button fa-lg fa-solid fa-trash-can mes_media_delete"></div>`;
const GALLERY = () => `<div class="mes_img_swipes">
  <div title="${t('Previous')}" class="right_menu_button fa-lg fa-solid fa-chevron-left mes_img_swipe_left"></div>
  <div class="mes_img_swipe_counter"></div>
  <div title="${t('Next')}" class="right_menu_button fa-lg fa-solid fa-chevron-right mes_img_swipe_right"></div>
</div>`;

function mediaBlock(item: MediaAttachment, index: number, mes: any): HTMLElement {
  const box = document.createElement('div');
  box.dataset.index = String(index);
  const title = item.title || mes.extra?.title || '';
  const type = item.type || MEDIA_TYPE.IMAGE;
  if (type === MEDIA_TYPE.VIDEO) {
    box.className = 'mes_media_container mes_video_container';
    box.innerHTML = `<div class="mes_video_controls">${CONTROLS()}</div><video class="mes_video" controls preload="metadata"></video>`;
    const video = box.querySelector('video')!;
    video.src = item.url;
    video.title = title;
    video.onerror = () => video.classList.add('error');
  } else if (type === MEDIA_TYPE.AUDIO) {
    box.className = 'mes_media_container mes_audio_container';
    box.innerHTML = `<div class="mes_img_controls"><div title="${t('Delete')}" class="right_menu_button fa-lg fa-solid fa-trash-can mes_media_delete"></div></div><audio class="mes_audio" controls preload="metadata"></audio>`;
    const audio = box.querySelector('audio')!;
    audio.src = item.url;
    audio.title = title;
  } else {
    box.className = 'mes_media_container mes_img_container';
    box.innerHTML = `<div class="mes_img_controls">${CONTROLS()}</div><img class="mes_img" alt="">`;
    const img = box.querySelector('img')!;
    img.onload = () => img.classList.remove('error');
    img.onerror = () => img.classList.add('error');
    img.src = item.url;
    img.title = title;
  }
  return box;
}

const humanSize = (bytes: number) => (bytes < 1024 ? `${bytes} B` : bytes < 1048576 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / 1048576).toFixed(1)} MiB`);

/** ST appendMediaToMessage: (re)fill a message element's media and file wrappers. */
export function renderMessageMedia(el: HTMLElement, mes: any): void {
  migrateMessageMedia(mes);
  const mediaWrapper = el.querySelector<HTMLElement>('.mes_media_wrapper');
  const fileWrapper = el.querySelector<HTMLElement>('.mes_file_wrapper');
  if (!mediaWrapper || !fileWrapper) return;
  const media: MediaAttachment[] = Array.isArray(mes.extra?.media) ? mes.extra.media : [];
  const files: FileAttachment[] = Array.isArray(mes.extra?.files) ? mes.extra.files : [];
  const display = media.length ? getMediaDisplay(mes) : null;
  if (display) el.setAttribute('data-media-display', display);
  else el.removeAttribute('data-media-display');
  // a reply that is only a picture (inline_image false) hides its text, as in ST
  el.querySelector('.mes_text')?.classList.toggle('inline_media', !!media.length && mes.extra?.inline_image === false);

  const blocks: HTMLElement[] = [];
  if (display === MEDIA_DISPLAY.GALLERY) {
    const index = getMediaIndex(mes);
    const block = mediaBlock(media[index], index, mes);
    block.classList.add('img_swipes');
    block.insertAdjacentHTML('beforeend', GALLERY());
    block.querySelector('.mes_img_swipe_counter')!.textContent = `${index + 1}/${media.length}`;
    blocks.push(block);
  } else media.forEach((item, i) => blocks.push(mediaBlock(item, i, mes)));
  mediaWrapper.replaceChildren(...blocks);

  fileWrapper.replaceChildren(...files.map((file, i) => {
    const box = document.createElement('div');
    box.className = 'mes_media_container mes_file_container';
    box.dataset.index = String(i);
    box.innerHTML = `<div class="fa-lg fa-solid fa-file-alt mes_file_icon"></div><div class="mes_file_name"></div><div class="mes_file_size"></div>
      <div class="right_menu_button mes_file_open fa-solid fa-magnifying-glass" title="${t('View contents')}"></div>
      <div class="right_menu_button mes_file_delete fa-solid fa-trash-can" title="${t('Remove the file')}"></div>`;
    const name = box.querySelector<HTMLElement>('.mes_file_name')!;
    name.textContent = name.title = file.name ?? file.url;
    box.querySelector<HTMLElement>('.mes_file_size')!.textContent = typeof file.size === 'number' ? humanSize(file.size) : '';
    return box;
  }));
}

// ---- actions ----------------------------------------------------------------------------------------

/** ST expandMessageMedia: the picture or video full size in a popup (pictures zoom on click). */
export function expandMessageMedia(mes: any, mediaIndex: number): void {
  const item: MediaAttachment | undefined = mes?.extra?.media?.[mediaIndex];
  if (!item || item.type === MEDIA_TYPE.AUDIO) return;
  const media = item.type === MEDIA_TYPE.VIDEO ? Object.assign(document.createElement('video'), { controls: true, autoplay: true }) : document.createElement('img');
  media.src = item.url;
  media.classList.add('img_enlarged');
  media.addEventListener('click', e => {
    media.classList.toggle('zoomed', !media.classList.contains('zoomed') && media.nodeName === 'IMG');
    e.stopPropagation();
  });
  const holder = document.createElement('div');
  holder.className = 'img_enlarged_holder';
  holder.append(media);
  const container = document.createElement('div');
  container.className = 'img_enlarged_container';
  container.append(holder);
  const title = item.title || mes.extra?.title || '';
  if (title.trim()) {
    const pre = document.createElement('pre');
    pre.innerHTML = `<code class="img_enlarged_title txt">${escapeHtml(title)}</code>`;
    pre.addEventListener('click', e => e.stopPropagation());
    container.append(pre);
  }
  const popup = new Popup(container, POPUP_TYPE.DISPLAY, '', { large: true, transparent: true });
  popup.dlg.style.width = 'unset';
  popup.dlg.style.height = 'unset';
  popup.dlg.addEventListener('click', () => popup.completeCancelled());
  void popup.show();
}

async function deleteFromServer(endpoint: string, url: string | undefined): Promise<void> {
  // only what this server keeps: not inline pictures or other sites
  if (!url || (/^(data:|https?:\/\/)/i.test(url) && !url.startsWith(location.origin))) return;
  const path = url.startsWith(location.origin) ? url.slice(location.origin.length) : url;
  const res = await fetch(endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path }) });
  if (res.ok && endpoint.includes('images')) await eventSource.emit(event_types.MEDIA_ATTACHMENT_DELETED, url);
}

/** ST deleteMessageMedia: remove one item (or all), optionally deleting the files the server keeps. */
export async function deleteMessageMedia(mes: any, mediaIndex: number): Promise<boolean> {
  const media: MediaAttachment[] | undefined = mes?.extra?.media;
  if (!Array.isArray(media) || mediaIndex < 0 || mediaIndex >= media.length) return false;
  let fromServer = true;
  const result = await Popup.show.confirm(t('Delete the media in the message?'), t("This action can't be undone."), {
    okButton: t('Delete this one'),
    cancelButton: false,
    customButtons: [
      { text: t('Delete all'), appendAtEnd: true, result: POPUP_RESULT.CUSTOM1 },
      { text: t('Cancel'), appendAtEnd: true, result: POPUP_RESULT.CANCELLED },
    ],
    customInputs: [{ type: 'checkbox', label: t('Also delete files from server'), id: 'mt_delete_media_files', defaultState: true }],
    onClose: popup => { fromServer = Boolean(popup.inputResults?.get('mt_delete_media_files') ?? false); },
  });
  if (!result || result === POPUP_RESULT.CANCELLED) return false;
  const urls = [media[mediaIndex].url];
  media.splice(mediaIndex, 1);
  if (mes.extra.media_index === mediaIndex) mes.extra.media_index = Math.max(0, Math.min(mediaIndex - 1, media.length - 1));
  if (result === POPUP_RESULT.CUSTOM1) {
    urls.push(...media.map(m => m.url));
    delete mes.extra.media;
    delete mes.extra.inline_image;
    delete mes.extra.title;
    delete mes.extra.append_title;
  }
  if (fromServer) for (const url of urls) await deleteFromServer('/api/images/delete', url);
  return true;
}

/** ST onImageSwiped: step through a gallery, wrapping around at either end. */
export async function swipeMessageMedia(mes: any, element: HTMLElement, direction: 'left' | 'right'): Promise<boolean> {
  const media = mes?.extra?.media;
  if (!Array.isArray(media) || !media.length || getMediaDisplay(mes) !== MEDIA_DISPLAY.GALLERY) return false;
  await eventSource.emit(event_types.IMAGE_SWIPED, { message: mes, element: (window as any).jQuery?.(element) ?? element, direction });
  if (media.length === 1) return false;
  const current = getMediaIndex(mes);
  mes.extra.media_index = direction === 'left' ? (current === 0 ? media.length - 1 : current - 1) : (current === media.length - 1 ? 0 : current + 1);
  return true;
}

export function switchMediaDisplay(mes: any, display: string): void {
  mes.extra ??= {};
  mes.extra.media_display = display;
}

/** ST viewMessageFile: a file's text in a popup. */
export async function viewMessageFile(mes: any, fileIndex: number): Promise<void> {
  const file: FileAttachment | undefined = mes?.extra?.files?.[fileIndex];
  if (!file) return;
  let text = file.text;
  if (text === undefined) {
    const res = await fetch(file.url);
    text = res.ok ? await res.text() : t`Could not read the file (HTTP ${res.status})`;
  }
  await callGenericPopup(`<h3>${escapeHtml(file.name ?? '')}</h3><pre class="mt-file-view" style="white-space: pre-wrap; text-align: left;">${escapeHtml(text)}</pre>`, POPUP_TYPE.TEXT, '', { wide: true, large: true, allowVerticalScrolling: true });
}

/** ST deleteMessageFile: remove a file from the message and the server. */
export async function deleteMessageFile(mes: any, fileIndex: number): Promise<boolean> {
  const files: FileAttachment[] | undefined = mes?.extra?.files;
  if (!Array.isArray(files) || fileIndex < 0 || fileIndex >= files.length) return false;
  if ((await callGenericPopup(t('Delete this file?'), POPUP_TYPE.CONFIRM)) !== POPUP_RESULT.AFFIRMATIVE) return false;
  const [removed] = files.splice(fileIndex, 1);
  await deleteFromServer('/api/files/delete', removed?.url);
  return true;
}

// ---- attaching files ----------------------------------------------------------------------------------

const mediaTypeOf = (mime: string) => (mime.startsWith('image/') ? MEDIA_TYPE.IMAGE : mime.startsWith('video/') ? MEDIA_TYPE.VIDEO : mime.startsWith('audio/') ? MEDIA_TYPE.AUDIO : null);
const TEXT_EXTENSIONS = /\.(txt|md|markdown|json|jsonl|csv|tsv|log|ya?ml|xml|html?|css|js|mjs|ts|tsx|jsx|py|java|c|cpp|h|cs|go|rs|rb|php|sh|bat|ps1|ini|toml|cfg|conf|sql|srt|vtt)$/i;
const isTextFile = (file: File) => file.type.startsWith('text/') || /json|xml|javascript|yaml|csv/.test(file.type) || TEXT_EXTENSIONS.test(file.name);
/** Pictures, videos, audio and text files can be attached (ST also converts PDF and office files to text). */
export const isAttachable = (file: File) => !!mediaTypeOf(file.type) || isTextFile(file);

const base64Of = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
  reader.onerror = () => reject(reader.error);
  reader.readAsDataURL(file);
});
const hashOf = (text: string) => { let h = 0; for (const ch of text) h = (Math.imul(31, h) + ch.charCodeAt(0)) | 0; return Math.abs(h); };

async function postJson(url: string, body: unknown): Promise<any> {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error((await res.text()) || `HTTP ${res.status}`);
  return res.json();
}

/**
 * ST populateFileAttachment: pictures, videos and audio go to user/images/<character>/ and into
 * `extra.media` (the last one shown in a gallery); text files go to user/files/ and into `extra.files`.
 */
export async function attachFiles(mes: any, files: File[], folder = st.character?.name ?? ''): Promise<void> {
  mes.extra ??= {};
  ensureMessageMediaIsArray(mes);
  for (const file of files) {
    const prefix = `${Date.now()}_${hashOf(file.name)}`;
    const type = mediaTypeOf(file.type);
    if (type) {
      const extension = file.name.split('.').pop()?.toLowerCase() || file.type.split('/')[1] || 'png';
      const { path } = await postJson('/api/images/upload', { image: await base64Of(file), format: extension, ch_name: folder, filename: prefix });
      if (!Array.isArray(mes.extra.media)) mes.extra.media = [];
      mes.extra.media.push({ url: path, type, title: file.name, source: MEDIA_SOURCE.UPLOAD });
      mes.extra.media_index = mes.extra.media.length - 1;
      mes.extra.inline_image = true;
    } else if (isTextFile(file)) {
      const { path } = await postJson('/api/files/upload', { name: `${prefix}.txt`, data: await base64Of(file) });
      if (!Array.isArray(mes.extra.files)) mes.extra.files = [];
      mes.extra.files.push({ url: path, size: file.size, name: file.name, created: Date.now() });
    } else throw new Error(t`This kind of file isn't supported yet: ${file.name}`);
  }
}

/** Ask for files to attach (the browser's file picker). */
export function pickFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.accept = 'image/*,video/*,audio/*,text/*,.md,.json,.csv,.log,.yaml,.yml,.xml,.html';
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

// ---- files waiting in the input box ---------------------------------------------------------------

let pending: File[] = [];
const pendingListeners = new Set<() => void>();
export const pendingAttachments = () => pending;
export function onPendingAttachments(fn: () => void): () => void {
  pendingListeners.add(fn);
  return () => void pendingListeners.delete(fn);
}
function setPending(files: File[]): void {
  pending = files;
  for (const fn of pendingListeners) fn();
}
export function addPendingAttachments(files: File[]): string[] {
  const rejected = files.filter(f => !isAttachable(f)).map(f => f.name);
  const fresh = files.filter(f => isAttachable(f) && !pending.some(p => p.name === f.name && p.size === f.size && p.lastModified === f.lastModified));
  setPending([...pending, ...fresh]);
  return rejected;
}
export const removePendingAttachment = (index: number) => setPending(pending.filter((_, i) => i !== index));
export const clearPendingAttachments = () => setPending([]);

/** Upload what waits in the input box: the `extra` a new user message takes, or undefined when nothing waits. */
export async function takePendingAttachments(): Promise<Record<string, unknown> | undefined> {
  if (!pending.length) return undefined;
  const holder: any = { extra: {} };
  await attachFiles(holder, pending);
  clearPendingAttachments();
  // plain values only: the getters ensureMessageMediaIsArray adds belong to the message itself
  return JSON.parse(JSON.stringify(holder.extra));
}

/** ST's #file_form above the input box: the waiting files, each removable. */
export function renderPendingAttachments(form: HTMLElement): void {
  form.classList.toggle('displayNone', !pending.length);
  form.replaceChildren(...pending.map((file, i) => {
    const row = document.createElement('div');
    row.className = 'file_attached';
    const icon = mediaTypeOf(file.type) === MEDIA_TYPE.IMAGE ? 'fa-image' : mediaTypeOf(file.type) ? 'fa-photo-film' : 'fa-file-alt';
    row.innerHTML = `<i class="fa-solid ${icon}"></i><span class="file_name"></span><span class="file_size"></span><button type="button" class="menu_button mt-file-remove" title="${t('Remove')}"><i class="fa fa-times"></i></button>`;
    row.querySelector('.file_name')!.textContent = file.name;
    row.querySelector('.file_size')!.textContent = humanSize(file.size);
    row.querySelector('button')!.addEventListener('click', () => removePendingAttachment(i));
    return row;
  }));
}

// ---- saving pictures from replies -------------------------------------------------------------------

/**
 * ST processImageAttachment: pictures that came with a reply; inline (data:) ones are stored under
 * user/images/<name>/ first so the chat file keeps a link rather than the picture itself.
 */
export async function attachReplyImages(mes: any, imageUrls: unknown[]): Promise<void> {
  const urls = [...new Set(imageUrls.filter((u): u is string => typeof u === 'string' && !!u))];
  if (!urls.length) return;
  mes.extra ??= {};
  ensureMessageMediaIsArray(mes);
  if (!Array.isArray(mes.extra.media)) mes.extra.media = [];
  for (const [index, imageUrl] of urls.entries()) {
    let url = imageUrl;
    const inline = /^data:(.*?);base64,(.*)$/.exec(imageUrl);
    if (inline) {
      const res = await fetch('/api/images/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: inline[2], format: inline[1].split('/')[1], ch_name: mes.name ?? st.character?.name ?? '', filename: `inline_image_${Date.now()}_${index}` }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Failed to save the image');
      url = data.path;
    }
    mes.extra.media.push({ url, type: MEDIA_TYPE.IMAGE, source: MEDIA_SOURCE.API });
    mes.extra.inline_image = true;
  }
}
