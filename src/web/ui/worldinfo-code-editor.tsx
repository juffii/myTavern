import { useEffect, useRef, useState } from 'react';
import * as monaco from 'monaco-editor/esm/vs/editor/editor.api.js';
import 'monaco-editor/esm/vs/editor/editor.all.js';
import 'monaco-editor/esm/vs/basic-languages/javascript/javascript.contribution';
import EditorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import { Modal, useLocalStorage } from './kit';
import './worldinfo-code-editor.css';
import { t } from '../i18n';

// The native extension uses the same preference key. Preserve fields not exposed by this toolbar.
const defaults = { fontSize: 14, fontFamily: "'Cascadia Code', 'Fira Code', Consolas, 'Courier New', monospace", theme: 'ejsTheme', wordWrap: false, lineNumbers: true, minimap: true, tabSize: 4, insertSpaces: true };
(globalThis as any).MonacoEnvironment = { ...(globalThis as any).MonacoEnvironment, getWorker: () => new EditorWorker() };
// Monaco 0.55's word highlighter can reject its scheduled work when an editor is disposed.
// Handle only cancellation from this editor bundle; report all other unhandled failures normally.
window.addEventListener('unhandledrejection', event => {
  const error = event.reason;
  if (error?.name === 'Canceled' && error?.message === 'Canceled' && String(error.stack).includes(import.meta.url)) event.preventDefault();
});
monaco.languages.register({ id: 'ejs' });
monaco.languages.setMonarchTokensProvider('ejs', {
  tokenizer: {
    root: [[/<%#/, 'comment', '@comment'], [/<%[=_-]?/, { token: 'delimiter', next: '@javascript', nextEmbedded: 'javascript' }]],
    comment: [[/%>/, 'comment', '@pop'], [/./, 'comment']],
    javascript: [[/[-_]?%>/, { token: 'delimiter', next: '@pop', nextEmbedded: '@pop' }]],
  },
});
const pairs: [string, string][] = [['(', ')'], ['[', ']'], ['{', '}'], ['<%', '%>']];
monaco.languages.setLanguageConfiguration('ejs', { brackets: pairs, surroundingPairs: pairs.map(([open, close]) => ({ open, close })), autoClosingPairs: pairs.map(([open, close]) => ({ open, close })) });
monaco.editor.defineTheme('ejsTheme', { base: 'vs', inherit: true, rules: [{ token: 'delimiter', foreground: '800000', fontStyle: 'bold' }], colors: {} });
const helpers = ['getvar', 'setvar', 'incvar', 'decvar', 'getLocalVar', 'setLocalVar', 'getGlobalVar', 'setGlobalVar', 'getMessageVar', 'setMessageVar', 'define', 'getwi', 'getchar', 'getpreset', 'getChatMessages', 'getChatMessage', 'activateWorldInfo', 'injectPrompt'];
monaco.languages.registerCompletionItemProvider('ejs', {
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber, startColumn: word.startColumn, endColumn: word.endColumn };
    return { suggestions: helpers.map(label => ({ label, kind: monaco.languages.CompletionItemKind.Function, insertText: `${label}($0)`, insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet, range })) };
  },
});

export default function WorldInfoCodeEditor({ value, uid, onSave, onClose }: { value: string; uid?: number; onSave: (value: string) => void; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const save = useRef(onSave);
  save.current = onSave;
  const [ready, setReady] = useState(false);
  const [prefs, setPrefs] = useLocalStorage<Record<string, any>>('st_monaco_editor_settings', defaults);
  const settings: Record<string, any> = { ...defaults, ...prefs };
  useEffect(() => {
    const model = monaco.editor.createModel(value, 'ejs');
    const instance = monaco.editor.create(host.current!, {
      model, automaticLayout: true, editContext: false, fontSize: settings.fontSize, fontFamily: settings.fontFamily,
      fontLigatures: settings.fontLigatures ?? false, theme: settings.theme,
      wordWrap: settings.wordWrap ? 'on' : 'off', lineNumbers: settings.lineNumbers ? 'on' : 'off',
      minimap: { enabled: settings.minimap }, tabSize: settings.tabSize, insertSpaces: settings.insertSpaces,
      renderWhitespace: settings.renderWhitespace ?? 'boundary', smoothScrolling: settings.smoothScrolling ?? true,
      bracketPairColorization: { enabled: settings.bracketPairColorization ?? true },
      folding: settings.folding ?? true, stickyScroll: { enabled: settings.stickyScroll ?? true },
      scrollBeyondLastLine: settings.scrollBeyondLastLine ?? true,
    });
    editor.current = instance;
    instance.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => save.current(instance.getValue()));
    instance.focus(); setReady(true);
    return () => { editor.current = null; instance.dispose(); model.dispose(); };
    // A popup owns one draft. Re-rendering or preference changes must preserve it and its undo history.
  }, []);
  useEffect(() => {
    editor.current?.updateOptions({ fontSize: settings.fontSize, wordWrap: settings.wordWrap ? 'on' : 'off', lineNumbers: settings.lineNumbers ? 'on' : 'off', minimap: { enabled: settings.minimap }, tabSize: settings.tabSize });
    monaco.editor.setTheme(settings.theme);
  }, [prefs]);
  const change = (key: string, value: unknown) => setPrefs({ ...prefs, [key]: value });
  return <Modal title={`${t('Lorebook code editor')}${uid == null ? '' : ` · UID ${uid}`}`} wide onClose={onClose} footer={<>
    <button className="menu_button" onClick={onClose}>{t('Cancel')}</button>
    <button className="menu_button" disabled={!ready} onClick={() => onSave(editor.current!.getValue())}>{t('Save')}</button>
  </>}>
    <div className="mt-world-code-editor">
      <div className="mt-code-editor-toolbar flex-container alignItemsCenter">
        <label>{t('Font size')} <input className="text_pole" type="number" aria-label={t('Editor font size')} min={8} max={40} value={settings.fontSize} onChange={e => { const n = Number(e.target.value); if (n >= 8 && n <= 40) change('fontSize', n); }} /></label>
        <label>{t('Theme')} <select aria-label={t('Editor theme')} value={settings.theme} onChange={e => change('theme', e.target.value)}><option value="ejsTheme">EJS</option><option value="vs-dark">{t('Dark')}</option><option value="vs">{t('Light')}</option><option value="hc-black">{t('High contrast')}</option></select></label>
        {(['wordWrap', 'lineNumbers', 'minimap'] as const).map((key, i) => <label key={key} className="checkbox_label"><input type="checkbox" checked={!!settings[key]} onChange={e => change(key, e.target.checked)} />{[t('Word wrap'), t('Line numbers'), t('Minimap')][i]}</label>)}
      </div>
      <div ref={host} className="mt-monaco-host" />
      <small className="mt-faint">{t('Ctrl+S save · Ctrl+F find · Esc cancel')}</small>
    </div>
  </Modal>;
}
