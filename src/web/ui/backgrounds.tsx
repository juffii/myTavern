/** Backgrounds drawer (#Backgrounds): pick the global background or lock one to the chat. */
import { useEffect, useState } from 'react';
import { st, chatMetadata } from '../st/state';
import { applyBackground, bgUrl } from '../st/theme';
import { eventSource, event_types } from '../st/bus';
import { api } from '../api';
import { saveSettings, useApp } from '../store';
import { Select, useVersion } from './kit';

export function BackgroundsPanel() {
  useVersion();
  const session = useApp(s => s.session);
  const [list, setList] = useState<string[]>([]);
  const [filter, setFilter] = useState('');
  useEffect(() => {
    void api.backgrounds().then(setList).catch(() => setList([]));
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
        <h3 className="margin0 flex1">背景</h3>
        <Select
          value={s.background?.fitting ?? 'classic'}
          options={[
            { value: 'classic', label: '经典' },
            { value: 'cover', label: '覆盖' },
            { value: 'contain', label: '包含' },
            { value: 'stretch', label: '拉伸' },
            { value: 'center', label: '居中' },
          ]}
          onChange={v => void saveSettings({ background: { ...s.background, fitting: v } }).then(applyBackground)}
        />
      </div>
      <input className="text_pole" type="search" placeholder="筛选…" value={filter} onChange={e => setFilter(e.target.value)} />
      {locked ? (
        <div className="menu_button menu_button_icon" onClick={unlock}>
          <i className="fa-solid fa-lock-open"></i>
          <span>取消锁定本聊天的背景</span>
        </div>
      ) : null}
      <small className="mt-hint">单击设为全局背景；右键锁定到当前聊天。</small>
      <div id="bg_menu_content" className="mt-bg-grid">
        {shown.map(n => (
          <div
            key={n}
            className={`bg_example ${n === current ? 'selected-background' : ''} ${locked === bgUrl(n) ? 'locked' : ''}`}
            title={n}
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
