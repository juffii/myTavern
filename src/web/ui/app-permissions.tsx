/**
 * The agent panel's app permissions (st/permissions.ts), as an operating system's privacy settings: each
 * app (a card's scripts, an extension) with what it is always allowed, each grant withdrawable, and a
 * switch to let an app do everything without asking. The apps of the tools registered now are listed too,
 * so they can be given access before they ask.
 */
import { useExternal, useVersion } from './kit';
import { functionTools } from '../st/context';
import { appPermissions, forgetApp, grantLabel, revokeGrant, setFullAccess, type App, type Grant } from '../st/permissions';
import { appName } from '../st/apps';
import { t } from '../i18n';

const isFull = (g: Grant) => g.kind === '*' && g.name === '*' && g.access === '*';

function AppRow({ app, grants }: { app: App; grants: Grant[] }) {
  const full = grants.some(isFull);
  const rest = grants.filter(g => !isFull(g));
  return (
    <div className="mt-app-permissions">
      <div className="flex-container alignItemsCenter flexNoWrap">
        <b className="flex1 mt-ellipsis" title={app.id}>{appName(app)}</b>
        <label className="checkbox_label" title={t('Its tools read and change anything, and run commands, without asking you')}>
          <input type="checkbox" checked={full} onChange={e => void setFullAccess(app, e.target.checked)} />
          <span>{t('Full access')}</span>
        </label>
        {grants.length ? (
          <div className="mt-wb-icon fa-solid fa-trash-can" role="button" tabIndex={0} title={t('Withdraw everything')} aria-label={t('Withdraw everything')}
            onClick={() => void forgetApp(app)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') void forgetApp(app); }}></div>
        ) : null}
      </div>
      <div className="mt-agent-rules">
        {rest.length ? rest.map(g => (
          <span key={`${g.access}:${g.kind}:${g.name}`} className="mt-agent-badge">
            {grantLabel(g)}
            <i className="fa-solid fa-xmark interactable" role="button" tabIndex={0} title={t('Withdraw')} aria-label={t('Withdraw')}
              onClick={() => void revokeGrant(app, g)}
              onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') void revokeGrant(app, g); }} />
          </span>
        )) : !full ? <small className="mt-faint">{t('Nothing allowed yet: asked when needed')}</small> : null}
      </div>
    </div>
  );
}

export function AppPermissionsSection() {
  useVersion();
  const tools = useExternal(functionTools.subscribe, () => functionTools.tools);
  const saved = appPermissions();
  const apps = new Map<string, App>();
  for (const [id, entry] of Object.entries(saved)) apps.set(id, { id, name: entry.name });
  for (const tool of tools) {
    const owner = functionTools.ownerOf(tool.name);
    if (owner && !apps.has(owner.id)) apps.set(owner.id, owner);
  }
  return (
    <div className="flex-container flexFlowColumn flexNoGap">
      <small>{t('App permissions')}</small>
      {apps.size ? [...apps.values()].map(app => <AppRow key={app.id} app={app} grants={saved[app.id]?.grants ?? []} />)
        : <small className="mt-faint">{t('No app has tools yet')}</small>}
      <small className="mt-hint">{t('What an AI tool does is counted to the app the tool belongs to: a character card\'s scripts, an extension. Reading or changing lorebooks, presets and character cards, running slash commands, changing or deleting messages, files outside the chat\'s folders, commands on this computer, the web: when an app is not allowed it yet, you are asked above the message box (allow for this reply, always allow the app, or deny and tell the AI why). An app may ask more on its own, such as Lyra\'s permission modes; it cannot do more than you allow it here.')}</small>
    </div>
  );
}
