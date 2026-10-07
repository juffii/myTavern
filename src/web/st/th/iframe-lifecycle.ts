import { clearFrameListeners } from './frame';
import { functionTools } from '../context';

const disposed = new WeakSet<HTMLIFrameElement>();

/** Dispose before replacing DOM: listener owners may otherwise be reused by the next frame. */
export function disposeIframe(iframe: HTMLIFrameElement): void {
  if (disposed.has(iframe)) return;
  disposed.add(iframe);
  functionTools.releaseOwner(iframe.id);
  iframe.remove();
  const url = iframe.dataset.blobUrl;
  if (url) { URL.revokeObjectURL(url); delete iframe.dataset.blobUrl; }
  clearFrameListeners(iframe.id);
}

export function disposeMessageFrames(root: ParentNode): void {
  for (const frame of root.querySelectorAll<HTMLIFrameElement>('iframe[id^="TH-message--"]')) disposeIframe(frame);
}
