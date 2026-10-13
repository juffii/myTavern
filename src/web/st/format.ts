/**
 * Port of SillyTavern's message rendering pipeline (script.js `messageFormatting`,
 * chats.js `encodeStyleTags` / `decodeStyleTags` and the DOMPurify hooks).
 *
 * Card regex output (status bars, beautification) is written against this exact pipeline:
 * markdownOnly regex → quote highlighting → showdown → DOMPurify with class names prefixed
 * `custom-` → <style> blocks scoped to `.mes_text` with their selectors prefixed the same way.
 */
import showdown from 'showdown';
import DOMPurify from 'dompurify';
import * as css from '@adobe/css-tools';
import hljs from 'highlight.js/lib/common';
import { RegexPlacement } from '@core/st/types';
import { chatDepths } from '@core/st/history';
import { st, chat, powerUser, extensionSettings } from './state';
import { copyText, escapeHtml, escapeRegex } from './util';
import { MessageFormatter, setMessageFormatting } from './message-formatter';
import { t } from '../i18n';

let converter: showdown.Converter | null = null;

function canUseNegativeLookbehind(): boolean {
  try {
    new RegExp('(?<!_)');
    return true;
  } catch {
    return false;
  }
}

const markdownUnderscoreExt = (): showdown.ShowdownExtension[] => {
  if (!canUseNegativeLookbehind()) return [];
  return [
    {
      type: 'output',
      regex: new RegExp('(<code(?:\\s+[^>]*)?>[\\s\\S]*?<\\/code>|<style(?:\\s+[^>]*)?>[\\s\\S]*?<\\/style>)|\\b(?<!_)_(?!_)(.*?)(?<!_)_(?!_)\\b', 'gi'),
      replace: (match: string, tagContent: string, italicContent: string) => (tagContent ? match : italicContent ? '<em>' + italicContent + '</em>' : match),
    } as any,
  ];
};

const markdownExclusionExt = (): showdown.ShowdownExtension[] => {
  const strings = powerUser().markdown_escape_strings;
  if (!strings) return [];
  return [
    {
      type: 'lang',
      filter: (text: string) => {
        const escaped = substitute(String(strings))
          .split(',')
          .filter(e => e.length > 0)
          .map(e => `(${e.split('').map(c => `\\${c}`).join('')})`);
        if (!escaped.length) return text;
        const re = new RegExp(`^(${escaped.join('|')})\n`, 'gm');
        return text.replace(re, m => m.replace(re, `\u0000${m} \n`));
      },
    },
  ];
};

/** ST reloadMarkdownProcessor */
export function reloadMarkdownProcessor(): showdown.Converter {
  converter = new showdown.Converter({
    emoji: true,
    literalMidWordUnderscores: true,
    parseImgDimensions: true,
    tables: true,
    underline: true,
    simpleLineBreaks: true,
    strikethrough: true,
    disableForced4SpacesIndentedSublists: true,
    extensions: [markdownUnderscoreExt()],
  } as any);
  converter.addExtension(markdownExclusionExt(), 'exclusion');
  return converter;
}

export function getConverter(): showdown.Converter {
  return converter ?? reloadMarkdownProcessor();
}

const substitute = (text: string, name2?: string) => {
  const s = st.session;
  if (!s) return text;
  return name2 && name2 !== s.charName ? s.substitute(text, { char: name2 }) : s.substitute(text);
};

// ---- external media policy ------------------------------------------------------

export function isExternalMediaAllowed(): boolean {
  const pu = powerUser();
  const id = st.character?.avatar;
  if (id && Array.isArray(pu.external_media_allowed_overrides) && pu.external_media_allowed_overrides.includes(id)) return true;
  if (id && Array.isArray(pu.external_media_forbidden_overrides) && pu.external_media_forbidden_overrides.includes(id)) return false;
  return !pu.forbid_external_media;
}

// ---- DOMPurify hooks (chats.js initChatUtilities) ------------------------------------

let hooksInstalled = false;
export function installSanitizerHooks(): void {
  if (hooksInstalled) return;
  hooksInstalled = true;
  DOMPurify.addHook('afterSanitizeAttributes', node => {
    if ('target' in node) {
      (node as Element).setAttribute('target', '_blank');
      (node as Element).setAttribute('rel', 'noopener');
    }
  });
  DOMPurify.addHook('uponSanitizeAttribute', (node, data, config: any) => {
    if (!config.MESSAGE_SANITIZE) return;
    const el = node as Element;
    if (config.MESSAGE_ALLOW_SYSTEM_UI && el.classList?.contains('menu_button') && ['BUTTON', 'DIV'].includes(el.nodeName)) return;
    if (data.attrName === 'class' && data.attrValue) {
      data.attrValue = data.attrValue
        .split(' ')
        .map(v => (v.startsWith('fa-') || v.startsWith('note-') || v === 'monospace' || !v ? v : 'custom-' + v))
        .join(' ');
    }
  });
  DOMPurify.addHook('uponSanitizeElement', (node, _data, config: any) => {
    if (!config.MESSAGE_SANITIZE) return;
    if (node instanceof HTMLUnknownElement) {
      node.innerHTML = node.innerHTML.trim();
      const candidates: Text[] = [];
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) {
        const t = walker.currentNode as Text;
        if (!t.data.includes('\n')) continue;
        if (t.parentElement?.closest('pre')) continue;
        candidates.push(t);
      }
      for (const t of candidates) {
        const parts = t.data.split('\n');
        const frag = document.createDocumentFragment();
        parts.forEach((part, idx) => {
          if (part.length) frag.appendChild(document.createTextNode(part));
          if (idx < parts.length - 1) frag.appendChild(document.createElement('br'));
        });
        t.replaceWith(frag);
      }
    }
    if (isExternalMediaAllowed() || !(node instanceof Element)) return;
    if (['AUDIO', 'VIDEO', 'SOURCE', 'TRACK', 'EMBED', 'OBJECT', 'IMG'].includes(node.tagName)) {
      const isExternal = (url: string) => (url.indexOf('://') > 0 || url.indexOf('//') === 0) && !url.startsWith(window.location.origin);
      const urls = [node.getAttribute('src'), node.getAttribute('data'), ...(node.getAttribute('srcset') ?? '').split(',').map(s => s.trim().split(' ')[0])].filter(Boolean) as string[];
      if (urls.some(isExternal)) {
        console.warn('External media blocked', urls);
        node.remove();
      }
    }
  });
}

// ---- <style> handling ------------------------------------------------------------------

export function encodeStyleTags(text: string): string {
  return text.replaceAll(/<style>(.+?)<\/style>/gims, (_, match) => `<custom-style>${encodeURIComponent(match)}</custom-style>`);
}

export function decodeStyleTags(text: string, { prefix }: { prefix: string } = { prefix: '.mes_text ' }): string {
  const mediaAllowed = isExternalMediaAllowed();
  const sanitizeSimpleSelector = (selector: string) =>
    selector
      .split(/\s+/)
      .map(part => part.replace(/\.([\w-]+)/g, (m, className: string) => (className.startsWith('custom-') ? m : `.custom-${className}`)))
      .join(' ');
  const sanitizeSelector = (selector: string) => {
    const pseudo = /:(has|not|where|is|matches|any)\(([^)]+)\)/g;
    selector = selector.replace(pseudo, (_m, p: string, content: string) => `:${p}(${sanitizeSimpleSelector(content)})`);
    return sanitizeSimpleSelector(selector);
  };
  const sanitizeRule = (rule: any) => {
    if (Array.isArray(rule.selectors)) {
      for (let i = 0; i < rule.selectors.length; i++) if (rule.selectors[i]) rule.selectors[i] = prefix + sanitizeSelector(rule.selectors[i]);
    }
    if (!mediaAllowed && Array.isArray(rule.declarations)) rule.declarations = rule.declarations.filter((d: any) => !String(d.value ?? '').includes('://'));
  };
  const sanitizeRuleSet = (ruleSet: any) => {
    if (Array.isArray(ruleSet.selectors) || Array.isArray(ruleSet.declarations)) sanitizeRule(ruleSet);
    if (Array.isArray(ruleSet.rules)) {
      ruleSet.rules = ruleSet.rules.filter((r: any) => r.type !== 'import');
      for (const r of ruleSet.rules) sanitizeRuleSet(r);
    }
  };
  return text.replaceAll(/<custom-style>(.+?)<\/custom-style>/gms, (_, style: string) => {
    try {
      const cleaned = decodeURIComponent(style).replaceAll(/<br\/>/g, '');
      const ast = css.parse(cleaned);
      if (ast?.stylesheet) sanitizeRuleSet(ast.stylesheet);
      return `<style>${css.stringify(ast)}</style>`;
    } catch (error) {
      return `CSS ERROR: ${error}`;
    }
  });
}

// ---- messageFormatting -------------------------------------------------------------

const COMMENT_NAME_DEFAULT = 'Note';
const SYSTEM_USER_NAME = 'SillyTavern System';

/** ST `fixMarkdown` (power-user.js): tighten spaces inside * / _ pairs; on display, close unpaired * and ". */
export function fixMarkdown(text: string, forDisplay: boolean): string {
  const format = /([*_]{1,2})([\s\S]*?)\1/gm;
  const matches: RegExpExecArray[] = [];
  let m: RegExpExecArray | null;
  while ((m = format.exec(text)) !== null) matches.push(m);
  let newText = text;
  for (let i = matches.length - 1; i >= 0; i--) {
    const matchText = matches[i][0];
    const replacement = matchText.replace(/(\*|_)([\t    -   　﻿]+)|([\t    -   　﻿]+)(\*|_)/g, '$1$4');
    newText = newText.slice(0, matches[i].index) + replacement + newText.slice(matches[i].index + matchText.length);
  }
  if (!forDisplay) return newText;
  const lines = newText.split('\n');
  for (let i = 0; i < lines.length; i++) {
    for (const ch of ['*', '"']) {
      const line = lines[i];
      if (line.includes(ch) && line.split(ch).length % 2 === 0) lines[i] = line.trimEnd() + ch;
    }
  }
  return lines.join('\n');
}

export interface FormatOptions {
  sanitizerOverrides?: Record<string, unknown>;
  isReasoning?: boolean;
}

export function messageFormatting(mes: string, chName: string, isSystem: boolean, isUser: boolean, messageId: number, sanitizerOverrides: Record<string, unknown> = {}, isReasoning = false): string {
  if (!mes) return '';
  const session = st.session;
  const pu = powerUser();

  if (Number(messageId) === 0 && !isSystem && !isUser && !isReasoning) {
    const before = mes;
    const m = chat()[messageId];
    mes = substitute(mes, chName);
    if (m && m.mes === before && m.extra?.display_text !== before) m.mes = mes;
  }

  if (chName === COMMENT_NAME_DEFAULT && isSystem && !isUser) isSystem = false;
  if (isSystem && chName !== SYSTEM_USER_NAME) isSystem = false;

  if (!isSystem && session) {
    const msgs = chat();
    let placement: number = RegexPlacement.AI_OUTPUT;
    if (isReasoning) placement = RegexPlacement.REASONING;
    else if (isUser) placement = RegexPlacement.USER_INPUT;
    else if (msgs[messageId]?.extra?.type === 'narrator') placement = RegexPlacement.SLASH_COMMAND;
    // ST leaves hidden messages without a depth
    const depth = messageId >= 0 && msgs[messageId] && !msgs[messageId].is_system ? chatDepths(msgs).depthOf(Number(messageId)) : undefined;
    const stageInfo = { ch_name: chName, isSystem, isUser, messageId, isReasoning };
    mes = MessageFormatter.runStage(MessageFormatter.stage.BEFORE_REGEX, mes, stageInfo);
    mes = session.regexed(mes, placement, { characterOverride: chName, isMarkdown: true, depth });
    mes = MessageFormatter.runStage(MessageFormatter.stage.AFTER_REGEX, mes, stageInfo);
  }

  if (pu.auto_fix_generated_markdown) mes = fixMarkdown(mes, true);

  if (!isSystem && pu.encode_tags) {
    mes = canUseNegativeLookbehind() ? mes.replaceAll('<', '&lt;').replace(new RegExp('(?<!^|\\n\\s*)>', 'g'), '&gt;') : mes.replaceAll('<', '&lt;').replaceAll('>', '&gt;');
  }

  for (const reasoningString of [pu.reasoning?.prefix, pu.reasoning?.suffix]) {
    if (!reasoningString || !String(reasoningString).trim().length) continue;
    if (mes.includes(reasoningString)) mes = mes.replace(reasoningString, escapeHtml(reasoningString));
  }

  if (!isSystem) {
    if (!pu.encode_tags) mes = mes.replace(/<([^>]+)>/g, (_, contents: string) => '<' + contents.replace(/"/g, '￾') + '>');
    mes = mes.replace(
      /<style>[\s\S]*?<\/style>|```[\s\S]*?```|~~~[\s\S]*?~~~|``[\s\S]*?``|`[\s\S]*?`|(".*?")|(“.*?”)|(«.*?»)|(「.*?」)|(『.*?』)|(＂.*?＂)/gim,
      (match, p1, p2, p3, p4, p5, p6) => {
        if (p1) return `<q>"${p1.slice(1, -1)}"</q>`;
        if (p2) return `<q>“${p2.slice(1, -1)}”</q>`;
        if (p3) return `<q>«${p3.slice(1, -1)}»</q>`;
        if (p4) return `<q>「${p4.slice(1, -1)}」</q>`;
        if (p5) return `<q>『${p5.slice(1, -1)}』</q>`;
        if (p6) return `<q>＂${p6.slice(1, -1)}＂</q>`;
        return match;
      },
    );
    if (!pu.encode_tags) mes = mes.replace(/￾/g, '"');
    mes = mes.replaceAll('\\begin{align*}', '$$').replaceAll('\\end{align*}', '$$');
    mes = getConverter().makeHtml(mes);
    mes = mes.replace(/<code(.*)>[\s\S]*?<\/code>/g, m => m.replace(/\n/gm, '\u0000'));
    mes = mes.replace(/\u0000/g, '\n');
    mes = mes.trim();
    mes = mes.replace(/<code(.*)>[\s\S]*?<\/code>/g, m => m.replace(/&amp;/g, '&'));
    mes = MessageFormatter.runStage(MessageFormatter.stage.AFTER_MARKDOWN, mes, { ch_name: chName, isSystem, isUser, messageId, isReasoning });
  }

  if (!pu.allow_name2_display && chName && !isUser && !isSystem) {
    mes = mes.replace(new RegExp(`(^|\n)${escapeRegex(chName)}:`, 'g'), '$1');
  }

  installSanitizerHooks();
  const config: any = {
    RETURN_DOM: false,
    RETURN_DOM_FRAGMENT: false,
    RETURN_TRUSTED_TYPE: false,
    MESSAGE_SANITIZE: true,
    ADD_TAGS: ['custom-style'],
    ...sanitizerOverrides,
  };
  mes = encodeStyleTags(mes);
  mes = String(DOMPurify.sanitize(mes, config));
  mes = decodeStyleTags(mes, { prefix: '.mes_text ' });
  return mes;
}

setMessageFormatting(messageFormatting);

/** Text a message shows (ST getMessageTextHTML). */
export function getMessageTextHTML(message: any, messageId: number): string {
  const overrides = message.extra?.uses_system_ui ? { MESSAGE_ALLOW_SYSTEM_UI: true } : {};
  return messageFormatting(message.extra?.display_text || message.mes, message.name, !!message.is_system, !!message.is_user, messageId, overrides, false);
}

/** Tavern Helper: a code block holding a front-end page */
export function isFrontend(content: string): boolean {
  return ['html>', '<head>', '<body'].some(tag => content.includes(tag));
}

export function highlightCode(element: HTMLElement): void {
  // TH "取消前端代码高亮": front-end blocks become iframes, highlighting them is wasted work
  const skipFrontend = extensionSettings().tavern_helper?.render?.optimize_hljs !== false;
  if (element.classList.contains('hljs') || (skipFrontend && isFrontend(element.textContent ?? ''))) return;
  try {
    hljs.highlightElement(element);
  } catch { /* unknown language */ }
  const copy = document.createElement('i');
  copy.className = 'fa-solid fa-copy code-copy interactable';
  copy.title = t('Copy code');
  copy.addEventListener('click', e => e.stopPropagation());
  copy.addEventListener('pointerup', async () => {
    await copyText(element.textContent ?? '');
    (window as any).toastr?.info(t('Copied!'), '', { timeOut: 2000 });
  });
  element.appendChild(copy);
}

/** ST addCopyToCodeBlocks (with Tavern Helper's rule: front-end code blocks are left alone) */
export function addCopyToCodeBlocks(messageElement: Element): void {
  for (const code of messageElement.querySelectorAll<HTMLElement>('pre code')) highlightCode(code);
}

export { hljs };
