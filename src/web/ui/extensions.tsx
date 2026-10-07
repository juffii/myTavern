/**
 * Extension settings shown in #extensions_settings / #extensions_settings2, next to the containers
 * real extensions (the MVU bundle etc.) inject into: Tavern Helper (render options + script library),
 * Prompt Template and Quick Reply.
 */
import { useEffect, useState } from 'react';
import { persist } from '../st/th/scripts';
import { QuickReplySettingsPanel } from './quick-reply';
import { PromptTemplateSettings } from './prompt-template';
import { api } from '../api';
import { t } from '../i18n';
import { Modal, useVersion } from './kit';
import { TavernHelperPanel } from './tavern-helper';
import { openDrawerById } from './shell';
import { extensionConfigured, extensionEnabled, setExtensionEnabled } from '../st/extensions';

// ---- extension manager (ST "Manage extensions") ------------------------------------------------------------

type Installed = Awaited<ReturnType<typeof api.extensions>>[number];

/** What myTavern does with each ST extension folder. */
const SUPPORT: Record<string, { label: string; description: string; target: string; drawer?: string }> = {
  'connection-manager': { label: '连接管理器', description: '保存、恢复连接配置与脚本请求', target: 'connection_manager', drawer: 'rm_api_block' },
  'JS-Slash-Runner': { label: '酒馆助手', description: '脚本库、消息前端、变量、音频与工具', target: 'tavern_helper_panel' },
  'ST-Prompt-Template': { label: '提示词模板', description: '提示词与消息模板、世界书编辑和模板设置', target: 'prompt_template_settings' },
  'quick-reply': { label: '快速回复', description: '回复集、自动执行、上下文、STscript 编辑与调试', target: 'qr--settings' },
  regex: { label: '已移植', description: '正则：全局／预设／局部脚本、预设、排序、批量操作与调试', target: 'regex_container' },
};

function homepage(value?: string): string | undefined {
  try { const url = new URL(value ?? ''); return ['https:', 'http:'].includes(url.protocol) ? url.href : undefined; } catch { return undefined; }
}

function ExtensionManager({ onClose }: { onClose: () => void }) {
  useVersion();
  const [list, setList] = useState<Installed[] | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('all');
  useEffect(() => {
    let cancelled = false;
    setList(null); setError('');
    void api
      .extensions()
      .then(items => { if (!cancelled) setList(items.sort((a, b) => (a.manifest.display_name || a.folder).localeCompare(b.manifest.display_name || b.folder))); })
      .catch(err => {
        if (!cancelled) { setError((err as Error).message); setList([]); }
      });
    return () => { cancelled = true; };
  }, [attempt]);
  const visible = (list ?? []).filter(x =>
    (filter === 'all' || (filter === 'supported') === !!SUPPORT[x.folder]) &&
    [x.folder, x.manifest.display_name, x.manifest.author].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())),
  );
  const groups: Array<[string, Installed[]]> = [
    ['已安装的扩展', visible.filter(x => x.type !== 'system')],
    ['内置扩展', visible.filter(x => x.type === 'system')],
  ];
  const openSettings = (support: typeof SUPPORT[string]) => {
    onClose();
    openDrawerById(support.drawer ?? 'rm_extensions_block');
    const target = document.getElementById(support.target);
    const content = target?.querySelector<HTMLElement>('.inline-drawer-content');
    if (content && getComputedStyle(content).display === 'none') target?.querySelector<HTMLElement>('.inline-drawer-toggle')?.click();
    target?.scrollIntoView({ block: 'nearest' });
  };
  return (
    <Modal title={t('Manage extensions')} wide onClose={onClose}>
      <div className="extensions_info flex-container flexFlowColumn" id="mt-extension-manager">
        <div className="mt-hint">
          myTavern 不运行通用的第三方扩展加载器；下表列出 SillyTavern 中安装的扩展，以及它们在 myTavern 中的对应功能。卡片内嵌的酒馆助手脚本（包括 MVU）在「酒馆助手」中管理。
        </div>
        <div className="extensions_toolbar">
          <input className="text_pole flex1" aria-label="搜索扩展" placeholder="搜索扩展名称或作者" value={query} onChange={e => setQuery(e.target.value)} />
          <select className="text_pole" aria-label="扩展支持筛选" value={filter} onChange={e => setFilter(e.target.value)}><option value="all">全部</option><option value="supported">有对应功能</option><option value="unsupported">未支持</option></select>
        </div>
        {error ? <div role="alert">加载失败：{error} <button type="button" className="menu_button" onClick={() => setAttempt(x => x + 1)}>重试</button></div> : null}
        {list === null ? <div className="mt-empty">加载中…</div> : null}
        {list !== null && !error && !visible.length ? <div className="mt-empty">{list.length ? '没有匹配的扩展' : '未发现已安装的 SillyTavern 扩展'}</div> : null}
        {groups.map(([title, items]) =>
          items.length ? (
            <div key={title} className="flex-container flexFlowColumn">
              <h4 className="margin0">{title} ({items.length})</h4>
              {items.map(x => {
                const support = SUPPORT[x.folder];
                const url = homepage(x.manifest.homePage);
                return (
                  <div key={`${x.type}/${x.folder}`} data-name={x.folder} data-source={x.type} className="extension_block mt-ext-row">
                    <i className={`extension_icon fa-solid fa-fw ${support ? 'fa-puzzle-piece mt-ok' : 'fa-circle-minus mt-faint'}`} title={support?.label ?? '未支持'}></i>
                    <div className="extension_text_block flex1 flex-container flexFlowColumn flexNoGap">
                      <span>
                        <b className="extension_name">{x.manifest.display_name || x.folder}</b> {x.manifest.version ? <span className="extension_version">v{x.manifest.version}</span> : null}{' '}
                        {x.manifest.author ? <span className="extension_author">· {x.manifest.author}</span> : null}
                      </span>
                      <small className={support ? '' : 'mt-faint'}>{support ? `${support.label} · ${support.description}` : '未支持（只在 SillyTavern 中运行）'}</small>
                      <small className="mt-faint">{x.type === 'system' ? '内置' : x.type === 'global' ? '全局安装' : '用户安装'} · {x.folder}</small>
                    </div>
                    <div className="extension_actions flex-container">
                      {support ? <label className="checkbox_label" title="启用状态在重载页面后生效"><input type="checkbox" aria-label={`启用 ${x.manifest.display_name || x.folder}`} checked={extensionConfigured(x.folder)} onChange={e => void setExtensionEnabled(x.type === 'system' ? x.folder : `third-party/${x.folder}`, e.target.checked)} />启用</label> : null}
                      {support ? <button type="button" className="menu_button fa-solid fa-gear" title="打开设置" aria-label={`打开 ${x.manifest.display_name || x.folder} 设置`} onClick={() => openSettings(support)} /> : null}
                      {url ? <a className="menu_button fa-solid fa-house" title="主页" aria-label={`${x.manifest.display_name || x.folder} 主页`} href={url} target="_blank" rel="noopener noreferrer" /> : null}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null,
        )}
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
      {extensionEnabled('ST-Prompt-Template') ? <div className="extension_container" id="mt_prompt_template_container">
        <PromptTemplateSettings />
      </div> : null}
      {extensionEnabled('quick-reply') ? <div className="extension_container" id="mt_quick_reply_container">
        <QuickReplySettingsPanel />
      </div> : null}
    </>
  );
}

export { persist };
