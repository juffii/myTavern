---
strategy:
  type: selective
---
Purpose: Ways for scripts to give players controls: script buttons, and floating panels or consoles on the ST page (dragging, folding, phones, style isolation, remembering the position), with skeleton code.

[Script buttons]
The simplest entrance, in the script button bar near the input box:
- In the script file's settings, button: { buttons: [剧情控制台, 重置进度] }; or in code, appendInexistentScriptButtons([{ name: '剧情控制台', visible: true }]).
- Listen for clicks: eventOn(getButtonEvent('剧情控制台'), callback).
- For: opening a panel, one-off actions (recalculating, exporting data).

[Floating panels]
$ in a script acts on the ST page, so elements can be added to it. Points:
- Style isolation: put the panel in a Shadow DOM (or an iframe of your own), so it and the ST page do not pollute each other's styles.
- Fixed position, draggable, folding into a small round button; folded by default on phones, never wider than the screen.
- Remember the position and open state in global or script variables (not chat variables, so they survive changing chats).
- Remove it on unload: $(window).on('pagehide', …), or switching chats leaves several panels behind.
- The data the panel shows comes from MVU's latest message: Mvu.getMvuData({ type: 'message', message_id: 'latest' }); refresh after VARIABLE_UPDATE_ENDED or MESSAGE_RECEIVED.

[The skeleton]
```js
const ID = 'xx-panel';
const STORE = 'xx_panel';   // the key in global variables

function loadState() {
  return _.defaults(_.get(getVariables({ type: 'global' }), STORE), { x: 20, y: 120, open: false });
}
async function saveState(state) {
  await updateVariablesWith(v => _.set(v, STORE, state), { type: 'global' });
}

function mount() {
  $(`#${ID}`).remove();
  const host = $(`<div id="${ID}"></div>`).css({ position: 'fixed', zIndex: 9999 }).appendTo('body');
  const root = host[0].attachShadow({ mode: 'open' });
  root.innerHTML = `
    <style>
      .ball { width: 44px; height: 44px; border-radius: 50%; background: #3a6ea5; color: #fff; display: grid; place-items: center; cursor: grab; user-select: none; }
      .panel { width: min(320px, 90vw); max-height: 60vh; overflow: auto; background: rgba(20,24,32,.92); color: #eee; border-radius: 10px; padding: 10px; font: 14px/1.5 sans-serif; }
      .hidden { display: none; }
    </style>
    <div class="ball">⚙</div>
    <div class="panel hidden"><div class="body">加载中…</div></div>`;
  const state = loadState();
  host.css({ left: state.x, top: state.y });
  const ball = root.querySelector('.ball'), panel = root.querySelector('.panel');
  if (state.open) panel.classList.remove('hidden');

  // dragging (pointer events cover mouse and touch)
  let drag = null, moved = false;
  ball.addEventListener('pointerdown', e => { drag = { dx: e.clientX - state.x, dy: e.clientY - state.y }; moved = false; ball.setPointerCapture(e.pointerId); });
  ball.addEventListener('pointermove', e => {
    if (!drag) return;
    moved = true;
    state.x = _.clamp(e.clientX - drag.dx, 0, window.innerWidth - 44);
    state.y = _.clamp(e.clientY - drag.dy, 0, window.innerHeight - 44);
    host.css({ left: state.x, top: state.y });
  });
  ball.addEventListener('pointerup', () => {
    drag = null;
    if (!moved) { state.open = !state.open; panel.classList.toggle('hidden', !state.open); }
    saveState(state);
  });
  return root.querySelector('.body');
}

async function init() {
  await waitGlobalInitialized('Mvu');
  const body = mount();
  const render = () => {
    const stat = _.get(Mvu.getMvuData({ type: 'message', message_id: 'latest' }), 'stat_data', {});
    body.textContent = `当前阶段：${_.get(stat, '世界.阶段', '未知')}`;   // the real content follows the card's design
  };
  render();
  eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, () => setTimeout(render, 0));
  eventOn(tavern_events.CHAT_CHANGED, render);
  $(window).on('pagehide', () => $(`#${ID}`).remove());
}

$(() => errorCatched(init)());
```

[What a panel can do]
- Show: the current stage, quests, a map, relationships, a log.
- Act: change settings (style switches, difficulty), trigger events (writing pending events), jump to chapters (writing variables). When an action changes variables, also write a log line so the AI knows what happened (see the last section of MVU/Variable prompts.md).
- A large console (story control, worldbook switches, a GM panel) is this skeleton plus pages, forms and more data.

[Compared with message UIs]
A message UI (one a regex replaces in) belongs to one message: it scrolls with it and can show that message's state at the time. A floating panel belongs to the whole chat: always visible, showing the latest state. Status bars are message UIs; global controls, settings and galleries are floating panels.
