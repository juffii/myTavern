import DOMPurify from 'dompurify';
import showdown from 'showdown';
import { SlashCommandEnumValue } from '@core/stscript-command';
import { promptState as st } from './state';
import { callGenericPopup, POPUP_TYPE } from './popup';
import { escapeHtml } from './util';
import { t } from '../i18n';

/** ST return destinations shared by commands and extension callbacks. */
export const slashCommandReturnHelper = {
  enumList({ allowPipe = true, allowObject = false, allowChat = false, allowPopup = false, allowTextVersion = true } = {}): SlashCommandEnumValue[] {
    return [allowPipe && 'pipe', allowObject && 'object', allowChat && 'chat-html', allowChat && allowTextVersion && 'chat-text',
      allowPopup && 'popup-html', allowPopup && allowTextVersion && 'popup-text', 'toast-html', allowTextVersion && 'toast-text', 'console', 'none']
      .filter((value): value is string => typeof value === 'string').map(value => new SlashCommandEnumValue(value));
  },
  async doReturn(type: string, value: unknown, {
    objectToStringFunc = (value: any) => value?.toString(), objectToHtmlFunc = null,
  }: { objectToStringFunc?: (value: any) => string; objectToHtmlFunc?: ((value: any) => string) | null } = {}): Promise<string> {
    if (type === 'object') return JSON.stringify(value) ?? '';
    if (type === 'none') return '';
    if (type === 'console') { console.info(value); return ''; }
    const html = type.endsWith('html'), converter = html && objectToHtmlFunc ? objectToHtmlFunc : objectToStringFunc;
    const text = typeof value === 'string' ? value : converter(value) ?? '';
    if (type === 'pipe') return text;
    if (!['popup-html', 'popup-text', 'chat-html', 'chat-text', 'toast-html', 'toast-text'].includes(type)) throw new Error(`Unknown return type: ${type}`);
    const content = html ? DOMPurify.sanitize(new showdown.Converter().makeHtml(text)) : escapeHtml(text);
    if (type.startsWith('popup')) await callGenericPopup(content, POPUP_TYPE.TEXT, '', { wide: true, allowVerticalScrolling: true });
    if (type.startsWith('chat')) {
      if (!st.session) throw new Error(t('No chat is open'));
      await st.session.addMessage({ name: 'SillyTavern System', is_user: false, is_system: true, send_date: new Date().toISOString(), mes: content, extra: { type: 'generic' } }, { type: 'command' });
    }
    if (type.startsWith('toast')) (window as any).toastr?.info(content, null, { escapeHtml: !html });
    return '';
  },
};
