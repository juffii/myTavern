/** Modal dialogs opened from the options menu: chat file manager and the chat's author's note. */
import { useEffect, useState } from 'react';
import { parseChatJsonl, serializeChatJsonl, newChatFileName } from '@core/st/chat';
import { st, chatMetadata, name1 } from '../st/state';
import { download } from '../st/util';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { api } from '../api';
import { useApp, openChat, openGroupChat, openTemporaryChat, isTemporaryChat, newChat, deleteChat, renameChat, notify } from '../store';
import { Modal, Range, Select } from './kit';
import { AuthorNoteDefaults } from './author-note-defaults';
import { openFolder, pickFolder } from './folders';
import { t } from '../i18n';

function TemporaryChatManager({ onClose }: { onClose: () => void }) {
  const session = useApp(s => s.session)!;
  const exportChat = (format: 'jsonl' | 'txt') => {
    const text = format === 'jsonl' ? serializeChatJsonl(session.header, session.messages) : session.messages.map(m => `${m.name}: ${m.mes}`).join('\n\n');
    download(text, `${newChatFileName('Assistant')}.${format}`, format === 'jsonl' ? 'application/jsonl' : 'text/plain;charset=utf-8');
  };
  const importChat = async (file: File) => {
    try {
      const chat = parseChatJsonl(await file.text());
      if (!chat.header.chat_metadata || typeof chat.header.chat_metadata !== 'object' || Array.isArray(chat.header.chat_metadata)
        || chat.messages.some(m => !m || typeof m.mes !== 'string' || typeof m.name !== 'string')) throw new Error(t('Invalid chat JSONL file'));
      await openTemporaryChat(chat);
      onClose();
    } catch (err) { notify('error', (err as Error).message, t('Import failed')); }
  };
  return (
    <Modal title={t('Temporary Chat')} onClose={onClose}>
      <p>{t('A temporary chat is not saved, and is cleared when you leave or reload the page. You can export it now and import the JSONL file later to carry on.')}</p>
      <div className="flex-container">
        <button className="menu_button menu_button_icon" onClick={() => exportChat('jsonl')}><i className="fa-solid fa-file-export"></i><span>{t('Export JSONL')}</span></button>
        <button className="menu_button menu_button_icon" onClick={() => exportChat('txt')}><i className="fa-solid fa-file-lines"></i><span>{t('Export TXT')}</span></button>
        <label className="menu_button menu_button_icon"><i className="fa-solid fa-file-import"></i><span>{t('Import JSONL')}</span>
          <input type="file" accept=".jsonl" hidden onChange={e => { const file = e.currentTarget.files?.[0]; e.currentTarget.value = ''; if (file) void importChat(file); }} />
        </label>
      </div>
    </Modal>
  );
}

function ChatManager({ onClose }: { onClose: () => void }) {
  const chats = useApp(s => s.chats);
  const session = useApp(s => s.session);
  const [query, setQuery] = useState('');
  // '' every chat, '-' those without a folder, else one working directory
  const [folder, setFolder] = useState('');
  const avatar = st.character?.avatar;
  const groupId = st.groupId;
  useEffect(() => {
    if (groupId) void api.groupChats(groupId).then(list => useApp.setState({ chats: list }));
    else if (avatar) void api.chats(avatar).then(list => useApp.setState({ chats: list }));
  }, [avatar, groupId]);
  if (!avatar && !groupId) {
    return (
      <Modal title={t('Chat files')} onClose={onClose}>
        <div className="mt-empty">{t('Select a character first.')}</div>
      </Modal>
    );
  }
  const folders = [...new Set(chats.map(c => c.cwd).filter((d): d is string => !!d))].sort();
  const shown = [...chats].sort((a, b) => b.lastDate - a.lastDate)
    .filter(c => !folder || (folder === '-' ? !c.cwd : c.cwd === folder))
    .filter(c => !query || c.file.toLowerCase().includes(query.toLowerCase()) || c.lastMessage?.toLowerCase().includes(query.toLowerCase()));
  const newInFolder = async () => {
    const dir = await pickFolder({ title: t('New chat in a folder'), action: t('Open this folder') });
    if (!dir) return;
    await openFolder(dir);
    onClose();
  };
  const rename = async (file: string) => {
    const name = await callGenericPopup(t('New chat file name:'), POPUP_TYPE.INPUT, file);
    if (!name || typeof name !== 'string' || name === file) return;
    try {
      await renameChat(file, name);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const remove = async (file: string) => {
    if ((await callGenericPopup(t`Delete the chat "${file}"? This cannot be undone.`, POPUP_TYPE.CONFIRM)) !== POPUP_RESULT.AFFIRMATIVE) return;
    await deleteChat(file);
  };
  // ST's #chat_import_file: SillyTavern's .jsonl chats (Chub's too) and other frontends' .json ones, as new chats
  const importChats = async (files: File[]) => {
    const imported: string[] = [];
    for (const file of files) {
      const format = file.name.match(/\.(\w+)$/)?.[1]?.toLowerCase() ?? '';
      if (!['json', 'jsonl'].includes(format)) {
        notify('warning', t('Only JSON and JSONL files are supported for chat imports.'));
        continue;
      }
      if (groupId && format === 'json') {
        notify('warning', t("Only SillyTavern's own format is supported for group chat imports. Sorry!"));
        continue;
      }
      const form = new FormData();
      form.set('file_type', format);
      form.set('avatar', file);
      form.set('user_name', name1());
      try {
        if (groupId) {
          const { res } = await api.importGroupChat(form);
          const group = st.groups.find(g => g.id === groupId);
          if (res && group) {
            group.chats.push(res);
            await api.saveGroup(group);
            imported.push(res);
          }
        } else {
          form.set('avatar_url', avatar!);
          form.set('character_name', st.character?.name ?? '');
          imported.push(...((await api.importChat(form)).fileNames ?? []));
        }
      } catch (err) {
        notify('error', `${file.name}: ${(err as Error).message}`);
      }
    }
    if (imported.length) notify('success', t`Successfully imported ${imported.length} chat(s).`);
    useApp.setState({ chats: groupId ? await api.groupChats(groupId) : await api.chats(avatar!) });
  };
  const exportChat = (file: string, format: 'jsonl' | 'txt') => {
    const a = document.createElement('a');
    a.href = groupId ? api.groupChatExportUrl(groupId, file, format) : api.chatExportUrl(avatar!, file, format);
    a.download = `${file}.${format}`;
    a.click();
  };
  return (
    <Modal title={t`Chat files of ${groupId ? st.groups.find(g => g.id === groupId)?.name : st.character?.name}`} wide onClose={onClose}>
      <div className="flex-container flexFlowColumn">
        <div className="flex-container alignItemsCenter">
          <input className="text_pole flex1" type="search" placeholder={t('Search…')} value={query} onChange={e => setQuery(e.target.value)} />
          {folders.length ? (
            <select className="text_pole mt-chat-folder-filter" aria-label={t('Working directory')} title={t('Working directory')} value={folder} onChange={e => setFolder(e.target.value)}>
              <option value="">{t('All folders')}</option>
              <option value="-">{t('No folder')}</option>
              {folders.map(d => <option key={d} value={d}>{d}</option>)}
            </select>
          ) : null}
          <div className="menu_button menu_button_icon" onClick={() => void newChat().then(onClose)}>
            <i className="fa-solid fa-plus"></i>
            <span>{t('New Chat')}</span>
          </div>
          {!groupId ? (
            <div className="menu_button menu_button_icon" title={t('A new chat whose AI tools work in a folder of this computer')} onClick={() => void newInFolder()}>
              <i className="fa-solid fa-folder-open"></i>
              <span>{t('New chat in folder…')}</span>
            </div>
          ) : null}
          <label id="chat_import_button" className="menu_button menu_button_icon">
            <i className="fa-solid fa-file-import"></i>
            <span>{t('Import Chat')}</span>
            <input type="file" id="chat_import_file" accept=".json, .jsonl" multiple hidden onChange={e => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void importChats(files); }} />
          </label>
        </div>
        <div id="select_chat_div">
          {shown.map(c => (
            <div key={c.file} className={`select_chat_block_wrapper ${session?.file === c.file ? 'mt-active' : ''}`}>
              <div className="select_chat_block" onClick={() => void (groupId ? openGroupChat(groupId, c.file) : openChat(avatar!, c.file)).then(onClose)}>
                <div className="avatar">
                  <img src={api.avatarUrl(avatar || '')} alt="" />
                </div>
                <div className="flex-container flexFlowColumn flexNoGap flex1">
                  <div className="select_chat_block_filename mt-chat-file-name">
                    <span className="mt-ellipsis" title={c.file}>{c.file}</span> {session?.file === c.file ? <small className="mt-ok">{t('(current)')}</small> : null}
                  </div>
                  <small className="chat_messages_num">
                    {t`${c.messageCount} messages`} · {c.lastDate ? new Date(c.lastDate).toLocaleString() : ''} · {(c.size / 1024).toFixed(1)} KB
                  </small>
                  {c.cwd ? <small className="mt-chat-folder mt-ellipsis" title={c.cwd}><i className="fa-solid fa-folder"></i> {c.cwd}</small> : null}
                  <div className="select_chat_block_mes">{(c.lastMessage ?? '').slice(0, 160)}</div>
                </div>
              </div>
              <div className="flex-container flexFlowColumn mt-chat-actions">
                <div className="menu_button fa-solid fa-pencil" title={t('Rename')} onClick={() => void rename(c.file)}></div>
                <div className="menu_button fa-solid fa-file-export" title={t('Export JSONL (right-click for TXT)')} onClick={() => exportChat(c.file, 'jsonl')} onContextMenu={e => (e.preventDefault(), exportChat(c.file, 'txt'))}></div>
                <div className="menu_button fa-solid fa-trash-can redWarningBG" title={t('Delete')} onClick={() => void remove(c.file)}></div>
              </div>
            </div>
          ))}
          {!shown.length ? <div className="mt-empty">{t('No chats.')}</div> : null}
        </div>
      </div>
    </Modal>
  );
}

function AuthorNote({ onClose }: { onClose: () => void }) {
  const session = useApp(s => s.session);
  const md = chatMetadata();
  const [prompt, setPrompt] = useState(String(md.note_prompt ?? ''));
  const [interval, setInterval_] = useState(Number(md.note_interval ?? 1));
  const [depth, setDepth] = useState(Number(md.note_depth ?? 4));
  const [position, setPosition] = useState(Number(md.note_position ?? 1));
  const [role, setRole] = useState(Number(md.note_role ?? 0));
  if (!session) {
    return (
      <Modal title={t('Author\'s Note')} onClose={onClose}>
        <div className="mt-empty">{t('Open a chat to edit its author\'s note. You can also set the defaults for new chats first.')}</div>
        <AuthorNoteDefaults open />
      </Modal>
    );
  }
  const save = () => {
    Object.assign(md, { note_prompt: prompt, note_interval: interval, note_depth: depth, note_position: position, note_role: role });
    session.touch();
    onClose();
  };
  return (
    <Modal title={t('Author\'s Note')} onClose={onClose} footer={<div className="menu_button" onClick={save}>{t('Save this chat\'s note')}</div>}>
      <div className="flex-container flexFlowColumn">
        <h4 className="margin0">{t('This chat\'s author\'s note')}</h4>
        <small className="mt-hint">{t('Inserts text into the prompt at the chosen position and frequency, for things like narrative style or plot reminders.')}</small>
        <textarea className="text_pole" aria-label={t('This chat\'s author\'s note')} rows={8} value={prompt} onChange={e => setPrompt(e.target.value)} />
        <Range label={t('Insertion frequency (0 = disabled)')} value={interval} min={0} max={100} onChange={setInterval_} />
        <Range label={t('Depth')} value={depth} min={0} max={100} onChange={setDepth} />
        <div className="range-block">
          <div className="range-block-title">{t('Position')}</div>
          <Select
            value={position}
            options={[
              { value: 0, label: t('After the main prompt') },
              { value: 1, label: t('In chat @ depth') },
              { value: 2, label: t('Before the main prompt') },
            ]}
            onChange={setPosition}
          />
        </div>
        <div className="range-block">
          <div className="range-block-title">{t('Role')}</div>
          <Select
            value={role}
            options={[
              { value: 0, label: t('System') },
              { value: 1, label: t('User') },
              { value: 2, label: 'AI' },
            ]}
            onChange={setRole}
          />
        </div>
        <hr />
        <AuthorNoteDefaults />
      </div>
    </Modal>
  );
}

export function Dialogs() {
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    const onOpen = (e: Event) => setOpen((e as CustomEvent).detail);
    window.addEventListener('mt-open', onOpen);
    return () => window.removeEventListener('mt-open', onOpen);
  }, []);
  const close = () => setOpen(null);
  if (open === 'chats') return isTemporaryChat() ? <TemporaryChatManager onClose={close} /> : <ChatManager onClose={close} />;
  if (open === 'authorNote') return <AuthorNote onClose={close} />;
  return null;
}
