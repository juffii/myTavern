/**
 * The ST page chrome that isn't React: top-bar drawers (doNavbarIconClick), click-outside closing,
 * panel pins, the send form (#send_textarea / #send_but / #mes_stop …), the options menu (#options),
 * delete-messages mode, the extensions wand menu and the Tavern Helper script button bar.
 */
import { st } from '../st/state';
import { eventSource, event_types } from '../st/bus';
import { chatRenderer } from '../st/chat-dom';
import { executeSlashCommands } from '../st/slash';
import { addPendingAttachments, onPendingAttachments, pendingAttachments, pickFiles, renderPendingAttachments, takePendingAttachments } from '../st/message-media';
import { useApp, generate, stopGeneration, newChat, closeChat, chatActions, openChat, openTemporaryChat, notify, queueMessage } from '../store';
import { offerRollback } from '../st/changes';
import { t } from '../i18n';
import { escapeHtml } from '../st/util';
import { Popup } from '../st/popup';
import 'swiped-events';

const $id = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T | null;

// ---- drawers ------------------------------------------------------------------------------------

export function closeDrawers(except?: Element | null): void {
  for (const d of document.querySelectorAll('.drawer-content.openDrawer:not(.pinnedOpen)')) {
    if (d === except) continue;
    d.classList.replace('openDrawer', 'closedDrawer');
  }
  for (const i of document.querySelectorAll('.drawer-icon.openIcon:not(.drawerPinnedOpen)')) {
    if (except && i.closest('.drawer')?.contains(except)) continue;
    i.classList.replace('openIcon', 'closedIcon');
  }
}

export function toggleDrawer(drawer: Element, open?: boolean): void {
  const content = drawer.querySelector(':scope > .drawer-content');
  const icon = drawer.querySelector(':scope > .drawer-toggle .drawer-icon');
  if (!content || !icon) return;
  const isOpen = content.classList.contains('openDrawer');
  const next = open ?? !isOpen;
  if (next === isOpen) return;
  if (next) closeDrawers(content);
  content.classList.toggle('openDrawer', next);
  content.classList.toggle('closedDrawer', !next);
  icon.classList.toggle('openIcon', next);
  icon.classList.toggle('closedIcon', !next);
  if (next) content.dispatchEvent(new CustomEvent('mt-drawer-open', { bubbles: true }));
}

/** Toggles handled by ST's doNavbarIconClick in the click under way (its own handler runs first). */
const toggledByHandler = new Set<Element>();

/**
 * ST script.js doNavbarIconClick, called with `this` = a drawer's `.drawer-toggle` (extensions bind it to
 * the drawers they add): opens its drawer, closing the other unpinned ones, or closes it.
 */
export async function doNavbarIconClick(this: Element | undefined): Promise<void> {
  const toggle = this instanceof Element ? this : null;
  const drawer = toggle?.closest('.drawer');
  if (!toggle || !drawer) return;
  toggledByHandler.add(toggle);
  setTimeout(() => toggledByHandler.delete(toggle));
  const content = drawer.querySelector('.drawer-content');
  const icon = toggle.querySelector('.drawer-icon');
  if (!content) return;
  const open = !content.classList.contains('openDrawer');
  if (open) closeDrawers(content);
  content.classList.toggle('openDrawer', open);
  content.classList.toggle('closedDrawer', !open);
  icon?.classList.toggle('openIcon', open);
  icon?.classList.toggle('closedIcon', !open);
  if (open) content.dispatchEvent(new CustomEvent('mt-drawer-open', { bubbles: true }));
}

export function openDrawerById(contentId: string): void {
  const content = $id(contentId);
  const drawer = content?.closest('.drawer');
  if (drawer) toggleDrawer(drawer, true);
}

const PINS: Array<[string, string]> = [
  ['lm_button_panel_pin', 'left-nav-panel'],
  ['rm_button_panel_pin', 'right-nav-panel'],
  ['WI_panel_pin', 'WorldInfo'],
];

function applyPin(pinId: string, panelId: string, save = true): void {
  const pin = $id<HTMLInputElement>(pinId);
  const panel = $id(panelId);
  if (!pin || !panel) return;
  panel.classList.toggle('pinnedOpen', pin.checked);
  panel.closest('.drawer')?.querySelector('.drawer-icon')?.classList.toggle('drawerPinnedOpen', pin.checked);
  if (!save) return;
  try {
    localStorage.setItem(`mytavern:pin:${pinId}`, pin.checked ? '1' : '');
  } catch {
    /* storage unavailable */
  }
}

/** Re-apply saved pins (pin checkboxes rendered by React appear after the shell starts). */
export function restorePins(): void {
  for (const [pinId, panelId] of PINS) {
    let saved = '';
    try {
      saved = localStorage.getItem(`mytavern:pin:${pinId}`) ?? '';
    } catch {
      saved = '';
    }
    const pin = $id<HTMLInputElement>(pinId);
    if (pin && saved) {
      pin.checked = true;
      applyPin(pinId, panelId, false);
    }
  }
}

function initPins(): void {
  document.addEventListener('change', ev => {
    const t = ev.target as HTMLElement;
    const hit = PINS.find(([pinId]) => t.id === pinId);
    if (hit) applyPin(...hit);
  });
  restorePins();
}

function initDrawers(): void {
  document.addEventListener('click', ev => {
    const toggle = (ev.target as HTMLElement).closest('.drawer-toggle');
    const drawer = toggle?.closest('#top-settings-holder > .drawer');
    // an extension's drawer whose own click handler (doNavbarIconClick) already toggled it
    if (toggle && toggledByHandler.has(toggle)) return;
    if (toggle && drawer) toggleDrawer(drawer);
  });
  // ST closes unpinned drawers on any press outside them
  const forbidden = ['#character_cross', '#avatar-and-name-block', '.popup', 'dialog', '#world_popup', '.ui-widget', '.text_pole', '#toast-container', '.select2-results', '#options', '#extensionsMenu', '.mt-modal', '#completion_prompt_manager_popup', '.select2-container', '#character_popup', '.mt-dialog', '.jse-modal', '.jse-absolute-popup', '.mt-wi-menu'];
  const onPress = (ev: Event) => {
    const t = ev.target as HTMLElement;
    if (forbidden.some(sel => t.closest(sel))) return;
    if (t.classList.contains('drawer-icon') || t.closest('.drawer-toggle')) return;
    if (t.closest('.openDrawer')) return;
    if (document.querySelector('.openDrawer:not(.pinnedOpen)')) closeDrawers();
  };
  document.documentElement.addEventListener('mousedown', onPress);
  document.documentElement.addEventListener('touchstart', onPress, { passive: true });
  initPins();
}

// ---- send form -----------------------------------------------------------------------------------

function textarea(): HTMLTextAreaElement {
  return $id<HTMLTextAreaElement>('send_textarea')!;
}

function autoFit(): void {
  const ta = textarea();
  ta.style.height = '';
  const max = window.innerHeight * 0.5;
  ta.style.height = `${Math.min(ta.scrollHeight, max)}px`;
}

async function sendFromInput(): Promise<void> {
  // the chat shows before the card's scripts are up: say why nothing is sent (the text stays in the box)
  if (useApp.getState().opening && st.session) {
    notify('info', t('The card\'s scripts are still loading. Send again in a moment.'));
    return;
  }
  const ta = textarea();
  const text = ta.value;
  const attaching = pendingAttachments().length > 0;
  // while a reply is generated, a message waits for its next step (slash commands run as ever, when it ends)
  if (st.session?.generating && !st.session.groupBusy && useApp.getState().ready && (text.trim() || attaching) && !text.trimStart().startsWith('/')) {
    ta.value = '';
    autoFit();
    try {
      await queueMessage(text, await takePendingAttachments());
    } catch (err) {
      ta.value = text;
      autoFit();
      notify('error', (err as Error).message);
    }
    syncSendButtons();
    return;
  }
  if (!useApp.getState().ready || useApp.getState().opening || st.session?.generating || st.session?.groupBusy) return;
  if (!st.session && !text.trim() && !attaching) return;
  ta.value = '';
  autoFit();
  try {
    if (!st.session && text.trimStart().startsWith('/') && !attaching) {
      const result = await executeSlashCommands(text);
      if (result.isError) notify('error', result.errorMessage, t('Slash command error'));
      return;
    }
    if (!st.session) await openTemporaryChat();
    // files waiting above the input go with this message (uploaded first, so the prompt has them)
    const extra = await takePendingAttachments();
    await generate('normal', text, extra);
  } catch (err) {
    ta.value = text;
    autoFit();
    notify('error', (err as Error).message);
  }
}

function sendOnEnter(): boolean {
  const mode = Number(st.settings?.powerUser.send_on_enter ?? 0);
  const mobile = window.matchMedia('(pointer: coarse)').matches;
  return mode === 1 || (mode === 0 && !mobile);
}

/** The messages queued while a reply is generated (ChatSession.queued), above the input until the model takes them. */
function renderQueued(): void {
  const items = st.session?.queued ?? [];
  let box = $id('mt-queued');
  if (!items.length) { box?.remove(); return; }
  if (!box) {
    box = document.createElement('div');
    box.id = 'mt-queued';
    box.className = 'mt-queued';
    const form = $id('send_form');
    if (form?.parentElement) form.parentElement.insertBefore(box, form);
    else return;
  }
  const html = `<small class="mt-faint">${escapeHtml(t('Queued: the AI reads these before its next step'))}</small>${items.map(q => `<div class="mt-queued-item">${escapeHtml(q.text || t('(attachment)'))}</div>`).join('')}`;
  if (box.innerHTML !== html) box.innerHTML = html;
}

function syncSendButtons(): void {
  const { session, generating } = useApp.getState();
  const has = !!session;
  // while generating, sending queues: the button is there once there is something to send
  $id('send_but')?.classList.toggle('displayNone', generating && !(textarea().value.trim() || pendingAttachments().length));
  renderQueued();
  const pu = st.settings?.powerUser ?? {};
  $id('mes_continue')?.classList.toggle('displayNone', generating || !has || !pu.quick_continue);
  $id('mes_impersonate')?.classList.toggle('displayNone', generating || !has || !pu.quick_impersonate);
  const stop = $id('mes_stop');
  if (stop) stop.style.display = generating ? 'flex' : 'none';
  $id('send_form')?.classList.toggle('no-connection', !st.settings?.profiles.length);
  document.body.classList.toggle('mt-no-chat', !has);
}

/** ST's attachment bar (#file_form) above the input: files picked with the wand menu or pasted. */
function initAttachments(): void {
  const sendForm = $id('send_form');
  if (!sendForm || $id('file_form')) return;
  const form = document.createElement('form');
  form.id = 'file_form';
  form.className = 'wide100p displayNone';
  form.addEventListener('submit', e => e.preventDefault());
  sendForm.prepend(form);
  onPendingAttachments(() => renderPendingAttachments(form));
  const add = (files: File[]) => {
    const rejected = addPendingAttachments(files);
    if (rejected.length) notify('warning', t`Not supported yet: ${rejected.join(t(', '))}`, t('Attach a File'));
  };
  // a picture pasted into the input box is attached
  textarea().addEventListener('paste', e => {
    const files = [...(e.clipboardData?.files ?? [])];
    if (!files.length) return;
    e.preventDefault();
    add(files);
  });
  const wand = $id('extensionsMenu');
  if (wand && !$id('attachFile')) {
    const item = document.createElement('div');
    item.id = 'attachFile';
    item.className = 'list-group-item flex-container flexGap5';
    item.title = t('Attach an image or text file to the message you are sending');
    item.innerHTML = `<div class="fa-fw fa-solid fa-paperclip extensionsMenuExtensionButton"></div><span>${t('Embed file or image')}</span>`;
    item.addEventListener('click', async () => {
      hideMenus();
      add(await pickFiles());
    });
    ($id('attach_file_wand_container') ?? wand).append(item);
  }
}

function initSendForm(): void {
  const ta = textarea();
  ta.addEventListener('input', () => { autoFit(); if (st.session?.generating) syncSendButtons(); });
  ta.addEventListener('keydown', ev => {
    if (ev.key !== 'Enter' || ev.isComposing) return;
    const wantSend = sendOnEnter() ? !ev.shiftKey && !ev.ctrlKey : ev.ctrlKey;
    if (!wantSend) return;
    ev.preventDefault();
    void sendFromInput();
  });
  $id('send_but')!.addEventListener('click', () => void sendFromInput());
  $id('mes_stop')!.addEventListener('click', () => stopGeneration());
  $id('mes_continue')!.addEventListener('click', () => void generate('continue'));
  $id('mes_impersonate')!.addEventListener('click', () => void generate('impersonate'));
  useApp.subscribe(syncSendButtons);
  syncSendButtons();
}

// ---- options menu ---------------------------------------------------------------------------------

function placeMenu(menu: HTMLElement, anchor: HTMLElement): void {
  const r = anchor.getBoundingClientRect();
  menu.style.position = 'fixed';
  menu.style.bottom = 'auto';
  menu.style.left = '0px';
  menu.style.top = '0px';
  // ST's `html { transform }` makes <html> the containing block, and on mobile (body fixed) it is 0px tall,
  // so `bottom` lands off screen: place by `top`/`left`, offset by where (0, 0) actually renders
  const origin = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, r.left) - origin.left}px`;
  menu.style.top = `${Math.max(4, r.top - origin.height - 6) - origin.top}px`;
}

function hideMenus(): void {
  for (const id of ['options', 'extensionsMenu']) {
    const m = $id(id);
    if (m) m.style.display = 'none';
  }
}

function initOptions(): void {
  const options = $id('options')!;
  const wand = $id('extensionsMenu')!;
  $id('options_button')!.addEventListener('click', ev => {
    ev.stopPropagation();
    const show = options.style.display === 'none';
    hideMenus();
    if (show) {
      const s = st.session;
      $id('option_back_to_main')!.style.display = s?.header.chat_metadata.main_chat ? '' : 'none';
      options.style.display = 'flex';
      placeMenu(options, $id('options_button')!);
    }
  });
  $id('extensionsMenuButton')!.addEventListener('click', ev => {
    ev.stopPropagation();
    const show = wand.style.display === 'none';
    hideMenus();
    if (show && wand.children.length) {
      wand.style.display = 'flex';
      placeMenu(wand, $id('extensionsMenuButton')!);
    } else if (show) notify('info', t('No extension menu items'));
  });
  // ST (extensions.js addExtensionsButtonAndMenu): a click on an entry of the wand menu closes it too, which
  // third-party entries count on; not the entries that open something of their own in place
  document.addEventListener('click', ev => {
    const target = ev.target as HTMLElement;
    if (!target.closest('#options, #extensionsMenu')) hideMenus();
    else if (target.closest('#extensionsMenu') && !target.closest('#sd_gen, #extensionsMenuButton, #roll_dice')) wand.style.display = 'none';
  });
  options.addEventListener('click', ev => {
    const a = (ev.target as HTMLElement).closest('a');
    if (!a) return;
    hideMenus();
    const s = st.session;
    switch (a.id) {
      case 'option_toggle_AN':
        window.dispatchEvent(new CustomEvent('mt-open', { detail: 'authorNote' }));
        break;
      case 'option_back_to_main': {
        const main = s?.header.chat_metadata.main_chat as string | undefined;
        if (main && st.character) void openChat(st.character.avatar, main);
        break;
      }
      case 'option_new_bookmark':
        if (s?.messages.length) void chatActions.checkpoint(s.messages.length - 1);
        break;
      case 'option_start_new_chat':
        void newChat();
        break;
      case 'option_temp_chat':
        void openTemporaryChat().catch(err => notify('error', err.message));
        break;
      case 'option_close_chat':
        void closeChat();
        break;
      case 'option_select_chat':
        window.dispatchEvent(new CustomEvent('mt-open', { detail: 'chats' }));
        break;
      case 'option_delete_mes':
        if (s) chatRenderer.setDeleteMode(true);
        break;
      case 'option_regenerate':
        void generate('regenerate');
        break;
      case 'option_impersonate':
        void generate('impersonate');
        break;
      case 'option_continue':
        void generate('continue');
        break;
    }
  });
  $id('dialogue_del_mes_ok')!.addEventListener('click', async () => {
    const s = st.session;
    const from = chatRenderer.selectedFrom();
    chatRenderer.setDeleteMode(false);
    if (!s || from < 0 || from >= s.messages.length) return;
    if (!(await offerRollback(s.removedBy(from, s.messages.length - from), { action: t('delete'), swipes: true }))) return;
    await s.deleteMessages(from, s.messages.length - from);
  });
  $id('dialogue_del_mes_cancel')!.addEventListener('click', () => chatRenderer.setDeleteMode(false));
}

// ---- misc -------------------------------------------------------------------------------------------------

function initChat(): void {
  chatRenderer.mount($id('chat')!, chatActions);
  // generation progress for the stop button even when generation starts from scripts
  eventSource.on(event_types.GENERATION_STARTED, () => useApp.setState({ generating: !!st.session?.generating }));
  eventSource.on(event_types.GENERATION_ENDED, () => useApp.setState({ generating: false }));
  eventSource.on(event_types.GENERATION_STOPPED, () => useApp.setState({ generating: false }));
}

// ---- swipe gestures (ST's RossAscends-mods.js, with its swiped-events library) ---------------------------------

function initGestures(): void {
  const swipe = (button: string) => (ev: Event) => {
    if (st.settings?.powerUser.gestures === false) return;
    if (Popup.util.isPopupOpen()) return;
    if (!(ev.target as HTMLElement).closest?.('#sheld')) return;
    // the iOS selection gestures in an edited message read as swipes
    if (document.getElementById('curEditTextarea')) return;
    const buttons = document.querySelectorAll<HTMLElement>(`#chat .${button}`);
    const last = buttons[buttons.length - 1];
    if (last && last.offsetParent !== null) last.click();
  };
  document.addEventListener('swiped-left', swipe('swipe_right'));
  document.addEventListener('swiped-right', swipe('swipe_left'));
}

let installed = false;
/** ST browser-fixes.js addSafariPatch: ST's popup and chat list styles for iOS and Safari depend on this class. */
function markSafari(): void {
  const ua = navigator.userAgent;
  const ios = /iPad|iPhone|iPod/.test(ua) || /iPad|iPhone|iPod/.test(navigator.platform) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const desktopSafari = /Safari\//.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|Android/.test(ua);
  if (ios || desktopSafari) document.body.classList.add('safari');
}

export function initShell(): void {
  if (installed) return;
  installed = true;
  markSafari();
  initGestures();
  initDrawers();
  initSendForm();
  initAttachments();
  initOptions();
  initChat();
}
