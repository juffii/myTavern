/**
 * Backgrounds drawer (#Backgrounds): pick the global background or lock one to the chat, and ST's
 * gallery actions: Add Background (upload), and each picture's lock / unlock, rename and delete buttons.
 */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { st, chatMetadata } from '../st/state';
import { applyBackground, bgUrl } from '../st/theme';
import { backgroundList, refreshBackgrounds, subscribeBackgrounds } from '../st/backgrounds';
import { eventSource, event_types } from '../st/bus';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { notify, saveSettings, useApp } from '../store';
import { Select, useVersion } from './kit';
import { t } from '../i18n';

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), cache: 'no-cache' });

/** ST flashHighlight: the new or renamed picture, scrolled to. */
function highlight(name: string): void {
  const el = document.querySelector<HTMLElement>(`#bg_menu_content .bg_example[bgfile="${CSS.escape(name)}"]`);
  if (!el) return;
  el.scrollIntoView({ block: 'nearest' });
  el.classList.add('flash', 'animated');
  setTimeout(() => el.classList.remove('flash', 'animated'), 1000);
}

export function BackgroundsPanel() {
  useVersion();
  const session = useApp(s => s.session);
  const list = useSyncExternalStore(subscribeBackgrounds, backgroundList);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    void refreshBackgrounds();
  }, []);
  const s = st.settings;
  if (!s) return null;
  const current = s.background?.name ?? '';
  const locked = chatMetadata().custom_background as string | undefined;
  const shown = list.filter(n => n.toLowerCase().includes(filter.toLowerCase()));
  const choose = async (name: string, lock: boolean) => {
    if (lock && session) {
      chatMetadata().custom_background = bgUrl(name);
      session.touch();
    } else {
      await saveSettings({ background: { ...s.background, name } });
    }
    applyBackground();
    await eventSource.emit(event_types.FORCE_SET_BACKGROUND, { url: bgUrl(name), path: name });
  };
  const unlock = () => {
    delete chatMetadata().custom_background;
    session?.touch();
    applyBackground();
  };
  // ST onBackgroundUploadSelected / uploadBackground: each file becomes the global background in turn
  const upload = async (files: File[]) => {
    for (const file of files) {
      if (!file.size) continue;
      const form = new FormData();
      form.append('avatar', file);
      const response = await fetch('/api/backgrounds/upload', { method: 'POST', body: form, cache: 'no-cache' });
      if (!response.ok) {
        notify('error', `${file.name}: ${t('Failed to upload background')}`);
        continue;
      }
      const name = await response.text();
      await saveSettings({ background: { ...s.background, name } });
      applyBackground();
      await refreshBackgrounds();
      highlight(name);
    }
  };
  // ST onRenameBackgroundClick: a new name, same extension
  const rename = async (name: string) => {
    const ext = name.split('.').pop();
    const base = name.replace(`.${ext}`, '');
    const next = await callGenericPopup(t('Enter new background name:'), POPUP_TYPE.INPUT, base);
    if (!next || typeof next !== 'string' || next === base) return;
    const renamed = `${next}.${ext}`;
    if (!(await post('/api/backgrounds/rename', { old_bg: name, new_bg: renamed })).ok) return notify('warning', t('Failed to rename background'));
    // the global background follows its file
    if (current === name) {
      await saveSettings({ background: { ...s.background, name: renamed } });
      applyBackground();
    }
    await refreshBackgrounds();
    highlight(renamed);
  };
  // ST onDeleteBackgroundClick: the picture next to it takes the place of a deleted current one
  const remove = async (name: string, index: number) => {
    if (!(await callGenericPopup(t('Delete the background?'), POPUP_TYPE.CONFIRM))) return;
    if (!(await post('/api/backgrounds/delete', { bg: name })).ok) return notify('warning', t('Failed to delete background'));
    const neighbour = shown[index + 1] ?? shown[index - 1];
    if (locked === bgUrl(name)) unlock();
    if (current === name) {
      if (neighbour) await choose(neighbour, false);
      else {
        await saveSettings({ background: { ...s.background, name: '' } });
        applyBackground();
      }
    }
    await refreshBackgrounds();
  };
  const button = (action: string, icon: string, title: string, run: () => void) => (
    <div data-action={action} className={`jg-button jg-${action} fa-solid ${icon} fa-fw pointer`} title={t(title)} onClick={e => { e.stopPropagation(); run(); }}></div>
  );
  return (
    <div className="flex-container flexFlowColumn">
      <div className="flex-container alignItemsCenter">
        <h3 className="margin0 flex1">{t('Backgrounds')}</h3>
        <Select
          value={s.background?.fitting ?? 'classic'}
          options={[
            { value: 'classic', label: t('Classic') },
            { value: 'cover', label: t('Cover') },
            { value: 'contain', label: t('Contain') },
            { value: 'stretch', label: t('Stretch') },
            { value: 'center', label: t('Center') },
          ]}
          onChange={v => void saveSettings({ background: { ...s.background, fitting: v } }).then(applyBackground)}
        />
        <label id="add_background_button_top" className="menu_button menu_button_icon" title={t('Add a new background')}>
          <i className="fa-solid fa-upload"></i>
          <span>{t('Add Background')}</span>
          <input type="file" id="add_bg_button" name="avatar" accept="image/*,video/*" multiple hidden onChange={e => { const files = [...(e.currentTarget.files ?? [])]; e.currentTarget.value = ''; void upload(files); }} />
        </label>
      </div>
      <input className="text_pole" type="search" placeholder={t('Filter…')} value={filter} onChange={e => setFilter(e.target.value)} />
      {locked ? (
        <div className="menu_button menu_button_icon" onClick={unlock}>
          <i className="fa-solid fa-lock-open"></i>
          <span>{t('Unlock this chat\'s background')}</span>
        </div>
      ) : null}
      <small className="mt-hint">{t('Click to set the global background; right-click to lock it to the current chat.')}</small>
      <div id="bg_menu_content" className="mt-bg-grid">
        {shown.map((n, i) => (
          <div
            key={n}
            className={`bg_example ${n === current ? 'selected-background' : ''} ${locked === bgUrl(n) ? 'locked locked-background' : ''}`}
            title={n}
            {...{ bgfile: n }}
            style={{ backgroundImage: `url("/thumbnail?type=bg&file=${encodeURIComponent(n)}")` }}
            onClick={() => void choose(n, false)}
            onContextMenu={e => {
              e.preventDefault();
              void choose(n, true);
            }}
          >
            <div className="jg-menu">
              {session ? button('lock', 'fa-lock', 'Lock', () => void choose(n, true)) : null}
              {session ? button('unlock', 'fa-lock-open', 'Unlock', unlock) : null}
              {button('edit', 'fa-pen-to-square', 'Rename Background', () => void rename(n))}
              {button('delete', 'fa-trash-can', 'Delete Background', () => void remove(n, i))}
            </div>
            <div className="BGSampleTitle">{n.replace(/\.[^.]+$/, '')}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
