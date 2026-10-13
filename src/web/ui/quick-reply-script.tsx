import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { indentScript, tokenizeScript } from '@core/slash-editor';
import { completeScript, completionText } from '../st/slash-completion';
import { powerUser } from '../st/state';
import { Checkbox, useLocalStorage } from './kit';
import { t } from '../i18n';

export function QuickReplyScriptEditor({ value, onChange, textarea, readOnly, executeShortcut, setExecuteShortcut }: {
  value: string; onChange: (value: string) => void; textarea: RefObject<HTMLTextAreaElement | null>; readOnly: boolean;
  executeShortcut: boolean; setExecuteShortcut: (value: boolean) => void;
}) {
  const [wrap, setWrap] = useLocalStorage('qr--wrap', false);
  const [storedTabSize, setTabSize] = useLocalStorage('qr--tabSize', 4);
  const [syntax, setSyntax] = useLocalStorage('qr--syntax', true);
  const tabSize = Number.isInteger(storedTabSize) ? Math.max(1, Math.min(9, storedTabSize)) : 4;
  const tokens = useMemo(() => tokenizeScript(value), [value]);
  const highlighted = useRef<HTMLPreElement>(null);
  const suggestions = useRef<HTMLDivElement>(null);
  const [completion, setCompletion] = useState<ReturnType<typeof completeScript>>();
  const [active, setActive] = useState(0);
  const composing = useRef(false);
  const syncScroll = () => {
    if (textarea.current && highlighted.current) { highlighted.current.scrollTop = textarea.current.scrollTop; highlighted.current.scrollLeft = textarea.current.scrollLeft; }
  };
  useEffect(syncScroll, [value, syntax, wrap, tabSize]);
  useEffect(() => { if (readOnly) setCompletion(undefined); }, [readOnly]);
  useEffect(() => {
    const selected = suggestions.current?.querySelector<HTMLElement>('[aria-selected=true]');
    if (selected && suggestions.current) {
      const parent = suggestions.current, top = selected.offsetTop - parent.offsetTop;
      if (top < parent.scrollTop) parent.scrollTop = top;
      else if (top + selected.offsetHeight > parent.scrollTop + parent.clientHeight) parent.scrollTop = top + selected.offsetHeight - parent.clientHeight;
    }
  }, [active, completion]);
  const preferences = powerUser().stscript?.autocomplete ?? {};
  const suggest = (text: string, caret: number, forced = false) => { const suggestion = completeScript(text, caret); setCompletion(!forced && (preferences.state === 0 || preferences.state === 1 && suggestion && caret - suggestion.start < 2) ? undefined : suggestion); setActive(0); };
  const replace = (text: string, start: number, end: number) => {
    onChange(text); setCompletion(undefined);
    requestAnimationFrame(() => { textarea.current?.focus(); textarea.current?.setSelectionRange(start, end); });
  };
  const accept = (name: string) => {
    if (!completion) return;
    const inserted = completionText(value, completion, name);
    const next = value.slice(0, completion.start) + inserted + value.slice(completion.end);
    replace(next, completion.start + inserted.length, completion.start + inserted.length);
  };
  return <div className="mt-script-editor">
    <label htmlFor="qr--modal-message">{t('Message / Command')}</label>
    <div className="qr--modal-editorSettings flex-container">
      <Checkbox id="qr--modal-wrap" label={t('Word wrap')} checked={!!wrap} onChange={setWrap} />
      <label htmlFor="qr--modal-tabSize">{t('Tab size')}</label><input id="qr--modal-tabSize" type="number" className="text_pole" min={1} max={9} value={tabSize} onChange={e => { const n = Number(e.target.value); if (Number.isInteger(n) && n >= 1 && n <= 9) setTabSize(n); }} />
      <Checkbox id="qr--modal-executeShortcut" label={t('Ctrl+Enter to execute')} checked={executeShortcut} onChange={setExecuteShortcut} />
      <Checkbox id="qr--modal-syntax" label={t('Syntax highlight')} checked={!!syntax} onChange={setSyntax} />
    </div>
    <small>{t('Tab / Shift+Tab indent · Ctrl+Space command completion')}</small>
    <div id="qr--modal-messageHolder" className={syntax ? 'mt-script-highlight' : 'qr--noSyntax'} style={{ tabSize, whiteSpace: wrap ? 'pre-wrap' : 'pre', overflowWrap: wrap ? 'anywhere' : 'normal' }}>
      {syntax && <pre id="qr--modal-messageSyntax" ref={highlighted} aria-hidden="true"><code id="qr--modal-messageSyntaxInner">{tokens.map((token, i) => token.kind === 'text' ? token.text : <span key={i} className={`hljs-${token.kind}`}>{token.text}</span>)}{value.endsWith('\n') ? ' ' : ''}</code></pre>}
      <textarea ref={textarea} id="qr--modal-message" className="text_pole" spellCheck={false} autoCapitalize="off" autoCorrect="off" wrap={wrap ? 'soft' : 'off'} rows={12} readOnly={readOnly} value={value}
        aria-autocomplete="list" aria-controls={completion?.names.length ? 'qr--modal-completions' : undefined}
        aria-activedescendant={completion?.names.length ? `qr--command-option-${active}` : undefined}
        onScroll={syncScroll} onBlur={() => setCompletion(undefined)}
        onCompositionStart={() => { composing.current = true; setCompletion(undefined); }} onCompositionEnd={e => { composing.current = false; onChange(e.currentTarget.value); }}
        onChange={e => { onChange(e.target.value); if (!composing.current) suggest(e.target.value, e.target.selectionStart); }}
        onKeyDown={e => {
          if (readOnly || e.nativeEvent.isComposing) return;
          if (e.ctrlKey && e.code === 'Space') { e.preventDefault(); suggest(value, e.currentTarget.selectionStart, true); return; }
          if (completion?.names.length) {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive(old => (old + (e.key === 'ArrowDown' ? 1 : completion.names.length - 1)) % completion.names.length); return; }
            if ((e.key === 'Enter' && !e.ctrlKey && !e.altKey && ((preferences.select ?? 3) & 2)) || (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && ((preferences.select ?? 3) & 1))) { e.preventDefault(); accept(completion.names[active]); return; }
            if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setCompletion(undefined); return; }
          }
          if (e.key === 'Tab' && !e.ctrlKey && !e.altKey) {
            e.preventDefault(); const next = indentScript(value, e.currentTarget.selectionStart, e.currentTarget.selectionEnd, e.shiftKey, tabSize); replace(next.text, next.start, next.end);
          } else if (['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)) setCompletion(undefined);
        }} />
    </div>
    {!!completion?.names.length && <div id="qr--modal-completions" ref={suggestions} role="listbox" aria-label={t('Slash command completion')} className={`mt-script-completions mt-completion-${preferences.style ?? 'theme'}`} style={{ fontSize: `${preferences.font?.scale ?? 0.8}em` }}>
      {completion.names.map((name, index) => <button key={name} id={`qr--command-option-${index}`} title={completion.descriptions?.[name]} tabIndex={-1} type="button" role="option" aria-selected={index === active} className={index === active ? 'active' : ''} onMouseDown={e => e.preventDefault()} onClick={() => accept(name)}>{completion.kind === 'command' ? '/' : completion.kind === 'macro' ? '{{' : ''}{name}{completion.kind === 'macro' ? '}}' : ''}</button>)}
    </div>}
  </div>;
}
