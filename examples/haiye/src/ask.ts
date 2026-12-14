/**
 * The choice box behind the ask tool: the question, two to five options, a line to write one's own.
 * Shown in the page; the tool call waits until the player picks, writes, or closes it.
 */
import { $, g } from './env';
import { addStyle, BASE_CSS, esc } from './theme';

type Answer = { choice?: string; custom?: string } | null;

const CSS = `${BASE_CSS}
#hy-ask .hy-card{position:relative;width:min(520px,100%);background:var(--hy-paper);border:1px solid var(--hy-line2);border-top:2px solid var(--hy-red);
  padding:22px 22px 16px;box-shadow:0 24px 80px rgba(0,0,0,.6)}
#hy-ask .hy-head{font-size:12px;color:var(--hy-red2);letter-spacing:.5em;margin-bottom:10px}
#hy-ask .hy-q{font-family:var(--hy-serif);font-size:16px;margin-bottom:16px;white-space:pre-wrap}
#hy-ask .hy-opt{display:flex;gap:12px;align-items:flex-start;width:100%;text-align:left;background:var(--hy-bg);border:1px solid var(--hy-line);
  border-radius:3px;padding:10px 12px;margin-bottom:8px;transition:border-color .15s,background .15s}
#hy-ask .hy-opt:hover,#hy-ask .hy-opt:focus-visible{border-color:var(--hy-red);background:var(--hy-raise);outline:none}
#hy-ask .hy-no{font-family:var(--hy-mono);color:var(--hy-red2);min-width:1em}
#hy-ask .hy-own{display:flex;gap:8px;margin-top:12px}
#hy-ask .hy-own textarea{min-height:40px;height:40px;flex:1;min-width:0;width:auto}
#hy-ask .hy-own .hy-btn{flex:none;white-space:nowrap}
#hy-ask .hy-foot{margin-top:10px;font-size:12px;color:var(--hy-faint)}
`;

let pending: ((a: Answer) => void) | undefined;

export function closeAsk(answer: Answer = null) {
  $('#hy-ask').remove();
  $(g.$('body')[0].ownerDocument).off('keydown.hyask');
  const r = pending;
  pending = undefined;
  r?.(answer);
}

export function askChoice(question: string, options: string[], custom: boolean): Promise<Answer> {
  if (pending) closeAsk(null);
  addStyle('hy-ask-style', CSS);
  return new Promise(resolve => {
    pending = resolve;
    $('body').append(`<div id="hy-ask" class="hy"><div class="hy-mask"><div class="hy-card" role="dialog" aria-modal="true" aria-label="抉择">
      <button class="hy-x" title="不选，稍后自己输入" aria-label="关闭">✕</button>
      <div class="hy-head">抉 择</div>
      <div class="hy-q">${esc(question)}</div>
      ${options.map((o, i) => `<button class="hy-opt" data-i="${i}"><span class="hy-no">${i + 1}</span><span>${esc(o)}</span></button>`).join('')}
      ${custom ? '<div class="hy-own"><textarea placeholder="或者，写下你自己的做法……"></textarea><button class="hy-btn hy-send">确定</button></div>' : ''}
      <div class="hy-foot">按数字键选择</div>
    </div></div></div>`);
    const $m = $('#hy-ask');
    $m.find('.hy-opt').on('click', function (this: HTMLElement) { closeAsk({ choice: options[Number($(this).data('i'))] }); });
    $m.find('.hy-send').on('click', () => {
      const t = String($m.find('textarea').val() ?? '').trim();
      if (t) closeAsk({ custom: t });
    });
    $m.find('.hy-x').on('click', () => closeAsk(null));
    $(g.$('body')[0].ownerDocument).on('keydown.hyask', (ev: KeyboardEvent) => {
      if ((ev.target as HTMLElement)?.tagName === 'TEXTAREA') return;
      if (ev.key === 'Escape') return closeAsk(null);
      const n = Number(ev.key);
      if (n >= 1 && n <= options.length) { ev.preventDefault(); closeAsk({ choice: options[n - 1] }); }
    });
    setTimeout(() => $m.find('.hy-opt').first().trigger('focus'), 50);
  });
}
