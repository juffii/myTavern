/** Tavern Helper audio (BGM / ambient) with plain HTMLAudioElements. */
import { st, extensionSettings } from '../state';

type AudioType = 'bgm' | 'ambient';
interface AudioItem {
  title: string;
  url: string;
}

const players: Record<AudioType, HTMLAudioElement> = { bgm: new Audio(), ambient: new Audio() };
const lists: Record<AudioType, AudioItem[]> = { bgm: [], ambient: [] };
const current: Record<AudioType, number> = { bgm: -1, ambient: -1 };

function cfg(type: AudioType) {
  const th = (extensionSettings().tavern_helper ??= {});
  th.audio ??= { enabled: true, bgm: { enabled: true, mode: 'repeat_all', muted: false, volume: 50 }, ambient: { enabled: true, mode: 'play_one_and_stop', muted: false, volume: 50 } };
  return th.audio[type] as { enabled: boolean; mode: string; muted: boolean; volume: number };
}

function apply(type: AudioType) {
  const c = cfg(type);
  const p = players[type];
  p.volume = Math.max(0, Math.min(1, c.volume / 100));
  p.muted = c.muted;
  p.loop = c.mode === 'repeat_one';
}

const audioListeners = new Set<() => void>();
function audioChanged(): void {
  for (const fn of audioListeners) fn();
}

/** Re-render hook for the toolbox player. */
export function subscribeAudio(fn: () => void): () => void {
  audioListeners.add(fn);
  return () => audioListeners.delete(fn);
}

export function audioState(type: AudioType): { playing: boolean; url: string; progress: number } {
  const p = players[type];
  return { playing: !p.paused, url: lists[type][current[type]]?.url ?? '', progress: p.duration ? (p.currentTime / p.duration) * 100 : 0 };
}

export function seekAudio(type: AudioType, percent: number): void {
  const p = players[type];
  if (p.duration) p.currentTime = (p.duration * percent) / 100;
}

/** TH's master switch (工具 → 播放器). */
export function audioMasterEnabled(): boolean {
  return (extensionSettings().tavern_helper?.audio?.enabled ?? true) !== false;
}

export function setAudioMasterEnabled(enabled: boolean): void {
  cfg('bgm');
  extensionSettings().tavern_helper.audio.enabled = enabled;
  if (!enabled) for (const type of ['bgm', 'ambient'] as AudioType[]) players[type].pause();
  void st.saveSettings({ extensionSettings: extensionSettings() });
  audioChanged();
}

for (const type of ['bgm', 'ambient'] as AudioType[]) {
  for (const e of ['play', 'pause', 'timeupdate', 'loadedmetadata', 'emptied']) players[type].addEventListener(e, audioChanged);
  players[type].addEventListener('ended', () => {
    const mode = cfg(type).mode;
    const list = lists[type];
    if (!list.length || mode === 'play_one_and_stop' || mode === 'repeat_one') return;
    const next = mode === 'random' || mode === 'shuffle' ? Math.floor(Math.random() * list.length) : (current[type] + 1) % list.length;
    if (mode === 'play_all_and_stop' && next === 0) return;
    void playIndex(type, next);
  });
}

async function playIndex(type: AudioType, i: number) {
  const item = lists[type][i];
  if (!item || !cfg(type).enabled || !audioMasterEnabled()) return;
  current[type] = i;
  apply(type);
  players[type].src = item.url;
  try {
    await players[type].play();
  } catch (e) {
    console.warn('[myTavern] audio play failed', e);
  }
}

export function playAudio(type: AudioType, audio?: AudioItem | string): void {
  if (audio) {
    const item = typeof audio === 'string' ? { title: audio, url: audio } : audio;
    let i = lists[type].findIndex(x => x.url === item.url);
    if (i === -1) {
      lists[type].push(item);
      i = lists[type].length - 1;
    }
    void playIndex(type, i);
  } else if (players[type].src) void players[type].play();
  else if (lists[type].length) void playIndex(type, 0);
}

export function pauseAudio(type: AudioType): void {
  players[type].pause();
}

export function getAudioList(type: AudioType): AudioItem[] {
  return lists[type].map(x => ({ ...x }));
}

export function replaceAudioList(type: AudioType, list: AudioItem[]): void {
  lists[type] = list.map(x => ({ title: x.title ?? x.url, url: x.url }));
  audioChanged();
}

export function appendAudioList(type: AudioType, list: AudioItem[]): void {
  for (const x of list) if (!lists[type].some(y => y.url === x.url)) lists[type].push({ title: x.title ?? x.url, url: x.url });
  audioChanged();
}

export function getAudioSettings(type: AudioType) {
  return { ...cfg(type) };
}

export function setAudioSettings(type: AudioType, settings: Partial<ReturnType<typeof cfg>>): void {
  Object.assign(cfg(type), settings);
  apply(type);
  if (settings.enabled === false) players[type].pause();
  audioChanged();
  void st.saveSettings({ extensionSettings: extensionSettings() });
}

export function getCurrentAudio(type: AudioType): AudioItem | null {
  return lists[type][current[type]] ?? null;
}

// legacy slash-style helpers
export const audioEnable = ({ type = 'bgm', state = 'true' }: { type?: AudioType; state?: string } = {}) => setAudioSettings(type, { enabled: state !== 'false' });
export const audioMode = ({ type = 'bgm', mode = 'repeat_all' }: { type?: AudioType; mode?: string } = {}) => setAudioSettings(type, { mode });
export const audioPlay = ({ type = 'bgm', play = 'true' }: { type?: AudioType; play?: string } = {}) => (play === 'false' ? pauseAudio(type) : playAudio(type));
export const audioSelect = ({ type = 'bgm' }: { type?: AudioType } = {}, url = '') => playAudio(type, url);
export const audioImport = ({ type = 'bgm', play = 'true' }: { type?: AudioType; play?: string } = {}, urls = '') => {
  const items = String(urls)
    .split(',')
    .map(u => u.trim())
    .filter(Boolean)
    .map(url => ({ title: url.split('/').pop() ?? url, url }));
  appendAudioList(type, items);
  if (play !== 'false' && items.length) playAudio(type, items[0]);
};

export function stopAllAudio(): void {
  for (const type of ['bgm', 'ambient'] as AudioType[]) {
    players[type].pause();
    players[type].removeAttribute('src');
    lists[type] = [];
    current[type] = -1;
  }
  audioChanged();
}
