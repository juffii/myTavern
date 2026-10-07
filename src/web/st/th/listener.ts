/**
 * Tavern Helper "实时监听" (panel/developer/listener.ts): connects to the script template's dev
 * server over socket.io and reloads script / message iframes when it reports a rebuild.
 */
import { debounce } from 'lodash-es';
import { thSettings, runtime } from './scripts';
import { renderAllFrontends } from '../frames';

const SOCKET_IO = 'https://testingcf.jsdelivr.net/npm/socket.io-client/dist/socket.io.min.js';

let socket: any = null;
let connected = false;
let loading: Promise<any> | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function changed(): void {
  for (const fn of listeners) fn();
}

function loadIo(): Promise<any> {
  const w = window as any;
  if (w.io) return Promise.resolve(w.io);
  loading ??= new Promise((resolve, reject) => {
    const el = document.createElement('script');
    el.src = SOCKET_IO;
    el.onload = () => resolve(w.io);
    el.onerror = () => {
      loading = null;
      reject(new Error('加载 socket.io 客户端失败'));
    };
    document.head.appendChild(el);
  });
  return loading;
}

export const liveListener = {
  connected: () => connected,
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
  /** (Re)connect according to `tavern_helper.listener`. */
  async sync(): Promise<void> {
    const gen = ++generation;
    if (socket) {
      socket.close();
      socket = null;
    }
    connected = false;
    changed();
    const cfg = thSettings().listener;
    if (!cfg.enabled) return;
    let io: any;
    try {
      io = await loadIo();
    } catch (err) {
      (window as any).toastr?.error((err as Error).message, '[酒馆助手]实时监听');
      return;
    }
    if (gen !== generation) return;
    const duration = Math.max(1, Number(cfg.duration) || 1000);
    const reloadScripts = debounce(() => void runtime.reloadAll(), duration);
    const reloadMessages = debounce(() => renderAllFrontends(), duration);
    const echo = () => thSettings().listener.enable_echo !== false;
    socket = io(cfg.url, { transports: ['websocket'] });
    socket.on('connect', () => {
      console.info('[Listener] 成功连接至服务器');
      connected = true;
      changed();
    });
    socket.on('connect_error', (error: Error) => {
      if (echo()) (window as any).toastr?.error(`${error.name}: ${error.message}`, '[酒馆助手]连接实时监听器出错, 尝试重连...');
      connected = socket?.connected ?? false;
      changed();
    });
    socket.on('disconnect', (reason: string) => {
      if (echo()) (window as any).toastr?.warning(reason, '[酒馆助手]实时监听器断开连接');
      connected = socket?.connected ?? false;
      changed();
    });
    socket.on('iframe_updated', () => {
      reloadScripts();
      reloadMessages();
    });
    socket.on('script_iframe_updated', () => reloadScripts());
    socket.on('message_iframe_updated', () => reloadMessages());
  },
};
