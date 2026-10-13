/**
 * Port of SillyTavern's Popup (popup.js): same DOM (dialog.popup …) so ST's popup.css applies,
 * same result values, custom buttons and inputs. Card scripts use it through
 * `SillyTavern.callGenericPopup` / `new SillyTavern.Popup(…)`.
 */
import { uuidv4 } from './util';
import { t } from '../i18n';

export const POPUP_TYPE = { TEXT: 1, CONFIRM: 2, INPUT: 3, DISPLAY: 4, CROP: 5 } as const;

export const POPUP_RESULT = {
  AFFIRMATIVE: 1,
  NEGATIVE: 0,
  CANCELLED: null,
  CUSTOM1: 1001,
  CUSTOM2: 1002,
  CUSTOM3: 1003,
  CUSTOM4: 1004,
  CUSTOM5: 1005,
  CUSTOM6: 1006,
  CUSTOM7: 1007,
  CUSTOM8: 1008,
  CUSTOM9: 1009,
} as const;

export interface CustomPopupButton {
  text: string;
  result?: number | null;
  classes?: string[] | string;
  icon?: string;
  tooltip?: string;
  action?: () => void;
  appendAtEnd?: boolean;
}

export interface CustomPopupInput {
  id: string;
  label: string;
  tooltip?: string;
  defaultState?: boolean | string | number;
  type?: 'checkbox' | 'text' | 'textarea' | 'number';
  rows?: number;
  min?: number;
  max?: number;
  step?: number;
  disabled?: boolean;
}

export interface PopupOptions {
  okButton?: string | boolean | null;
  cancelButton?: string | boolean | null;
  rows?: number;
  placeholder?: string | null;
  tooltip?: string | null;
  wide?: boolean;
  wider?: boolean;
  large?: boolean;
  transparent?: boolean;
  allowHorizontalScrolling?: boolean;
  allowVerticalScrolling?: boolean;
  leftAlign?: boolean;
  animation?: 'slow' | 'fast' | 'none';
  defaultResult?: number | null;
  customButtons?: Array<CustomPopupButton | string> | null;
  customInputs?: CustomPopupInput[] | null;
  allowEscapeClose?: boolean;
  onClosing?: ((popup: Popup) => Promise<boolean | void> | boolean | void) | null;
  onClose?: ((popup: Popup) => Promise<void> | void) | null;
  onOpen?: ((popup: Popup) => Promise<void> | void) | null;
  cropAspect?: number | null;
  cropImage?: string | null;
}

/** Button labels, by SillyTavern's locale keys. */
const T = {
  get save() { return t('popup-button-save', 'Save'); },
  get yes() { return t('popup-button-yes', 'Yes'); },
  get no() { return t('popup-button-no', 'No'); },
  get cancel() { return t('Cancel'); },
  get crop() { return t('popup-button-crop', 'Crop'); },
  get ok() { return t('Ok'); },
};

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Popup {
  static util = {
    popups: [] as Popup[],
    lastResult: null as null | { value: unknown; result: number | null; inputResults?: Map<string, unknown> },
    isPopupOpen: () => Popup.util.popups.some(p => p.dlg.hasAttribute('open')),
    getTopmostModalLayer: () => {
      const dlgs = [...document.querySelectorAll('dialog[open]')];
      return (dlgs[dlgs.length - 1] as HTMLElement) ?? document.body;
    },
  };

  id: string;
  type: number;
  dlg: HTMLDialogElement;
  body: HTMLDivElement;
  content: HTMLDivElement;
  mainInput: HTMLTextAreaElement;
  inputControls: HTMLDivElement;
  buttonControls: HTMLDivElement;
  okButton: HTMLDivElement;
  cancelButton: HTMLDivElement;
  closeButton: HTMLDivElement;
  defaultResult: number | null;
  customInputs: CustomPopupInput[] | null;
  onClosing: PopupOptions['onClosing'];
  onClose: PopupOptions['onClose'];
  onOpen: PopupOptions['onOpen'];
  value: unknown;
  result: number | null | undefined;
  inputResults?: Map<string, unknown>;
  lastFocus?: HTMLElement;
  private promise?: Promise<any>;
  private resolver?: (v: any) => void;
  private allowEscapeClose: boolean;
  private closingPrevented = false;

  constructor(content: unknown, type: number, inputValue: string | null = '', opts: PopupOptions = {}) {
    const {
      okButton = null,
      cancelButton = null,
      rows = 1,
      placeholder = null,
      tooltip = null,
      wide = false,
      wider = false,
      large = false,
      transparent = false,
      allowHorizontalScrolling = false,
      allowVerticalScrolling = false,
      leftAlign = false,
      animation = 'fast',
      defaultResult = POPUP_RESULT.AFFIRMATIVE,
      customButtons = null,
      customInputs = null,
      allowEscapeClose = true,
      onClosing = null,
      onClose = null,
      onOpen = null,
    } = opts ?? {};
    Popup.util.popups.push(this);
    this.id = uuidv4();
    this.type = type;
    this.allowEscapeClose = allowEscapeClose;
    this.onClosing = onClosing;
    this.onClose = onClose;
    this.onOpen = onOpen;
    this.defaultResult = defaultResult;
    this.customInputs = customInputs;

    this.dlg = el('dialog', 'popup');
    this.body = el('div', 'popup-body');
    this.content = el('div', 'popup-content');
    const cropWrap = el('div', 'popup-crop-wrap');
    this.mainInput = el('textarea', 'popup-input text_pole result-control auto-select');
    this.mainInput.rows = 1;
    this.mainInput.dataset.result = '1';
    this.mainInput.dataset.resultEvent = 'submit';
    this.inputControls = el('div', 'popup-inputs');
    this.buttonControls = el('div', 'popup-controls');
    this.okButton = el('div', 'popup-button-ok menu_button result-control');
    this.okButton.dataset.result = '1';
    this.cancelButton = el('div', 'popup-button-cancel menu_button result-control');
    this.cancelButton.dataset.result = '0';
    this.buttonControls.append(this.okButton, this.cancelButton);
    this.body.append(this.content, cropWrap, this.mainInput, this.inputControls, this.buttonControls);
    this.closeButton = el('div', 'popup-button-close right_menu_button fa-solid fa-circle-xmark');
    this.closeButton.dataset.result = '0';
    this.closeButton.title = t('Close');
    this.dlg.append(this.body, this.closeButton);
    this.dlg.setAttribute('data-id', this.id);

    if (wide) this.dlg.classList.add('wide_dialogue_popup');
    if (wider) this.dlg.classList.add('wider_dialogue_popup');
    if (large) this.dlg.classList.add('large_dialogue_popup');
    if (transparent) this.dlg.classList.add('transparent_dialogue_popup');
    if (allowHorizontalScrolling) this.dlg.classList.add('horizontal_scrolling_dialogue_popup');
    if (allowVerticalScrolling) this.dlg.classList.add('vertical_scrolling_dialogue_popup');
    if (leftAlign) this.dlg.classList.add('left_aligned_dialogue_popup');
    if (animation) this.dlg.classList.add('popup--animation-' + animation);

    this.okButton.textContent = typeof okButton === 'string' ? okButton : T.ok;
    this.cancelButton.textContent = typeof cancelButton === 'string' ? cancelButton : T.cancel;

    (customButtons ?? []).forEach((x, index) => {
      const button: CustomPopupButton = typeof x === 'string' ? { text: x, result: index + 2 } : x;
      const b = el('div', 'menu_button popup-button-custom result-control');
      const classes = Array.isArray(button.classes) ? button.classes : button.classes ? [button.classes] : [];
      b.classList.add(...classes.filter(Boolean));
      b.dataset.result = String(button.result);
      b.tabIndex = 0;
      if (button.icon) {
        b.classList.add('menu_button_icon');
        b.append(el('i', `fa-solid ${button.icon}`), el('span', undefined, button.text));
      } else b.textContent = button.text;
      if (button.tooltip) b.title = button.tooltip;
      if (button.appendAtEnd) this.buttonControls.appendChild(b);
      else this.buttonControls.insertBefore(b, this.okButton);
      if (typeof button.action === 'function') b.addEventListener('click', button.action);
    });

    (customInputs ?? []).forEach(input => {
      if (!input?.id) return;
      const label = el('label');
      label.setAttribute('for', input.id);
      if (!input.type || input.type === 'checkbox') {
        label.className = 'checkbox_label justifyCenter';
        const i = el('input');
        i.type = 'checkbox';
        i.id = input.id;
        i.checked = Boolean(input.defaultState ?? false);
        i.disabled = !!input.disabled;
        label.append(i, el('span', undefined, input.label));
        if (input.tooltip) {
          const tip = el('div', 'fa-solid fa-circle-info opacity50p');
          tip.title = input.tooltip;
          label.append(tip);
        }
      } else {
        label.className = 'text_label justifyCenter';
        let i: HTMLInputElement | HTMLTextAreaElement;
        if (input.type === 'textarea') {
          i = el('textarea', 'text_pole result-control');
          i.rows = input.rows ?? 1;
        } else {
          i = el('input', 'text_pole result-control');
          (i as HTMLInputElement).type = input.type === 'number' ? 'number' : 'text';
          if (input.type === 'number') {
            (i as HTMLInputElement).min = String(input.min ?? '');
            (i as HTMLInputElement).max = String(input.max ?? '');
            (i as HTMLInputElement).step = String(input.step ?? '');
          }
        }
        i.id = input.id;
        i.value = String(input.defaultState ?? '');
        i.placeholder = input.tooltip ?? '';
        i.disabled = !!input.disabled;
        label.append(el('span', undefined, input.label), i);
      }
      this.inputControls.appendChild(label);
    });

    const def = this.buttonControls.querySelector(`[data-result="${this.defaultResult}"]`);
    def?.classList.add('menu_button_default');

    this.mainInput.style.display = 'none';
    this.inputControls.style.display = customInputs ? 'block' : 'none';
    this.closeButton.style.display = 'none';
    cropWrap.style.display = 'none';

    switch (type) {
      case POPUP_TYPE.TEXT:
        if (okButton === false) this.okButton.style.display = 'none';
        if (!cancelButton) this.cancelButton.style.display = 'none';
        break;
      case POPUP_TYPE.CONFIRM:
        if (okButton === false) this.okButton.style.display = 'none';
        if (cancelButton === false) this.cancelButton.style.display = 'none';
        if (!okButton) this.okButton.textContent = T.yes;
        if (!cancelButton) this.cancelButton.textContent = T.no;
        break;
      case POPUP_TYPE.INPUT:
        this.mainInput.style.display = 'block';
        if (okButton === false) this.okButton.style.display = 'none';
        if (cancelButton === false) this.cancelButton.style.display = 'none';
        if (!okButton) this.okButton.textContent = T.save;
        break;
      case POPUP_TYPE.DISPLAY:
        this.buttonControls.style.display = 'none';
        this.closeButton.style.display = 'block';
        break;
      default:
        if (okButton === false) this.okButton.style.display = 'none';
        if (cancelButton === false) this.cancelButton.style.display = 'none';
    }

    this.mainInput.value = inputValue ?? '';
    this.mainInput.rows = rows ?? 1;
    if (type === POPUP_TYPE.INPUT) {
      this.mainInput.placeholder = placeholder ?? '';
      if (tooltip) this.mainInput.title = tooltip;
    } else if (tooltip) this.content.title = tooltip;

    this.content.innerHTML = '';
    const $ = (window as any).jQuery;
    if ($ && content instanceof $) $(this.content).append(content);
    else if (content instanceof HTMLElement || content instanceof DocumentFragment) this.content.append(content);
    else if (typeof content === 'string') this.content.innerHTML = content;
    else if (content != null) this.content.textContent = String(content);

    const focusTarget = type === POPUP_TYPE.INPUT ? this.mainInput : (this.buttonControls.querySelector(`[data-result="${this.defaultResult}"]`) as HTMLElement | null);
    if (focusTarget) {
      focusTarget.setAttribute('autofocus', '');
      focusTarget.tabIndex = 0;
    }
    this.dlg.addEventListener('focusin', evt => {
      if (evt.target instanceof HTMLElement && evt.target !== this.dlg) this.lastFocus = evt.target;
    });

    this.dlg.querySelectorAll<HTMLElement>('[data-result]').forEach(ctrl => {
      if (String(ctrl.dataset.result) === 'undefined') return;
      const result = String(ctrl.dataset.result) === 'null' ? null : Number(ctrl.dataset.result);
      if (result !== null && Number.isNaN(result)) return;
      const evType = ctrl.dataset.resultEvent || 'click';
      if (evType === 'submit') return;
      ctrl.addEventListener(evType, () => void this.complete(result));
    });

    this.dlg.addEventListener('cancel', evt => {
      evt.preventDefault();
      evt.stopPropagation();
      if (!this.allowEscapeClose) return;
      void this.complete(POPUP_RESULT.CANCELLED);
    });
    this.dlg.addEventListener('close', evt => {
      if (this.closingPrevented) {
        evt.preventDefault();
        this.dlg.showModal();
      }
    });
    this.dlg.addEventListener('keydown', evt => {
      if (evt.key !== 'Enter' || evt.altKey || evt.shiftKey) return;
      if (this.dlg !== document.activeElement?.closest('.popup')) return;
      const ctrl = document.activeElement?.closest('.result-control');
      if (!ctrl) return;
      const isText = document.activeElement instanceof HTMLTextAreaElement || (document.activeElement instanceof HTMLInputElement && document.activeElement.type === 'text');
      if (isText && !evt.ctrlKey && this.mainInput.rows > 1) return;
      evt.preventDefault();
      evt.stopPropagation();
      const r = document.activeElement?.getAttribute('data-result');
      void this.complete(r === null || r === undefined ? this.defaultResult : r === 'null' ? null : Number(r));
    });
  }

  async show(): Promise<any> {
    document.body.append(this.dlg);
    this.dlg.setAttribute('opening', '');
    this.dlg.showModal();
    // toastr inside the modal layer so toasts stay visible
    const toast = document.getElementById('toast-container');
    if (toast) this.dlg.appendChild(toast);
    setTimeout(() => {
      this.dlg.removeAttribute('opening');
      void this.onOpen?.(this);
    }, 120);
    this.promise = new Promise(resolve => (this.resolver = resolve));
    return this.promise;
  }

  async complete(result: number | null): Promise<any> {
    let value: unknown = result;
    if (this.type === POPUP_TYPE.INPUT) {
      if (result !== null && result >= POPUP_RESULT.AFFIRMATIVE) value = this.mainInput.value;
      else if (result === POPUP_RESULT.NEGATIVE) value = false;
      else if (result === POPUP_RESULT.CANCELLED) value = null;
      else value = false;
    }
    if (this.customInputs?.length) {
      this.inputResults = new Map(
        this.customInputs.map(input => {
          const ctrl = this.dlg.querySelector<HTMLInputElement>(`#${CSS.escape(input.id)}`);
          const v = ['text', 'textarea', 'number'].includes(input.type ?? 'checkbox') ? ctrl?.value : ctrl?.checked;
          return [input.id, v];
        }),
      );
    }
    this.value = value;
    this.result = result;
    if (this.onClosing) {
      const ok = await this.onClosing(this);
      if (ok === false) {
        this.closingPrevented = true;
        this.value = undefined;
        this.result = undefined;
        this.inputResults = undefined;
        return undefined;
      }
    }
    this.closingPrevented = false;
    Popup.util.lastResult = { value, result, inputResults: this.inputResults };
    this.hide();
    return this.promise;
  }

  completeAffirmative() {
    return this.complete(POPUP_RESULT.AFFIRMATIVE);
  }
  completeNegative() {
    return this.complete(POPUP_RESULT.NEGATIVE);
  }
  completeCancelled() {
    return this.complete(POPUP_RESULT.CANCELLED);
  }

  private hide() {
    // move toasts back out of the dialog before it goes away
    const toast = this.dlg.querySelector('#toast-container');
    if (toast) document.body.appendChild(toast);
    this.dlg.setAttribute('closing', '');
    setTimeout(async () => {
      this.dlg.close();
      await this.onClose?.(this);
      this.dlg.remove();
      Popup.util.popups = Popup.util.popups.filter(p => p !== this);
      this.resolver?.(this.value);
    }, 100);
  }

  /** Convenience used by ST code */
  static show = {
    input: async (header: string | null, text: string | null = null, defaultValue = '', opts: PopupOptions = {}) => {
      const value = await new Popup(buildTextWithHeader(header, text), POPUP_TYPE.INPUT, defaultValue, opts).show();
      if (value === '') return '';
      return value ? String(value) : null;
    },
    confirm: async (header: string | null, text: string | null = null, opts: PopupOptions = {}) => new Popup(buildTextWithHeader(header, text), POPUP_TYPE.CONFIRM, null, opts).show(),
    text: async (header: string | null, text: string | null = null, opts: PopupOptions = {}) => new Popup(buildTextWithHeader(header, text), POPUP_TYPE.TEXT, null, opts).show(),
  };
}

export function buildTextWithHeader(header: string | null, text: string | null): string {
  if (!header) return text ?? '';
  return `<h3>${header}</h3>` + (text ?? '');
}

export function callGenericPopup(content: unknown, type: number, inputValue = '', opts: PopupOptions = {}): Promise<any> {
  return new Popup(content, type, inputValue, opts).show();
}

/** confirm() replacement in ST style */
export async function confirmPopup(text: string, header?: string): Promise<boolean> {
  const r = await callGenericPopup(header ? buildTextWithHeader(header, `<div>${text}</div>`) : `<div>${text}</div>`, POPUP_TYPE.CONFIRM);
  return r === POPUP_RESULT.AFFIRMATIVE;
}

export async function inputPopup(header: string, defaultValue = '', opts: PopupOptions = {}): Promise<string | null> {
  return Popup.show.input(header, null, defaultValue, opts);
}
