/**
 * Page globals that SillyTavern provides and extensions rely on: `$`/`jQuery` (ST's own build,
 * loaded by index.html, npm fallback), `_`, `toastr`, `YAML`, `z`, `showdown`, `DOMPurify`, `hljs`,
 * plus `SillyTavern`, `TavernHelper` and `EjsTemplate`, and ST's document-level UI behaviour
 * (inline drawers, drawer toggles) that extension settings panels depend on.
 */
import lodash from 'lodash';
import jQueryNpm from 'jquery';
import YAML from 'yaml';
import * as zod from 'zod';
import showdown from 'showdown';
import DOMPurify from 'dompurify';
import { hljs, installSanitizerHooks } from './format';
import { installSillyTavernGlobal } from './context';
import { buildTavernHelper } from './th';
import { demacroOnPrompt, demacroOnRender } from './th/chat';
import { installPromptTemplate } from './ejs';
import { installQuickReply } from './quick-reply';
import { installContextManager } from './context-manager';
import { installVectors } from './vectors';
import { st } from './state';
import { installFrontendRenderer } from './frames';
import { installOptimize } from './th/optimize';
import { eventSource, event_types } from './bus';
import { bindInput, configureSlashExtensions } from './slash';
import { installTheme } from './theme';
import { extensionEnabled, captureLoadedExtensions } from './extensions';
import { installSTModules } from './st-modules';

type W = Window & Record<string, any>;

/** Minimal toastr for when ST's lib isn't reachable. */
function fallbackToastr() {
  const box = () => {
    let c = document.getElementById('toast-container');
    if (!c) {
      c = document.createElement('div');
      c.id = 'toast-container';
      c.className = 'toast-top-center';
      document.body.appendChild(c);
    }
    return c;
  };
  const show = (type: string) => (message: string, title?: string, opts: any = {}) => {
    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.innerHTML = `${title ? `<div class="toast-title"></div>` : ''}<div class="toast-message"></div>`;
    if (title) el.querySelector('.toast-title')!.textContent = title;
    el.querySelector('.toast-message')!.textContent = String(message ?? '');
    el.addEventListener('click', ev => {
      opts.onclick?.(ev);
      el.remove();
    });
    box().appendChild(el);
    const timeOut = opts.timeOut ?? 4000;
    if (timeOut > 0) setTimeout(() => el.remove(), timeOut);
    return { remove: () => el.remove() };
  };
  return { info: show('info'), success: show('success'), warning: show('warning'), error: show('error'), clear: () => box().replaceChildren(), remove: () => box().replaceChildren(), options: {} as any };
}

let installed = false;
export function installGlobals(): void {
  if (installed) return;
  installed = true;
  const w = window as W;
  if (!w.jQuery) {
    w.$ = w.jQuery = jQueryNpm;
  }
  w._ = lodash;
  w.YAML = YAML;
  w.z = zod;
  w.showdown = showdown;
  w.DOMPurify = DOMPurify;
  w.hljs = hljs;
  if (!w.toastr) w.toastr = fallbackToastr();
  Object.assign(w.toastr.options, {
    positionClass: 'toast-top-center',
    closeButton: false,
    progressBar: false,
    showDuration: 250,
    hideDuration: 250,
    timeOut: 4000,
    extendedTimeOut: 10000,
    showEasing: 'linear',
    hideEasing: 'linear',
    showMethod: 'fadeIn',
    hideMethod: 'fadeOut',
    escapeHtml: true,
  });

  installSanitizerHooks();
  installSillyTavernGlobal();
  installSTModules();
  captureLoadedExtensions();
  configureSlashExtensions();
  if (extensionEnabled('JS-Slash-Runner')) w.TavernHelper = buildTavernHelper();
  if (extensionEnabled('ST-Prompt-Template')) installPromptTemplate();
  // TH macro-likes: after the template engine (makeFirst) and before front-end iframes render
  for (const e of [event_types.CHARACTER_MESSAGE_RENDERED, event_types.USER_MESSAGE_RENDERED, event_types.MESSAGE_UPDATED, event_types.MESSAGE_SWIPED]) {
    if (extensionEnabled('JS-Slash-Runner')) eventSource.on(e, (id: number | string) => demacroOnRender(Number(id)));
  }
  if (extensionEnabled('JS-Slash-Runner')) { eventSource.on(event_types.GENERATE_AFTER_DATA, demacroOnPrompt); installFrontendRenderer(); installOptimize(); }
  if (extensionEnabled('quick-reply')) installQuickReply();
  if (extensionEnabled('context-manager')) installContextManager();
  if (extensionEnabled('vectors')) installVectors();
  // ST WorldInfoBuffer.externalActivations: entries an extension activates for the next scan
  eventSource.on(event_types.WORLDINFO_FORCE_ACTIVATE, (entries: Array<{ world?: string; uid?: number }>) => {
    for (const e of Array.isArray(entries) ? entries : []) if (e?.world && e.uid !== undefined) st.session?.forceLore(String(e.world), Number(e.uid));
  });
  installTheme();

  const ta = () => document.querySelector<HTMLTextAreaElement>('#send_textarea');
  bindInput(
    () => ta()?.value ?? '',
    t => {
      const el = ta();
      if (!el) return;
      el.value = t;
      el.dispatchEvent(new Event('input', { bubbles: true }));
    },
  );

  installDocumentHandlers();
}

/** ST script.js document handlers that extension UIs rely on. */
function installDocumentHandlers(): void {
  const $ = (window as W).jQuery;
  // inline drawers (extension settings blocks)
  $(document).on('click', '.inline-drawer-toggle', function (this: HTMLElement, e: any) {
    if ($(e.target).hasClass('text_pole')) return;
    const drawer = $(this).closest('.inline-drawer');
    const icon = drawer.find('>.inline-drawer-header .inline-drawer-icon');
    const content = drawer.find('>.inline-drawer-content');
    icon.toggleClass('down up');
    icon.toggleClass('fa-circle-chevron-down fa-circle-chevron-up');
    content.stop().slideToggle({
      complete: () => {
        if (content.is(':visible')) content.css('display', 'block');
      },
    });
    drawer.trigger('inline-drawer-toggle');
  });
  $(document).on('click', '.inline-drawer-maximize', function (this: HTMLElement) {
    const icon = $(this).find('.inline-drawer-icon, .floating_panel_maximize');
    icon.toggleClass('fa-window-maximize fa-window-restore');
    $(this).closest('.drawer-content').toggleClass('maximized');
  });
  // `.mes_text` code blocks: ST copy buttons are added by the renderer; keyboard focus helpers
  $(document).on('keydown', '.interactable', function (this: HTMLElement, e: KeyboardEvent) {
    if (e.key === 'Enter' || e.key === ' ') {
      if ((e.target as HTMLElement).matches('textarea, input')) return;
      e.preventDefault();
      this.click();
    }
  });
}
