import { useEffect, useRef, useState, type RefObject } from 'react';
import type { QuickReply, QuickReplySet } from '@core/quick-reply';
import { ScriptExecutionController } from '@core/slash-debug';
import { executeSlashCommands } from '../st/slash';
import { executeQuickReply } from '../st/quick-reply';
import { t } from '../i18n';

export function QuickReplyDebugger({ set, draft, textarea, onRunningChange, executeShortcut = true }: {
  set: QuickReplySet; draft: QuickReply; textarea: RefObject<HTMLTextAreaElement | null>; onRunningChange: (running: boolean) => void; executeShortcut?: boolean;
}) {
  const [, update] = useState(0);
  const [breakpoints, setBreakpoints] = useState<number[]>([]);
  const [breakpointText, setBreakpointText] = useState('');
  const [breakpointError, setBreakpointError] = useState('');
  const [running, setRunning] = useState(false);
  const controller = useRef<ScriptExecutionController | null>(null);
  const unsubscribe = useRef<() => void>(() => {});
  const runningCallback = useRef(onRunningChange); runningCallback.current = onRunningChange;
  const source = `${set.name}.${draft.label}`;
  const start = async (debug: boolean) => {
    if (breakpointError) return;
    if (controller.current && ['running', 'paused'].includes(controller.current.state)) return;
    unsubscribe.current();
    const control = new ScriptExecutionController(); controller.current = control;
    control.breakpointSource = source; breakpoints.forEach(line => control.breakpoints.add(line));
    unsubscribe.current = control.subscribe(() => {
      update(v => v + 1);
      if (control.state === 'paused' && control.frame?.source === source && control.frame.text === draft.message) {
        const element = textarea.current;
        if (element) { element.focus(); element.setSelectionRange(control.frame.start, control.frame.end); }
      }
    });
    setRunning(true); runningCallback.current(true);
    try {
      if (debug || (draft.message.trim().startsWith('/') && !set.disableSend)) {
        await executeSlashCommands(draft.message, { controller: control, source, startPaused: debug, args: {} });
      } else {
        control.start();
        const result = await executeQuickReply(set, draft, {}, { isRun: true }); control.finish(result);
      }
    } catch (error) { control.finish('', (error as Error).message); }
    finally { setRunning(false); runningCallback.current(false); }
  };
  const startRef = useRef(start); startRef.current = start;
  const shortcut = useRef(executeShortcut); shortcut.current = executeShortcut;
  const toggleBreakpoint = () => {
    const text = textarea.current;
    if (!text) return;
    const line = text.value.slice(0, text.selectionStart).split('\n').length;
    setBreakpointError('');
    setBreakpoints(old => { const next = old.includes(line) ? old.filter(value => value !== line) : [...old, line].sort((a, b) => a - b); setBreakpointText(next.join(', ')); return next; });
  };
  const toggleRef = useRef(toggleBreakpoint); toggleRef.current = toggleBreakpoint;
  useEffect(() => {
    const text = textarea.current;
    const key = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === 'F9') { event.preventDefault(); if (!controller.current || !['running', 'paused'].includes(controller.current.state)) toggleRef.current(); }
      if (shortcut.current && event.ctrlKey && event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); void startRef.current(false); }
    };
    text?.addEventListener('keydown', key);
    return () => { text?.removeEventListener('keydown', key); unsubscribe.current(); controller.current?.stop(); };
  }, [textarea]);
  const current = controller.current;
  const paused = running && current?.state === 'paused';
  const frame = current?.frame;
  const states = { idle: t('Not running'), running: t('Running'), paused: t('Paused'), stopped: t('Stopped'), completed: t('Done'), error: t('Failed') };
  return <div className="mt-qr-debug" aria-busy={running}>
    <h3>{t('Test and debug')}</h3>
    <div id="qr--modal-executeButtons" className="flex-container">
      <button id="qr--modal-execute" className="qr--modal-executeButton menu_button" type="button" disabled={running || !!breakpointError} onClick={() => void start(false)}><i className="fa-solid fa-play" /> {t('Execute')}</button>
      <button id="qr--modal-debug" className="qr--modal-executeButton menu_button" type="button" disabled={running || !!breakpointError} onClick={() => void start(true)}><i className="fa-solid fa-bug" /> {t('Debug')}</button>
      <button id="qr--modal-pause" className="qr--modal-executeButton menu_button" type="button" disabled={!running} onClick={() => paused ? current?.resume() : current?.pause()}>{paused ? t('Resume') : t('Pause')}</button>
      <button id="qr--modal-stop" className="qr--modal-executeButton menu_button" type="button" disabled={!running} onClick={() => current?.stop()}>{t('Stop')}</button>
    </div>
    <div id="qr--modal-debugButtons" className="flex-container">
      <button id="qr--modal-step" className="menu_button" type="button" disabled={!paused} onClick={() => current?.stepInto()}>{t('Step into')}</button>
      <button id="qr--modal-stepOver" className="menu_button" type="button" disabled={!paused} onClick={() => current?.stepOver()}>{t('Step over')}</button>
      <button id="qr--modal-stepOut" className="menu_button" type="button" disabled={!paused} onClick={() => current?.stepOut()}>{t('Step out')}</button>
    </div>
    <label>{t('Breakpoint lines (comma-separated; F9 toggles the current line)')}<input className="text_pole" value={breakpointText} disabled={running} onChange={event => {
      const text = event.target.value; setBreakpointText(text);
      const parts = text.split(/[ ,，\s]+/).filter(Boolean);
      if (parts.some(part => !/^\d+$/.test(part) || Number(part) < 1)) { setBreakpointError(t('Enter line numbers starting from 1')); return; }
      setBreakpointError(''); setBreakpoints([...new Set(parts.map(Number))]);
    }} /></label>
    {breakpointError && <small role="alert">{breakpointError}</small>}
    <div role="status">{current ? states[current.state] : states.idle}{frame ? ` · ${frame.source} · ${t`line ${frame.line}`} · /${frame.command} · ${t`call depth ${frame.depth}`}` : ''}</div>
    {current?.error && <pre id="qr--modal-executeErrors" role="alert">{current.error}</pre>}
    {frame && <details id="qr--modal-debugState" open={paused}>
      <summary>{t('Current scope and pipe')}</summary>
      <pre>{frame.text.slice(frame.start, frame.end)}</pre>
      <pre>{JSON.stringify({ pipe: frame.pipe, variables: frame.variables }, null, 2)}</pre>
    </details>}
    <label htmlFor="qr--modal-executeResult">{t('Result')}</label><textarea id="qr--modal-executeResult" className="text_pole" rows={3} readOnly value={current?.result ?? ''} />
    <details><summary>{t`Trace (${current?.trace.length ?? 0})`}</summary><div className="mt-qr-trace">{current?.trace.map((item, index) => <div key={index}>
      <small>{item.source}:{item.line} · /{item.command} · {t`depth ${item.depth}`}</small><pre>{item.error || item.result || t('(empty)')}</pre>
    </div>)}</div></details>
  </div>;
}
