/**
 * Extension settings shown in #extensions_settings / #extensions_settings2, next to the containers
 * third-party extensions inject into: Tavern Helper (render options + script library), Prompt
 * Template and Quick Reply. Also the extension manager (ST "Manage extensions").
 */
import { useEffect, useReducer, useRef, useState, type ReactNode } from 'react';
import type { ExtensionVersion } from '@core/st/extensions';
import { persist } from '../st/th/scripts';
import { QuickReplySettingsPanel } from './quick-reply';
import { PromptTemplateSettings } from './prompt-template';
import { t } from '../i18n';
import { notify } from '../store';
import { confirmPopup } from '../st/popup';
import { escapeHtml } from '../st/util';
import { Modal, useVersion } from './kit';
import { TavernHelperPanel } from './tavern-helper';
import { ContextManagerRoot } from './context-manager';
import { VectorsSettings } from './vectors';
import { ExpressionSettingsPanel } from './expressions';
import { openDrawerById } from './shell';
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
    case 'active': return r.warning ? { text: `已加载（${r.warning}）`, tone: 'mt-warn' } : { text: '已加载', tone: 'mt-ok' };
    case 'loading': return { text: r.warning ? `加载中（${r.warning}）` : '加载中…', tone: 'mt-faint' };
    case 'disabled': return { text: '已停用', tone: 'mt-faint' };
    case 'failed': return { text: `加载失败：${r.error ?? ''}`, tone: 'mt-err' };
    case 'blocked': return { text: `未加载：${r.error ?? ''}`, tone: 'mt-warn' };
    case 'safe-mode': return { text: '安全模式，未加载', tone: 'mt-warn' };
    default: return { text: `由内置「${BUILTIN_EXTENSIONS.find(b => b.name === r.replacedBy)?.displayName ?? r.replacedBy}」代替，不会加载`, tone: 'mt-faint' };
  }
}

type VersionState = ExtensionVersion & { error?: string };

function versionText(v: VersionState | undefined): string {
  if (!v) return '';
  if (v.error) return `检查失败：${v.error}`;
  if (!v.git) return '不是 Git 安装，无法更新';
  const at = `${v.branch === 'HEAD' ? '固定提交' : v.branch} @ ${v.commit}`;
  return v.behind === undefined ? at : v.behind ? `${at} · 有 ${v.behind} 个新提交` : `${at} · 已是最新`;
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
        {onToggle ? <label className="checkbox_label" title="启用状态在重新载入页面后生效"><input type="checkbox" aria-label={`启用 ${title}`} checked={!!enabled} onChange={e => onToggle(e.target.checked)} />启用</label> : null}
        {actions}
      </div>
    </div>
  );
}

/** ST's "Install extension": a Git repository URL and an optional branch or tag. */
function InstallForm({ onDone }: { onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [installing, setInstalling] = useState(false);
  const install = async () => {
    setInstalling(true);
    notify('info', '正在从 Git 克隆，请稍候…', '安装扩展');
    try {
      const record = await installExtension(url.trim(), branch.trim());
      const status = recordStatus(record);
      if (record.status === 'active') notify('success', `已安装并加载「${titleOf(record)}」`, '安装扩展');
      else notify(record.status === 'failed' ? 'warning' : 'info', `已安装「${titleOf(record)}」：${status.text}`, '安装扩展');
      onDone();
    } catch (err) {
      notify('error', (err as Error).message, '安装扩展失败');
    } finally {
      setInstalling(false);
    }
  };
  return (
    <form className="mt-ext-install flex-container flexFlowColumn" id="mt-extension-install" onSubmit={e => { e.preventDefault(); if (url.trim() && !installing) void install(); }}>
      <div className="info-block warning">
        第三方扩展可能带来意外的副作用或安全风险，请只安装来源可信的扩展。扩展会克隆到 myTavern 的 <code>data/extensions</code>，与 SillyTavern 互不影响；需要本机已安装 Git。
      </div>
      <input className="text_pole" aria-label="扩展的 Git 地址" placeholder="扩展的 Git 地址，如 https://github.com/作者/仓库" value={url} onChange={e => setUrl(e.target.value)} disabled={installing} autoFocus />
      <input className="text_pole" aria-label="分支或标签" placeholder="分支或标签（可选，默认分支留空）" value={branch} onChange={e => setBranch(e.target.value)} disabled={installing} />
      <div className="flex-container">
        <button type="submit" className="menu_button menu_button_icon" disabled={!url.trim() || installing}><i className={`fa-solid ${installing ? 'fa-spinner fa-spin' : 'fa-download'}`}></i><span>{installing ? '安装中…' : '安装'}</span></button>
        <button type="button" className="menu_button" onClick={onDone} disabled={installing}>取消</button>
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
  const builtins = filter === 'all' || filter === 'builtin' ? BUILTIN_EXTENSIONS.filter(b => matches(b.displayName, b.name, b.description)) : [];
  const installed = filter === 'builtin' ? [] : thirdParty.filter(r => (filter !== 'problem' || problem(r)) && matches(r.folder, r.manifest.display_name, r.manifest.author));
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
  const update = (r: ExtensionRecord) => withBusy(r, '更新中…', async () => {
    try {
      const result = await updateExtension(r);
      setVersions(all => ({ ...all, [r.folder]: result }));
      notify('success', result.isUpToDate ? `「${titleOf(r)}」已是最新版本` : `「${titleOf(r)}」已更新到 ${result.commit}，重新载入页面后生效`, '更新扩展');
    } catch (err) {
      notify('error', (err as Error).message, '更新扩展失败');
    }
  });
  const remove = async (r: ExtensionRecord) => {
    if (!(await confirmPopup(`将删除 <code>data/extensions/${escapeHtml(r.folder)}</code> 文件夹，此操作无法撤销。`, `删除扩展「${escapeHtml(titleOf(r))}」？`))) return;
    await withBusy(r, '删除中…', async () => {
      try {
        if (await deleteExtension(r)) setDeletedRunning(true);
        requested.current.delete(r.folder);
        notify('success', `已删除「${titleOf(r)}」`, '删除扩展');
      } catch (err) {
        notify('error', (err as Error).message, '删除扩展失败');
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
    notify(outdated ? 'info' : 'success', repos.length ? (outdated ? `${outdated} 个扩展有更新` : '所有扩展都是最新版本') : '没有可检查更新的 Git 扩展', '检查更新');
  };
  const builtinStatus = (b: BuiltinExtension) => extensionConfigured(b.name) !== extensionEnabled(b.name) ? { text: '重新载入后生效', tone: 'mt-warn' } : extensionEnabled(b.name) ? { text: '已启用', tone: 'mt-ok' } : { text: '已停用', tone: 'mt-faint' };
  const installedStatus = (r: ExtensionRecord) => {
    if (r.status === 'replaced') return recordStatus(r);
    if (r.updatedTo && extensionConfigured(r.name)) return { text: `已更新到 ${r.updatedTo}，重新载入后生效`, tone: 'mt-warn' };
    return extensionConfigured(r.name) !== loadedEnabled(r) ? { text: '重新载入后生效', tone: 'mt-warn' } : recordStatus(r);
  };
  return (
    <Modal title={t('Manage extensions')} wide onClose={() => void close()} footer={pending ? <span className="mt-warn">关闭后将重新载入页面以应用改动</span> : undefined}>
      <div className="extensions_info flex-container flexFlowColumn" id="mt-extension-manager">
        <div className="mt-hint">
          内置扩展是 myTavern 自带的移植版本。第三方扩展安装在 myTavern 的 <code>data/extensions</code>，与 SillyTavern 的扩展相互独立，可从 Git 地址安装、更新和删除，按 manifest 加载；启用、停用或更新在重新载入页面后生效，地址加上 <code>?safemode</code> 可跳过所有第三方扩展。
          {safeMode() ? <b className="mt-warn"> 当前为安全模式。</b> : null}
        </div>
        <div className="extensions_toolbar">
          <input className="text_pole flex1" aria-label="搜索扩展" placeholder="搜索扩展名称或作者" value={query} onChange={e => setQuery(e.target.value)} />
          <select className="text_pole" aria-label="扩展筛选" value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="all">全部</option>
            <option value="builtin">内置扩展</option>
            <option value="third-party">第三方扩展</option>
            <option value="problem">有问题的扩展</option>
          </select>
          <button type="button" className="menu_button menu_button_icon" onClick={() => setInstalling(x => !x)} aria-expanded={installing}><i className="fa-solid fa-cloud-arrow-down"></i><span>安装扩展</span></button>
          <button type="button" className="menu_button menu_button_icon" onClick={() => void checkUpdates()} disabled={checking}><i className={`fa-solid fa-arrows-rotate ${checking ? 'fa-spin' : ''}`}></i><span>{checking ? '检查中…' : '检查更新'}</span></button>
        </div>
        {installing ? <InstallForm onDone={() => setInstalling(false)} /> : null}
        {!builtins.length && filter === 'builtin' ? <div className="mt-empty">没有匹配的扩展</div> : null}
        {builtins.length ? (
          <div className="flex-container flexFlowColumn" data-group="builtin">
            <h4 className="margin0">内置扩展 ({builtins.length})</h4>
            {builtins.map(b => {
              const replaced = records.find(r => r.status === 'replaced' && r.replacedBy === b.name);
              const url = homepage(b.homePage);
              return (
                <ExtensionRow key={b.name} name={b.name.replace(/^third-party\//, '')} title={b.displayName} description={b.description} status={builtinStatus(b)}
                  source={replaced ? `已安装的「${titleOf(replaced)}」不会加载` : undefined}
                  enabled={extensionConfigured(b.name)} onToggle={enabled => toggle(b.name, enabled)}
                  actions={<>
                    <button type="button" className="menu_button fa-solid fa-gear" title="打开设置" aria-label={`打开 ${b.displayName} 设置`} onClick={() => openSettings(b)} />
                    {url ? <a className="menu_button fa-solid fa-house" title="原项目主页" aria-label={`${b.displayName} 主页`} href={url} target="_blank" rel="noopener noreferrer" /> : null}
                  </>} />
              );
            })}
          </div>
        ) : null}
        {filter !== 'builtin' ? (
          <div className="flex-container flexFlowColumn" data-group="third-party">
            <h4 className="margin0">第三方扩展 ({installed.length})</h4>
            {!installed.length ? <div className="mt-empty">{thirdParty.length ? '没有匹配的扩展' : '还没有安装第三方扩展，点击「安装扩展」从 Git 地址安装'}</div> : null}
            {installed.map(r => {
              const url = homepage(r.manifest.homePage);
              const v = versions[r.folder];
              const working = busy[r.folder];
              return (
                <ExtensionRow key={r.name} name={r.folder} title={titleOf(r)} version={r.manifest.version} author={r.manifest.author} status={working ? { text: working, tone: 'mt-faint' } : installedStatus(r)}
                  source={[r.folder, versionText(v)].filter(Boolean).join(' · ')}
                  enabled={extensionConfigured(r.name)} onToggle={r.status === 'replaced' ? undefined : enabled => toggle(r.name, enabled)}
                  actions={<>
                    {v?.git && v.remoteUrl ? <button type="button" className="menu_button fa-solid fa-download" title="更新" aria-label={`更新 ${titleOf(r)}`} disabled={!!working} onClick={() => void update(r)} /> : null}
                    <button type="button" className="menu_button fa-solid fa-trash-can redWarningBG" title="删除" aria-label={`删除 ${titleOf(r)}`} disabled={!!working} onClick={() => void remove(r)} />
                    {url ? <a className="menu_button fa-solid fa-house" title="主页" aria-label={`${titleOf(r)} 主页`} href={url} target="_blank" rel="noopener noreferrer" /> : null}
                  </>} />
              );
            })}
          </div>
        ) : null}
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

export function ExtensionsLeft() {
  useVersion(); if (!extensionEnabled('JS-Slash-Runner')) return null;
  return (
    <div className="extension_container" id="mt_tavern_helper_container">
      <TavernHelperPanel />
    </div>
  );
}

export function ExtensionsRight() {
  useVersion();
  return (
    <>
      {extensionEnabled('expressions') ? <div className="extension_container" id="mt_expressions_container"><ExpressionSettingsPanel /></div> : null}
      {extensionEnabled('ST-Prompt-Template') ? <div className="extension_container" id="mt_prompt_template_container">
        <PromptTemplateSettings />
      </div> : null}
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

export { persist };
