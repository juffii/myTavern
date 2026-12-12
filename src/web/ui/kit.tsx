/** Small React building blocks that emit SillyTavern's markup/classes so ST's stylesheet applies. */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../store';
import { t } from '../i18n';
import { userKey } from '../account';

// Floating tools and their modal editors share a layer order.
let windowLayer = 10000;
export const currentWindowLayer = () => windowLayer;
export const nextWindowLayer = () => ++windowLayer;

/** Re-render whenever the app bumps its version (live objects were mutated). */
export function useVersion(): number {
  return useApp(s => s.version);
}

export function useForceUpdate(): () => void {
  const [, set] = useState(0);
  return () => set(x => x + 1);
}

/** Subscribe to an external `subscribe(fn) => unsubscribe` source. */
export function useExternal<T>(subscribe: (fn: () => void) => () => void, get: () => T): T {
  const cache = useRef<{ v: T; n: number }>({ v: get(), n: 0 });
  const version = useSyncExternalStore(
    fn =>
      subscribe(() => {
        cache.current = { v: get(), n: cache.current.n + 1 };
        fn();
      }),
    () => cache.current.n,
  );
  void version;
  return cache.current.v;
}

/** ST `.inline-drawer` (toggling is done by the page-wide jQuery handler, as in ST). */
export function InlineDrawer({ title, children, open = false, id, className = '' }: { title: ReactNode; children: ReactNode; open?: boolean; id?: string; className?: string }) {
  const contentRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open && contentRef.current) contentRef.current.style.display = 'block';
  }, []);
  return (
    <div className={`inline-drawer ${className}`} id={id}>
      <div className="inline-drawer-toggle inline-drawer-header">
        <b>{title}</b>
        <div className={`inline-drawer-icon fa-solid ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
      </div>
      <div className="inline-drawer-content" ref={contentRef}>
        {children}
      </div>
    </div>
  );
}

export function Checkbox({ label, checked, onChange, title, id }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; title?: string; id?: string }) {
  return (
    <label className="checkbox_label" title={title} htmlFor={id}>
      <input id={id} type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** ST range block: slider + number counter. */
export function Range({ label, value, min, max, step = 1, onChange, title }: { label: ReactNode; value: number; min: number; max: number; step?: number; onChange: (v: number) => void; title?: string }) {
  const v = Number.isFinite(value) ? value : min;
  return (
    <div className="range-block" title={title}>
      <div className="range-block-title">{label}</div>
      <div className="range-block-range-and-counter">
        <div className="range-block-range">
          <input type="range" min={min} max={max} step={step} value={v} onChange={e => onChange(Number(e.target.value))} />
        </div>
        <div className="range-block-counter">
          <input type="number" className="neo-range-input" min={min} max={max} step={step} value={v} onChange={e => onChange(Number(e.target.value))} />
        </div>
      </div>
    </div>
  );
}

export function Field({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex-container flexFlowColumn flexNoGap marginBot5">
      <small className="mt-label">{label}</small>
      {children}
      {hint ? <small className="mt-hint">{hint}</small> : null}
    </div>
  );
}

/** Text input that commits on blur/Enter, so typing doesn't trigger a save per keystroke. */
export function TextInput({ value, onCommit, placeholder, className = '', type = 'text' }: { value: string; onCommit: (v: string) => void; placeholder?: string; className?: string; type?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <input
      className={`text_pole ${className}`}
      type={type}
      value={v}
      placeholder={placeholder}
      onChange={e => setV(e.target.value)}
      onBlur={() => v !== value && onCommit(v)}
      onKeyDown={e => {
        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
      }}
    />
  );
}

export function TextArea({ value, onCommit, rows = 4, placeholder, className = '' }: { value: string; onCommit: (v: string) => void; rows?: number; placeholder?: string; className?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <textarea className={`text_pole textarea_compact ${className}`} rows={rows} value={v} placeholder={placeholder} onChange={e => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} />;
}

export function Select<T extends string | number>({ value, options, onChange, className = '', title }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void; className?: string; title?: string }) {
  return (
    <select className={`text_pole ${className}`} title={title} value={String(value)} onChange={e => onChange((typeof value === 'number' ? Number(e.target.value) : e.target.value) as T)}>
      {options.map(o => (
        <option key={String(o.value)} value={String(o.value)}>
          {o.label}
        </option>
      ))}
    </select>
  );
}

export function IconButton({ icon, title, onClick, className = '', disabled }: { icon: string; title: string; onClick: () => void; className?: string; disabled?: boolean }) {
  return <div className={`menu_button fa-solid ${icon} ${className} ${disabled ? 'disabled' : ''}`} title={title} onClick={disabled ? undefined : onClick} tabIndex={0} />;
}

export function Button({ children, onClick, className = '', title, icon }: { children: ReactNode; onClick: () => void; className?: string; title?: string; icon?: string }) {
  return (
    <div className={`menu_button ${icon ? 'menu_button_icon' : ''} ${className}`} title={title} onClick={onClick} tabIndex={0}>
      {icon ? <i className={`fa-solid ${icon}`}></i> : null}
      {children ? <span>{children}</span> : null}
    </div>
  );
}

/**
 * A modal dialog in ST's popup look, rendered by React (for editors bigger than callPopup). It is
 * portalled to <body>: drawers use backdrop-filter, which would otherwise confine a fixed overlay.
 */
export function Modal({ title, onClose, children, wide = false, footer, className = '' }: { title: ReactNode; onClose: () => void; children: ReactNode; wide?: boolean; footer?: ReactNode; className?: string }) {
  const [zIndex] = useState(nextWindowLayer);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="mt-modal" style={{ zIndex }} onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className={`mt-modal-body popup ${wide ? 'wide_dialogue_popup large_dialogue_popup' : ''} ${className}`}>
        <div className="mt-modal-header flex-container alignItemsCenter">
          <h3 className="margin0 flex1">{title}</h3>
          <div className="fa-solid fa-circle-xmark mt-modal-close" title={t('Close')} onClick={onClose}></div>
        </div>
        <div className="mt-modal-content">{children}</div>
        {footer ? <div className="mt-modal-footer flex-container justifyCenter">{footer}</div> : null}
      </div>
    </div>,
    document.body,
  );
}

/**
 * A value kept in this browser. myTavern's own (`mytavern:…`: the pinned chats, the lists' sorting) are the
 * signed-in user's (account.ts userKey); ST's keys keep their names, which ST's code reads.
 */
export function useLocalStorage<T>(name: string, initial: T): [T, (v: T) => void] {
  const key = name.startsWith('mytavern:') ? userKey(name) : name;
  const [v, setV] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? initial : (JSON.parse(raw) as T);
    } catch {
      return initial;
    }
  });
  return [
    v,
    (next: T) => {
      setV(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* ignore */
      }
    },
  ];
}

/**
 * ST's select2 multi-select (jQuery plugin loaded from ST's lib/). The <select> is left uncontrolled:
 * select2 owns the selection, React supplies the options and pushes `value` in after each render.
 * With `tags`, free text becomes a value (ST keyword fields).
 */
export function Select2({ value, options, onChange, onChoiceClick, placeholder, tags = false, className = '', id }: { value: string[]; options: Array<{ value: string; label: string; disabled?: boolean }>; onChange: (v: string[]) => void; onChoiceClick?: (label: string) => void; placeholder?: string; tags?: boolean; className?: string; id?: string }) {
  const ref = useRef<HTMLSelectElement>(null);
  const changed = useRef(onChange);
  changed.current = onChange;
  const choiceClicked = useRef(onChoiceClick);
  choiceClicked.current = onChoiceClick;
  const clickable = !!onChoiceClick;
  useEffect(() => {
    const $ = (window as any).jQuery;
    const el = ref.current;
    if (!$?.fn?.select2 || !el) return;
    $(el).select2({ width: '100%', placeholder, allowClear: !tags, closeOnSelect: tags, tags, tokenSeparators: tags ? [','] : [], language: { noResults: () => '—' } });
    // read from the options: jQuery's val() leaves out selected options that are disabled
    $(el).on('change.mt', () => changed.current([...el.selectedOptions].map(o => o.value)));
    // ST select2ChoiceClickSubscribe: clicking a chip's label acts on it instead of opening the dropdown
    const container: HTMLElement | undefined = clickable ? $(el).next('span.select2-container')[0] : undefined;
    const onClick = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (!target.classList.contains('select2-selection__choice__display')) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === 'click') choiceClicked.current?.(target.textContent ?? '');
    };
    container?.addEventListener('mousedown', onClick, true);
    container?.addEventListener('click', onClick, true);
    return () => {
      container?.removeEventListener('mousedown', onClick, true);
      container?.removeEventListener('click', onClick, true);
      $(el).off('change.mt');
      try {
        $(el).select2('destroy');
      } catch {
        /* already gone */
      }
    };
  }, [tags, placeholder, clickable]);
  const all: Array<{ value: string; label: string; disabled?: boolean }> = [...options, ...value.filter(v => !options.some(o => o.value === v)).map(v => ({ value: v, label: v }))];
  const disabled = all.filter(o => o.disabled).map(o => o.value).join('\u0001');
  const shownDisabled = useRef(disabled);
  useEffect(() => {
    const $ = (window as any).jQuery;
    const el = ref.current;
    if (!$ || !el) return;
    // options select2 created for typed tags are now rendered by React
    $(el).find('option[data-select2-tag]').remove();
    const current = [...el.selectedOptions].map(o => o.value);
    if (current.join('\u0001') !== value.join('\u0001')) $(el).val(value).trigger('change.select2');
    // select2 draws a disabled choice from the <option>, so it is redrawn when they change
    else if (shownDisabled.current !== disabled) $(el).trigger('change.select2');
    shownDisabled.current = disabled;
  });
  return (
    <select ref={ref} id={id} className={`${className} ${clickable ? 'select2_choice_clickable select2_choice_clickable_buttonstyle' : ''}`.trim()} multiple defaultValue={value}>
      {all.map(o => (
        <option key={o.value} value={o.value} disabled={o.disabled}>
          {o.label}
        </option>
      ))}
    </select>
  );
}
