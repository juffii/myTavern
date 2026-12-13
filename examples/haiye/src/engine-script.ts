/**
 * The 骇夜·引擎 script: registers the four tools and the three macros, and answers the worldbook's
 * changes. It keeps nothing of its own: the state is the chat variable 骇夜, the data the worldbook.
 */
import { askChoice, closeAsk } from './ask';
import { $, ctx, g } from './env';
import { CHANGED, gameData, loadState, reloadData, saveState } from './store';
import { directorMacro, rolesMacro, stateMacro } from './text';
import { makeTools } from './tools';
import type { GameData } from './data';

let data: GameData | undefined;
const pending = '（骇夜：资料还在载入）';

$(async () => {
  try {
    data = await gameData();
  } catch (err) {
    console.error('[骇夜]', err);
    g.toastr.error(String((err as Error)?.message ?? err), '骇夜：资料载入失败');
  }
  const tools = makeTools({
    data: async () => (data ??= await gameData()),
    load: loadState,
    save: saveState,
    ask: askChoice,
  });
  for (const t of tools) ctx().registerFunctionTool(t);
  g.registerMacroLike(/\{\{骇夜角色\}\}/g, () => (data ? rolesMacro(data, loadState()) : pending));
  g.registerMacroLike(/\{\{骇夜导演\}\}/g, () => (data ? directorMacro(data, loadState()) : ''));
  g.registerMacroLike(/\{\{骇夜状态\}\}/g, () => (data ? stateMacro(data, loadState()) : pending));

  // a box left open when the reply is stopped answers "closed"
  g.eventOn(g.tavern_events.GENERATION_STOPPED, () => closeAsk(null));
  if (g.tavern_events.WORLDINFO_UPDATED) {
    g.eventOn(g.tavern_events.WORLDINFO_UPDATED, async () => {
      reloadData();
      try { data = await gameData(); void g.eventEmit(CHANGED); } catch (err) { console.error('[骇夜]', err); }
    });
  }
  window.addEventListener('pagehide', () => {
    closeAsk(null);
    $('#hy-ask,#hy-ask-style').remove();
    for (const t of tools) ctx().unregisterFunctionTool(t.name);
  });
});
