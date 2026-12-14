import { isActiveMessage } from '@core/st/history';
import { peekTokenCount } from '@core/tokens';
import { countTokensAsync } from './token-counts';
/**
 * The chat DOM, rendered the way SillyTavern does it (`#chat > .mes[mesid]` from ST's message
 * template, `addOneMessage` / `updateMessageElement` / `printMessages`). It is plain DOM on
 * purpose: card scripts, Tavern Helper front-ends and the template engine read and rewrite
 * these nodes directly, which a virtual-DOM renderer would undo or crash on.
 */
import type { ChatSession, SessionUI } from '@core/session';
import { ensureSwipes, swipeIndex } from '@core/st/chat';
import type { ChatMessage } from '@core/st/types';
import type { AppSettings } from '../api';
import { st, powerUser } from './state';
import { addCopyToCodeBlocks, getMessageTextHTML, messageFormatting } from './format';
import { copyText, escapeHtml, formatTimestamp } from './util';
import { POPUP_RESULT, POPUP_TYPE, callGenericPopup } from './popup';
import { functionTools } from './context';
import { offerRollback } from './changes';
import { hasItemizedPrompt } from './itemized-prompts';
import { eventSource, event_types } from './bus';
import { applyLocale, t } from '../i18n';
import {
  MEDIA_DISPLAY, attachFiles, deleteMessageFile, deleteMessageMedia, expandMessageMedia, migrateMessageMedia, pickFiles, renderMessageMedia, swipeMessageMedia, switchMediaDisplay, viewMessageFile,
} from './message-media';

const MESSAGE_TEMPLATE = `
<div class="mes" mesid="" ch_name="" is_user="" is_system="" bookmark_link="">
  <div class="for_checkbox"></div><input type="checkbox" class="del_checkbox">
  <div class="mesAvatarWrapper">
    <div class="avatar"><img src=""></div>
    <div class="mesIDDisplay"></div>
    <div class="mes_timer"></div>
    <div class="tokenCounterDisplay"></div>
  </div>
  <div class="swipe_left fa-solid fa-chevron-left"></div>
  <div class="mes_block">
    <div class="ch_name flex-container justifySpaceBetween">
      <div class="flex-container flex1 alignitemscenter">
        <div class="flex-container alignItemsBaseline">
          <span class="name_text"></span>
          <i class="mes_ghost fa-solid fa-ghost" title="This message is invisible for the AI" data-i18n="[title]This message is invisible for the AI"></i>
          <small class="timestamp"></small>
        </div>
      </div>
      <div class="mes_buttons">
        <div title="Message Actions" class="mes_button extraMesButtonsHint fa-solid fa-ellipsis" data-i18n="[title]Message Actions"></div>
        <div class="extraMesButtons">
          <div title="Prompt" class="mes_button mes_prompt fa-solid fa-square-poll-horizontal" data-i18n="[title]Prompt" style="display: none;"></div>
          <div title="Exclude message from prompts" class="mes_button mes_hide fa-solid fa-eye" data-i18n="[title]Exclude message from prompts"></div>
          <div title="Include message in prompts" class="mes_button mes_unhide fa-solid fa-eye-slash" data-i18n="[title]Include message in prompts"></div>
          <div title="Toggle media display style" class="mes_button mes_media_gallery fa-solid fa-photo-film" data-i18n="[title]Toggle media display style"></div>
          <div title="Toggle media display style" class="mes_button mes_media_list fa-solid fa-table-cells-large" data-i18n="[title]Toggle media display style"></div>
          <div title="Embed file or image" class="mes_button mes_embed fa-solid fa-paperclip" data-i18n="[title]Embed file or image"></div>
          <div title="Create checkpoint" class="mes_button mes_create_bookmark fa-regular fa-solid fa-flag-checkered" data-i18n="[title]Create checkpoint"></div>
          <div title="Create branch" class="mes_button mes_create_branch fa-regular fa-code-branch" data-i18n="[title]Create Branch"></div>
          <div title="Copy" class="mes_button mes_copy fa-solid fa-copy" data-i18n="[title]Copy"></div>
        </div>
        <div title="Open checkpoint chat" class="mes_button mes_bookmark fa-solid fa-flag" data-i18n="[title]Open checkpoint chat"></div>
        <div title="Edit" class="mes_button mes_edit fa-solid fa-pencil" data-i18n="[title]Edit"></div>
      </div>
      <div class="mes_edit_buttons">
        <div class="mes_edit_done menu_button fa-solid fa-check" title="Confirm" data-i18n="[title]Confirm"></div>
        <div class="mes_edit_copy menu_button fa-solid fa-copy" title="Copy this message" data-i18n="[title]Copy this message"></div>
        <div class="mes_edit_add_reasoning menu_button fa-solid fa-lightbulb" title="Add a reasoning block" data-i18n="[title]Add a reasoning block"></div>
        <div class="mes_edit_delete menu_button fa-solid fa-trash-can" title="Delete this message" data-i18n="[title]Delete this message"></div>
        <div class="mes_edit_up menu_button fa-solid fa-chevron-up" title="Move message up" data-i18n="[title]Move message up"></div>
        <div class="mes_edit_down menu_button fa-solid fa-chevron-down" title="Move message down" data-i18n="[title]Move message down"></div>
        <div class="mes_edit_cancel menu_button fa-solid fa-xmark" title="Cancel" data-i18n="[title]Cancel"></div>
      </div>
    </div>
    <details class="mes_reasoning_details">
      <summary class="mes_reasoning_summary flex-container">
        <div class="mes_reasoning_header_block flex-container">
          <div class="mes_reasoning_header flex-container">
            <span class="mes_reasoning_header_title" data-i18n="Thought for some time">Thought for some time</span>
            <div class="mes_reasoning_arrow fa-solid fa-chevron-up"></div>
          </div>
        </div>
        <div class="mes_reasoning_actions flex-container">
          <div class="mes_reasoning_edit_done menu_button edit_button fa-solid fa-check" title="Confirm" data-i18n="[title]Confirm Edit"></div>
          <div class="mes_reasoning_delete menu_button edit_button fa-solid fa-trash-can" title="Remove reasoning" data-i18n="[title]Remove reasoning"></div>
          <div class="mes_reasoning_edit_cancel menu_button edit_button fa-solid fa-xmark" title="Cancel edit" data-i18n="[title]Cancel edit"></div>
          <div class="mes_reasoning_copy mes_button fa-solid fa-copy" title="Copy reasoning" data-i18n="[title]Copy reasoning"></div>
          <div class="mes_reasoning_edit mes_button fa-solid fa-pencil" title="Edit reasoning" data-i18n="[title]Edit reasoning"></div>
        </div>
      </summary>
      <div class="mes_reasoning"></div>
    </details>
    <div class="mt_agent"></div>
    <div class="mes_text"></div>
    <div class="mt_agent mt_agent_live"></div>
    <div class="mes_media_wrapper"></div>
    <div class="mes_file_wrapper"></div>
    <div class="mes_bias"></div>
  </div>
  <div class="flex-container swipeRightBlock flexFlowColumn flexNoGap">
    <div class="swipe_right fa-solid fa-chevron-right"></div>
    <div class="swipes-counter"></div>
  </div>
</div>`;

// ---- agent process (tool calls) ---------------------------------------------------------------

interface ProcessCall { id?: string; name: string; args: unknown; result?: string; images?: string[]; error?: string; status?: string; access?: Array<{ allowed: boolean }>; progress?: { calls: number; current?: string }; activity?: string }

/** Tool calls of a message: myTavern's audit, or ST's tool_invocations for chats made in SillyTavern. */
function processCalls(mes: ChatMessage): ProcessCall[] {
  const audit = mes.extra?.mytavern?.audit;
  if (Array.isArray(audit) && audit.length) return audit;
  const parse = (v: unknown) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return v; } };
  return (mes.extra?.tool_invocations ?? []).map((i: any) => ({ id: i.id, name: i.name, args: parse(i.parameters), result: i.result, images: i.images, error: i.error ? String(i.result ?? '') : undefined, status: i.error ? 'failed' : 'completed' }));
}

/** The pictures a call returned, as thumbnails that open the picture. */
const callPictures = (c: ProcessCall) => (c.images?.length
  ? `<div class="mt_tool_pictures">${c.images.map(url => `<a href="${escapeHtml(url)}" target="_blank" rel="noopener"><img src="${escapeHtml(url)}" loading="lazy" alt="${escapeHtml(t('Picture from the tool'))}"></a>`).join('')}</div>`
  : '');

export const TOOL_CALL_RENDERS: Array<[AppSettings['ui']['toolCallRender'], string]> = [
  ['lines', 'Timeline'],
  ['block', 'Collapsed'],
  ['sillytavern', 'SillyTavern style'],
  ['hidden', 'Hidden'],
];
/**
 * A message's token count (`text` null: none). Counted in place when the tokenizer is in the page; otherwise it
 * fills in once counted, so rendering never waits on the server. A later render replaces a count still pending.
 */
function showTokenCount(counter: HTMLElement, text: string | null): void {
  counting.set(counter, text);
  if (text === null) { counter.textContent = ''; return; }
  const known = peekTokenCount(text);
  if (known !== undefined) { counter.textContent = `${known}t`; return; }
  counter.textContent = '';
  void countTokensAsync(text).then(n => {
    if (counting.get(counter) === text) counter.textContent = `${n}t`;
  }, () => {});
}
const counting = new WeakMap<HTMLElement, string | null>();

const toolCallRender = () => st.settings?.ui.toolCallRender ?? 'block';

/** Tool calls show the tool's own name (not a card's display name), the same before and after its script registers it. */
const toolLabel = (name: string) => name;
const pretty = (v: unknown) => (typeof v === 'string' ? (() => { try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; } })() : JSON.stringify(v, null, 2) ?? '');
const parseArgs = (v: unknown) => {
  if (typeof v === 'string' && v.startsWith('{')) try { return JSON.parse(v); } catch { /* shown as is */ }
  return v;
};
/** Arguments in the order the tool's schema declares them; without the schema, text before numbers and flags, multi-line text last. */
const argEntries = (v: unknown, name: string): Array<[string, unknown]> => {
  if (typeof v !== 'object' || v === null) return [];
  const order = (() => { try { return functionTools.getParameterOrder(name); } catch { return []; } })();
  const rank = ([k, x]: [string, unknown]) => (typeof x === 'string' && x.includes('\n') ? 1000 : 0) + (order.includes(k) ? order.indexOf(k) : order.length + (typeof x === 'string' ? 0 : 1));
  return Object.entries(v).sort((a, b) => rank(a) - rank(b));
};
const valueText = (x: unknown) => (typeof x === 'string' ? x : JSON.stringify(x));
/**
 * Argument values on one line (models send them in any order, and a file's content before its path
 * would push the path out of view).
 */
const oneLine = (v: unknown, name: string) => {
  v = parseArgs(v);
  const entries = argEntries(v, name);
  const t = entries.length ? entries.map(([, x]) => valueText(x)).join(', ') : typeof v === 'object' && v !== null ? '' : String(v ?? '');
  const flat = t.replace(/\s*\n\s*/g, ' ⏎ ');
  return flat.length > 80 ? `${flat.slice(0, 80)}…` : flat;
};
/** The arguments as text to read: a single argument as its value, several as "key: value" lines. */
const argsText = (v: unknown, name: string) => {
  v = parseArgs(v);
  const entries = argEntries(v, name);
  if (!entries.length) return typeof v === 'object' && v !== null ? '' : String(v ?? '');
  if (entries.length === 1) return valueText(entries[0][1]);
  return entries.map(([k, x]) => `${k}: ${valueText(x)}`).join('\n');
};
/** A finished call the user denied something to (st/permissions.ts) shows as denied, whatever the tool made of it. */
const callStatus = (c: ProcessCall) => {
  const status = c.error && c.status !== 'cancelled' ? 'failed' : c.status ?? 'completed';
  return (status === 'completed' || status === 'failed') && c.access?.some(a => !a.allowed) ? 'denied' : status;
};
const callOutput = (c: ProcessCall) => pretty(c.error ?? c.result ?? '');
const withActive = (calls: ProcessCall[], active?: ProcessCall) => [...calls, ...(active ? [{ ...active, status: active.status === 'streaming' || active.status === 'pending' ? active.status : 'running' }] : [])];
/** A call not finished yet: being written by the model (streaming), waiting to run (pending), or running. */
const LIVE_LABELS: Record<string, string> = { streaming: 'Generating…', pending: 'Waiting to run…', running: 'Running…' };
const liveLabel = (status: string) => (LIVE_LABELS[status] ? t(LIVE_LABELS[status]) : '');
/** What a live call shows as its output: a subagent's progress, what the tool says it is doing, or the label of its state. */
const liveOutput = (c: ProcessCall, status: string) => {
  const p = status === 'running' ? c.progress : undefined;
  if (!p && status === 'running' && c.activity) return escapeHtml(c.activity);
  if (!p) return escapeHtml(liveLabel(status));
  return escapeHtml(p.current ? t`Subagent, call ${p.calls}: ${p.current}` : p.calls ? t`Subagent, ${p.calls} calls: thinking…` : t('Subagent starting…'));
};
/** What the header of a live call says it is doing. */
const liveVerb = (status: string | undefined, name: string) => (status === 'streaming' ? t`Generating ${name}…` : t`Calling ${name}…`);
/** A tag after a call that did not complete. */
const endTag = (status: string, cls: string) => status === 'failed' ? `<span class="${cls} mt-err">${t('Failed')}</span>`
  : status === 'cancelled' ? `<span class="${cls} mt-warn">${t('Cancelled')}</span>`
  : status === 'denied' ? `<span class="${cls} mt-warn">${t('Denied')}</span>` : '';
const noOutput = () => t('(no output)');
/** Short text is shown whole; longer text is cut to a few lines with a fade, and opens on click. */
const isLong = (text: string, lines: number) => text.split('\n').length > lines || text.length > lines * 120;

/**
 * Timeline, like Claude Code: a timeline down the left, one dot per thinking and per call; each call shows its
 * input and output in an IN / OUT box cut to a few lines.
 */
function transcriptHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const thinking = reasoningHTML ? `<details class="mt_cc_item mt_cc_thinking"><summary class="mt_cc_head">${t('Thought process')}</summary><div class="mt_cc_reasoning mt_process_reasoning">${reasoningHTML}</div></details>` : '';
  const rows = withActive(calls, active).map(c => {
    const status = callStatus(c);
    const input = argsText(c.args, c.name);
    const output = callOutput(c);
    const tag = endTag(status, 'mt_cc_tag');
    // reading tools: the line says what was read; the content is not repeated (unless it failed)
    if (/^read[_-]/i.test(c.name) && !tag) {
      const live = status === 'running' ? t('Reading…') : liveLabel(status);
      return `<div class="mt_cc_item" data-status="${escapeHtml(status)}"><div class="mt_cc_head"><b>${escapeHtml(toolLabel(c.name))}</b><span class="mt_cc_args">${escapeHtml(oneLine(c.args, c.name))}</span>${live ? `<span class="mt_cc_tag mt_process_shimmer">${live}</span>` : ''}</div>${callPictures(c)}</div>`;
    }
    const out = liveLabel(status)
      ? `<div class="mt_cc_row"><span class="mt_cc_label">OUT</span><div class="mt-pre mt_process_shimmer">${liveOutput(c, status)}</div></div>`
      : `<div class="mt_cc_row mt_cc_out"${isLong(output, 4) ? ' data-long' : ''}><span class="mt_cc_label">OUT</span><div class="mt-pre">${escapeHtml(output || noOutput())}</div></div>${callPictures(c)}`;
    return `<div class="mt_cc_item" data-status="${escapeHtml(status)}">
      <div class="mt_cc_head"><b>${escapeHtml(toolLabel(c.name))}</b><span class="mt_cc_args">${escapeHtml(oneLine(c.args, c.name))}</span>${tag}</div>
      <div class="mt_cc_io mt_toggle" title="${t('Click to expand / collapse')}">${input ? `<div class="mt_cc_row mt_cc_in"${isLong(input, 3) ? ' data-long' : ''}${status === 'streaming' ? ' data-tail' : ''}><span class="mt_cc_label">IN</span><div class="mt-pre">${escapeHtml(input)}</div></div>` : ''}${out}</div>
    </div>`;
  }).join('');
  return `<div class="mt_cc">${thinking}${rows}</div>`;
}

/** Input and output of one call, as Claude desktop shows a command: the input boxed, the output under it. */
function callIOHTML(c: ProcessCall): string {
  const status = callStatus(c);
  const input = argsText(c.args, c.name);
  const output = callOutput(c);
  return `<div class="mt_process_io"${status === 'streaming' ? ' data-tail' : ''}>
    <div class="mt-pre mt_process_in"><span class="mt_process_prompt">${escapeHtml(toolLabel(c.name))}</span>${input ? `\n${escapeHtml(input)}` : ''}</div>
    ${liveLabel(status) ? `<div class="mt-pre mt_process_out mt_process_shimmer">${liveOutput(c, status)}</div>` : `<div class="mt-pre mt_process_out${status === 'failed' ? ' mt-err' : ''}">${escapeHtml(output || noOutput())}</div>${callPictures(c)}`}
  </div>`;
}

/**
 * Collapsed, like Claude desktop: one quiet line per step ("Called … (1 failed) ›") that opens into a card
 * listing the calls; each call opens to its input and output. A step of one call opens straight to it.
 */
function processHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const all = withActive(calls, active);
  const names = [...new Set(all.map(c => toolLabel(c.name)))];
  const failed = calls.filter(c => callStatus(c) === 'failed').length;
  const denied = calls.filter(c => callStatus(c) === 'denied').length;
  const single = !reasoningHTML && all.length === 1 ? all[0] : undefined;
  const title = active
    ? `<span class="mt_process_shimmer">${liveVerb(active.status, escapeHtml(toolLabel(active.name)))}</span>`
    : single
      ? `${escapeHtml(toolLabel(single.name))}<span class="mt_process_args">${escapeHtml(oneLine(single.args, single.name))}</span>`
      : `${reasoningHTML ? t`Thought and called ${escapeHtml(names.join(t(', ')))}` : t`Called ${escapeHtml(names.join(t(', ')))}`}${calls.length > 1 ? ` (${[t`${calls.length} calls`, failed ? t`${failed} failed` : '', denied ? t`${denied} denied` : ''].filter(Boolean).join(t(', '))})` : ''}`;
  const failTag = calls.length === 1 ? endTag(callStatus(calls[0]), 'mt_process_failed') : '';
  const thinking = reasoningHTML ? `<details class="mt_process_call mt_process_thinking"><summary><span class="mt_process_name">${t('Thought process')}</span><i class="mt_process_arrow fa-solid fa-chevron-right"></i></summary><div class="mt_process_reasoning">${reasoningHTML}</div></details>` : '';
  const body = single
    ? `<div class="mt_process_steps mt_process_single">${callIOHTML(single)}</div>`
    : `<div class="mt_process_steps">${thinking}${all.map(c => {
      const status = callStatus(c);
      return `<details class="mt_process_call" data-status="${escapeHtml(status)}">
        <summary><span class="mt_process_name">${escapeHtml(toolLabel(c.name))}</span><span class="mt_process_args">${escapeHtml(oneLine(c.args, c.name))}</span>${endTag(status, 'mt_process_failed') || (liveLabel(status) ? '<i class="fa-solid fa-circle-notch fa-spin mt_process_spin"></i>' : '')}<i class="mt_process_arrow fa-solid fa-chevron-right"></i></summary>
        ${callIOHTML(c)}
      </details>`;
    }).join('')}</div>`;
  return `<details class="mt_process"><summary class="mt_process_header"><span class="mt_process_title">${title}</span>${failTag}<i class="mt_process_arrow fa-solid fa-chevron-right"></i></summary>${body}</details>`;
}

const ST_ICON: Record<string, string> = {
  completed: 'fa-check', failed: 'fa-xmark', cancelled: 'fa-ban', denied: 'fa-hand', unknown: 'fa-question', running: 'fa-circle-notch fa-spin',
  streaming: 'fa-pen-nib', pending: 'fa-clock',
};

/**
 * SillyTavern style: a bar like ST's reasoning header ("Tool calls · …"), opening into a quote-ruled list
 * of calls, each a tag-like name with its arguments; a call opens to ST code blocks.
 */
function stHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const all = withActive(calls, active);
  const counts = new Map<string, number>();
  for (const c of all) counts.set(toolLabel(c.name), (counts.get(toolLabel(c.name)) ?? 0) + 1);
  const names = [...counts].map(([n, k]) => (k > 1 ? `${n} ×${k}` : n)).join(t(', '));
  const failed = calls.filter(c => callStatus(c) === 'failed').length;
  const title = active ? liveVerb(active.status, escapeHtml(toolLabel(active.name))) : t`Tool calls · ${escapeHtml(names)}`;
  const thinking = reasoningHTML ? `<details class="mt_st_call mt_st_thinking"><summary><i class="fa-solid fa-fw fa-lightbulb"></i><span class="mt_st_name">${t('Thought process')}</span></summary><div class="mt_st_body mt_process_reasoning">${reasoningHTML}</div></details>` : '';
  const rows = all.map(c => {
    const status = callStatus(c);
    const input = pretty(c.args);
    return `<details class="mt_st_call" data-status="${escapeHtml(status)}">
      <summary><i class="fa-solid fa-fw ${ST_ICON[status] ?? ST_ICON.unknown} mt_st_icon"></i><span class="mt_st_name">${escapeHtml(toolLabel(c.name))}</span><span class="mt_st_args">${escapeHtml(oneLine(c.args, c.name))}</span></summary>
      <div class="mt_st_body"><small>${t('Parameters')}</small><pre><code>${escapeHtml(input)}</code></pre>${liveLabel(status) ? (status === 'running' && (c.progress || c.activity) ? `<small class="mt_process_shimmer">${liveOutput(c, status)}</small>` : '') : `<small>${status === 'failed' ? t('Error') : t('Result')}</small><pre><code>${escapeHtml(callOutput(c) || noOutput())}</code></pre>${callPictures(c)}`}</div>
    </details>`;
  }).join('');
  return `<details class="mt_st"><summary class="mt_st_header"><i class="fa-solid fa-fw ${active ? 'fa-gear fa-spin' : 'fa-screwdriver-wrench'}"></i><span class="mt_st_title">${title}</span>${failed ? `<span class="mt_st_failed">${t`${failed} failed`}</span>` : ''}<i class="mt_st_arrow fa-solid fa-chevron-up"></i></summary><div class="mt_st_list">${thinking}${rows}</div></details>`;
}

/** The agent process in the chosen style (empty when hidden). */
function agentHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const mode = toolCallRender();
  return mode === 'lines' ? transcriptHTML(calls, active, reasoningHTML)
    : mode === 'block' ? processHTML(calls, active, reasoningHTML)
      : mode === 'sillytavern' ? stHTML(calls, active, reasoningHTML) : '';
}

/** Re-render a process block, keeping which parts the reader had opened. */
function setProcess(box: HTMLElement, html: string, forceOpen?: boolean): void {
  const opened = [...box.querySelectorAll<HTMLDetailsElement>('details')].map(d => d.open);
  const toggled = [...box.querySelectorAll('.mt_toggle')].map(t => t.classList.contains('mt_open'));
  box.innerHTML = html;
  box.querySelectorAll<HTMLDetailsElement>('details').forEach((d, i) => { if (opened[i]) d.open = true; });
  box.querySelectorAll('.mt_toggle').forEach((t, i) => { if (toggled[i]) t.classList.add('mt_open'); });
  const block = box.querySelector<HTMLDetailsElement>(':scope > .mt_process, :scope > .mt_st');
  if (block && forceOpen) block.open = true;
  // arguments being written: keep their newest lines in view, as a terminal does
  box.querySelectorAll<HTMLElement>('.mt_cc_in[data-tail] .mt-pre, [data-tail] > .mt_process_in').forEach(pre => { pre.scrollTop = pre.scrollHeight; });
}

let templateEl: HTMLElement | null = null;
function newMessageElement(): HTMLElement {
  if (!templateEl) {
    const tpl = document.createElement('template');
    tpl.innerHTML = MESSAGE_TEMPLATE.trim();
    applyLocale(tpl.content);
    templateEl = tpl.content.firstElementChild as HTMLElement;
  }
  return templateEl.cloneNode(true) as HTMLElement;
}

export const getThumbnailUrl = (type: 'avatar' | 'persona' | 'bg', file: string) => `/thumbnail?type=${type}&file=${encodeURIComponent(file)}`;

export interface ChatActions {
  branch(index: number): Promise<void>;
  checkpoint(index: number): Promise<void>;
  openCheckpoint(name: string): Promise<void>;
  notify(kind: 'info' | 'error' | 'success' | 'warning', text: string): void;
}

export class ChatRenderer implements SessionUI {
  el: HTMLElement | null = null;
  private session: ChatSession | null = null;
  private editing: number | null = null;
  /** ST hideSwipeButtons()/showSwipeButtons(): extensions can hide the swipe chevrons */
  swipesHidden = false;
  private editingReasoning: number | null = null;
  deleteMode = false;
  private stickToBottom = true;
  private actions: ChatActions | null = null;
  private onScroll = () => {
    const el = this.el;
    if (!el) return;
    this.stickToBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
  };

  mount(el: HTMLElement, actions: ChatActions): void {
    if (this.el === el) return;
    this.el = el;
    this.actions = actions;
    el.addEventListener('click', this.onClick);
    el.addEventListener('scroll', this.onScroll, { passive: true });
    el.addEventListener('keydown', this.onKey);
    this.unsubscribeTools ??= functionTools.subscribe(this.onToolsChanged);
    if (this.session) this.printMessages();
  }

  private unsubscribeTools: (() => void) | null = null;
  private toolsFrame = 0;
  /**
   * Tool call arguments are listed in the registered tool's parameter order, and a card's script
   * registers its tools after the chat is drawn: redraw the calls once the tools change.
   */
  private onToolsChanged = () => {
    if (this.toolsFrame) return;
    this.toolsFrame = requestAnimationFrame(() => {
      this.toolsFrame = 0;
      const live = this.session?.streaming?.index;
      for (const node of this.el?.querySelectorAll<HTMLElement>(':scope > .mes[mesid]') ?? []) {
        const index = Number(node.getAttribute('mesid'));
        const mes = this.chat[index];
        if (!mes || index === live) continue;
        if (mes.extra?.tool_invocations?.length) {
          setProcess(node.querySelector<HTMLElement>('.mes_text')!, agentHTML(processCalls(mes), undefined, this.stepReasoningHTML(mes, index)));
        } else if (node.querySelector('.mt_agent:not(:empty)')) this.updateAgent(node, mes);
      }
      this.markRounds();
    });
  };

  attach(session: ChatSession | null): void {
    this.session = session;
    // chats saved before ST 1.19 (or by older myTavern) keep pictures in extra.image: move them to extra.media
    for (const m of session?.messages ?? []) migrateMessageMedia(m);
    this.editing = null;
    this.editingReasoning = null;
    this.deleteMode = false;
    session?.setUI(this);
    this.printMessages();
  }

  private get chat(): ChatMessage[] {
    return this.session?.messages ?? [];
  }

  // ---- full render -------------------------------------------------------------

  clear(): void {
    if (this.el) this.el.innerHTML = '';
  }

  /** ST printMessages: the last `chat_truncation` messages, with "show more" above. */
  printMessages(): void {
    const el = this.el;
    if (!el) return;
    this.clear();
    const chat = this.chat;
    if (!this.session) return;
    const count = Number(powerUser().chat_truncation) || Number.MAX_SAFE_INTEGER;
    let start = 0;
    if (chat.length > count) {
      start = chat.length - count;
      el.insertAdjacentHTML('beforeend', `<div id="show_more_messages">${t('Show more messages')}</div>`);
    }
    const frag = document.createDocumentFragment();
    for (let i = start; i < chat.length; i++) frag.appendChild(this.renderMessage(chat[i], i));
    el.appendChild(frag);
    this.updateLastMes();
    this.refreshSwipeButtons();
    this.scrollToBottom(true);
  }

  showMoreMessages(number?: number): void {
    const el = this.el;
    if (!el) return;
    const first = el.querySelector<HTMLElement>('.mes[mesid]');
    const firstId = first ? Number(first.getAttribute('mesid')) : this.chat.length;
    const count = number ?? (Number(powerUser().chat_truncation) || 100);
    const from = Math.max(0, firstId - count);
    const prevHeight = el.scrollHeight;
    const button = el.querySelector('#show_more_messages');
    const frag = document.createDocumentFragment();
    for (let i = from; i < firstId; i++) frag.appendChild(this.renderMessage(this.chat[i], i));
    if (button) button.after(frag);
    else el.prepend(frag);
    if (from === 0) button?.remove();
    el.scrollTop = el.scrollHeight - prevHeight;
    this.refreshSwipeButtons();
    void st.session?.events.emit('more_messages_loaded');
  }

  // ---- one message -------------------------------------------------------------------

  messageElement(index: number): HTMLElement | null {
    return this.el?.querySelector<HTMLElement>(`:scope > .mes[mesid="${index}"]`) ?? null;
  }

  private avatarFor(mes: ChatMessage): string {
    const persona = st.settings?.personaAvatar ?? '';
    if (mes.is_user) {
      if (mes.force_avatar) return String(mes.force_avatar).startsWith('User Avatars/') ? `/${encodeURI(String(mes.force_avatar))}` : String(mes.force_avatar);
      return persona ? getThumbnailUrl('persona', persona) : '/img/ai4.png';
    }
    if (mes.force_avatar) return String(mes.force_avatar);
    if (mes.extra?.type === 'narrator' || (mes.is_system && mes.name === 'SillyTavern System')) return '/img/five.png';
    return this.characterAvatar();
  }

  private characterAvatar(): string {
    const avatar = this.session?.character.avatar;
    return avatar ? getThumbnailUrl('avatar', avatar) : '/img/ai4.png';
  }

  /**
   * Messages not drawn: inactive branches, tool floors when hidden, empty system steps of an agent reply
   * (one holding the stealth calls that ended the reply shows them, as a tool floor does its calls).
   */
  private isHidden(mes: ChatMessage): boolean {
    const calls = !!mes.extra?.tool_invocations?.length || !!mes.extra?.mytavern?.audit?.length;
    return !!((this.session && !isActiveMessage(mes, this.session.messages)) ||
      (calls && toolCallRender() === 'hidden') ||
      (!mes.mes && mes.is_system && mes.extra?.mytavern?.responseId && !calls));
  }

  /**
   * An agent round (text, tool floors, more text…) reads as one reply: its first shown message carries
   * the avatar and name, the rest continue under it. Returns whether this message heads its round.
   */
  private markRound(el: HTMLElement, mes: ChatMessage, index: number, hidden = this.isHidden(mes)): boolean {
    const toolCall = !!mes.extra?.tool_invocations?.length;
    const responseId = mes.is_user ? '' : String(mes.extra?.mytavern?.responseId ?? '');
    const continues = this.continuesResponse(mes, index);
    const head = !!responseId && !continues && !hidden;
    el.classList.toggle('mt_round', !!responseId);
    el.classList.toggle('mt_head', head);
    el.classList.toggle('mt_cont', continues && !toolCall);
    el.dataset.mtResponse = responseId;
    el.dataset.mtRender = toolCallRender();
    return head;
  }

  /** ST updateMessageElement: fill (or refill) an element from a chat message. */
  renderMessage(mes: ChatMessage, index: number, el: HTMLElement = newMessageElement()): HTMLElement {
    const hidden = this.isHidden(mes);
    el.style.display = hidden ? 'none' : '';
    const toolCall = !!mes.extra?.tool_invocations?.length;
    el.classList.toggle('toolCall', toolCall);
    const head = this.markRound(el, mes, index, hidden);
    ensureSwipes(mes);
    const extra = mes.extra ?? {};
    const timestamp = formatTimestamp(mes.send_date);
    el.setAttribute('mesid', String(index));
    el.setAttribute('swipeid', String(mes.swipe_id ?? 0));
    el.setAttribute('ch_name', mes.name ?? '');
    el.setAttribute('is_user', String(!!mes.is_user));
    el.setAttribute('is_system', String(!!mes.is_system));
    el.setAttribute('bookmark_link', String(extra.bookmark_link ?? ''));
    el.setAttribute('force_avatar', String(!!mes.force_avatar));
    el.setAttribute('timestamp', timestamp);
    el.setAttribute('type', String(extra.type ?? ''));
    if (mes.title) el.setAttribute('title', String(mes.title));
    el.classList.toggle('smallSysMes', extra.isSmallSys === true);

    const img = el.querySelector<HTMLImageElement>('.avatar img');
    if (img) {
      const src = head && toolCall ? this.characterAvatar() : this.avatarFor(mes);
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      img.onerror = () => {
        img.onerror = null;
        img.src = '/img/ai4.png';
      };
    }
    // a round that opens with tool calls shows the character on its first tool floor
    el.querySelector('.ch_name .name_text')!.textContent = (head && toolCall ? this.session?.character.name : mes.name) ?? '';
    const ts = el.querySelector<HTMLElement>('.timestamp')!;
    ts.textContent = timestamp;
    ts.title = `${extra.api ? extra.api + ' - ' : ''}${extra.model ?? ''}`;
    el.querySelector('.mesIDDisplay')!.textContent = `#${index}`;
    showTokenCount(el.querySelector<HTMLElement>('.tokenCounterDisplay')!, powerUser().message_token_count_enabled ? mes.mes : null);
    const timer = el.querySelector<HTMLElement>('.mes_timer')!;
    if (mes.gen_started && mes.gen_finished) {
      const secs = (new Date(mes.gen_finished).getTime() - new Date(mes.gen_started).getTime()) / 1000;
      if (Number.isFinite(secs) && secs >= 0) {
        timer.textContent = `${secs.toFixed(1)}s`;
        timer.title = t`Generation time: ${secs.toFixed(1)} s`;
      }
    } else timer.textContent = '';
    const bias = el.querySelector<HTMLElement>('.mes_bias')!;
    bias.innerHTML = extra.bias ? messageFormatting(String(extra.bias), '', false, false, -1) : '';

    this.updateReasoning(el, mes, index);
    this.updateAgent(el, mes);

    const showPrompt = !mes.is_user && hasItemizedPrompt(index);
    (el.querySelector('.mes_prompt') as HTMLElement).style.display = showPrompt ? '' : 'none';

    const text = el.querySelector<HTMLElement>('.mes_text')!;
    if (mes.extra?.tool_invocations?.length) setProcess(text, agentHTML(processCalls(mes), undefined, this.stepReasoningHTML(mes, index)));
    else text.innerHTML = getMessageTextHTML(mes, index);
    addCopyToCodeBlocks(el);
    renderMessageMedia(el, mes);
    if (!mes.is_user) this.updateSwipeCounter(el, mes);
    this.markRounds();
    return el;
  }

  /**
   * A message of an agent reply after something of the reply is already shown (text or tool calls):
   * drawn without its own avatar and name, so the reply reads as one flow.
   */
  private continuesResponse(mes: ChatMessage, index: number): boolean {
    const id = mes.extra?.mytavern?.responseId;
    if (!id || mes.is_user) return false;
    for (let i = index - 1; i >= 0; i--) {
      const m = this.chat[i];
      if (m.extra?.mytavern?.responseId !== id) return false;
      if (!this.isHidden(m)) return true;
    }
    return false;
  }

  private roundsFrame = 0;
  /**
   * 逐行: mark the dots of each agent round (its thinking, tool calls and text, in order) and the first
   * and last of them, so the rail runs from the first dot to the last and no further.
   */
  private markRounds(): void {
    if (this.roundsFrame || !this.el) return;
    this.roundsFrame = requestAnimationFrame(() => {
      this.roundsFrame = 0;
      const el = this.el;
      if (!el) return;
      el.querySelectorAll('.mt_dot').forEach(d => d.classList.remove('mt_dot', 'mt_first', 'mt_last'));
      if (toolCallRender() !== 'lines') return;
      let round: Element[] = [];
      let id = '';
      const flush = () => {
        round[0]?.classList.add('mt_first');
        round.at(-1)?.classList.add('mt_last');
        round = [];
      };
      for (const m of el.querySelectorAll<HTMLElement>(':scope > .mes')) {
        if (m.style.display === 'none') continue;
        const rid = m.dataset.mtResponse ?? '';
        if (rid !== id || m.classList.contains('mt_head')) flush();
        id = rid;
        if (!rid) continue;
        const text = m.querySelector('.mes_text');
        const dots = [
          ...(m.classList.contains('reasoning') ? [m.querySelector('.mes_reasoning_details')] : []),
          ...m.querySelectorAll('.mt_cc_item:not(.mt_agent_live *)'),
          ...(!m.classList.contains('toolCall') && text?.textContent?.trim() ? [text] : []),
          // calls being written come after the text they follow
          ...m.querySelectorAll('.mt_agent_live .mt_cc_item'),
        ].filter((d): d is Element => !!d && d.getClientRects().length > 0);
        for (const d of dots) d.classList.add('mt_dot');
        round.push(...dots);
      }
      flush();
    });
  }

  private updateReasoning(el: HTMLElement, mes: ChatMessage, index: number, live?: string): void {
    const reasoning = live ?? String(mes.extra?.reasoning ?? '');
    const details = el.querySelector<HTMLDetailsElement>('.mes_reasoning_details')!;
    const showReasoning = st.settings?.ui.showReasoning !== false;
    const state = reasoning && showReasoning ? (live !== undefined ? 'thinking' : 'done') : null;
    el.classList.toggle('reasoning', !!state);
    if (state) el.dataset.reasoningState = state;
    else delete el.dataset.reasoningState;
    details.dataset.state = state ?? 'none';
    // ST's stylesheet hides a reasoning block (and its arrow) until it is marked as having content
    details.dataset.hasContent = String(!!state);
    if (this.editingReasoning === index) return;
    const content = details.querySelector<HTMLElement>('.mes_reasoning')!;
    content.innerHTML = reasoning && state ? messageFormatting(this.session?.displayReasoning(index) || reasoning, '', false, false, index, {}, true) : '';
    const title = details.querySelector<HTMLElement>('.mes_reasoning_header_title')!;
    title.textContent = live !== undefined ? t('Thinking...') : mes.extra?.reasoning_duration ? t`Thought for ${Math.round(Number(mes.extra.reasoning_duration) / 1000)} seconds` : t('Thought for some time');
  }

  /**
   * Thinking of a tool step, kept on its tool floor. A step that also wrote text keeps its thinking
   * on that reply (ST's reasoning block), so it is only shown here when that reply isn't there.
   */
  private stepReasoningHTML(mes: ChatMessage, index: number): string {
    if (st.settings?.ui.showReasoning === false) return '';
    const reasoning = String(mes.extra?.tool_invocations?.find((i: any) => i.reasoning)?.reasoning ?? '');
    if (!reasoning.trim()) return '';
    const prev = this.chat[index - 1];
    if (prev && !prev.is_user && !prev.is_system && String(prev.extra?.reasoning ?? '') === reasoning) return '';
    return messageFormatting(reasoning, '', false, false, index, {}, true);
  }

  /**
   * myTavern: the agent process of this message. Stealth calls (after the reply) are collapsed above it;
   * live calls go under the text, where the model writes them and where their tool record lands.
   */
  private updateAgent(el: HTMLElement, mes: ChatMessage, live?: { steps: any[]; activeTool?: any; runningTools?: ProcessCall[]; drafts?: ProcessCall[] }): void {
    const top = el.querySelector<HTMLElement>('.mt_agent:not(.mt_agent_live)');
    const below = el.querySelector<HTMLElement>('.mt_agent_live');
    if (!top || !below) return;
    const steps = live?.steps ?? mes.extra?.agent?.steps ?? [];
    // a tool record draws its calls in .mes_text already
    const done: ProcessCall[] = mes.extra?.tool_invocations?.length && !live ? []
      : live ? steps.at(-1)?.toolCalls ?? [] : mes.extra?.mytavern?.audit ?? steps.flatMap((s: any) => s.toolCalls ?? []);
    // calls the model is still writing (or that wait to run) show as they stream, the newest as the active one
    const drafts = live?.drafts ?? [];
    const active = live?.activeTool ?? drafts.at(-1);
    // read-only calls running together: the others besides the newest are listed as they run
    const others = (live?.runningTools ?? []).filter(c => c !== live?.activeTool);
    const calls = [...done, ...others, ...(live?.activeTool ? drafts : drafts.slice(0, -1))];
    const injected = [...(mes.extra?.mytavern?.lore ?? []), ...(mes.extra?.agent?.injected ?? [])];
    const show = toolCallRender() !== 'hidden';
    const process = calls.length || active ? agentHTML(calls, active) : '';
    const pinned = show && injected.length ? `<div class="mt_tool_pinned" title="${escapeHtml(injected.map((l: any) => l.title).join('\n'))}"><i class="fa-solid fa-book"></i> ${t('Persistent lorebook')} ×${injected.length}</div>` : '';
    const topHTML = live ? pinned : process + pinned;
    if (topHTML) setProcess(top, topHTML); else top.innerHTML = '';
    if (live && process) setProcess(below, process, active ? true : undefined); else below.innerHTML = '';
    if (topHTML || (live && process)) this.markRounds();
  }

  private updateSwipeCounter(el: HTMLElement, mes: ChatMessage): void {
    const counter = el.querySelector<HTMLElement>('.swipes-counter');
    if (!counter) return;
    counter.textContent = `${(mes.swipe_id ?? 0) + 1}​/​${mes.swipes?.length ?? 1}`;
    counter.hidden = false;
  }

  /** ST refreshSwipeButtons: chevrons only on the last message (unless swiping all messages is enabled). */
  refreshSwipeButtons(): void {
    const el = this.el;
    if (!el) return;
    const chat = this.chat;
    const generating = !!this.session?.generating;
    document.body.classList.toggle('hideAllSwipeButtons', generating || this.swipesHidden);
    for (const div of el.querySelectorAll<HTMLElement>(':scope > .mes[mesid]')) {
      const id = Number(div.getAttribute('mesid'));
      const m = chat[id];
      div.classList.remove('fade');
      if (!m || m.is_user || id !== chat.length - 1 || m.extra?.isSmallSys || (m.extra as any)?.swipeable === false || this.editing !== null) {
        div.classList.remove('swipes_visible', 'last_swipe');
        continue;
      }
      const len = m.swipes?.length ?? 1;
      const isLastSwipe = len - 1 <= (m.swipe_id ?? 0);
      // the greeting does not generate new swipes; other replies do on overswipe
      const overswipe = id !== 0;
      div.classList.toggle('last_swipe', isLastSwipe && overswipe);
      div.classList.toggle('swipes_visible', len > 1);
      this.updateSwipeCounter(div, m);
    }
  }

  updateLastMes(): void {
    const el = this.el;
    if (!el) return;
    const all = el.querySelectorAll(':scope > .mes');
    all.forEach(x => x.classList.remove('last_mes'));
    all[all.length - 1]?.classList.add('last_mes');
    this.markRounds();
  }

  scrollToBottom(force = false): void {
    const el = this.el;
    if (!el) return;
    if (!force && (!this.stickToBottom || powerUser().auto_scroll_chat_to_bottom === false)) return;
    requestAnimationFrame(() => {
      el.scrollTop = el.scrollHeight;
    });
  }

  // ---- SessionUI ---------------------------------------------------------------------

  added(index: number): void {
    const el = this.el;
    const mes = this.chat[index];
    if (!el || !mes) return;
    if (index < this.chat.length - 1) return this.inserted(index);
    el.appendChild(this.renderMessage(mes, index));
    this.updateLastMes();
    this.refreshSwipeButtons();
    this.scrollToBottom(mes.is_user);
  }

  /** Renumber `mesid` / `#N` of displayed messages after a structural change (ST updateViewMessageIds). */
  private renumber(): void {
    const el = this.el;
    if (!el) return;
    const nodes = [...el.querySelectorAll<HTMLElement>(':scope > .mes[mesid]')];
    const first = nodes.length ? Math.max(0, this.chat.length - nodes.length) : 0;
    nodes.forEach((n, i) => {
      const id = first + i;
      n.setAttribute('mesid', String(id));
      const disp = n.querySelector('.mesIDDisplay');
      if (disp) disp.textContent = `#${id}`;
    });
    this.updateLastMes();
    this.refreshSwipeButtons();
  }

  inserted(index: number): void {
    const el = this.el;
    const mes = this.chat[index];
    if (!el || !mes) return;
    const before = this.messageElement(index);
    const node = this.renderMessage(mes, index);
    if (before) before.before(node);
    else el.appendChild(node);
    this.renumber();
  }

  removed(from: number, count: number): void {
    if (this.editing !== null && this.editing >= from) this.editing = null;
    for (let i = from; i < from + count; i++) {
      const el = this.messageElement(i);
      el?.remove();
    }
    this.renumber();
    // with the head of an agent reply deleted, the message after it may head the reply now (avatar and name)
    const next = this.chat[from];
    const node = this.messageElement(from);
    if (!next?.extra?.mytavern?.responseId || !node) return;
    const wasHead = node.classList.contains('mt_head');
    if (this.markRound(node, next, from) !== wasHead) this.renderMessage(next, from, node);
  }

  moved(from: number, to: number): void {
    const a = this.messageElement(from);
    const b = this.messageElement(to);
    if (!a || !b) return this.reloaded();
    if (to < from) b.before(a);
    else b.after(a);
    this.renumber();
    // the moved messages' depth changed, which regex depth rules may depend on
    for (const i of [from, to]) {
      const m = this.chat[i];
      const node = this.messageElement(i);
      if (m && node) this.renderMessage(m, i, node);
    }
  }

  /**
   * ST updateMessageBlock: an extension redraws a message from the message it holds (Prompt Template after
   * rendering a message's templates, for one). A tool floor keeps showing its calls: in ST its text is the
   * calls' markup, here they are drawn from its tool_invocations.
   */
  updateBlock(index: number, mes: ChatMessage, rerenderMessage = true): void {
    const el = this.messageElement(index);
    if (!el || !mes) return;
    if (rerenderMessage) {
      const text = el.querySelector<HTMLElement>('.mes_text')!;
      if (mes.extra?.tool_invocations?.length) setProcess(text, agentHTML(processCalls(mes), undefined, this.stepReasoningHTML(mes, index)));
      else text.innerHTML = messageFormatting(String(mes.extra?.display_text ?? mes.mes ?? ''), mes.name ?? '', !!mes.is_system, !!mes.is_user, index);
    }
    this.updateReasoning(el, mes, index);
    addCopyToCodeBlocks(el);
    renderMessageMedia(el, mes);
  }

  updated(index: number): void {
    const mes = this.chat[index];
    const el = this.messageElement(index);
    if (!mes) return;
    if (!el) {
      if (index >= this.chat.length - 1) this.added(index);
      return;
    }
    if (this.editing === index) return;
    this.renderMessage(mes, index, el);
    this.refreshSwipeButtons();
    if (index === this.chat.length - 1) this.scrollToBottom();
  }

  reloaded(): void {
    const el = this.el;
    const top = el?.scrollTop ?? 0;
    const atBottom = this.stickToBottom;
    this.editing = null;
    this.printMessages();
    if (el && !atBottom) el.scrollTop = top;
  }

  /** The message the live progress (running and finished calls of the step) was last drawn under. */
  private liveAt: number | undefined;

  /** A message the reply has moved on from shows what it saved, no longer the step's live progress. */
  private settleLive(): void {
    const index = this.liveAt;
    this.liveAt = undefined;
    const el = index === undefined ? null : this.messageElement(index);
    const mes = index === undefined ? undefined : this.chat[index];
    if (el && mes) this.updateAgent(el, mes);
  }

  streaming(index: number): void {
    const s = this.session?.streaming;
    const mes = this.chat[index];
    if (this.liveAt !== index) this.settleLive();
    let el = this.messageElement(index);
    if (!s || !mes) return;
    this.liveAt = index;
    if (!el) {
      this.added(index);
      el = this.messageElement(index);
      if (!el) return;
    }
    // the first step's message is drawn before the reply gets its response id: mark the round now,
    // so it streams in the chosen tool-call style rather than SillyTavern's own
    this.markRound(el, mes, index);
    // a committed step (its tools run now) keeps the message as received and rendered
    if (!s.committed) {
      const text = (s.type === 'continue' ? s.base : '') + s.text;
      const textEl = el.querySelector<HTMLElement>('.mes_text')!;
      textEl.innerHTML = text ? messageFormatting(text, mes.name, false, false, index) : '<span class="mt_typing">…</span>';
      if (s.reasoning) this.updateReasoning(el, mes, index, s.reasoning);
    }
    this.updateAgent(el, mes, { steps: s.steps, activeTool: s.activeTool, runningTools: s.runningTools, drafts: s.drafts });
    this.markRounds();
    this.scrollToBottom();
  }

  generating(on: boolean): void {
    if (!on) this.settleLive();
    document.body.classList.toggle('mt-generating', on);
    this.refreshSwipeButtons();
  }

  // ---- editing --------------------------------------------------------------------------

  startEdit(index: number): void {
    if (this.editing !== null && this.editing !== index) this.cancelEdit();
    const el = this.messageElement(index);
    const mes = this.chat[index];
    if (!el || !mes || this.session?.generating) return;
    this.editing = index;
    // a tool floor shows and sends its calls, not its text: its edit bar only moves or deletes it
    if (mes.extra?.tool_invocations?.length) {
      (el.querySelector('.mes_buttons') as HTMLElement).style.display = 'none';
      (el.querySelector('.mes_edit_buttons') as HTMLElement).style.display = 'inline-flex';
      this.refreshSwipeButtons();
      return;
    }
    const text = el.querySelector<HTMLElement>('.mes_text')!;
    const ta = document.createElement('textarea');
    ta.id = 'curEditTextarea';
    ta.className = 'edit_textarea mdHotkeys';
    ta.value = mes.mes;
    text.innerHTML = '';
    text.appendChild(ta);
    (el.querySelector('.mes_buttons') as HTMLElement).style.display = 'none';
    (el.querySelector('.mes_edit_buttons') as HTMLElement).style.display = 'inline-flex';
    ta.style.height = '0';
    ta.style.height = `${Math.max(ta.scrollHeight + 4, 60)}px`;
    ta.addEventListener('input', () => {
      ta.style.height = '0';
      ta.style.height = `${ta.scrollHeight + 4}px`;
    });
    ta.focus();
    this.refreshSwipeButtons();
  }

  cancelEdit(): void {
    const index = this.editing;
    this.editing = null;
    if (index === null) return;
    const el = this.messageElement(index);
    if (el) {
      (el.querySelector('.mes_buttons') as HTMLElement).style.display = '';
      (el.querySelector('.mes_edit_buttons') as HTMLElement).style.display = '';
      const mes = this.chat[index];
      if (mes) this.renderMessage(mes, index, el);
    }
    this.refreshSwipeButtons();
  }

  async finishEdit(): Promise<void> {
    const index = this.editing;
    if (index === null || !this.session) return;
    const el = this.messageElement(index);
    const value = el?.querySelector<HTMLTextAreaElement>('#curEditTextarea')?.value;
    this.editing = null;
    if (el) {
      (el.querySelector('.mes_buttons') as HTMLElement).style.display = '';
      (el.querySelector('.mes_edit_buttons') as HTMLElement).style.display = '';
    }
    if (value !== undefined) await this.session.editMessage(index, value);
    else this.updated(index);
  }

  private startReasoningEdit(index: number): void {
    const el = this.messageElement(index);
    const mes = this.chat[index];
    if (!el || !mes) return;
    this.editingReasoning = index;
    const details = el.querySelector<HTMLDetailsElement>('.mes_reasoning_details')!;
    details.open = true;
    const box = details.querySelector<HTMLElement>('.mes_reasoning')!;
    const ta = document.createElement('textarea');
    ta.className = 'reasoning_edit_textarea';
    ta.value = String(mes.extra?.reasoning ?? '');
    box.innerHTML = '';
    box.appendChild(ta);
    ta.style.height = `${Math.max(ta.scrollHeight + 4, 60)}px`;
    ta.focus();
  }

  private async finishReasoningEdit(save: boolean): Promise<void> {
    const index = this.editingReasoning;
    this.editingReasoning = null;
    if (index === null || !this.session) return;
    const el = this.messageElement(index);
    const value = el?.querySelector<HTMLTextAreaElement>('.reasoning_edit_textarea')?.value;
    if (save && value !== undefined) await this.session.editReasoning(index, value);
    else this.updated(index);
  }

  // ---- delete mode -------------------------------------------------------------------------

  setDeleteMode(on: boolean): void {
    this.deleteMode = on;
    document.body.classList.toggle('mt-delete-mode', on);
    for (const cb of this.el?.querySelectorAll<HTMLInputElement>('.del_checkbox') ?? []) {
      cb.checked = false;
      cb.style.display = on ? 'grid' : '';
    }
    this.el?.querySelectorAll<HTMLElement>('.mes').forEach(m => m.classList.remove('selected'));
  }

  /** In delete mode, clicking a message selects it and every message after it (ST behaviour). */
  private selectFrom(index: number): void {
    for (const m of this.el?.querySelectorAll<HTMLElement>(':scope > .mes[mesid]') ?? []) {
      const id = Number(m.getAttribute('mesid'));
      const on = id >= index;
      m.classList.toggle('selected', on);
      const cb = m.querySelector<HTMLInputElement>('.del_checkbox');
      if (cb) cb.checked = on;
    }
  }

  selectedFrom(): number {
    const first = this.el?.querySelector<HTMLElement>(':scope > .mes.selected[mesid]');
    return first ? Number(first.getAttribute('mesid')) : -1;
  }

  // ---- event handling --------------------------------------------------------------------------

  private onKey = (e: KeyboardEvent) => {
    const t = e.target as HTMLElement;
    if (t.id === 'curEditTextarea') {
      if (e.key === 'Escape') {
        e.preventDefault();
        this.cancelEdit();
      } else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        void this.finishEdit();
      }
    }
  };

  private onClick = (e: MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.id === 'show_more_messages') {
      this.showMoreMessages();
      return;
    }
    const mesEl = target.closest<HTMLElement>('.mes[mesid]');
    if (!mesEl || !this.session) return;
    const index = Number(mesEl.getAttribute('mesid'));
    const s = this.session;
    const mes = s.messages[index];
    if (!mes) return;
    const run = (p: Promise<unknown>) => void p.catch(err => this.actions?.notify('error', (err as Error).message));

    if (this.deleteMode) {
      this.selectFrom(index);
      return;
    }
    const cls = target.classList;
    const toggle = target.closest<HTMLElement>('.mt_toggle');
    if (toggle && !window.getSelection()?.toString()) return void toggle.classList.toggle('mt_open');
    const mediaIndex = Number(target.closest<HTMLElement>('.mes_media_container')?.dataset.index);
    const mediaChanged = () => {
      s.touch();
      renderMessageMedia(mesEl, mes);
    };
    if (cls.contains('mes_img') || cls.contains('mes_media_enlarge')) return expandMessageMedia(mes, mediaIndex);
    if (cls.contains('mes_media_delete')) return run(deleteMessageMedia(mes, mediaIndex).then(done => done && mediaChanged()));
    if (cls.contains('mes_img_swipe_left') || cls.contains('mes_img_swipe_right')) return run(swipeMessageMedia(mes, mesEl, cls.contains('mes_img_swipe_left') ? 'left' : 'right').then(done => done && mediaChanged()));
    if (cls.contains('mes_media_list') || cls.contains('mes_media_gallery')) {
      switchMediaDisplay(mes, cls.contains('mes_media_list') ? MEDIA_DISPLAY.GALLERY : MEDIA_DISPLAY.LIST);
      return mediaChanged();
    }
    if (cls.contains('mes_embed')) {
      return run((async () => {
        const files = await pickFiles();
        if (!files.length) return;
        await attachFiles(mes, files);
        await eventSource.emit(event_types.MESSAGE_FILE_EMBEDDED, index);
        mediaChanged();
      })());
    }
    if (cls.contains('mes_file_open')) return run(viewMessageFile(mes, mediaIndex));
    if (cls.contains('mes_file_delete')) return run(deleteMessageFile(mes, mediaIndex).then(done => done && mediaChanged()));
    if (cls.contains('swipe_left')) return run(s.swipe(index, 'left'));
    if (cls.contains('swipe_right')) {
      return run((async () => {
        // a new swipe replaces the one shown
        if (s.swipeGenerates(index, 'right') && !(await offerRollback(s.shownSwipe(index), { action: t('swipe') }))) return;
        await s.swipe(index, 'right');
      })());
    }
    if (cls.contains('mes_edit')) return this.startEdit(index);
    if (cls.contains('mes_edit_done')) return run(this.finishEdit());
    if (cls.contains('mes_edit_cancel')) return this.cancelEdit();
    if (cls.contains('mes_edit_up')) {
      this.cancelEdit();
      return run(s.moveMessage(index, -1));
    }
    if (cls.contains('mes_edit_down')) {
      this.cancelEdit();
      return run(s.moveMessage(index, 1));
    }
    if (cls.contains('mes_edit_copy')) {
      this.cancelEdit();
      // the copy is a message of its own: not another owner of the original's reply, steps or lore
      const copy = structuredClone(mes);
      delete copy.extra?.mytavern;
      for (const info of copy.swipe_info ?? []) delete info.extra?.mytavern;
      return run(s.addMessage(copy, { insertBefore: index + 1, emit: false }));
    }
    if (cls.contains('mes_edit_add_reasoning')) {
      this.cancelEdit();
      if (!mes.extra?.reasoning) mes.extra = { ...(mes.extra ?? {}), reasoning: ' ' };
      this.updated(index);
      return this.startReasoningEdit(index);
    }
    if (cls.contains('mes_edit_delete')) {
      return run(
        (async () => {
          // a step of an agent reply has no swipes of its own (older chats may still carry the reply's)
          const swipes = mes.extra?.mytavern?.intermediate ? 1 : mes.swipes?.length ?? 1;
          const r = await callGenericPopup(`<h3>${t('Delete this message?')}</h3>`, POPUP_TYPE.CONFIRM, '', swipes > 1 && !mes.is_user ? { customButtons: [{ text: t('Delete only this swipe'), result: POPUP_RESULT.CUSTOM1 }] } : {});
          if (r === POPUP_RESULT.CUSTOM1) {
            if (!(await offerRollback(s.shownSwipe(index), { action: t('delete') }))) return;
            this.cancelEdit();
            s.deleteSwipe(index, swipeIndex(mes));
          } else if (r === POPUP_RESULT.AFFIRMATIVE) {
            if (!(await offerRollback(s.removedBy(index, 1), { action: t('delete'), swipes: true }))) return;
            this.editing = null;
            await s.deleteMessages(index, 1);
          }
        })(),
      );
    }
    if (cls.contains('mes_hide')) return run(s.setHidden(index, true));
    if (cls.contains('mes_unhide')) return run(s.setHidden(index, false));
    if (cls.contains('mes_copy')) {
      void copyText(mes.mes);
      this.actions?.notify('info', t('Copied!'));
      return;
    }
    if (cls.contains('mes_create_branch')) return run(this.actions!.branch(index));
    if (cls.contains('mes_create_bookmark')) return run(this.actions!.checkpoint(index));
    if (cls.contains('mes_bookmark')) return run(this.actions!.openCheckpoint(String(mes.extra?.bookmark_link ?? '')));
    if (cls.contains('extraMesButtonsHint')) {
      const box = target.parentElement?.querySelector<HTMLElement>('.extraMesButtons');
      if (box) {
        target.style.display = 'none';
        box.classList.add('visible');
        box.style.display = 'flex';
      }
      return;
    }
    if (cls.contains('mes_reasoning_edit')) {
      e.preventDefault();
      return this.startReasoningEdit(index);
    }
    if (cls.contains('mes_reasoning_edit_done')) {
      e.preventDefault();
      return run(this.finishReasoningEdit(true));
    }
    if (cls.contains('mes_reasoning_edit_cancel')) {
      e.preventDefault();
      return run(this.finishReasoningEdit(false));
    }
    if (cls.contains('mes_reasoning_delete')) {
      e.preventDefault();
      this.editingReasoning = null;
      return run(s.editReasoning(index, ''));
    }
    if (cls.contains('mes_reasoning_copy')) {
      e.preventDefault();
      void copyText(String(mes.extra?.reasoning ?? ''));
      this.actions?.notify('info', t('Copied!'));
      return;
    }
    if (cls.contains('mes_text') && powerUser().click_to_edit && !mes.extra?.tool_invocations?.length) this.startEdit(index);
  };
}

export const chatRenderer = new ChatRenderer();

/** Collapse the expanded "…" message action rows when clicking elsewhere (ST behaviour). */
document.addEventListener('click', e => {
  if (powerUser().expand_message_actions) return;
  if ((e.target as HTMLElement).closest?.('.extraMesButtons, .extraMesButtonsHint')) return;
  for (const box of document.querySelectorAll<HTMLElement>('.extraMesButtons.visible')) {
    box.classList.remove('visible');
    box.style.display = '';
    const hint = box.parentElement?.querySelector<HTMLElement>('.extraMesButtonsHint');
    if (hint) hint.style.display = '';
  }
});
