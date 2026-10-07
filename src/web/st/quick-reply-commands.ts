import type { QuickReply } from '@core/quick-reply';
import { quickReplyApi, runQuickReply } from './quick-reply';
import { registerSlashCommand } from './slash';

const flag = (value: string | undefined) => /^(true|1|on|yes)$/i.test(value ?? '');
const target = (args: Record<string, string>, text = '') => args.id !== undefined ? Number(args.id) : args.label ?? text;
const flags: Record<string, string> = { hidden: 'isHidden', showlabel: 'showLabel', startup: 'executeOnStartup',
  user: 'executeOnUser', bot: 'executeOnAi', load: 'executeOnChatChange', new: 'executeOnNewChat', group: 'executeOnGroupMemberDraft', generation: 'executeBeforeGeneration' };
function replyProps(args: Record<string, string>, message?: string): Partial<QuickReply> & { newLabel?: string } {
  const patch: Record<string, unknown> = {};
  for (const [arg, key] of Object.entries(flags)) if (args[arg] !== undefined) patch[key] = flag(args[arg]);
  for (const [arg, key] of Object.entries({ icon: 'icon', title: 'title', newlabel: 'newLabel', automationId: 'automationId' })) if (args[arg] !== undefined) patch[key] = args[arg];
  if (message !== undefined) patch.message = message;
  return patch;
}

export function installQuickReplyCommands(): void {
  (window as any).executeQuickReplyByName = (name: string, args: Record<string, string> = {}, options: any = {}) => runQuickReply('', name, args, options);
  registerSlashCommand('qrset', () => { (window as any).toastr?.warning('The command /qrset has been deprecated. Use /qr-set, /qr-set-on, and /qr-set-off instead.'); return ''; });
  registerSlashCommand('qr-set-list', (_args, scope) => JSON.stringify(scope === 'global' ? quickReplyApi.listGlobalSets() : scope === 'chat' ? quickReplyApi.listChatSets() : quickReplyApi.listSets()));
  registerSlashCommand('qr-list', (args, text) => JSON.stringify(quickReplyApi.listQuickReplies(text.trim() || args.set)));
  registerSlashCommand('qr-get', args => {
    const qr = quickReplyApi.getQrByLabel(args.set, target(args));
    return qr ? JSON.stringify(qr) : '';
  });
  for (const scope of ['global', 'chat'] as const) for (const mode of ['toggle', 'on', 'off'] as const) {
    const prefix = scope === 'global' ? 'qr-set' : 'qr-chat-set';
    registerSlashCommand(mode === 'toggle' ? prefix : `${prefix}-${mode}`, async (args, text) => {
      const name = text.trim(), visible = args.visible === undefined ? true : flag(args.visible);
      if (scope === 'global') {
        if (mode === 'toggle') quickReplyApi.toggleGlobalSet(name, visible);
        else if (mode === 'on') quickReplyApi.addGlobalSet(name, visible);
        else quickReplyApi.removeGlobalSet(name);
      } else {
        if (mode === 'toggle') quickReplyApi.toggleChatSet(name, visible);
        else if (mode === 'on') quickReplyApi.addChatSet(name, visible);
        else quickReplyApi.removeChatSet(name);
      }
      await quickReplyApi.whenIdle(); return '';
    });
  }
  registerSlashCommand('qr-create', async (args, message) => { quickReplyApi.createQuickReply(args.set, args.label ?? '', replyProps(args, message)); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-update', async (args, message) => { quickReplyApi.updateQuickReply(args.set, target(args), replyProps(args, message.trim() ? message : undefined)); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-delete', async (args, text) => { quickReplyApi.deleteQuickReply(args.set, target(args, text)); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-contextadd', async (args, name) => { quickReplyApi.createContextItem(args.set, target(args), name, flag(args.chain)); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-contextdel', async (args, name) => { quickReplyApi.deleteContextItem(args.set, target(args), name); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-contextclear', async (args, label) => { quickReplyApi.clearContextMenu(args.set, target(args, label)); await quickReplyApi.whenIdle(); return ''; });
  registerSlashCommand('qr-set-create', async (args, text) => {
    await quickReplyApi.createSet(args.name ?? text, { disableSend: flag(args.nosend), placeBeforeInput: flag(args.before), injectInput: flag(args.inject) }); return '';
  }, ['qr-presetadd']);
  registerSlashCommand('qr-set-update', async (args, text) => {
    await quickReplyApi.updateSet(args.name ?? text, { disableSend: flag(args.nosend), placeBeforeInput: flag(args.before), injectInput: flag(args.inject) }); return '';
  }, ['qr-presetupdate']);
  registerSlashCommand('qr-set-delete', async (_args, text) => { await quickReplyApi.deleteSet(text); return ''; }, ['qr-presetdelete']);
}
