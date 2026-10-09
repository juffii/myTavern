/** Modal dialogs opened from the options menu: chat file manager and the chat's author's note. */
import { useEffect, useState } from 'react';
import { parseChatJsonl, serializeChatJsonl, newChatFileName } from '@core/st/chat';
import { st, chatMetadata } from '../st/state';
import { download } from '../st/util';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { api } from '../api';
import { useApp, openChat, openGroupChat, openTemporaryChat, isTemporaryChat, newChat, deleteChat, renameChat, notify } from '../store';
import { Modal, Range, Select } from './kit';
import { AuthorNoteDefaults } from './author-note-defaults';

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
        || chat.messages.some(m => !m || typeof m.mes !== 'string' || typeof m.name !== 'string')) throw new Error('无效的聊天 JSONL 文件');
      await openTemporaryChat(chat);
      onClose();
    } catch (err) { notify('error', (err as Error).message, '导入失败'); }
  };
  return (
    <Modal title="临时聊天" onClose={onClose}>
      <p>临时聊天不会自动保存，离开或刷新页面后会清空。可以导出当前记录，之后导入 JSONL 文件继续临时对话。</p>
      <div className="flex-container">
        <button className="menu_button menu_button_icon" onClick={() => exportChat('jsonl')}><i className="fa-solid fa-file-export"></i><span>导出 JSONL</span></button>
        <button className="menu_button menu_button_icon" onClick={() => exportChat('txt')}><i className="fa-solid fa-file-lines"></i><span>导出 TXT</span></button>
        <label className="menu_button menu_button_icon"><i className="fa-solid fa-file-import"></i><span>导入 JSONL</span>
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
  const avatar = st.character?.avatar;
  const groupId = st.groupId;
  useEffect(() => {
    if (groupId) void api.groupChats(groupId).then(list => useApp.setState({ chats: list }));
    else if (avatar) void api.chats(avatar).then(list => useApp.setState({ chats: list }));
  }, [avatar, groupId]);
  if (!avatar && !groupId) {
    return (
      <Modal title="聊天文件" onClose={onClose}>
        <div className="mt-empty">先选择一个角色。</div>
      </Modal>
    );
  }
  const shown = [...chats].sort((a, b) => b.lastDate - a.lastDate).filter(c => !query || c.file.toLowerCase().includes(query.toLowerCase()) || c.lastMessage?.toLowerCase().includes(query.toLowerCase()));
  const rename = async (file: string) => {
    const name = await callGenericPopup('新的聊天文件名：', POPUP_TYPE.INPUT, file);
    if (!name || typeof name !== 'string' || name === file) return;
    try {
      await renameChat(file, name);
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const remove = async (file: string) => {
    if ((await callGenericPopup(`删除聊天「${file}」？此操作不可撤销。`, POPUP_TYPE.CONFIRM)) !== POPUP_RESULT.AFFIRMATIVE) return;
    await deleteChat(file);
  };
  const exportChat = (file: string, format: 'jsonl' | 'txt') => {
    const a = document.createElement('a');
    a.href = groupId ? api.groupChatExportUrl(groupId, file, format) : api.chatExportUrl(avatar!, file, format);
    a.download = `${file}.${format}`;
    a.click();
  };
  return (
    <Modal title={`${groupId ? st.groups.find(g => g.id === groupId)?.name : st.character?.name} 的聊天文件`} wide onClose={onClose}>
      <div className="flex-container flexFlowColumn">
        <div className="flex-container alignItemsCenter">
          <input className="text_pole flex1" type="search" placeholder="搜索…" value={query} onChange={e => setQuery(e.target.value)} />
          <div className="menu_button menu_button_icon" onClick={() => void newChat().then(onClose)}>
            <i className="fa-solid fa-plus"></i>
            <span>新聊天</span>
          </div>
        </div>
        <div id="select_chat_div">
          {shown.map(c => (
            <div key={c.file} className={`select_chat_block_wrapper ${session?.file === c.file ? 'mt-active' : ''}`}>
              <div className="select_chat_block" onClick={() => void (groupId ? openGroupChat(groupId, c.file) : openChat(avatar!, c.file)).then(onClose)}>
                <div className="avatar">
                  <img src={api.avatarUrl(avatar || '')} alt="" />
                </div>
                <div className="flex-container flexFlowColumn flexNoGap flex1">
                  <div className="select_chat_block_filename">
                    {c.file} {session?.file === c.file ? <small className="mt-ok">（当前）</small> : null}
                  </div>
                  <small className="chat_messages_num">
                    {c.messageCount} 条消息 · {c.lastDate ? new Date(c.lastDate).toLocaleString() : ''} · {(c.size / 1024).toFixed(1)} KB
                  </small>
                  <div className="select_chat_block_mes">{(c.lastMessage ?? '').slice(0, 160)}</div>
                </div>
              </div>
              <div className="flex-container flexFlowColumn mt-chat-actions">
                <div className="menu_button fa-solid fa-pencil" title="重命名" onClick={() => void rename(c.file)}></div>
                <div className="menu_button fa-solid fa-file-export" title="导出 JSONL（右键导出 TXT）" onClick={() => exportChat(c.file, 'jsonl')} onContextMenu={e => (e.preventDefault(), exportChat(c.file, 'txt'))}></div>
                <div className="menu_button fa-solid fa-trash-can redWarningBG" title="删除" onClick={() => void remove(c.file)}></div>
              </div>
            </div>
          ))}
          {!shown.length ? <div className="mt-empty">没有聊天记录。</div> : null}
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
      <Modal title="作者注释" onClose={onClose}>
        <div className="mt-empty">打开聊天后可以编辑本聊天的作者注释。也可以先设置新聊天的默认值。</div>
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
    <Modal title="作者注释" onClose={onClose} footer={<div className="menu_button" onClick={save}>保存本聊天注释</div>}>
      <div className="flex-container flexFlowColumn">
        <h4 className="margin0">本聊天的作者注释</h4>
        <small className="mt-hint">按指定位置和频率向提示词插入文字，可用于叙事风格、剧情提醒等要求。</small>
        <textarea className="text_pole" aria-label="本聊天的作者注释" rows={8} value={prompt} onChange={e => setPrompt(e.target.value)} />
        <Range label="插入频率（0 = 禁用）" value={interval} min={0} max={100} onChange={setInterval_} />
        <Range label="深度" value={depth} min={0} max={100} onChange={setDepth} />
        <div className="range-block">
          <div className="range-block-title">位置</div>
          <Select
            value={position}
            options={[
              { value: 0, label: '主提示词之后' },
              { value: 1, label: '聊天中 @深度' },
              { value: 2, label: '主提示词之前' },
            ]}
            onChange={setPosition}
          />
        </div>
        <div className="range-block">
          <div className="range-block-title">角色</div>
          <Select
            value={role}
            options={[
              { value: 0, label: '系统' },
              { value: 1, label: '用户' },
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
