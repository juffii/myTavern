/**
 * ST welcome screen (welcome-screen.js / welcomePanel.html): shown in #chat while no chat is open —
 * recent chats of all characters (pin / rename / delete, collapsed list, settings), the welcome
 * assistant's greeting and the WELCOME_PROMPT shortcuts.
 */
import { accountStorage } from '../st/account-storage';
import { useEffect, useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChatSummary } from '@core/st/types';
import { api } from '../api';
import { t } from '../i18n';
import { messageFormatting } from '../st/format';
import { callGenericPopup, Popup, POPUP_TYPE } from '../st/popup';
import { useApp, openChat, openTemporaryChat, isTemporaryChat, notify } from '../store';
import { openDrawerById } from './shell';
import { useLocalStorage } from './kit';

type RecentChat = ChatSummary & { avatar: string };
interface RecentSettings {
  maxDisplayed: number;
  collapsedDisplayed: number;
}

/** ST welcome-screen.js: the welcome page assistant (accountStorage `assistant`). */
export const ASSISTANT_KEY = 'assistant';
export const DEFAULT_ASSISTANT = 'default_Assistant.png';
export function welcomeAssistant(): string {
  try {
    return accountStorage.getItem(ASSISTANT_KEY) ?? DEFAULT_ASSISTANT;
  } catch {
    return DEFAULT_ASSISTANT;
  }
}

/** The list as last read: the panel shows it at once when a chat is closed, and the server's answer replaces it. */
let lastRecent: RecentChat[] | null = null;

const pinKey = (c: { avatar: string; file: string }) => `char_${c.avatar}_${c.file}`;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(2)}KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)}MB`;
}

async function recentChatsSettings(current: RecentSettings): Promise<RecentSettings | null> {
  const inputs = [
    { id: 'maxRecentChats', type: 'number' as const, label: t('Max recent chats'), tooltip: '1 - 1000', defaultState: String(current.maxDisplayed), min: 1, max: 1000, step: 1 },
    { id: 'collapsedRecentChats', type: 'number' as const, label: t('Collapsed recent chats'), tooltip: '1 - 1000', defaultState: String(current.collapsedDisplayed), min: 1, max: 1000, step: 1 },
  ];
  const popup = new Popup(t('Recent Chats Settings'), POPUP_TYPE.CONFIRM, null, { okButton: t('Save'), cancelButton: t('Cancel'), customInputs: inputs });
  if (!(await popup.show())) return null;
  const read = (id: string, def: number) => Math.min(1000, Math.max(1, parseInt(String(popup.inputResults?.get(id) ?? '')) || def));
  const max = read('maxRecentChats', 15);
  return { maxDisplayed: max, collapsedDisplayed: Math.min(max, read('collapsedRecentChats', 3)) };
}

function RecentChatRow({ chat, name, pinned, hidden, onOpen, onPin, onRename, onDelete }: { chat: RecentChat; name: string; pinned: boolean; hidden: boolean; onOpen: () => void; onPin: () => void; onRename: () => void; onDelete: () => void }) {
  const date = new Date(chat.lastDate);
  const stop = (fn: () => void) => (e: React.MouseEvent) => {
    e.stopPropagation();
    fn();
  };
  return (
    <div className={`recentChat ${hidden ? 'hidden' : ''}`} data-file={chat.file} data-avatar={chat.avatar} onClick={onOpen}>
      {pinned ? (
        <div className="recentChatPinned">
          <i className="fa-solid fa-thumbtack fa-fw fa-xs" title={t('Pinned chat')}></i>
        </div>
      ) : null}
      <div className="avatar" title={`[Character] ${name}\nFile: ${chat.avatar}`}>
        <img src={api.avatarUrl(chat.avatar)} alt={name} />
      </div>
      <div className="recentChatInfo">
        <div className="chatNameContainer">
          <div className="chatName" title={`${chat.file}.jsonl`}>
            <strong className="characterName">{name}</strong>
            <span>&ndash;</span>
            <span>{chat.file}</span>
          </div>
          <small className="chatDate" title={date.toLocaleString()}>
            {date.toLocaleDateString()}
          </small>
          <div className="chatActions">
            <button className={`menu_button menu_button_icon pinChat ${pinned ? 'active' : ''}`} title={t('Pin chat')} onClick={stop(onPin)}>
              <i className="fa-solid fa-thumbtack fa-fw"></i>
            </button>
            <button className="menu_button menu_button_icon renameChat" title={t('Rename chat')} onClick={stop(onRename)}>
              <i className="fa-solid fa-pen-to-square fa-fw"></i>
            </button>
            <button className="menu_button menu_button_icon deleteChat" title={t('Delete chat')} onClick={stop(onDelete)}>
              <i className="fa-solid fa-trash fa-fw"></i>
            </button>
          </div>
        </div>
        <div className="chatMessageContainer">
          <div className="chatMessage" title={chat.lastMessage}>
            {chat.lastMessage}
          </div>
          <div className="chatStats">
            <div className="counterBlock">
              <i className="fa-solid fa-comment fa-xs"></i>
              <small>{chat.messageCount}</small>
            </div>
            <small className="fileSize">{formatSize(chat.size)}</small>
          </div>
        </div>
      </div>
    </div>
  );
}

function WelcomePanel() {
  const characters = useApp(s => s.characters);
  const [settings, setSettings] = useLocalStorage<RecentSettings>('mytavern:recentChatsSettings', { maxDisplayed: 15, collapsedDisplayed: 3 });
  const [pins, setPins] = useLocalStorage<Record<string, { avatar: string; file: string }>>('mytavern:pinnedChats', {});
  const [recentHidden, setRecentHidden] = useLocalStorage('mytavern:welcomeRecentHidden', false);
  const [expanded, setExpanded] = useState(false);
  // null until the first answer: "No recent chats" is something the server said, not what shows while it is asked
  const [chats, setChats] = useState<RecentChat[] | null>(lastRecent);
  const [tick, setTick] = useState(0);
  const reload = () => setTick(x => x + 1);

  useEffect(() => {
    let alive = true;
    void api
      .recentChats(settings.maxDisplayed)
      .then(list => {
        lastRecent = list;
        if (alive) setChats(list);
      })
      .catch(() => alive && setChats(shown => shown ?? []));
    return () => {
      alive = false;
    };
  }, [settings.maxDisplayed, tick, characters]);

  const names = useMemo(() => new Map(characters.map(c => [c.avatar, c.name])), [characters]);
  const list = useMemo(() => {
    const all = (chats ?? []).filter(c => names.has(c.avatar));
    const pinned = all.filter(c => pinKey(c) in pins);
    const rest = all.filter(c => !(pinKey(c) in pins));
    return [...pinned, ...rest].slice(0, Math.max(settings.maxDisplayed, pinned.length));
  }, [chats, pins, names, settings.maxDisplayed]);
  const more = list.length > settings.collapsedDisplayed;

  const togglePin = (c: RecentChat) => {
    const next = { ...pins };
    if (pinKey(c) in next) delete next[pinKey(c)];
    else next[pinKey(c)] = { avatar: c.avatar, file: c.file };
    setPins(next);
  };
  const rename = async (c: RecentChat) => {
    const html = `<h3>${t('chat_rename_1', 'Enter the new name for the chat:')}</h3><small><span>${t('chat_rename_2', '!!Using an existing filename will produce an error!!')}</span><br><span>${t('chat_rename_3', 'This will break the link between checkpoint chats.')}</span><br><span>${t('chat_rename_4', "No need to add '.jsonl' at the end.")}</span><br></small>`;
    const name = await callGenericPopup(html, POPUP_TYPE.INPUT, c.file);
    if (!name || typeof name !== 'string' || name === c.file) return;
    try {
      const r = await api.renameChat(c.avatar, c.file, name);
      if (pinKey(c) in pins) {
        const next = { ...pins };
        delete next[pinKey(c)];
        next[pinKey({ avatar: c.avatar, file: r.file })] = { avatar: c.avatar, file: r.file };
        setPins(next);
      }
      notify('success', t('Chat renamed.'));
      reload();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const remove = async (c: RecentChat) => {
    if (!(await callGenericPopup(t('Delete the Chat File?'), POPUP_TYPE.CONFIRM))) return;
    try {
      await api.deleteChat(c.avatar, c.file);
      notify('success', t('Chat deleted.'));
      reload();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const editSettings = async () => {
    const next = await recentChatsSettings(settings);
    if (next) setSettings(next);
  };

  return (
    <div className={`welcomePanel ${recentHidden ? 'recentHidden' : ''}`}>
      <div className="welcomeHeaderTitle">
        <img src="/img/logo.png" alt={t('SillyTavern Logo')} className="welcomeHeaderLogo" />
        <span className="welcomeHeaderVersionDisplay">myTavern {__MYTAVERN_VERSION__}</span>
        <div className="mes_button showRecentChats" title={t('Show recent chats')} onClick={() => setRecentHidden(false)}>
          <i className="fa-solid fa-circle-chevron-down fa-fw fa-lg"></i>
        </div>
        <div className="mes_button recentChatsSettings" title={t('Recent chats settings')} onClick={() => void editSettings()}>
          <i className="fa-solid fa-gear fa-fw fa-lg"></i>
        </div>
        <div className="mes_button hideRecentChats" title={t('Hide recent chats')} onClick={() => setRecentHidden(true)}>
          <i className="fa-solid fa-circle-xmark fa-fw fa-lg"></i>
        </div>
      </div>
      <div className="welcomeHeader">
        <div className="recentChatsTitle">{t('Recent Chats')}</div>
        <div className="welcomeShortcuts">
          <a className="menu_button menu_button_icon" target="_blank" rel="noreferrer" href="https://docs.sillytavern.app/">
            <i className="fa-solid fa-question-circle"></i>
            <span>{t('Docs')}</span>
          </a>
          <a className="menu_button menu_button_icon" target="_blank" rel="noreferrer" href="https://github.com/SillyTavern/SillyTavern">
            <i className="fa-brands fa-github"></i>
            <span>{t('GitHub')}</span>
          </a>
          <a className="menu_button menu_button_icon" target="_blank" rel="noreferrer" href="https://discord.gg/sillytavern">
            <i className="fa-brands fa-discord"></i>
            <span>{t('Discord')}</span>
          </a>
        </div>
      </div>
      <div className="welcomeRecent">
        <div className="recentChatList">
          {chats && !list.length ? (
            <div className="noRecentChat">
              <i className="fa-solid fa-comment-dots"></i>
              <span>{t('No recent chats')}</span>
            </div>
          ) : null}
          {list.map((c, i) => (
            <RecentChatRow
              key={`${c.avatar}/${c.file}`}
              chat={c}
              name={names.get(c.avatar) ?? c.avatar}
              pinned={pinKey(c) in pins}
              hidden={!expanded && i >= settings.collapsedDisplayed}
              onOpen={() => void openChat(c.avatar, c.file)}
              onPin={() => togglePin(c)}
              onRename={() => void rename(c)}
              onDelete={() => void remove(c)}
            />
          ))}
          {more ? (
            <button className={`menu_button menu_button_icon showMoreChats ${expanded ? 'rotated' : ''}`} title={expanded ? t('Show less recent chats') : t('Show more recent chats')} onClick={() => setExpanded(!expanded)}>
              <small className="fa-solid fa-chevron-down fa-fw fa-1x"></small>
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** ST sendAssistantMessage + sendWelcomePrompt, in ST's message markup. */
function AssistantMessages() {
  const characters = useApp(s => s.characters);
  const avatar = welcomeAssistant();
  const assistant = characters.find(c => c.avatar === avatar);
  const [greeting, setGreeting] = useState('');
  const now = useMemo(() => new Date().toLocaleString(), []);
  useEffect(() => {
    let alive = true;
    const fallback = `${t("If you're connected to an API, try asking me something!")}\n***\n${t('**Hint:** Set any character as your welcome page assistant from their "More..." menu.')}`;
    if (!assistant) setGreeting(fallback);
    else
      void api
        .character(assistant.avatar)
        .then(c => alive && setGreeting(c.data.first_mes || fallback))
        .catch(() => alive && setGreeting(fallback));
    return () => {
      alive = false;
    };
  }, [assistant?.avatar]);
  const open = (id: string) => (e: React.MouseEvent) => {
    e.stopPropagation();
    openDrawerById(id);
  };
  const name = assistant?.name ?? 'Assistant';
  const attrs = (extra: Record<string, string>) => extra;
  return (
    <>
      <div className="mes" {...attrs({ type: 'assistant_message', is_user: 'false', is_system: 'false', ch_name: name })}>
        <div className="mesAvatarWrapper">
          <div className="avatar">
            <img src={assistant ? api.avatarUrl(assistant.avatar) : '/img/five.png'} alt="" />
          </div>
        </div>
        <div className="mes_block">
          <div className="ch_name flex-container justifySpaceBetween">
            <div className="flex-container flex1 alignitemscenter">
              <div className="flex-container alignItemsBaseline">
                <span className="name_text">{name}</span>
                <small className="timestamp">{now}</small>
              </div>
            </div>
          </div>
          <div className="mes_text" dangerouslySetInnerHTML={{ __html: messageFormatting(greeting, name, false, false, -1) }}></div>
        </div>
      </div>
      <div className="mes smallSysMes" {...attrs({ is_user: 'false', is_system: 'true', ch_name: 'SillyTavern System' })}>
        <div className="mesAvatarWrapper"></div>
        <div className="mes_block">
          <div className="ch_name"></div>
          <div className="mes_text">
            <div className="flex-container justifyCenter">
              <button id="mt-start-temp-chat" className="menu_button menu_button_icon inline-flex" onClick={() => void openTemporaryChat().catch(err => notify('error', err.message))}>
                <i className="fa-solid fa-comment-dots"></i>
                <span>{t('Temporary Chat')}</span>
              </button>
              <button className="menu_button menu_button_icon drawer-opener inline-flex" onClick={open('rm_api_block')}>
                <i className="fa-solid fa-plug"></i>
                <span>{t('API Connections')}</span>
              </button>
              <button className="menu_button menu_button_icon drawer-opener inline-flex" onClick={open('right-nav-panel')}>
                <i className="fa-solid fa-address-card"></i>
                <span>{t('Character Management')}</span>
              </button>
              <button className="menu_button menu_button_icon drawer-opener inline-flex" onClick={open('rm_extensions_block')}>
                <i className="fa-solid fa-cubes"></i>
                <span>{t('Extensions')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export function TemporaryChatStatus() {
  const session = useApp(s => s.session);
  if (!isTemporaryChat(session)) return null;
  return createPortal(
    <div className="mt-temp-chat-status" role="status">
      <i className="fa-solid fa-comment-dots" aria-hidden="true"></i>
      <span><strong>{t('Temporary Chat')}</strong> · {t('A chat with the Assistant that isn\'t saved; cleared when you leave or reload.')}</span>
      <button className="menu_button" onClick={() => window.dispatchEvent(new CustomEvent('mt-open', { detail: 'chats' }))}>{t('Export / import')}</button>
    </div>,
    document.getElementById('mt-chat-status')!,
  );
}

/**
 * Rendered inside #chat (where ST puts its welcome messages) through a host element that the chat
 * renderer drops when it attaches a chat; it is put back whenever no chat is open.
 */
export function Welcome() {
  const session = useApp(s => s.session);
  const opening = useApp(s => s.opening);
  useApp(s => s.version);
  const host = useMemo(() => {
    const el = document.createElement('div');
    el.id = 'mt-welcome-host';
    return el;
  }, []);
  const show = !session;
  useLayoutEffect(() => {
    const chat = document.getElementById('chat');
    if (show && chat && host.parentElement !== chat) chat.appendChild(host);
    if (!show) host.remove();
  });
  if (!show) return null;
  return createPortal(
    // a large card takes a while over a remote link: the empty chat must not look frozen
    opening ? <div className="mt-chat-opening" role="status"><i className="fa-solid fa-spinner fa-spin" />{t('Opening the chat…')}</div> : (
      <>
        <WelcomePanel />
        <AssistantMessages />
      </>
    ),
    host,
  );
}
