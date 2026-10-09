/**
 * ST's action loader (scripts/action-loader.js): a toast with an optional stop button and an optional
 * blocking overlay. Used by getContext().loader and the /loader-* commands (slash-presentation.ts).
 */
import { st } from './state';

export const ActionLoaderToastMode = { NONE: 'none', STATIC: 'static', STOPPABLE: 'stoppable' } as const;

export interface ActionLoaderOptions {
  blocking?: boolean;
  toastMode?: string;
  slug?: string | null;
  message?: string;
  title?: string;
  stopTooltip?: string;
  onStop?: (() => unknown) | null;
  onHide?: (() => unknown) | null;
}

const handles = new Map<string, ActionLoaderHandle>();

function syncOverlay(): void {
  let overlay = document.getElementById('action-loader-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'action-loader-overlay';
    overlay.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i>';
    document.body.append(overlay);
  }
  overlay.classList.toggle('active', [...handles.values()].some(h => h.isBlocking));
}

export class ActionLoaderHandle {
  readonly #id = crypto.randomUUID();
  readonly #slug: string | null;
  readonly #blocking: boolean;
  readonly #element: HTMLElement;
  readonly #onStop: (() => unknown) | null;
  readonly #onHide: (() => unknown) | null;
  #active = true;

  constructor({ blocking = true, toastMode = ActionLoaderToastMode.STOPPABLE, slug = null, message = 'Generating...', title = '', stopTooltip = 'Stop', onStop = null, onHide = null }: ActionLoaderOptions = {}) {
    this.#slug = slug;
    this.#blocking = blocking;
    this.#onStop = onStop;
    this.#onHide = onHide;
    const el = (this.#element = document.createElement('div'));
    el.className = 'action-loader-toast';
    el.dataset.slug = slug ?? 'loader';
    el.dataset.loaderId = this.#id;
    if (toastMode === ActionLoaderToastMode.NONE) el.hidden = true;
    else {
      const text = document.createElement('span');
      text.textContent = [title, message].filter(Boolean).join(' · ');
      el.append(text);
    }
    if (toastMode === ActionLoaderToastMode.STOPPABLE) {
      const button = document.createElement('button');
      button.className = 'action-loader-stop fa-solid fa-stop-circle menu_button';
      button.title = stopTooltip;
      button.onclick = () => void this.stop();
      el.append(button);
    }
    document.body.append(el);
    handles.set(this.#id, this);
    syncOverlay();
  }

  get id(): string { return this.#id; }
  get slug(): string | null { return this.#slug; }
  get isActive(): boolean { return this.#active; }
  get isBlocking(): boolean { return this.#active && this.#blocking; }

  /** Stop what the loader stands for (its onStop, or the generation), then hide it. */
  async stop(): Promise<void> {
    if (!this.#active) return;
    try {
      if (this.#onStop) await this.#onStop();
      else st.session?.stop();
    } finally {
      await this.hide();
    }
  }

  async hide(): Promise<void> {
    if (!this.#active) return;
    this.#active = false;
    this.#element.remove();
    handles.delete(this.#id);
    syncOverlay();
    await this.#onHide?.();
  }
}

export const showActionLoader = (options: ActionLoaderOptions = {}) => new ActionLoaderHandle(options);
export async function hideActionLoader(handle: ActionLoaderHandle | null = null): Promise<boolean> {
  if (handle instanceof ActionLoaderHandle) {
    if (!handle.isActive) return false;
    await handle.hide();
    return true;
  }
  const all = [...handles.values()];
  for (const h of all) await h.hide();
  return all.length > 0;
}
export const getLoaderHandleById = (id: string) => handles.get(id) ?? null;

export const loader = {
  show: showActionLoader,
  hide: hideActionLoader,
  active: () => [...handles.values()],
  get: getLoaderHandleById,
  isBlocking: () => [...handles.values()].some(h => h.isBlocking),
  ToastMode: ActionLoaderToastMode,
  Handle: ActionLoaderHandle,
};
