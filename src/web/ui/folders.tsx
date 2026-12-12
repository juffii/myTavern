/**
 * Folders for chats (st/files.ts), as VS Code's "Open Folder" and Claude Code's working directory and
 * /add-dir: a picker that browses this computer's folders through the server (a page cannot see local
 * paths), with the folders opened lately; and the agent panel's section that shows the open chat's
 * working directory and added folders and changes them. A chat under way keeps its working directory:
 * opening another folder starts a new chat there.
 */
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { api, type FileEntry } from '../api';
import { st } from '../st/state';
import { addDirectory, chatFolders, isFreshChat, removeDirectory, setWorkingDirectory } from '../st/files';
import { callGenericPopup, POPUP_RESULT, POPUP_TYPE } from '../st/popup';
import { bump, isTemporaryChat, newChat, notify, saveSettings } from '../store';
import { t } from '../i18n';
import { Modal } from './kit';
import { isAdminUser } from '../account';

const RECENT_MAX = 12;
const slash = (p: string) => p.replaceAll('\\', '/');
const parentOf = (p: string) => {
  const s = slash(p).replace(/\/+$/, '');
  if (/^[A-Za-z]:$/.test(s) || s === '') return null;
  const up = s.replace(/\/[^/]*$/, '');
  return up === '' ? '/' : /^[A-Za-z]:$/.test(up) ? `${up}/` : up;
};
const join = (dir: string, name: string) => `${slash(dir).replace(/\/+$/, '')}/${name}`;

/** The folders opened lately, the latest first. */
export const recentFolders = (): string[] => st.settings?.recentFolders ?? [];

/** Put `dir` first in the recent folders. */
export function rememberFolder(dir: string): void {
  const d = slash(dir);
  void saveSettings({ recentFolders: [d, ...recentFolders().filter(x => x.toLowerCase() !== d.toLowerCase())].slice(0, RECENT_MAX) });
}

function FolderPicker({ title, action, start, onDone }: { title: string; action: string; start?: string; onDone: (dir: string | null) => void }) {
  // null: the list of drives and the home folder
  const [dir, setDir] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [entries, setEntries] = useState<FileEntry[]>([]);
  const [roots, setRoots] = useState<{ roots: string[]; home: string } | null>(null);
  const [error, setError] = useState('');
  // the folder asked for last: a slower listing of an earlier one does not replace it
  const [latest] = useState({ n: 0 });
  const go = async (to: string | null) => {
    const n = ++latest.n;
    setError('');
    if (to === null) {
      setDir(null);
      setTyped('');
      return;
    }
    try {
      const list = await api.fileList(to);
      if (n !== latest.n) return;
      setEntries(list.entries.filter(e => e.type === 'dir'));
      setDir(list.path);
      setTyped(list.path);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  useEffect(() => {
    void api.fileRoots().then(r => {
      setRoots(r);
      // unless the user went somewhere meanwhile
      if (!latest.n) void go(start || recentFolders()[0] || r.home);
    }, err => setError((err as Error).message));
  }, []);
  const makeFolder = async () => {
    if (!dir) return;
    const name = await callGenericPopup(t('Name of the new folder:'), POPUP_TYPE.INPUT, '');
    if (!name || typeof name !== 'string' || !name.trim()) return;
    try {
      const path = join(dir, name.trim());
      await api.fileMkdir(path);
      await go(path);
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const off = /allowShell/.test(error) && !roots;
  return (
    <Modal title={title} wide onClose={() => onDone(null)} className="mt-folder-picker" footer={
      <>
        <div className={`menu_button menu_button_icon ${dir ? '' : 'disabled'}`} role="button" tabIndex={0} onClick={() => dir && onDone(dir)}>
          <i className="fa-solid fa-folder-open"></i><span>{action}</span>
        </div>
        <div className="menu_button" role="button" tabIndex={0} onClick={() => onDone(null)}>{t('Cancel')}</div>
      </>
    }>
      {off ? <div className="mt-warn">{t('Folders on this computer are off: set "allowShell": true in config.json and restart myTavern.')}</div> : (
        <div className="flex-container flexFlowColumn">
          <div className="flex-container alignItemsCenter flexNoWrap">
            <div className="menu_button fa-solid fa-arrow-up" title={t('Up')} onClick={() => dir && void go(parentOf(dir))}></div>
            <div className="menu_button fa-solid fa-hard-drive" title={t('Drives')} onClick={() => void go(null)}></div>
            <input className="text_pole flex1" value={typed} placeholder={t('Path of a folder')} aria-label={t('Path of a folder')}
              onChange={e => setTyped(e.target.value)} onKeyDown={e => { if (e.key === 'Enter' && typed.trim()) void go(typed.trim()); }} />
            <div className={`menu_button fa-solid fa-folder-plus ${dir ? '' : 'disabled'}`} title={t('New folder')} onClick={() => void makeFolder()}></div>
          </div>
          {recentFolders().length ? (
            <div className="mt-folder-recent">
              <small>{t('Recent:')}</small>
              {recentFolders().map(r => <span key={r} className="mt-agent-badge interactable" title={r} onClick={() => void go(r)}>{r.split('/').filter(Boolean).pop() ?? r}</span>)}
            </div>
          ) : null}
          {error ? <div className="mt-warn">{error}</div> : null}
          <div className="mt-folder-list">
            {dir === null ? (
              [...(roots?.home ? [roots.home] : []), ...(roots?.roots ?? [])].map(r => (
                <div key={r} className="mt-folder-row interactable" onClick={() => void go(r)}><i className="fa-solid fa-fw fa-hard-drive"></i><span>{r}</span></div>
              ))
            ) : entries.length ? entries.map(e => (
              <div key={e.name} className={`mt-folder-row interactable ${e.name.startsWith('.') ? 'mt-faint' : ''}`} onClick={() => void go(join(dir, e.name))}>
                <i className="fa-solid fa-fw fa-folder"></i><span>{e.name}</span>
              </div>
            )) : <small className="mt-faint">{t('No folders here')}</small>}
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Let the user pick a folder; null when they cancel. */
export function pickFolder(opts: { title: string; action: string; start?: string }): Promise<string | null> {
  return new Promise(resolve => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const done = (dir: string | null) => {
      root.unmount();
      host.remove();
      resolve(dir);
    };
    root.render(<FolderPicker {...opts} onDone={done} />);
  });
}

/**
 * Open `dir` as the working directory: of the open chat while it is fresh, else of a new chat (asked
 * first, as a chat under way keeps its folder).
 */
export async function openFolder(dir: string): Promise<void> {
  let session = st.session;
  if (!session || !st.character && !st.groupId) return notify('error', t('Select a character first.'));
  if (!isFreshChat(session)) {
    const sure = await callGenericPopup(t`This chat is under way and keeps its folder. Start a new chat in ${dir}?`, POPUP_TYPE.CONFIRM);
    if (sure !== POPUP_RESULT.AFFIRMATIVE) return;
    await newChat();
    session = st.session;
    if (!session) return;
  }
  setWorkingDirectory(session, dir);
  rememberFolder(dir);
  bump();
}

/** Add `dir` to the open chat's folders (/add-dir). */
export async function addFolder(dir: string): Promise<void> {
  const session = st.session;
  if (!session) return notify('error', t('Open a chat first.'));
  const s = await api.fileStat(dir);
  if (!s || s.type !== 'dir') throw new Error(t`No such folder: ${dir}`);
  addDirectory(session, s.path);
  rememberFolder(s.path);
  bump();
}

/** The agent panel's section: the open chat's working directory and added folders. */
export function FolderSection() {
  const session = st.session;
  if (!session) return null;
  const { cwd, dirs } = chatFolders(session);
  // with accounts, folders on this computer are an admin's (the server refuses the others)
  const admin = isAdminUser();
  const temporary = isTemporaryChat(session) || !admin;
  const open = async () => {
    const dir = await pickFolder({ title: t('Open a folder for this chat'), action: t('Open this folder'), start: cwd ?? undefined });
    if (dir) await openFolder(dir);
  };
  const add = async () => {
    const dir = await pickFolder({ title: t('Add a folder to this chat'), action: t('Add this folder'), start: cwd ?? undefined });
    if (dir) await addFolder(dir).catch(err => notify('error', (err as Error).message));
  };
  const close = () => {
    setWorkingDirectory(session, null);
    bump();
  };
  return (
    <div className="flex-container flexFlowColumn flexNoGap">
      <small>{t('Working directory')}</small>
      <div className="flex-container alignItemsCenter">
        <span className={`flex1 mt-ellipsis ${cwd ? '' : 'mt-faint'}`} title={cwd ?? ''}><i className="fa-solid fa-fw fa-folder"></i> {cwd ?? t('None')}</span>
        <div className={`menu_button menu_button_icon ${temporary ? 'disabled' : ''}`} role="button" tabIndex={0} onClick={() => !temporary && void open()}>
          <i className="fa-solid fa-folder-open"></i><span>{t('Open folder…')}</span>
        </div>
        {cwd ? <div className="menu_button fa-solid fa-display" title={t('Preview the folder')} onClick={() => void import('../st/preview').then(m => m.openPreview(cwd)).catch(err => notify('error', (err as Error).message))}></div> : null}
        {cwd && isFreshChat(session) ? <div className="menu_button fa-solid fa-xmark" title={t('Close the folder')} onClick={close}></div> : null}
      </div>
      <div className="mt-agent-list">
        {dirs.map(d => (
          <span key={d} className="mt-agent-badge" title={d}>
            <i className="fa-solid fa-folder-plus"></i>{d}
            <i className="fa-solid fa-xmark interactable" role="button" tabIndex={0} title={t('Remove')} aria-label={t('Remove')}
              onClick={() => { removeDirectory(session, d); bump(); }} />
          </span>
        ))}
        <span className={`mt-agent-badge interactable ${cwd && !temporary ? '' : 'disabled'}`} role="button" tabIndex={0} onClick={() => cwd && !temporary && void add()}>
          <i className="fa-solid fa-plus"></i>{t('Add folder…')}
        </span>
      </div>
      <small className="mt-hint">{admin
        ? t('Like the folder Claude Code is started in: AI tools read the files of the chat\'s folders without asking, take relative paths and start commands there, and in the Ask mode show each change as a diff first. A chat under way keeps its folder; opening another starts a new chat. Needs allowShell in config.json.')
        : t('Folders and commands on this computer are for admins only: this account is not an admin.')}</small>
    </div>
  );
}
