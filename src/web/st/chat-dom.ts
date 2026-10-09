import { isActiveMessage } from '@core/st/history';
import { countTokens } from '@core/tokens';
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
import { disposeMessageFrames } from './th/iframe-lifecycle';
import { functionTools } from './context';
import { eventSource, event_types } from './bus';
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
          <i class="mes_ghost fa-solid fa-ghost" title="这条消息不会发送给 AI"></i>
          <small class="timestamp"></small>
        </div>
      </div>
      <div class="mes_buttons">
        <div title="消息操作" class="mes_button extraMesButtonsHint fa-solid fa-ellipsis"></div>
        <div class="extraMesButtons">
          <div title="查看提示词" class="mes_button mes_prompt fa-solid fa-square-poll-horizontal" style="display: none;"></div>
          <div title="不发送给 AI" class="mes_button mes_hide fa-solid fa-eye"></div>
          <div title="重新发送给 AI" class="mes_button mes_unhide fa-solid fa-eye-slash"></div>
          <div title="切换为列表显示" class="mes_button mes_media_gallery fa-solid fa-photo-film"></div>
          <div title="切换为画廊显示" class="mes_button mes_media_list fa-solid fa-table-cells-large"></div>
          <div title="附加图片或文件" class="mes_button mes_embed fa-solid fa-paperclip"></div>
          <div title="创建检查点" class="mes_button mes_create_bookmark fa-regular fa-solid fa-flag-checkered"></div>
          <div title="创建分支" class="mes_button mes_create_branch fa-regular fa-code-branch"></div>
          <div title="复制" class="mes_button mes_copy fa-solid fa-copy"></div>
        </div>
        <div title="打开检查点聊天" class="mes_button mes_bookmark fa-solid fa-flag"></div>
        <div title="编辑" class="mes_button mes_edit fa-solid fa-pencil"></div>
      </div>
      <div class="mes_edit_buttons">
        <div class="mes_edit_done menu_button fa-solid fa-check" title="确认"></div>
        <div class="mes_edit_copy menu_button fa-solid fa-copy" title="复制这条消息"></div>
        <div class="mes_edit_add_reasoning menu_button fa-solid fa-lightbulb" title="添加思考块"></div>
        <div class="mes_edit_delete menu_button fa-solid fa-trash-can" title="删除这条消息"></div>
        <div class="mes_edit_up menu_button fa-solid fa-chevron-up" title="上移"></div>
        <div class="mes_edit_down menu_button fa-solid fa-chevron-down" title="下移"></div>
        <div class="mes_edit_cancel menu_button fa-solid fa-xmark" title="取消"></div>
      </div>
    </div>
    <details class="mes_reasoning_details">
      <summary class="mes_reasoning_summary flex-container">
        <div class="mes_reasoning_header_block flex-container">
          <div class="mes_reasoning_header flex-container">
            <span class="mes_reasoning_header_title">思考过程</span>
            <div class="mes_reasoning_arrow fa-solid fa-chevron-up"></div>
          </div>
        </div>
        <div class="mes_reasoning_actions flex-container">
          <div class="mes_reasoning_edit_done menu_button edit_button fa-solid fa-check" title="确认"></div>
          <div class="mes_reasoning_delete menu_button edit_button fa-solid fa-trash-can" title="删除思考"></div>
          <div class="mes_reasoning_edit_cancel menu_button edit_button fa-solid fa-xmark" title="取消"></div>
          <div class="mes_reasoning_copy mes_button fa-solid fa-copy" title="复制思考"></div>
          <div class="mes_reasoning_edit mes_button fa-solid fa-pencil" title="编辑思考"></div>
        </div>
      </summary>
      <div class="mes_reasoning"></div>
    </details>
    <div class="mt_agent"></div>
    <div class="mes_text"></div>
    <div class="mes_media_wrapper"></div>
    <div class="mes_file_wrapper"></div>
    <div class="mes_bias"></div>
  </div>
  <div class="flex-container swipeRightBlock flexFlowColumn flexNoGap">
    <div class="swipe_right fa-solid fa-chevron-right"></div>
    <div class="swipes-counter"></div>
  </div>
</div>`;

// ---- agent process (tool calls), drawn like the reasoning block --------------------------------

interface ProcessCall { id?: string; name: string; args: unknown; result?: string; error?: string; status?: string }

/** Tool calls of a message: myTavern's audit, or ST's tool_invocations for chats made in SillyTavern. */
function processCalls(mes: ChatMessage): ProcessCall[] {
  const audit = mes.extra?.mytavern?.audit;
  if (Array.isArray(audit) && audit.length) return audit;
  const parse = (v: unknown) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return v; } };
  return (mes.extra?.tool_invocations ?? []).map((i: any) => ({ id: i.id, name: i.name, args: parse(i.parameters), result: i.result, error: i.error ? String(i.result ?? '') : undefined, status: i.error ? 'failed' : 'completed' }));
}

export const TOOL_CALL_RENDERS: Array<[AppSettings['ui']['toolCallRender'], string]> = [
  ['lines', '逐行'],
  ['block', '折叠块'],
  ['sillytavern', 'SillyTavern 式'],
  ['hidden', '隐藏'],
];
const toolCallRender = () => st.settings?.ui.toolCallRender ?? 'block';

/** ST ToolManager.#formatToolInvocationMessage: "Tool calls: …" over the invocations as JSON. */
function stToolCallsHTML(mes: ChatMessage): string {
  const parse = (v: unknown) => { try { return typeof v === 'string' ? JSON.parse(v) : v; } catch { return v; } };
  const data = (mes.extra?.tool_invocations ?? []).map((i: any) => ({ id: i.id, ...(i.displayName ? { displayName: i.displayName } : {}), name: i.name, parameters: parse(i.parameters), result: parse(i.result) }));
  const counts = new Map<string, number>();
  for (const i of data) counts.set(i.displayName || i.name, (counts.get(i.displayName || i.name) ?? 0) + 1);
  const names = [...counts].map(([n, c]) => (c > 1 ? `${n} (${c})` : n)).join(', ');
  return `<details><summary>Tool calls: ${escapeHtml(names)}</summary><pre><code class="language-json">${escapeHtml(JSON.stringify(data, null, 2))}</code></pre></details>`;
}

const toolLabel = (name: string) => { try { return functionTools.getDisplayName(name); } catch { return name; } };
const pretty = (v: unknown) => (typeof v === 'string' ? (() => { try { return JSON.stringify(JSON.parse(v), null, 2); } catch { return v; } })() : JSON.stringify(v, null, 2) ?? '');
const oneLine = (v: unknown) => {
  const t = typeof v === 'object' && v !== null ? Object.values(v).map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(', ') : String(v ?? '');
  return t.length > 60 ? `${t.slice(0, 60)}…` : t;
};
const CALL_ICON: Record<string, string> = {
  completed: 'fa-check mt-ok', failed: 'fa-xmark mt-err', cancelled: 'fa-ban mt-warn', unknown: 'fa-question mt-faint', running: 'fa-spinner fa-spin',
};

/**
 * One collapsible block per agent step: a pill like ST's reasoning header, the step's thinking and
 * calls as a timeline inside, in the order they happened.
 */
function processHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const names = [...new Set([...calls, ...(active ? [active] : [])].map(c => toolLabel(c.name)))];
  const failed = calls.filter(c => c.error || c.status === 'failed').length;
  const title = active
    ? `正在调用 ${escapeHtml(toolLabel(active.name))}…`
    : `${reasoningHTML ? '思考并' : ''}调用了 ${escapeHtml(names.join('、'))}${calls.length > 1 ? `（${calls.length} 次）` : ''}`;
  const icon = active ? 'fa-spinner fa-spin' : failed ? 'fa-triangle-exclamation mt-warn' : 'fa-screwdriver-wrench';
  const rows = [...calls, ...(active ? [{ ...active, status: 'running' }] : [])].map(c => {
    const status = c.error && c.status !== 'cancelled' ? 'failed' : c.status ?? 'completed';
    const output = c.error ?? c.result ?? '';
    return `<details class="mt_process_call" data-status="${escapeHtml(status)}">
      <summary><i class="fa-solid fa-fw ${CALL_ICON[status] ?? CALL_ICON.unknown}"></i><span class="mt_process_name">${escapeHtml(toolLabel(c.name))}</span><span class="mt_process_args">${escapeHtml(oneLine(c.args))}</span></summary>
      <div class="mt_process_io"><small>参数</small><pre>${escapeHtml(pretty(c.args))}</pre>${status === 'running' ? '' : `<small>${c.error ? '错误' : '结果'}</small><pre>${escapeHtml(pretty(output))}</pre>`}</div>
    </details>`;
  }).join('');
  const thinking = reasoningHTML ? `<details class="mt_process_call mt_process_thinking"><summary><i class="fa-solid fa-fw fa-lightbulb"></i><span class="mt_process_name">思考</span></summary><div class="mt_process_io mt_process_reasoning">${reasoningHTML}</div></details>` : '';
  return `<details class="mt_process"><summary class="mt_process_header"><i class="fa-solid fa-fw ${icon}"></i><span class="mt_process_title">${title}</span>${failed ? `<span class="mt_process_failed">${failed} 个失败</span>` : ''}<i class="mt_process_arrow fa-solid fa-chevron-up"></i></summary><div class="mt_process_steps">${thinking}${rows}</div></details>`;
}

/** First line of a tool result, printed under the call. */
function resultLine(text: string): string {
  const lines = text.split('\n').filter(l => l.trim());
  const first = lines[0] ?? '（无输出）';
  const cut = first.length > 80 ? `${first.slice(0, 80)}…` : first;
  return lines.length > 1 ? `${cut}（共 ${lines.length} 行）` : cut;
}

/**
 * Line by line, like a terminal transcript: no wrapper, one line per thinking and per call in the order they
 * happened — "✻ 思考", "● 工具(参数)" with "⎿ 结果" under it; each opens to show everything.
 */
function transcriptHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const thinking = reasoningHTML ? `<details class="mt_cc_item mt_cc_thinking"><summary><span class="mt_cc_mark">✻</span><span class="mt_cc_line">思考</span></summary><div class="mt_cc_body mt_process_reasoning">${reasoningHTML}</div></details>` : '';
  const rows = [...calls, ...(active ? [{ ...active, status: 'running' }] : [])].map(c => {
    const status = c.error && c.status !== 'cancelled' ? 'failed' : c.status ?? 'completed';
    const output = c.error ?? c.result ?? '';
    const under = status === 'running' ? '运行中…' : status === 'cancelled' ? `已取消${c.error ? `：${c.error}` : ''}` : status === 'failed' ? `错误：${resultLine(output)}` : resultLine(output);
    return `<details class="mt_cc_item" data-status="${escapeHtml(status)}">
      <summary><span class="mt_cc_mark">●</span><span class="mt_cc_line"><b>${escapeHtml(toolLabel(c.name))}</b>(${escapeHtml(oneLine(c.args))})</span><span class="mt_cc_result">⎿&nbsp; ${escapeHtml(under)}</span></summary>
      <div class="mt_cc_body"><pre>${escapeHtml(pretty(c.args))}</pre>${status === 'running' ? '' : `<pre>${escapeHtml(pretty(output))}</pre>`}</div>
    </details>`;
  }).join('');
  return `<div class="mt_cc">${thinking}${rows}</div>`;
}

/** The agent process in the chosen style (empty for SillyTavern's own markup and when hidden). */
function agentHTML(calls: ProcessCall[], active?: ProcessCall, reasoningHTML = ''): string {
  const mode = toolCallRender();
  return mode === 'lines' ? transcriptHTML(calls, active, reasoningHTML) : mode === 'block' ? processHTML(calls, active, reasoningHTML) : '';
}

/** Re-render a process block, keeping which parts the reader had opened. */
function setProcess(box: HTMLElement, html: string, forceOpen?: boolean): void {
  const opened = [...box.querySelectorAll<HTMLDetailsElement>('details')].map(d => d.open);
  box.innerHTML = html;
  box.querySelectorAll<HTMLDetailsElement>('details').forEach((d, i) => { if (opened[i]) d.open = true; });
  const block = box.querySelector<HTMLDetailsElement>(':scope > .mt_process');
  if (block && forceOpen) block.open = true;
}

let templateEl: HTMLElement | null = null;
function newMessageElement(): HTMLElement {
  if (!templateEl) {
    const t = document.createElement('template');
    t.innerHTML = MESSAGE_TEMPLATE.trim();
    templateEl = t.content.firstElementChild as HTMLElement;
  }
  return templateEl.cloneNode(true) as HTMLElement;
}

export const getThumbnailUrl = (type: 'avatar' | 'persona' | 'bg', file: string) => `/thumbnail?type=${type}&file=${encodeURIComponent(file)}`;

export interface ChatActions {
  branch(index: number): Promise<void>;
  checkpoint(index: number): Promise<void>;
  openCheckpoint(name: string): Promise<void>;
  showPrompt(index: number): void;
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
    if (this.session) this.printMessages();
  }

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
    if (this.el) { disposeMessageFrames(this.el); this.el.innerHTML = ''; }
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
      el.insertAdjacentHTML('beforeend', '<div id="show_more_messages">显示更多消息</div>');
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
    const avatar = this.session?.character.avatar;
    return avatar ? getThumbnailUrl('avatar', avatar) : '/img/ai4.png';
  }

  /** ST updateMessageElement: fill (or refill) an element from a chat message. */
  renderMessage(mes: ChatMessage, index: number, el: HTMLElement = newMessageElement()): HTMLElement {
    disposeMessageFrames(el);
    el.style.display = (this.session && !isActiveMessage(mes, this.session.messages)) ||
      (mes.extra?.tool_invocations?.length && toolCallRender() === 'hidden') ||
      (!mes.mes && mes.is_system && mes.extra?.mytavern?.responseId && !mes.extra?.tool_invocations?.length) ? 'none' : '';
    el.classList.toggle('toolCall', !!mes.extra?.tool_invocations?.length);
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
      const src = this.avatarFor(mes);
      if (img.getAttribute('src') !== src) img.setAttribute('src', src);
      img.onerror = () => {
        img.onerror = null;
        img.src = '/img/ai4.png';
      };
    }
    el.querySelector('.ch_name .name_text')!.textContent = mes.name ?? '';
    const ts = el.querySelector<HTMLElement>('.timestamp')!;
    ts.textContent = timestamp;
    ts.title = `${extra.api ? extra.api + ' - ' : ''}${extra.model ?? ''}`;
    el.querySelector('.mesIDDisplay')!.textContent = `#${index}`;
    el.querySelector('.tokenCounterDisplay')!.textContent = powerUser().message_token_count_enabled
      ? `${countTokens(mes.mes)}t` : '';
    const timer = el.querySelector<HTMLElement>('.mes_timer')!;
    if (mes.gen_started && mes.gen_finished) {
      const secs = (new Date(mes.gen_finished).getTime() - new Date(mes.gen_started).getTime()) / 1000;
      if (Number.isFinite(secs) && secs >= 0) {
        timer.textContent = `${secs.toFixed(1)}s`;
        timer.title = `生成用时 ${secs.toFixed(1)} 秒`;
      }
    } else timer.textContent = '';
    const bias = el.querySelector<HTMLElement>('.mes_bias')!;
    bias.innerHTML = extra.bias ? messageFormatting(String(extra.bias), '', false, false, -1) : '';

    this.updateReasoning(el, mes, index);
    this.updateAgent(el, mes);

    const showPrompt = !mes.is_user && !!extra.agent;
    (el.querySelector('.mes_prompt') as HTMLElement).style.display = showPrompt ? '' : 'none';

    const text = el.querySelector<HTMLElement>('.mes_text')!;
    if (mes.extra?.tool_invocations?.length && toolCallRender() === 'sillytavern') text.innerHTML = stToolCallsHTML(mes);
    else if (mes.extra?.tool_invocations?.length) setProcess(text, agentHTML(processCalls(mes), undefined, this.stepReasoningHTML(mes, index)));
    else text.innerHTML = getMessageTextHTML(mes, index);
    addCopyToCodeBlocks(el);
    renderMessageMedia(el, mes);
    if (!mes.is_user) this.updateSwipeCounter(el, mes);
    return el;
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
    if (this.editingReasoning === index) return;
    const content = details.querySelector<HTMLElement>('.mes_reasoning')!;
    content.innerHTML = reasoning && state ? messageFormatting(this.session?.displayReasoning(index) || reasoning, '', false, false, index, {}, true) : '';
    const title = details.querySelector<HTMLElement>('.mes_reasoning_header_title')!;
    title.textContent = live !== undefined ? '思考中…' : mes.extra?.reasoning_duration ? `思考了 ${Math.round(Number(mes.extra.reasoning_duration) / 1000)} 秒` : '思考过程';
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

  /** myTavern: the agent process of this message (live calls while streaming, stealth calls after), collapsed above the reply. */
  private updateAgent(el: HTMLElement, mes: ChatMessage, live?: { steps: any[]; activeTool?: any }): void {
    const box = el.querySelector<HTMLElement>('.mt_agent');
    if (!box) return;
    const steps = live?.steps ?? mes.extra?.agent?.steps ?? [];
    const calls: ProcessCall[] = live ? steps.at(-1)?.toolCalls ?? [] : mes.extra?.mytavern?.audit ?? steps.flatMap((s: any) => s.toolCalls ?? []);
    const injected = [...(mes.extra?.mytavern?.lore ?? []), ...(mes.extra?.agent?.injected ?? [])];
    const show = toolCallRender() !== 'hidden';
    const process = calls.length || live?.activeTool ? agentHTML(calls, live?.activeTool) : '';
    const pinned = show && injected.length ? `<div class="mt_tool_pinned" title="${escapeHtml(injected.map((l: any) => l.title).join('\n'))}"><i class="fa-solid fa-book"></i> 持久世界书 ×${injected.length}</div>` : '';
    if (!process && !pinned) {
      box.innerHTML = '';
      return;
    }
    setProcess(box, process + pinned, live?.activeTool ? true : undefined);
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
      if (el) { disposeMessageFrames(el); el.remove(); }
    }
    this.renumber();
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

  streaming(index: number): void {
    const s = this.session?.streaming;
    const mes = this.chat[index];
    let el = this.messageElement(index);
    if (!s || !mes) return;
    if (!el) {
      this.added(index);
      el = this.messageElement(index);
      if (!el) return;
    }
    const text = (s.type === 'continue' ? s.base : '') + s.text;
    const textEl = el.querySelector<HTMLElement>('.mes_text')!;
    disposeMessageFrames(textEl);
    textEl.innerHTML = text ? messageFormatting(text, mes.name, false, false, index) : '<span class="mt_typing">…</span>';
    if (s.reasoning) this.updateReasoning(el, mes, index, s.reasoning);
    this.updateAgent(el, mes, { steps: s.steps, activeTool: s.activeTool });
    this.scrollToBottom();
  }

  generating(on: boolean): void {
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
    const text = el.querySelector<HTMLElement>('.mes_text')!;
    const ta = document.createElement('textarea');
    disposeMessageFrames(text);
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
    const t = e.target as HTMLElement;
    if (t.id === 'show_more_messages') {
      this.showMoreMessages();
      return;
    }
    const mesEl = t.closest<HTMLElement>('.mes[mesid]');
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
    const cls = t.classList;
    const mediaIndex = Number(t.closest<HTMLElement>('.mes_media_container')?.dataset.index);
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
    if (cls.contains('swipe_right')) return run(s.swipe(index, 'right'));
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
      const copy = structuredClone(mes);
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
          const swipes = mes.swipes?.length ?? 1;
          const r = await callGenericPopup('<h3>删除这条消息？</h3>', POPUP_TYPE.CONFIRM, '', swipes > 1 && !mes.is_user ? { customButtons: [{ text: '只删除当前回复', result: POPUP_RESULT.CUSTOM1 }] } : {});
          if (r === POPUP_RESULT.CUSTOM1) {
            this.cancelEdit();
            s.deleteSwipe(index, swipeIndex(mes));
          } else if (r === POPUP_RESULT.AFFIRMATIVE) {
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
      this.actions?.notify('info', '已复制');
      return;
    }
    if (cls.contains('mes_create_branch')) return run(this.actions!.branch(index));
    if (cls.contains('mes_create_bookmark')) return run(this.actions!.checkpoint(index));
    if (cls.contains('mes_bookmark')) return run(this.actions!.openCheckpoint(String(mes.extra?.bookmark_link ?? '')));
    if (cls.contains('mes_prompt')) return this.actions?.showPrompt(index);
    if (cls.contains('extraMesButtonsHint')) {
      const box = t.parentElement?.querySelector<HTMLElement>('.extraMesButtons');
      if (box) {
        t.style.display = 'none';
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
      this.actions?.notify('info', '已复制');
      return;
    }
    if (cls.contains('mes_text') && powerUser().click_to_edit) this.startEdit(index);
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
