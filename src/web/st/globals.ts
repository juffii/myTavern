/**
 * Page globals that SillyTavern provides and extensions rely on (`$`/`jQuery` and `toastr` come from
 * ./page-libs.ts): `_`, `YAML`, `z`, `showdown`, `DOMPurify`, `hljs`,
 * plus `SillyTavern`, and ST's document-level UI behaviour
 * (inline drawers, drawer toggles) that extension settings panels depend on.
 */
import lodash from 'lodash';
import YAML from 'yaml';
import * as zod from 'zod';
import showdown from 'showdown';
import DOMPurify from 'dompurify';
import Fuse from 'fuse.js';
import localforage from 'localforage';
import Handlebars from 'handlebars';
import DiffMatchPatch from 'diff-match-patch';
import SVGInject from '@iconfu/svg-inject';
import moment from 'moment';
import * as Popper from '@popperjs/core';
import droll from 'droll';
import { Readability, isProbablyReaderable } from '@mozilla/readability';
import { hljs, installSanitizerHooks } from './format';
import { installSillyTavernGlobal } from './context';
import { installQuickReply } from './quick-reply';
import { installContextManager } from './context-manager';
import { installVectors } from './vectors';
import { st } from './state';
import { eventSource, event_types } from './bus';
import { bindInput, configureSlashExtensions } from './slash';
import { installTheme } from './theme';
import { extensionEnabled, captureLoadedExtensions } from './extensions';
import { installSTModules } from './st-modules';
import { installStreamingProcessor } from './streaming-processor';
import { installSTControls } from './st-controls';

type W = Window & Record<string, any>;

let installed = false;
export function installGlobals(): void {
  if (installed) return;
  installed = true;
  const w = window as W;
  w._ = lodash;
  w.YAML = YAML;
  w.z = zod;
  w.showdown = showdown;
  w.DOMPurify = DOMPurify;
  w.hljs = hljs;
  // ST lib.js initLibraryShims: the libraries old extensions use as globals (kept when a page already has one)
  const shims: Record<string, unknown> = { Fuse, localforage, Handlebars, diff_match_patch: DiffMatchPatch, SVGInject, moment, Popper, droll };
  for (const [name, lib] of Object.entries(shims)) if (!(name in w)) w[name] = lib;
  // by package name, what /lib.js hands extensions instead of bundling a second copy (server/st/index.ts PAGE_LIBS)
  w.__myTavernPageLibs = {
    lodash, 'fuse.js': Fuse, dompurify: DOMPurify, 'highlight.js': hljs, localforage, handlebars: Handlebars, 'diff-match-patch': DiffMatchPatch,
    '@iconfu/svg-inject': SVGInject, showdown, moment, '@popperjs/core': Popper, droll, yaml: YAML, '@mozilla/readability': { Readability, isProbablyReaderable },
  };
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
  installStreamingProcessor();
  installSTControls();
  captureLoadedExtensions();
  configureSlashExtensions();
  if (extensionEnabled('quick-reply')) installQuickReply();
  if (extensionEnabled('context-manager')) installContextManager();
  if (extensionEnabled('vectors')) installVectors();
  // ST script.js: the Data Bank scrapers are registered at start-up, whether or not the Data Bank is on
  void import('./scrapers').then(m => m.initScrapers()).catch(err => console.error('[myTavern] Data Bank scrapers failed to start', err));
  // ST initSecrets: the key state, and the key manager behind `.manage-api-keys` buttons
  void import('./secrets').then(m => m.initSecrets()).catch(err => console.error('[myTavern] Could not read the API key state', err));
  if (extensionEnabled('stable-diffusion')) void loadImageGeneration();
  if (extensionEnabled('attachments')) void import('./attachments').then(m => m.init()).catch(err => console.error('[myTavern] Data Bank failed to start', err));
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

/**
 * ST's Image Generation extension, its own code (public/scripts/extensions/stable-diffusion), loaded at
 * ST's URL like an extension: it imports ST's modules, which myTavern provides.
 */
async function loadImageGeneration(): Promise<void> {
  const base = '/scripts/extensions/stable-diffusion';
  try {
    if (!document.querySelector(`link[href="${base}/style.css"]`)) $('head').append(`<link rel="stylesheet" type="text/css" href="${base}/style.css">`);
    const module = await import(/* @vite-ignore */ `${base}/index.js`);
    await module.init();
  } catch (err) {
    console.error('[myTavern] Image Generation failed to start', err);
  }
}
