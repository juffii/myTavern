/** Backgrounds drawer (#Backgrounds): pick the global background or lock one to the chat. */
import { useEffect, useState, useSyncExternalStore } from 'react';
import { st, chatMetadata } from '../st/state';
import { applyBackground, bgUrl } from '../st/theme';
import { backgroundList, refreshBackgrounds, subscribeBackgrounds } from '../st/backgrounds';
import { eventSource, event_types } from '../st/bus';
import { saveSettings, useApp } from '../store';
import { Select, useVersion } from './kit';
import { t } from '../i18n';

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
  const shown = list.filter(n => n.toLowerCase().includes(filter.toLowerCase()));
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
        {shown.map(n => (
          <div
            key={n}
            className={`bg_example ${n === current ? 'selected-background' : ''} ${locked === bgUrl(n) ? 'locked' : ''}`}
            title={n}
            {...{ bgfile: n }}
            style={{ backgroundImage: `url("/thumbnail?type=bg&file=${encodeURIComponent(n)}")` }}
            onClick={() => void choose(n, false)}
            onContextMenu={e => {
              e.preventDefault();
              void choose(n, true);
            }}
          >
            <div className="BGSampleTitle">{n.replace(/\.[^.]+$/, '')}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
