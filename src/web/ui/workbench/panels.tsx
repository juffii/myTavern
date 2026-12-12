/**
 * The workbench's preview tab (st/preview.ts), the preview's console, and the chat's background commands
 * (st/shell.ts tasks) with their output as it grows.
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { api } from '../../api';
import { onPreviewChange, preview, previewFrame, previewState, previewVersion, togglePhoneSize, type PreviewLog } from '../../st/preview';
import { setPanel, workbench } from '../../st/workbench';
import { st } from '../../st/state';
import { notify } from '../../store';
import { t } from '../../i18n';

const PROBLEMS = new Set<PreviewLog['kind']>(['error', 'exception', 'rejection', 'network']);
const SHOWN_LOGS = 300;
const OUTPUT_TAIL = 100_000;
const time = (at: number) => new Date(at).toLocaleTimeString([], { hour12: false });

/** how many problems the preview's pages had: errors, rejections, failed loads */
export function usePreviewProblems(): number {
  useSyncExternalStore(onPreviewChange, previewVersion);
  return preview.logs().filter(l => PROBLEMS.has(l.kind)).length;
}

export function PreviewTab() {
  useSyncExternalStore(onPreviewChange, previewVersion);
  const holder = useRef<HTMLDivElement>(null);
  const [typed, setTyped] = useState<string | null>(null);
  const problems = usePreviewProblems();
  useEffect(() => {
    holder.current!.appendChild(previewFrame());
  }, []);
  const url = previewState.url;
  const go = (target: string, reload = false) => {
    setTyped(null);
    preview.open(target, { reload }).catch(err => notify('error', (err as Error).message));
  };
  return (
    <div className="mt-wb-preview">
      <div className="mt-wb-preview-bar">
        <input className="text_pole flex1" value={typed ?? url ?? ''} placeholder={t('A folder, a port or a URL of this computer')} aria-label={t('Address')}
          onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && typed?.trim()) go(typed.trim()); if (e.key === 'Escape') setTyped(null); }} />
        <div className="mt-wb-icon fa-solid fa-rotate-right" title={t('Reload')} onClick={() => url && go(url, true)}></div>
        <div className={`mt-wb-icon fa-solid fa-mobile-screen ${previewState.phone ? 'active' : ''}`} title={t('Phone size')} onClick={togglePhoneSize}></div>
        <div className="mt-wb-icon fa-solid fa-arrow-up-right-from-square" title={t('Open in a browser tab')} onClick={() => url && window.open(url, '_blank', 'noopener')}></div>
        <div className={`mt-wb-icon mt-wb-badge-button ${workbench.panel === 'console' ? 'active' : ''}`} title={t('Console')}
          onClick={() => setPanel(workbench.panel === 'console' ? null : 'console')}>
          <i className="fa-solid fa-terminal"></i>{problems ? <span className="mt-wb-badge">{problems}</span> : null}
        </div>
      </div>
      <div ref={holder} className={`mt-preview-body ${previewState.phone ? 'mt-preview-phone' : ''}`}></div>
    </div>
  );
}

export function Console() {
  useSyncExternalStore(onPreviewChange, previewVersion);
  const list = useRef<HTMLDivElement>(null);
  const shown = preview.logs().slice(-SHOWN_LOGS);
  useLayoutEffect(() => {
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  });
  return (
    <div className="mt-wb-console">
      <div className="mt-wb-console-list" ref={list}>
        {shown.length ? shown.map(l => (
          <div key={l.seq} className={`mt-preview-log mt-preview-log-${l.kind}`} title={l.url}>
            <span className="mt-faint">{time(l.at)}</span> <span className="mt-preview-log-kind">{l.kind}</span> <span>{l.text}</span>
          </div>
        )) : <small className="mt-faint">{t('Nothing logged yet')}</small>}
      </div>
    </div>
  );
}

interface Task { id: string; command: string; description?: string; output: string; started: number; ended?: number; status: 'running' | 'completed' | 'failed' | 'killed'; code?: number | null }
const STATUS_ICONS: Record<Task['status'], string> = { running: 'fa-spinner fa-spin', completed: 'fa-check', failed: 'fa-circle-exclamation', killed: 'fa-stop' };

export function Processes() {
  const [list, setList] = useState<Task[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [output, setOutput] = useState('');
  const pre = useRef<HTMLPreElement>(null);
  // the chat's id, without making one (a chat that has none has no commands)
  const chat = st.session?.header.chat_metadata.integrity as string | undefined;

  useEffect(() => {
    if (!chat) { setList([]); return; }
    let gone = false;
    const tick = async () => {
      const tasks = await api.tasks(chat).catch(() => null) as Task[] | null;
      if (!gone && tasks) setList([...tasks].sort((a, b) => b.started - a.started));
    };
    void tick();
    const timer = setInterval(() => void tick(), 2000);
    return () => { gone = true; clearInterval(timer); };
  }, [chat]);

  const task = list.find(x => x.id === selected) ?? list[0] ?? null;
  useEffect(() => {
    if (!task) { setOutput(''); return; }
    let gone = false;
    const read = async () => {
      const text = await api.fileRead(task.output).catch(() => null);
      if (!gone) setOutput(text === null ? '' : text.length > OUTPUT_TAIL ? `…\n${text.slice(-OUTPUT_TAIL)}` : text);
    };
    void read();
    const timer = task.status === 'running' ? setInterval(() => void read(), 1000) : undefined;
    return () => { gone = true; clearInterval(timer); };
  }, [task?.id, task?.status]);
  useLayoutEffect(() => {
    const el = pre.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [output]);

  if (!list.length) return <small className="mt-faint mt-wb-empty">{t('No commands running in the background in this chat.')}</small>;
  return (
    <div className="mt-wb-processes">
      <div className="mt-wb-process-list" role="listbox">
        {list.map(x => (
          <div key={x.id} className={`mt-wb-row ${task?.id === x.id ? 'selected' : ''}`} role="option" aria-selected={task?.id === x.id} title={x.command} onClick={() => setSelected(x.id)}>
            <i className={`fa-solid fa-fw ${STATUS_ICONS[x.status]}`}></i>
            <span className="mt-wb-name">{x.description || x.command}</span>
            {x.status === 'running'
              ? <i className="fa-solid fa-fw fa-square interactable" title={t('Stop')} onClick={e => { e.stopPropagation(); void api.stopTask(x.id).catch(err => notify('error', (err as Error).message)); }}></i>
              : <small className="mt-faint">{x.code ?? ''}</small>}
          </div>
        ))}
      </div>
      <pre ref={pre} className="mt-wb-output">{task ? <><span className="mt-faint">$ {task.command}{'\n'}</span>{output}</> : null}</pre>
    </div>
  );
}
