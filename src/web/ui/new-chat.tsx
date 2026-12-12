/**
 * The middle of a chat that has no messages yet: what the card gives for it (core/st/new-chat.ts), under the
 * character's name. Rendered inside #chat through a host element, as the welcome screen is: the chat renderer
 * drops the host when it attaches a chat, and it is put back while the chat stays empty.
 */
import { useLayoutEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { newChatIntro } from '@core/st/new-chat';
import { useApp, isTemporaryChat, notify } from '../store';
import { extensionRecords, installExtension, onExtensionsChanged } from '../st/extensions';
import { currentLanguage, t } from '../i18n';

/** Tavern Helper, which runs the scripts cards carry (installed from Git, as in SillyTavern). */
const TAVERN_HELPER = { folder: 'JS-Slash-Runner', url: 'https://github.com/N0VI028/JS-Slash-Runner' };

/** The card has Tavern Helper scripts and no Tavern Helper runs them. */
function needsTavernHelper(extensions: any): boolean {
  const scripts = extensions?.tavern_helper?.scripts;
  if (!Array.isArray(scripts) || !scripts.some(s => typeof s?.content === 'string' && s.content.trim())) return false;
  return !extensionRecords().some(r => r.folder === TAVERN_HELPER.folder && r.status === 'active');
}

/** A prompt becomes the message being written: the user sends it, or changes it first. */
function writeAsMessage(text: string): void {
  const input = document.getElementById('send_textarea') as HTMLTextAreaElement | null;
  if (!input) return;
  input.value = text;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.focus();
}

export function NewChatIntro() {
  const session = useApp(s => s.session);
  const opening = useApp(s => s.opening);
  useApp(s => s.version);
  const [, extensionsChanged] = useState(0);
  const [installing, setInstalling] = useState(false);
  useLayoutEffect(() => onExtensionsChanged(() => extensionsChanged(n => n + 1)), []);
  const host = useMemo(() => {
    const el = document.createElement('div');
    el.id = 'mt-new-chat-host';
    return el;
  }, []);
  const extensions = session?.character?.data?.extensions;
  const intro = session && !opening && !isTemporaryChat(session) && session.messages.length === 0 ? newChatIntro(extensions, currentLanguage()) : null;
  useLayoutEffect(() => {
    const chat = document.getElementById('chat');
    if (intro && chat && host.parentElement !== chat) chat.appendChild(host);
    if (!intro) host.remove();
  });
  if (!intro || !session) return null;
  const install = async () => {
    setInstalling(true);
    notify('info', t('Cloning from Git, please wait…'), t('Install extension'));
    try {
      await installExtension(TAVERN_HELPER.url);
      // the card's scripts start with the page
      location.reload();
    } catch (err) {
      notify('error', (err as Error).message, t('Could not install the extension'));
      setInstalling(false);
    }
  };
  return createPortal(
    <div className="mt-new-chat">
      <h2>{session.character.name}</h2>
      {intro.text ? <p>{intro.text}</p> : null}
      {intro.prompts.length ? (
        <div className="mt-new-chat-prompts">
          {intro.prompts.map(prompt => (
            <button key={prompt} type="button" className="menu_button" onClick={() => writeAsMessage(prompt)}>{prompt}</button>
          ))}
        </div>
      ) : null}
      {needsTavernHelper(extensions) ? (
        <div className="mt-new-chat-needs" role="status">
          <span>{t('This character works through scripts that the Tavern Helper extension runs, and it is not installed.')}</span>
          <button type="button" className="menu_button" disabled={installing} onClick={() => void install()}>
            {installing ? <i className="fa-solid fa-spinner fa-spin" /> : null} {t('Install Tavern Helper')}
          </button>
        </div>
      ) : null}
    </div>,
    host,
  );
}
