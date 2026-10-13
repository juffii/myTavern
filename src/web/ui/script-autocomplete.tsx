import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { completeScript, completionText, type ScriptCompletion } from '../st/slash-completion';
import { powerUser } from '../st/state';
import { useVersion } from './kit';
import { t } from '../i18n';

type Field = HTMLTextAreaElement | HTMLInputElement;
type Suggestion = { field: Field; completion: ScriptCompletion; active: number };
export function ScriptAutocomplete() {
  useVersion(); const [suggestion, setSuggestion] = useState<Suggestion>();
  const current = useRef(suggestion); current.current = suggestion;
  const list = useRef<HTMLDivElement>(null);
  const accept = (item: Suggestion, name: string) => {
    const { field, completion } = item, inserted = completionText(field.value, completion, name);
    field.setRangeText(inserted, completion.start, completion.end, 'end'); setSuggestion(undefined);
    field.dispatchEvent(new Event('input', { bubbles: true })); setSuggestion(undefined); field.focus();
  };
  useEffect(() => {
    const eligible = (target: EventTarget | null): target is Field => (target instanceof HTMLTextAreaElement || target instanceof HTMLInputElement && ['text', 'search'].includes(target.type)) && target.id !== 'qr--modal-message' && !target.disabled && !target.readOnly;
    const update = (field: Field, forced = false) => {
      if (document.activeElement !== field) return;
      const preferences = powerUser().stscript?.autocomplete ?? {}, caret = field.selectionStart ?? field.value.length;
      const commandField = field.id === 'send_textarea', macroField = field instanceof HTMLTextAreaElement || field.hasAttribute('data-macro');
      if (!commandField && (!macroField || !forced && !preferences.showInAllMacroFields)) { setSuggestion(undefined); return; }
      if (!forced && preferences.state === 0) { setSuggestion(undefined); return; }
      const completion = completeScript(field.value, caret);
      if (!completion?.names.length || !commandField && completion.kind === 'command' || !forced && preferences.state === 1 && caret - completion.start < 2 || !forced && preferences.autoHide && completion.names.length === 1 && completion.names[0] === field.value.slice(completion.start, caret)) { setSuggestion(undefined); return; }
      setSuggestion({ field, completion, active: 0 });
    };
    const input = (event: Event) => { if (eligible(event.target) && !(event as InputEvent).isComposing) update(event.target); };
    const keydown = (event: KeyboardEvent) => {
      if (!eligible(event.target) || event.isComposing) return;
      if (event.ctrlKey && event.code === 'Space') { event.preventDefault(); event.stopImmediatePropagation(); update(event.target, true); return; }
      const item = current.current; if (!item || item.field !== event.target) return;
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); event.stopImmediatePropagation(); setSuggestion({ ...item, active: (item.active + (event.key === 'ArrowDown' ? 1 : item.completion.names.length - 1)) % item.completion.names.length }); }
      else if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); setSuggestion(undefined); }
      else if (!event.ctrlKey && !event.altKey && !event.shiftKey && (event.key === 'Enter' && ((powerUser().stscript?.autocomplete?.select ?? 3) & 2) || event.key === 'Tab' && ((powerUser().stscript?.autocomplete?.select ?? 3) & 1))) { event.preventDefault(); event.stopImmediatePropagation(); accept(item, item.completion.names[item.active]); }
      else if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) setSuggestion(undefined);
    };
    const blur = () => setSuggestion(undefined), reposition = () => setSuggestion(item => item && { ...item });
    document.addEventListener('input', input); document.addEventListener('keydown', keydown, true); document.addEventListener('focusout', blur); window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true);
    return () => { document.removeEventListener('input', input); document.removeEventListener('keydown', keydown, true); document.removeEventListener('focusout', blur); window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); };
  }, []);
  useEffect(() => { list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' }); }, [suggestion?.active]);
  if (!suggestion || !suggestion.field.isConnected) return null;
  const preferences = powerUser().stscript?.autocomplete ?? {}, bounds = suggestion.field.getBoundingClientRect(), chat = document.getElementById('sheld')?.getBoundingClientRect() ?? bounds;
  const left = preferences.width?.left === 2 ? 0 : preferences.width?.left === 1 ? chat.left : bounds.left, right = preferences.width?.right === 2 ? window.innerWidth : preferences.width?.right === 1 ? chat.right : bounds.right;
  return createPortal(<div ref={list} id="mt-chat-completions" role="listbox" aria-label={t('STscript completion')} className={`mt-script-completions mt-completion-${preferences.style ?? 'theme'}`} style={{ position: 'fixed', zIndex: 40000, left: Math.max(0, left), width: Math.max(120, right - left), top: bounds.top, transform: 'translateY(-100%)', maxHeight: Math.max(50, Math.min(240, bounds.top - 10)), fontSize: `${preferences.font?.scale ?? 0.8}rem` }}>
    {suggestion.completion.names.map((name, index) => <button key={name} type="button" role="option" aria-selected={index === suggestion.active} className={index === suggestion.active ? 'active' : ''} title={suggestion.completion.descriptions?.[name]} onMouseDown={event => event.preventDefault()} onClick={() => accept(suggestion, name)}>{suggestion.completion.kind === 'command' ? '/' : suggestion.completion.kind === 'macro' ? '{{' : ''}{name}{suggestion.completion.kind === 'macro' ? '}}' : ''}</button>)}
  </div>, document.body);
}
