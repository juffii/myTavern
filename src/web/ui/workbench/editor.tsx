/**
 * The workbench's file and diff tabs. A file opens in CodeMirror (ui/workbench/codemirror.ts, loaded on
 * demand) and is saved with Ctrl+S; a picture is shown. A file that changes on disk (a tool, a command,
 * another editor) is loaded again when it has no changes of the user's, else the tab says so and lets
 * the user choose. A diff shows a tool's change under review (st/permissions.ts), answered here or in
 * the panel above the message box.
 */
import { useEffect, useRef, useState } from 'react';
import type { EditorView } from '@codemirror/view';
import type { ChangeItem } from '@core/agent/review';
import { api } from '../../api';
import { onDiskChange, setDirty, type FileReview } from '../../st/workbench';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../../st/popup';
import { notify } from '../../store';
import { t } from '../../i18n';

type CM = typeof import('./codemirror');
const PICTURE = /\.(png|jpe?g|gif|webp|svg|avif|ico|bmp)$/i;
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function FileEditor({ path }: { path: string }) {
  const holder = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const cm = useRef<CM | null>(null);
  /** the file as it is on disk, as far as the editor knows */
  const saved = useRef('');
  const picture = PICTURE.test(path);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(picture ? 'ready' : 'loading');
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  /** a picture is fetched again when it changes on disk */
  const [stamp, setStamp] = useState(() => Date.now());

  const save = async () => {
    const v = view.current;
    if (!v) return;
    const text = v.state.doc.toString();
    try {
      const disk = await api.fileRead(path);
      if (disk !== null && disk !== saved.current && disk !== text) {
        const sure = await callGenericPopup(t('The file changed on disk after it was opened here. Overwrite it with this version?'), POPUP_TYPE.CONFIRM);
        if (sure !== POPUP_RESULT.AFFIRMATIVE) return;
      }
      await api.fileWrite(path, text);
      saved.current = text;
      setDirty(path, false);
      setConflict(false);
    } catch (err) {
      notify('error', t`${path} was not saved: ${(err as Error).message}`);
    }
  };

  /** the file as it now is on disk: taken unless the user changed it here */
  const fromDisk = async (force = false) => {
    const v = view.current, mod = cm.current;
    if (!v || !mod) return;
    const disk = await api.fileRead(path).catch(() => null);
    if (disk === null) return;
    const current = v.state.doc.toString();
    if (disk === current) {
      saved.current = disk;
      setDirty(path, false);
      setConflict(false);
    } else if (force || current === saved.current) {
      saved.current = disk;
      mod.replaceText(v, disk);
      setDirty(path, false);
      setConflict(false);
    } else if (disk !== saved.current) {
      setConflict(true);
    }
  };

  useEffect(() => {
    if (picture) return;
    let gone = false;
    void (async () => {
      const [mod, text] = await Promise.all([import('./codemirror'), api.fileRead(path)]);
      if (gone) return;
      if (text === null) throw new Error(t('There is no such file (any more).'));
      cm.current = mod;
      saved.current = text;
      view.current = mod.createEditor(holder.current!, text, path, {
        onChange: doc => setDirty(path, doc !== saved.current),
        onSave: () => void save(),
      });
      setStatus('ready');
    })().catch(err => {
      if (gone) return;
      setStatus('error');
      setError((err as Error).message);
    });
    return () => {
      gone = true;
      view.current?.destroy();
      view.current = null;
    };
  }, [path]);

  useEffect(() => onDiskChange(paths => {
    if (!paths.some(p => same(p, path))) return;
    if (picture) setStamp(Date.now());
    else void fromDisk();
  }), [path]);

  if (picture) {
    return <div className="mt-wb-picture"><img src={`/api/files/read?raw=1&path=${encodeURIComponent(path)}&t=${stamp}`} alt={path} /></div>;
  }
  return (
    <div className="mt-wb-file">
      {conflict ? (
        <div className="mt-wb-banner">
          <span>{t('The file changed on disk while you were editing it.')}</span>
          <div className="menu_button" onClick={() => void fromDisk(true)}>{t('Load it from disk')}</div>
          <div className="menu_button" onClick={() => setConflict(false)}>{t('Keep mine')}</div>
        </div>
      ) : null}
      {status === 'loading' ? <small className="mt-faint mt-wb-empty">{t('Loading…')}</small> : null}
      {status === 'error' ? <div className="mt-warn mt-wb-empty">{error}</div> : null}
      <div ref={holder} className="mt-wb-cm"></div>
    </div>
  );
}

const CHANGE_LABELS: Record<ChangeItem['change'], string> = { add: 'New file', edit: 'Changed', remove: 'Deleted' };

export function DiffView({ review, item }: { review: FileReview; item: ChangeItem }) {
  const holder = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState(() => review.picked(item.id));
  const [reason, setReason] = useState('');
  useEffect(() => {
    let v: EditorView | null = null;
    let gone = false;
    void import('./codemirror').then(mod => { if (!gone) v = mod.createDiff(holder.current!, item.before, item.after, item.label); });
    return () => { gone = true; v?.destroy(); };
  }, [item]);
  return (
    <div className="mt-wb-file">
      <div className="mt-wb-banner mt-wb-review">
        <span className="flex1 mt-ellipsis" title={item.label}><b>{t(CHANGE_LABELS[item.change])}</b> {item.label}</span>
        {review.whole ? null : (
          <label className="checkbox_label">
            <input type="checkbox" checked={picked} onChange={e => { review.pick(item.id, e.target.checked); setPicked(e.target.checked); }} />
            {t('Apply this change')}
          </label>
        )}
        <input className="text_pole mt-wb-reason" value={reason} onChange={e => setReason(e.target.value)} placeholder={t('Tell the AI why (optional)')}
          onKeyDown={e => { if (e.key === 'Enter') review.answer(false, reason.trim() || undefined); }} />
        <div className="menu_button menu_button_icon" onClick={() => review.answer(true, reason.trim() || undefined)}>
          <i className="fa-solid fa-check"></i><span>{review.whole ? t('Accept') : t('Apply the checked')}</span>
        </div>
        <div className="menu_button menu_button_icon" onClick={() => review.answer(false, reason.trim() || undefined)}>
          <i className="fa-solid fa-xmark"></i><span>{t('Reject')}</span>
        </div>
      </div>
      <div ref={holder} className="mt-wb-cm"></div>
    </div>
  );
}
