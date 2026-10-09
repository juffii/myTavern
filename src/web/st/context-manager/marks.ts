/** Marks on the chat: the messages a summary stands for, and where the pending one ends. */
import { st } from '../state';
import { coverage, peekState } from '@core/context/compress';
import { cmSettings } from './core';

// ---- chat marks -------------------------------------------------------------------------------------------

let markScheduled = false;
export function scheduleMark(): void {
  if (markScheduled) return;
  markScheduled = true;
  requestAnimationFrame(() => { markScheduled = false; markChat(); });
}

function markChat(): void {
  const el = document.getElementById('chat');
  if (!el) return;
  const s = cmSettings();
  const session = st.session;
  let boundary = -1, pendingTo = -1;
  if (session && s.compression.markChat && s.compression.enabled) {
    const state = peekState(session.header.chat_metadata);
    if (!state.disabled) {
      const cov = coverage(session.messages, state);
      boundary = cov.boundary;
      if (cov.pending && !cov.pending.outdated) pendingTo = cov.pending.to;
    }
  }
  for (const node of el.querySelectorAll<HTMLElement>(':scope > .mes[mesid]')) {
    const i = Number(node.getAttribute('mesid'));
    node.classList.toggle('mt-ctx-compressed', i <= boundary);
    node.classList.toggle('mt-ctx-boundary', i === boundary);
    node.classList.toggle('mt-ctx-pending-boundary', i === pendingTo);
  }
}
