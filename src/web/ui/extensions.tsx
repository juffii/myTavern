/**
 * Extension settings shown in #extensions_settings / #extensions_settings2, next to the containers
 * third-party extensions inject into: the built-in extensions' panels. Also the extension manager
 * (ST "Manage extensions").
 */
import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type { ExtensionVersion, PluginsState } from '@core/st/extensions';
import { QuickReplySettingsPanel } from './quick-reply';
import { t } from '../i18n';
import { notify } from '../store';
import { confirmPopup } from '../st/popup';
import { escapeHtml } from '../st/util';
import { Modal, useVersion } from './kit';
import { ContextManagerRoot } from './context-manager';
import { VectorsSettings } from './vectors';
import { ExpressionSettingsPanel } from './expressions';
import { openDrawerById } from './shell';
import { api } from '../api';
import { account, accountsOn, isAdminUser } from '../account';
import {
  BUILTIN_EXTENSIONS, deleteExtension, extensionConfigured, extensionEnabled, extensionRecords, extensionVersion, installExtension, onExtensionsChanged, safeMode, setExtensionEnabled, updateExtension,
  type BuiltinExtension, type ExtensionRecord,
} from '../st/extensions';

// ---- extension manager (ST "Manage extensions") ------------------------------------------------------------

function homepage(value?: unknown): string | undefined {
  try { const url = new URL(String(value ?? '')); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined; } catch { return undefined; }
}

const titleOf = (r: ExtensionRecord) => String(r.manifest.display_name || r.folder);

function recordStatus(r: ExtensionRecord): { text: string; tone: string } {
  switch (r.status) {
    case 'active': return r.warning ? { text: t`Loaded (${r.warning})`, tone: 'mt-warn' } : { text: t('Loaded'), tone: 'mt-ok' };
    case 'loading': return { text: r.warning ? t`Loading (${r.warning})` : t('Loading…'), tone: 'mt-faint' };
    case 'disabled': return { text: t('Disabled'), tone: 'mt-faint' };
    case 'failed': return { text: t`Failed to load: ${r.error ?? ''}`, tone: 'mt-err' };
    case 'blocked': return { text: t`Not loaded: ${r.error ?? ''}`, tone: 'mt-warn' };
    case 'safe-mode': return { text: t('Safe mode, not loaded'), tone: 'mt-warn' };
    default: return { text: t`Replaced by the built-in "${BUILTIN_EXTENSIONS.find(b => b.name === r.replacedBy)?.displayName ?? r.replacedBy}", not loaded`, tone: 'mt-faint' };
  }
}

type VersionState = ExtensionVersion & { error?: string };

function versionText(v: VersionState | undefined): string {
  if (!v) return '';
  if (v.error) return t`Check failed: ${v.error}`;
  if (!v.git) return t('Not a Git install, cannot update');
  const at = `${v.branch === 'HEAD' ? t('pinned commit') : v.branch} @ ${v.commit}`;
  return v.behind === undefined ? at : v.behind ? `${at} · ${t`${v.behind} new commits`}` : `${at} · ${t('up to date')}`;
}

function ExtensionRow({ name, title, version, author, description, status, source, enabled, onToggle, actions }: {
  name: string; title: string; version?: unknown; author?: unknown; description?: ReactNode; status: { text: string; tone: string }; source?: string;
  enabled?: boolean; onToggle?: (enabled: boolean) => void; actions?: ReactNode;
}) {
  return (
    <div data-name={name} className="extension_block mt-ext-row">
      <i className={`extension_icon fa-solid fa-fw ${status.tone === 'mt-err' ? 'fa-circle-exclamation mt-err' : status.tone === 'mt-ok' ? 'fa-puzzle-piece mt-ok' : status.tone === 'mt-warn' ? 'fa-triangle-exclamation mt-warn' : 'fa-circle-minus mt-faint'}`}></i>
      <div className="extension_text_block flex1 flex-container flexFlowColumn flexNoGap">
        <span>
          <b className="extension_name">{title}</b> {version ? <span className="extension_version">v{String(version)}</span> : null}{' '}
          {author ? <span className="extension_author">· {String(author)}</span> : null}
        </span>
        {description ? <small>{description}</small> : null}
        <small className={`mt-ext-status ${status.tone}`}>{status.text}</small>
        {source ? <small className="mt-ext-source mt-faint">{source}</small> : null}
      </div>
      <div className="extension_actions flex-container">
        {onToggle ? <label className="checkbox_label" title={t('Enabling takes effect after reloading the page')}><input type="checkbox" aria-label={t`Enable ${title}`} checked={!!enabled} onChange={e => onToggle(e.target.checked)} />{t('Enable')}</label> : null}
        {actions}
      </div>
    </div>
  );
}

/**
 * SillyTavern server plugins (data/plugins), read-only: what loaded and why the rest did not. ST shows
 * this only in its console; plugins are added by putting their folder there, as in ST.
 */
function ServerPluginsSection({ matches, problemsOnly }: { matches: (...values: unknown[]) => boolean; problemsOnly: boolean }) {
  const [state, setState] = useState<PluginsState | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { void api.serverPlugins().then(setState, err => setError((err as Error).message)); }, []);
  const plugins = (state?.plugins ?? []).filter(p => (!problemsOnly || !p.loaded) && matches(p.file, p.id, p.name, p.description));
  return (
    <div className="flex-container flexFlowColumn" data-group="server-plugins">
      <h4 className="margin0">{t`Server plugins (${plugins.length})`}</h4>
      {error ? <div className="mt-err">{error}</div> : null}
      {state && !state.enabled ? (
        <div className="mt-empty">{t('Server plugins are off. Set')} <code>"enableServerPlugins": true</code> {t('in config.json and restart myTavern to load the plugins in')} <code>data/plugins</code>{t('. A plugin runs any code on this computer; only use plugins from sources you trust.')}</div>
      ) : state && !plugins.length ? (
        <div className="mt-empty">{state.plugins.length ? t('No matching server plugins') : <>{t("No server plugins yet; put a plugin's folder in")} <code>data/plugins</code> {t('and restart myTavern.')}</>}</div>
      ) : null}
      {plugins.map(p => (
        <ExtensionRow key={p.file} name={p.id ?? p.file} title={p.name ?? p.file} description={p.description}
          status={p.loaded ? { text: p.routes ? t`Loaded, routes at /api/plugins/${p.id}` : t('Loaded'), tone: 'mt-ok' } : { text: p.error ?? t('Not loaded'), tone: 'mt-err' }}
          source={p.file} />
      ))}
    </div>
  );
}

/** ST's "Install extension": a Git repository URL and an optional branch or tag. */
function InstallForm({ onDone }: { onDone: () => void }) {
  // ST's choice of where it goes, which only an admin has: with accounts, the extensions of every user
  const forAll = accountsOn() && isAdminUser();
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [installing, setInstalling] = useState(false);
  const install = async (global = false) => {
    setInstalling(true);
    notify('info', t('Cloning from Git, please wait…'), t('Install extension'));
    try {
      const record = await installExtension(url.trim(), branch.trim(), global);
      const status = recordStatus(record);
      if (record.status === 'active') notify('success', t`Installed and loaded "${titleOf(record)}"`, t('Install extension'));
      else notify(record.status === 'failed' ? 'warning' : 'info', t`Installed "${titleOf(record)}": ${status.text}`, t('Install extension'));
      onDone();
    } catch (err) {
      notify('error', (err as Error).message, t('Could not install the extension'));
    } finally {
      setInstalling(false);
    }
  };
  return (
    <form className="mt-ext-install flex-container flexFlowColumn" id="mt-extension-install" onSubmit={e => { e.preventDefault(); if (url.trim() && !installing) void install(); }}>
      <div className="info-block warning">
        {t('Third-party extensions can have unexpected side effects or security risks; only install extensions from sources you trust. Extensions are cloned into myTavern\'s')} <code>data/{account().handle}/extensions</code>{t(', separate from SillyTavern; Git must be installed on this machine.')}
      </div>
      <input className="text_pole" aria-label={t('The extension\'s Git URL')} placeholder={t('The extension\'s Git URL, e.g. https://github.com/author/repo')} value={url} onChange={e => setUrl(e.target.value)} disabled={installing} autoFocus />
      <input className="text_pole" aria-label={t('Branch or tag')} placeholder={t('Branch or tag (optional; empty for the default branch)')} value={branch} onChange={e => setBranch(e.target.value)} disabled={installing} />
      <div className="flex-container">
        <button type="submit" className="menu_button menu_button_icon" disabled={!url.trim() || installing}><i className={`fa-solid ${installing ? 'fa-spinner fa-spin' : 'fa-download'}`}></i><span>{installing ? t('Installing…') : forAll ? t('Install just for me') : t('Install')}</span></button>
        {forAll ? <button type="button" className="menu_button menu_button_icon" id="mt-extension-install-global" disabled={!url.trim() || installing} onClick={() => void install(true)}><i className="fa-solid fa-server"></i><span>{t('Install for all users')}</span></button> : null}
        <button type="button" className="menu_button" onClick={onDone} disabled={installing}>{t('Cancel')}</button>
      </div>
    </form>
  );
}

function ExtensionManager({ onClose }: { onClose: () => void }) {
  useVersion();
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => onExtensionsChanged(refresh), []);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  const [installing, setInstalling] = useState(false);
  const [checking, setChecking] = useState(false);
  const [versions, setVersions] = useState<Record<string, VersionState>>({});
  const [busy, setBusy] = useState<Record<string, string>>({});
  const [deletedRunning, setDeletedRunning] = useState(false);
  const records = extensionRecords();
  const byName = (a: ExtensionRecord, b: ExtensionRecord) => titleOf(a).localeCompare(titleOf(b));
  const thirdParty = [...records].sort(byName);
  // branch and commit of each installed extension (local only; checking for updates fetches)
  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const r of records) {
      if (requested.current.has(r.folder)) continue;
      requested.current.add(r.folder);
      void extensionVersion(r).then(v => setVersions(all => ({ ...all, [r.folder]: v })), err => setVersions(all => ({ ...all, [r.folder]: { git: false, error: (err as Error).message } })));
    }
  }, [records]);
  const q = query.trim().toLowerCase();
  const matches = (...values: unknown[]) => !q || values.some(v => String(v ?? '').toLowerCase().includes(q));
  const problem = (r: ExtensionRecord) => ['failed', 'blocked'].includes(r.status) || !!r.warning;
  const builtins = filter === 'all' || filter === 'builtin' ? BUILTIN_EXTENSIONS.filter(b => matches(t(b.displayName), b.name, t(b.description))) : [];
  const installed = filter === 'builtin' || filter === 'server' ? [] : thirdParty.filter(r => (filter !== 'problem' || problem(r)) && matches(r.folder, r.manifest.display_name, r.manifest.author));
  const toggle = (name: string, enabled: boolean) => void setExtensionEnabled(name, enabled, false);
  const loadedEnabled = (r: ExtensionRecord) => r.status !== 'disabled';
  // ST reloads the page after the manager closes when something was switched on or off, updated or deleted
  const pending = deletedRunning
    || BUILTIN_EXTENSIONS.some(b => extensionConfigured(b.name) !== extensionEnabled(b.name))
    || thirdParty.some(r => r.status !== 'replaced' && (extensionConfigured(r.name) !== loadedEnabled(r) || (!!r.updatedTo && extensionConfigured(r.name))));
  const close = async () => {
    onClose();
    if (!pending) return;
    const { persistSettings } = await import('../store');
    await persistSettings();
    location.reload();
  };
  const openSettings = (b: BuiltinExtension) => {
    onClose();
    openDrawerById(b.drawer ?? 'rm_extensions_block');
    const target = document.getElementById(b.target);
    const content = target?.querySelector<HTMLElement>('.inline-drawer-content');
    if (content && getComputedStyle(content).display === 'none') target?.querySelector<HTMLElement>('.inline-drawer-toggle')?.click();
    target?.scrollIntoView({ block: 'nearest' });
  };
  const withBusy = async (r: ExtensionRecord, label: string, run: () => Promise<void>) => {
    setBusy(all => ({ ...all, [r.folder]: label }));
    try {
      await run();
    } finally {
      setBusy(({ [r.folder]: _, ...rest }) => rest);
    }
  };
  const update = (r: ExtensionRecord) => withBusy(r, t('Updating…'), async () => {
    try {
      const result = await updateExtension(r);
      setVersions(all => ({ ...all, [r.folder]: result }));
      notify('success', result.isUpToDate ? t`"${titleOf(r)}" is up to date` : t`"${titleOf(r)}" updated to ${result.commit}; takes effect after reloading the page`, t('Update extension'));
    } catch (err) {
      notify('error', (err as Error).message, t('Could not update the extension'));
    }
  });
  const remove = async (r: ExtensionRecord) => {
    if (!(await confirmPopup(t`This deletes the folder ${`<code>${r.global ? 'data/_extensions' : `data/${escapeHtml(account().handle)}/extensions`}/${escapeHtml(r.folder)}</code>`} and cannot be undone.`, t`Delete the extension "${escapeHtml(titleOf(r))}"?`))) return;
    await withBusy(r, t('Deleting…'), async () => {
      try {
        if (await deleteExtension(r)) setDeletedRunning(true);
        requested.current.delete(r.folder);
        notify('success', t`Deleted "${titleOf(r)}"`, t('Delete extension'));
      } catch (err) {
        notify('error', (err as Error).message, t('Could not delete the extension'));
      }
    });
  };
  const checkUpdates = async () => {
    setChecking(true);
    const repos = thirdParty.filter(r => versions[r.folder]?.git && versions[r.folder]?.remoteUrl);
    const results = await Promise.all(repos.map(r => extensionVersion(r, true).then(v => [r.folder, v] as const, err => [r.folder, { git: true, error: (err as Error).message }] as const)));
    setVersions(all => ({ ...all, ...Object.fromEntries(results) }));
    setChecking(false);
    const outdated = results.filter(([, v]) => ((v as VersionState).behind ?? 0) > 0).length;
    notify(outdated ? 'info' : 'success', repos.length ? (outdated ? t`${outdated} extensions have updates` : t('All extensions are up to date')) : t('No Git extensions to check'), t('Check for updates'));
  };
  const builtinStatus = (b: BuiltinExtension) => extensionConfigured(b.name) !== extensionEnabled(b.name) ? { text: t('Takes effect after reloading'), tone: 'mt-warn' } : extensionEnabled(b.name) ? { text: t('Enabled'), tone: 'mt-ok' } : { text: t('Disabled'), tone: 'mt-faint' };
  const installedStatus = (r: ExtensionRecord) => {
    if (r.status === 'replaced') return recordStatus(r);
    if (r.updatedTo && extensionConfigured(r.name)) return { text: t`Updated to ${r.updatedTo}; takes effect after reloading`, tone: 'mt-warn' };
    return extensionConfigured(r.name) !== loadedEnabled(r) ? { text: t('Takes effect after reloading'), tone: 'mt-warn' } : recordStatus(r);
  };
  return (
    <Modal title={t('Manage extensions')} wide onClose={() => void close()} footer={pending ? <span className="mt-warn">{t('The page reloads when closed, to apply the changes')}</span> : undefined}>
      <div className="extensions_info flex-container flexFlowColumn" id="mt-extension-manager">
        <div className="mt-hint">
          {t('Built-in extensions are ports that ship with myTavern. Third-party extensions are installed in myTavern\'s')} <code>data/{account().handle}/extensions</code>{t(', separate from SillyTavern\'s extensions; they can be installed, updated and deleted from a Git URL and are loaded by their manifest. Enabling, disabling or updating takes effect after reloading the page; add')} <code>?safemode</code> {t('to the URL to skip all third-party extensions.')}
          {safeMode() ? <b className="mt-warn"> {t('Safe mode is on.')}</b> : null}
        </div>
        <div className="extensions_toolbar">
          <input className="text_pole flex1" aria-label={t('Search extensions')} placeholder={t('Search extension names or authors')} value={query} onChange={e => setQuery(e.target.value)} />
          <select className="text_pole" aria-label={t('Extension filter')} value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">{t('All')}</option>
            <option value="builtin">{t('Built-in extensions')}</option>
            <option value="third-party">{t('Third-party extensions')}</option>
            <option value="server">{t('Server plugins')}</option>
            <option value="problem">{t('Extensions with problems')}</option>
          </select>
          <button type="button" className="menu_button menu_button_icon" onClick={() => setInstalling(x => !x)} aria-expanded={installing}><i className="fa-solid fa-cloud-arrow-down"></i><span>{t('Install extension')}</span></button>
          <button type="button" className="menu_button menu_button_icon" onClick={() => void checkUpdates()} disabled={checking}><i className={`fa-solid fa-arrows-rotate ${checking ? 'fa-spin' : ''}`}></i><span>{checking ? t('Checking…') : t('Check for updates')}</span></button>
        </div>
        {installing ? <InstallForm onDone={() => setInstalling(false)} /> : null}
        {!builtins.length && filter === 'builtin' ? <div className="mt-empty">{t('No matching extensions')}</div> : null}
        {builtins.length ? (
          <div className="flex-container flexFlowColumn" data-group="builtin">
            <h4 className="margin0">{t`Built-in extensions (${builtins.length})`}</h4>
            {builtins.map(b => {
              const replaced = records.find(r => r.status === 'replaced' && r.replacedBy === b.name);
              const url = homepage(b.homePage);
              return (
                <ExtensionRow key={b.name} name={b.name.replace(/^third-party\//, '')} title={t(b.displayName)} description={t(b.description)} status={builtinStatus(b)}
                  source={replaced ? t`The installed "${titleOf(replaced)}" won't load` : undefined}
                  enabled={extensionConfigured(b.name)} onToggle={enabled => toggle(b.name, enabled)}
                  actions={<>
                    {b.target ? <button type="button" className="menu_button fa-solid fa-gear" title={t('Open settings')} aria-label={t`Open ${t(b.displayName)} settings`} onClick={() => openSettings(b)} /> : null}
                    {url ? <a className="menu_button fa-solid fa-house" title={t('Original project homepage')} aria-label={t`${t(b.displayName)} homepage`} href={url} target="_blank" rel="noopener noreferrer" /> : null}
                  </>} />
              );
            })}
          </div>
        ) : null}
        {filter !== 'builtin' && filter !== 'server' ? (
          <div className="flex-container flexFlowColumn" data-group="third-party">
            <h4 className="margin0">{t`Third-party extensions (${installed.length})`}</h4>
            {!installed.length ? <div className="mt-empty">{thirdParty.length ? t('No matching extensions') : t('No third-party extensions installed yet; click "Install extension" to install one from a Git URL')}</div> : null}
            {installed.map(r => {
              const url = homepage(r.manifest.homePage);
              const v = versions[r.folder];
              const working = busy[r.folder];
              // every user's: the server lets only an admin change it (ST's check)
              const locked = !!r.global && !isAdminUser();
              return (
                <ExtensionRow key={r.name} name={r.folder} title={titleOf(r)} version={r.manifest.version} author={r.manifest.author} status={working ? { text: working, tone: 'mt-faint' } : installedStatus(r)}
                  source={[r.folder, versionText(v), r.global ? (locked ? t('For all users; only an admin may update or delete it') : t('For all users')) : ''].filter(Boolean).join(' · ')}
                  enabled={extensionConfigured(r.name)} onToggle={r.status === 'replaced' ? undefined : enabled => toggle(r.name, enabled)}
                  actions={<>
                    {v?.git && v.remoteUrl && !locked ? <button type="button" className="menu_button fa-solid fa-download" title={t('Update')} aria-label={t`Update ${titleOf(r)}`} disabled={!!working} onClick={() => void update(r)} /> : null}
                    {!locked ? <button type="button" className="menu_button fa-solid fa-trash-can redWarningBG" title={t('Delete')} aria-label={t`Delete ${titleOf(r)}`} disabled={!!working} onClick={() => void remove(r)} /> : null}
                    {url ? <a className="menu_button fa-solid fa-house" title={t('Homepage')} aria-label={t`${titleOf(r)} homepage`} href={url} target="_blank" rel="noopener noreferrer" /> : null}
                  </>} />
              );
            })}
          </div>
        ) : null}
        {filter === 'all' || filter === 'server' || filter === 'problem' ? <ServerPluginsSection matches={matches} problemsOnly={filter === 'problem'} /> : null}
      </div>
    </Modal>
  );
}

export function ExtensionsHeader() {
  const [managing, setManaging] = useState(false);
  return (
    <>
      <h3 className="margin0 flex1">{t('Extensions')}</h3>
      <button type="button" id="extensions_details" className="menu_button_icon menu_button" onClick={() => setManaging(true)}>
        <i className="fa-solid fa-cubes"></i>
        <span>{t('Manage extensions')}</span>
      </button>
      {managing ? <ExtensionManager onClose={() => setManaging(false)} /> : null}
    </>
  );
}


export function ExtensionsRight() {
  useVersion();
  return (
    <>
      {extensionEnabled('expressions') ? <div className="extension_container" id="mt_expressions_container"><ExpressionSettingsPanel /></div> : null}
      {extensionEnabled('quick-reply') ? <div className="extension_container" id="mt_quick_reply_container">
        <QuickReplySettingsPanel />
      </div> : null}
      {extensionEnabled('vectors') ? <div className="extension_container" id="mt_vectors_container">
        <VectorsSettings />
      </div> : null}
      {extensionEnabled('context-manager') ? <div className="extension_container" id="mt_context_manager_container">
        <ContextManagerRoot />
      </div> : null}
    </>
  );
}

