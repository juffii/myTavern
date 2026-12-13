/**
 * The system's notices: the settlement when a module ends, and the check-out when the player dies.
 * Both on black paper in red, the way the building writes to its residents.
 */
import { $ } from '../env';
import type { GameState } from '../state';
import { esc } from '../theme';

export function showSettlement(s: GameState, onClose: () => void) {
  const t = s.settlement;
  if (!t || $('#hy-settle').length) return;
  const mates = Object.entries(t.companions);
  $('body').append(`<div id="hy-settle" class="hy"><div class="hy-mask"><div class="hy-notice" role="dialog" aria-modal="true" aria-label="结算">
    <h2>结 算</h2>
    <p>恭喜您通关【${esc(t.title)}】</p>
    <p>结局：${esc(t.ending)}</p>
    <p>保底金：${t.base}元</p>
    ${t.memory ? `<p>${esc(t.memory.name)}：${t.memory.pay}元</p>` : ''}
    ${t.mult > 1 ? `<p>连续参加游戏：×${t.mult}</p>` : ''}
    <div class="hy-sum">${t.total}元</div>
    <p>已存入您的账户</p>
    ${t.hidden ? `<p style="margin-top:16px;border-top:1px solid #2a0d0b;padding-top:14px">【隐藏规则】${esc(t.hidden)}</p>` : ''}
    ${mates.length ? `<p style="font-size:13px;opacity:.75;margin-top:12px">${mates.map(([id, n]) => `${esc(id)} ${n}元`).join('　')}</p>` : ''}
    <button class="hy-btn" data-act="ok">收下</button>
  </div></div></div>`);
  $('#hy-settle [data-act="ok"]').on('click', () => { $('#hy-settle').remove(); onClose(); }).trigger('focus');
}

export function showDeath(s: GameState, onRetry: (() => void) | undefined, onStay: () => void) {
  if ($('#hy-dead').length) return;
  $('body').append(`<div id="hy-dead" class="hy"><div class="hy-mask"><div class="hy-notice" role="dialog" aria-modal="true" aria-label="退房">
    <p style="font-size:13px;opacity:.7">【幸福小区】业主条例</p>
    <div class="hy-big">退房</div>
    <p>${esc(s.player?.name ?? '你')}的旅程在这里结束了。</p>
    ${onRetry ? '<p style="font-size:13px;opacity:.75">可以从这个副本的入口重来：回到刚进副本的那一刻，之前的经过还留在聊天记录里。</p>' : ''}
    <div style="display:flex;gap:10px;justify-content:center">
      ${onRetry ? '<button class="hy-btn" data-act="retry">从副本入口重来</button>' : ''}
      <button class="hy-btn" data-act="stay">留在这里</button>
    </div>
  </div></div></div>`);
  $('#hy-dead [data-act="retry"]').on('click', () => { $('#hy-dead').remove(); onRetry?.(); });
  $('#hy-dead [data-act="stay"]').on('click', () => { $('#hy-dead').remove(); onStay(); });
}
