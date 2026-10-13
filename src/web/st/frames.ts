/**
 * Tavern Helper message front-ends: a code block whose text looks like an HTML page
 * (`html>`, `<head>`, `<body`) is replaced by an iframe named `TH-message--<mesid>--<n>`
 * running the page with the Tavern Helper API. Same triggers as JS-Slash-Runner's render store:
 * render events of a message, chat load, deletions.
 */
import { eventSource, event_types } from './bus';
import { chat, st } from './state';
import { depthUnits } from '@core/st/history';
import { isFrontend } from './format';
import { thSettings, setFrameContent, useBlobUrl } from './th/scripts';
import { disposeIframe } from './th/iframe-lifecycle';
import { getThumbnailUrl } from './chat-dom';
// the Tailwind browser build Tavern Helper bundles (lib/tailwindcss.min.js), from npm
import tailwindUrl from '@tailwindcss/browser?url';
import { t } from '../i18n';

const THIRD_PARTY_MESSAGE = `<link rel="stylesheet" href="https://testingcf.jsdelivr.net/npm/@fortawesome/fontawesome-free/css/all.min.css" />
<script src="${tailwindUrl}"></script>
<script src="https://testingcf.jsdelivr.net/npm/jquery/dist/jquery.min.js"></script>
<script src="https://testingcf.jsdelivr.net/npm/jquery-ui/dist/jquery-ui.min.js"></script>
<link rel="stylesheet" href="https://testingcf.jsdelivr.net/npm/jquery-ui/themes/base/theme.min.css" />
<script src="https://testingcf.jsdelivr.net/npm/jquery-ui-touch-punch"></script>
<script src="https://testingcf.jsdelivr.net/npm/vue/dist/vue.runtime.global.prod.min.js"></script>
<script src="https://testingcf.jsdelivr.net/npm/vue-router/dist/vue-router.global.prod.min.js"></script>`;

/** TH's min-height `vh` rewrite: an auto-sized iframe must not size itself by its own viewport. */
export function replaceVhInContent(content: string): string {
  const hasCss = /min-height\s*:\s*[^;{}]*\d+(?:\.\d+)?vh/i.test(content);
  const hasInline = /style\s*=\s*(["'])[\s\S]*?min-height\s*:\s*[^;]*?\d+(?:\.\d+)?vh[\s\S]*?\1/i.test(content);
  const hasJs = /(\.style\.minHeight\s*=\s*(["']))([\s\S]*?vh)(\2)/i.test(content) || /(setProperty\s*\(\s*(["'])min-height\2\s*,\s*(["']))([\s\S]*?vh)(\3\s*\))/i.test(content);
  if (!hasCss && !hasInline && !hasJs) return content;
  const conv = (v: string) =>
    v.replace(/(\d+(?:\.\d+)?)vh\b/gi, (m, n) => {
      const x = parseFloat(n);
      if (!Number.isFinite(x)) return m;
      return x === 100 ? 'var(--TH-viewport-height)' : `calc(var(--TH-viewport-height) * ${x / 100})`;
    });
  content = content.replace(/(min-height\s*:\s*)([^;{}]*?\d+(?:\.\d+)?vh)(?=\s*[;}])/gi, (_m, p: string, v: string) => p + conv(v));
  content = content.replace(/(style\s*=\s*(["']))([^"']*?)(\2)/gi, (m, p: string, _q: string, s: string, sfx: string) =>
    /min-height\s*:\s*[^;]*vh/i.test(s) ? p + s.replace(/(min-height\s*:\s*)([^;]*?\d+(?:\.\d+)?vh)/gi, (_x, a: string, b: string) => a + conv(b)) + sfx : m,
  );
  content = content.replace(/(\.style\.minHeight\s*=\s*(["']))([\s\S]*?)(\2)/gi, (m, p: string, _q: string, v: string, sfx: string) => (/\b\d+(?:\.\d+)?vh\b/i.test(v) ? p + conv(v) + sfx : m));
  content = content.replace(/(setProperty\s*\(\s*(["'])min-height\2\s*,\s*(["']))([\s\S]*?)(\3\s*\))/gi, (m, p: string, _a: string, _b: string, v: string, sfx: string) =>
    /\b\d+(?:\.\d+)?vh\b/i.test(v) ? p + conv(v) + sfx : m,
  );
  return content;
}

export function userAvatarPath(): string {
  return `./User Avatars/${st.settings?.personaAvatar ?? ''}`;
}

export function charAvatarPath(): string {
  const a = st.character?.avatar;
  return a ? `/characters/${a}` : '';
}

/** TH createSrcContent for message front-ends */
export function messageSrcdoc(content: string, blob = false): string {
  content = replaceVhInContent(content);
  return `<!DOCTYPE html>
<html>
<head>
${blob ? `<base href="${location.origin}/">` : ''}
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<style>
*,*::before,*::after{box-sizing:border-box;}
html,body{margin:0!important;padding:0;overflow:hidden!important;max-width:100%!important;}
.user_avatar,.user-avatar{background-image:url('${userAvatarPath()}')}
.char_avatar,.char-avatar{background-image:url('${charAvatarPath()}')}
</style>
${THIRD_PARTY_MESSAGE}
<script src="/th/predefine.js"></script>
<script src="/th/adjust_viewport.js"></script>
<script src="/th/adjust_iframe_height.js"></script>
</head>
<body>
${content}
</body>
</html>
`;
}

function renderEnabled(): boolean {
  return thSettings().render?.enabled !== false;
}

/** Messages that should have front-ends rendered (TH calcToRender). */
function toRender(): number[] {
  const msgs = chat();
  const first = Number(document.querySelector('#chat > .mes')?.getAttribute('mesid') ?? msgs.length);
  const depth = Number(thSettings().render?.depth ?? 0);
  const ignoreHidden = !!thSettings().render?.depth_ignore_hidden;
  const ids: number[] = [];
  for (let i = first; i < msgs.length; i++) if (!ignoreHidden || !msgs[i]?.is_system) ids.push(i);
  // depth in units: one model response with its steps counts once
  return depth > 0 ? depthUnits(ids, i => msgs[i]).slice(-depth).flat() : ids;
}

const frames = new Map<HTMLIFrameElement, { content: string; blob: boolean }>();

function destroyFrame(iframe: HTMLIFrameElement) {
  frames.delete(iframe);
  disposeIframe(iframe);
}

/** Replace front-end code blocks of one message with iframes. */
export function renderMessageFrontends(messageId: number): void {
  if (!renderEnabled()) return;
  const mes = document.querySelector<HTMLElement>(`#chat > .mes[mesid="${messageId}"]`);
  if (!mes) return;
  const text = mes.querySelector<HTMLElement>('.mes_text');
  if (!text) return;
  let index = 0;
  for (const pre of [...text.querySelectorAll<HTMLPreElement>('pre')]) {
    if (!isFrontend(pre.textContent ?? '')) continue;
    let wrapper = pre.parentElement;
    if (!wrapper?.classList.contains('TH-render')) {
      wrapper = document.createElement('div');
      wrapper.className = 'TH-render';
      pre.replaceWith(wrapper);
      wrapper.appendChild(pre);
    }
    const code = pre.querySelector('code') ?? pre;
    const content = code.textContent ?? '';
    const id = `TH-message--${messageId}--${index++}`;
    const old = wrapper.querySelector<HTMLIFrameElement>('iframe');
    const state = old ? frames.get(old) : undefined;
    if (old && old.id === id && state?.content === content && state.blob === useBlobUrl()) continue;
    if (old) destroyFrame(old);
    wrapper.querySelector('.TH-collapse-code-block-button')?.remove();
    pre.classList.add('mt-hidden');
    const iframe = document.createElement('iframe');
    iframe.id = id;
    iframe.name = id;
    iframe.setAttribute('loading', 'lazy');
    iframe.setAttribute('frameborder', '0');
    iframe.className = 'w-full';
    iframe.style.width = '100%';
    setFrameContent(iframe, messageSrcdoc(content, useBlobUrl()));
    void eventSource.emit('message_iframe_render_started', id);
    iframe.addEventListener('load', () => void eventSource.emit('message_iframe_render_ended', id));
    frames.set(iframe, { content, blob: useBlobUrl() });
    wrapper.appendChild(iframe);
  }
}

/** Collapse code blocks that are front-ends but not rendered ("frontend_only"), like TH. */
function collapseCodeBlocks(messageId: number): void {
  const mode = thSettings().render?.collapse_code_block ?? 'frontend_only';
  const mes = document.querySelector<HTMLElement>(`#chat > .mes[mesid="${messageId}"]`);
  for (const pre of mes?.querySelectorAll<HTMLPreElement>('.mes_text pre') ?? []) {
    const front = isFrontend(pre.textContent ?? '');
    if (pre.parentElement?.classList.contains('TH-render') && pre.parentElement.querySelector('iframe')) continue;
    if (mode === 'none' || (mode === 'frontend_only' && !front)) {
      pre.parentElement?.querySelector('.TH-collapse-code-block-button')?.remove();
      pre.classList.remove('mt-hidden');
      continue;
    }
    if (pre.previousElementSibling?.classList.contains('TH-collapse-code-block-button')) continue;
    let wrapper = pre.parentElement;
    if (!wrapper?.classList.contains('TH-render')) {
      wrapper = document.createElement('div');
      wrapper.className = 'TH-render';
      pre.replaceWith(wrapper);
      wrapper.appendChild(pre);
    }
    const btn = document.createElement('div');
    btn.className = 'TH-collapse-code-block-button';
    btn.textContent = front ? t('Show frontend code block') : t('Show code block');
    btn.addEventListener('click', () => {
      const hidden = pre.classList.toggle('mt-hidden');
      btn.textContent = hidden ? (front ? t('Show frontend code block') : t('Show code block')) : front ? t('Hide frontend code block') : t('Hide code block');
    });
    wrapper.prepend(btn);
    pre.classList.add('mt-hidden');
  }
}

export function renderAllFrontends(): void {
  const wanted = new Set(renderEnabled() ? toRender() : []);
  for (const iframe of [...frames.keys()]) {
    const id = Number(iframe.closest('#chat > .mes')?.getAttribute('mesid'));
    if (!iframe.isConnected || !wanted.has(id)) {
      const wrapper = iframe.parentElement;
      destroyFrame(iframe);
      wrapper?.querySelector('pre')?.classList.remove('mt-hidden');
    }
  }
  for (const mes of document.querySelectorAll<HTMLElement>('#chat > .mes[mesid]')) {
    const id = Number(mes.getAttribute('mesid'));
    if (wanted.has(id)) renderMessageFrontends(id);
    if (renderEnabled()) collapseCodeBlocks(id);
    else for (const pre of mes.querySelectorAll('pre')) {
      pre.parentElement?.querySelector('.TH-collapse-code-block-button')?.remove();
      pre.classList.remove('mt-hidden');
    }
  }
}

function onMessageRendered(messageId: number | string): void {
  const id = Number(messageId);
  if (Number.isNaN(id)) return;
  renderAllFrontends();
}

let installed = false;
export function installFrontendRenderer(): void {
  if (installed) return;
  installed = true;
  const chatElement = document.getElementById('chat');
  if (chatElement) new MutationObserver(() => {
    for (const iframe of [...frames.keys()]) if (!iframe.isConnected) destroyFrame(iframe);
  }).observe(chatElement, { childList: true, subtree: true });
  eventSource.on(event_types.CHAT_LOADED, () => renderAllFrontends());
  for (const e of [event_types.CHARACTER_MESSAGE_RENDERED, event_types.USER_MESSAGE_RENDERED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED]) {
    eventSource.on(e, (id: number | string) => onMessageRendered(id));
  }
  for (const e of [event_types.MESSAGE_DELETED, event_types.MORE_MESSAGES_LOADED]) {
    eventSource.on(e, () => renderAllFrontends());
  }
  window.addEventListener('resize', () => {
    for (const f of document.querySelectorAll<HTMLIFrameElement>('#chat iframe[id^="TH-message--"]')) f.contentWindow?.postMessage({ type: 'TH_UPDATE_VIEWPORT_HEIGHT' }, '*');
  });
}

export { getThumbnailUrl };
