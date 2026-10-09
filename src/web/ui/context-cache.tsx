/**
 * Cache tools, three pages: the cache monitor (each chat + connection/model + preset combination's
 * cache, and every connection's cache lifetime), automatic renewal, and the cache rules.
 */
import { useState } from 'react';
import { useVersion } from './kit';
import { notify, saveSettings, useApp } from '../store';
import { st } from '../st/state';
import {
  addRenewal, cacheEntries, cacheTtl, cacheTtlBuiltin, cmSettings, forgetCacheEntry, removeRenewal, renewalCandidates, renewalEntries, saveCmSettings, setRenewalRetention,
  type CacheEntry, type CacheTtl, type RenewalEntry, type RenewalState,
} from '../st/context-manager';
import type { CacheRenewalSettings, RenewalNotify } from '@core/context/settings';
import type { ConnectionProfile } from '@core/llm/types';
import type { ChatSession } from '@core/session';
import { DurationInput, NumberInput, Row, Section, Switch, TabBar, fmtClock, fmtPct, fmtTokens, useContextManager, useNow } from './context-kit';
import { CacheRecognition, RulesPage, cacheDuration } from './context-cache-rules';

type Tab = 'monitor' | 'renewal' | 'rules';
let lastTab: Tab = 'monitor';

export function CacheView() {
  const [tab, setTab] = useState<Tab>(lastTab);
  return (
    <div className="mt-ctx-view mt-cache-view">
      <TabBar tabs={[{ id: 'monitor', label: '缓存监控' }, { id: 'renewal', label: '自动续期' }, { id: 'rules', label: '缓存规则' }]} value={tab} onChange={t => { lastTab = t; setTab(t); }} />
      {tab === 'monitor' ? <MonitorTab /> : tab === 'renewal' ? <RenewalTab /> : <RulesTab />}
    </div>
  );
}

/** The model a connection's next request uses: the open chat's on the active connection, else the connection's own. */
function modelOf(profile: ConnectionProfile, session: ChatSession | null | undefined): string {
  return profile.id === st.settings?.activeProfile && session ? session.config.request.model || session.config.model : profile.model;
}
/** The preset's cache lifetime request applies to every connection. */
const presetRetention = () => (st.preset?.cache_retention === 'long' ? 'long' as const : undefined);

// ---- renewal -------------------------------------------------------------------------------------------

const RENEWAL_TEXT: Record<Exclude<RenewalState, 'waiting' | 'stopped'>, string> = {
  idle: '等待请求',
  changed: '连接设置已更改',
  unconfirmed: '服务商未报告缓存',
  unsupported: '无法续期：时长未知或读取不刷新',
  expired: '缓存已过期',
  renewing: '正在续期…',
};
const WARN_STATES: RenewalState[] = ['stopped', 'unconfirmed', 'unsupported', 'changed'];

const chatName = (chat: string) => chat.replace(/\.jsonl$/, '');
const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function RenewalTab() {
  useContextManager();
  useVersion();
  const now = useNow(1000);
  const r = cmSettings().cache.renewal;
  const rows = renewalEntries();
  const save = (change: (x: CacheRenewalSettings) => void) => void saveCmSettings(x => change(x.cache.renewal));
  const next = rows.flatMap(x => (x.status.state === 'waiting' ? [x.status.at!] : [])).sort((a, b) => a - b)[0];
  const total = rows.reduce((n, x) => n + x.status.renewals, 0);
  return (
    <>
      <div className={`mt-cache-hero ${r.enabled ? 'on' : ''}`}>
        <div className="mt-cache-hero-main">
          <i className="fa-solid fa-arrows-rotate mt-cache-hero-icon"></i>
          <div>
            <b>缓存续期</b>
            <small>过期前重发列表中的请求以刷新缓存，按缓存读取计费</small>
          </div>
          <Switch checked={r.enabled} onChange={v => save(x => { x.enabled = v; })} label={r.enabled ? '已开启' : '已关闭'} title="启用缓存续期" />
        </div>
        <dl className="mt-cache-stats">
          <div><dt>条目</dt><dd>{rows.length} / {r.maxItems}</dd></div>
          <div><dt>下次续期</dt><dd>{r.enabled && next ? fmtClock((next - now) / 1000) : '—'}</dd></div>
          <div><dt>已续期</dt><dd>{total} 次</dd></div>
        </dl>
      </div>
      <Section title="续期列表" sub="同一聊天换了连接、模型或预设算不同条目" actions={<AddPicker full={rows.length >= r.maxItems} />}>
        {rows.length ? (
          <div className="mt-cache-list" role="table" aria-label="续期列表">
            <div className="mt-cache-list-head" role="row">
              <span role="columnheader">请求</span><span role="columnheader">连接 · 模型 · 预设</span><span role="columnheader">状态</span>
              <span role="columnheader" className="mt-ctx-num">已续期</span><span role="columnheader">保留</span><span role="columnheader"></span>
            </div>
            {rows.map(row => <RenewalRow key={row.key} row={row} now={now} enabled={r.enabled} />)}
          </div>
        ) : (
          <div className="mt-cache-empty">
            <i className="fa-solid fa-inbox"></i>
            <span>还没有续期条目</span>
            <small className="mt-faint">{r.autoAdd ? '发送请求后会自动加入，也可以从右上角添加' : '从右上角「添加…」选择要续期的请求，或在设置中开启自动添加'}</small>
          </div>
        )}
      </Section>
      <Section title="设置">
        <div className="mt-cache-settings">
          <Row label="自动添加" hint="发送请求后自动加入；满时替换最早到期的自动条目">
            <Switch checked={r.autoAdd} onChange={v => save(x => { x.autoAdd = v; })} />
          </Row>
          <Row label="最大数量" hint="列表最多保留的条目">
            <NumberInput value={r.maxItems} min={1} max={20} onCommit={v => save(x => { x.maxItems = v; })} title="条" />
          </Row>
          <Row label="默认保留时长" hint="加入列表后保留这么久，到期移出；每条可单独调整">
            <DurationInput value={r.retention} min={60} max={86400} onCommit={v => save(x => { x.retention = v; })} label="默认保留时长" />
          </Row>
          <Row label="提前续期" hint="最多为有效期的一半；后台页面约每分钟才检查一次">
            <DurationInput value={r.before} min={5} max={3600} onCommit={v => save(x => { x.before = v; })} label="提前续期" />
          </Row>
          <Row label="要求服务商报告缓存" hint="关闭后不报告缓存的服务商也续期；若实际无缓存，按完整输入计费">
            <Switch checked={r.requireReported} onChange={v => save(x => { x.requireReported = v; })} />
          </Row>
          <Row label="提示" hint="失败或缓存失效时停止续期，下次请求后恢复">
            <select className="text_pole" value={r.notify} aria-label="续期提示" onChange={e => save(x => { x.notify = e.target.value as RenewalNotify; })}>
              <option value="off">不提示</option>
              <option value="failure">仅停止时</option>
              <option value="every">每次续期</option>
            </select>
          </Row>
        </div>
      </Section>
    </>
  );
}

function AddPicker({ full }: { full: boolean }) {
  const candidates = renewalCandidates();
  return (
    <select className="text_pole mt-cache-add" value="" aria-label="添加到续期列表" disabled={full || !candidates.length} onChange={e => addRenewal(e.target.value)}>
      <option value="">{full ? '列表已满' : candidates.length ? '＋ 添加…' : '没有可添加的请求'}</option>
      {candidates.map(c => (
        <option key={c.key} value={c.key}>{c.current ? '当前 · ' : ''}{c.character ? `${c.character} · ` : ''}{chatName(c.chat)}（{[c.connection, c.model, c.preset].filter(Boolean).join(' · ')}）</option>
      ))}
    </select>
  );
}

function RenewalRow({ row, now, enabled }: { row: RenewalEntry; now: number; enabled: boolean }) {
  const r = row.status;
  const paused = !enabled && r.state === 'waiting';
  const text = paused ? '续期已关闭' : r.state === 'waiting' ? `${fmtClock((r.at! - now) / 1000)} 后续期` : r.state === 'stopped' ? `已停止：${r.error || '续期失败'}` : RENEWAL_TEXT[r.state];
  const warn = WARN_STATES.includes(r.state);
  const icon = paused ? 'fa-pause' : r.state === 'renewing' ? 'fa-spinner fa-spin' : r.state === 'waiting' ? 'fa-hourglass-half' : warn ? 'fa-triangle-exclamation' : 'fa-circle-info';
  return (
    <div className={`mt-cache-row ${warn ? 'mt-warn' : ''} ${row.current ? 'current' : ''}`} role="row">
      <div className="mt-cache-cell-request" role="cell">
        <b>{row.character || chatName(row.chat)}</b>
        {row.current ? <span className="mt-ctx-badge">当前</span> : null}
        {row.auto ? <span className="mt-ctx-badge" title="发送请求后自动添加">自动</span> : null}
        <small className="mt-faint" title={row.chat}>{chatName(row.chat)}</small>
      </div>
      <div className="mt-cache-cell-setup" role="cell">
        <span>{row.connection} · {row.model}</span>
        {row.preset ? <small className="mt-faint">{row.preset}</small> : null}
      </div>
      <div className="mt-cache-cell-status" role="cell"><i className={`fa-solid fa-fw ${icon}`}></i><span>{text}</span></div>
      <div className="mt-cache-cell-count mt-ctx-num" role="cell">{r.renewals}</div>
      <div className="mt-cache-cell-keep" role="cell">
        <DurationInput value={row.retention} min={60} max={86400} onCommit={v => setRenewalRetention(row.key, v)} label="保留时长" />
        <small className="mt-faint">至 {clockTime(row.keptUntil)}</small>
      </div>
      <div className="mt-cache-cell-actions" role="cell">
        <button type="button" className="mt-ctx-icon" title="移出续期列表" aria-label={`移出 ${row.character || row.chat}`} onClick={() => removeRenewal(row.key)}><i className="fa-solid fa-xmark"></i></button>
      </div>
    </div>
  );
}

// ---- monitor ---------------------------------------------------------------------------------------------

const MODE_LABELS: Record<string, string> = { implicit: '自动前缀', explicit: '显式断点', none: '无缓存', unknown: '未知' };
const FROM_LABELS: Record<CacheTtl['from'], string> = { request: '请求参数', builtin: '内置规则', rule: '自定义规则', manual: '手动' };

/** 刚刚, 3 分钟前, 2 小时前 */
function ago(ms: number, now: number): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return '刚刚';
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`;
  return new Date(ms).toLocaleDateString();
}

function MonitorTab() {
  useContextManager();
  useVersion();
  const now = useNow(1000);
  const entries = cacheEntries();
  const warm = entries.filter(e => e.state === 'warm');
  const soon = warm.filter(e => e.expiresAt - now < 60_000).length;
  const reported = entries.filter(e => e.input);
  const input = reported.reduce((n, e) => n + (e.input ?? 0), 0);
  const read = reported.reduce((n, e) => n + (e.cacheRead ?? 0), 0);
  return (
    <>
      <Section title="各组合缓存" sub="聊天 + 连接/模型 + 预设的上一次请求；只记录本浏览器发出的请求" actions={entries.length ? (
        <dl className="mt-cache-summary" aria-label="概况">
          <div><dt>有效</dt><dd>{warm.length}<small>/{entries.length}</small></dd></div>
          <div className={soon ? 'warn' : ''}><dt>即将过期</dt><dd>{soon}</dd></div>
          <div><dt>命中率</dt><dd>{input ? fmtPct(read / input) : '—'}</dd></div>
          <div><dt>续期中</dt><dd>{entries.filter(e => e.listed).length}</dd></div>
        </dl>
      ) : null}>
        {entries.length ? (
          <div className="mt-cache-list mt-cache-monitor" role="table" aria-label="各组合缓存">
            <div className="mt-cache-list-head" role="row">
              <span role="columnheader">请求</span><span role="columnheader">连接 · 模型</span><span role="columnheader">缓存</span>
              <span role="columnheader">上次请求</span><span role="columnheader">发送</span><span role="columnheader"></span>
            </div>
            {entries.map(e => <CacheRow key={e.key} e={e} now={now} />)}
          </div>
        ) : (
          <div className="mt-cache-empty">
            <i className="fa-solid fa-satellite-dish"></i>
            <span>还没有记录</span>
            <small className="mt-faint">发送一次请求后，这里会显示它的缓存</small>
          </div>
        )}
      </Section>
      <ConnectionsSection />
    </>
  );
}

function CacheRow({ e, now }: { e: CacheEntry; now: number }) {
  const [open, setOpen] = useState(false);
  const left = e.expiresAt - now;
  const share = e.state === 'warm' && e.lifetime ? Math.max(0, Math.min(1, left / (e.lifetime * 1000))) : 0;
  const status = e.state === 'warm' ? `剩余 ${fmtClock(left / 1000)}` : e.state === 'expired' ? `已过期 · ${ago(e.expiresAt, now)}` : e.state === 'none' ? '不缓存' : '时长未知';
  const rate = e.input ? (e.cacheRead ?? 0) / e.input : null;
  const full = renewalEntries().length >= cmSettings().cache.renewal.maxItems;
  return (
    <div className={`mt-cache-row-wrap ${e.current ? 'current' : ''}`}>
      <div className={`mt-cache-row ${e.state}`} role="row">
        <button type="button" className="mt-cache-cell-request mt-cache-expand" role="cell" aria-expanded={open} onClick={() => setOpen(x => !x)}>
          <i className={`fa-solid fa-chevron-${open ? 'down' : 'right'} mt-faint`}></i>
          <b>{e.character || e.chat}</b>
          {e.current ? <span className="mt-ctx-badge">当前</span> : null}
          <small className="mt-faint" title={e.chat}>{e.chat.replace(/\.jsonl$/, '')}{e.preset ? ` · ${e.preset}` : ''}</small>
        </button>
        <div className="mt-cache-cell-setup" role="cell"><span>{e.connection}</span><small className="mt-faint">{e.model}</small></div>
        <div className="mt-cache-cell-state" role="cell">
          <span className={`mt-cache-dot ${e.state}`}></span>
          <span>{status}</span>
          {e.state === 'warm' ? <span className={`mt-cache-bar ${share < 0.2 ? 'low' : ''}`}><i style={{ width: `${share * 100}%` }} /></span> : null}
        </div>
        <div className="mt-cache-cell-usage" role="cell">
          {e.input ? <>
            <span>{rate !== null ? `命中 ${fmtPct(rate)}` : '—'}</span>
            <small className="mt-faint">读 {fmtTokens(e.cacheRead ?? 0)} · 写 {fmtTokens(e.cacheWrite ?? 0)} / {fmtTokens(e.input)}</small>
          </> : <small className="mt-faint">服务商未报告</small>}
        </div>
        <div className="mt-cache-cell-time" role="cell" title={new Date(e.sentAt).toLocaleString()}>{ago(e.sentAt, now)}</div>
        <div className="mt-cache-cell-actions" role="cell">
          {e.listed
            ? <button type="button" className="mt-ctx-icon active" title="正在自动续期，点击移出" aria-label="移出自动续期" onClick={() => removeRenewal(e.key)}><i className="fa-solid fa-arrows-rotate"></i></button>
            : <button type="button" className="mt-ctx-icon" title={full ? '续期列表已满' : e.state === 'none' ? '不缓存，无需续期' : '加入自动续期'} aria-label="加入自动续期" disabled={full || e.state === 'none'} onClick={() => addRenewal(e.key)}><i className="fa-solid fa-arrows-rotate"></i></button>}
          <button type="button" className="mt-ctx-icon" title="清除这条记录" aria-label={`清除 ${e.character || e.chat}`} onClick={() => forgetCacheEntry(e.key)}><i className="fa-solid fa-xmark"></i></button>
        </div>
      </div>
      {open ? (
        <dl className="mt-cache-facts mt-cache-detail">
          <div><dt>规则</dt><dd>{e.rule.service} · {MODE_LABELS[e.rule.mode] ?? e.rule.mode}{e.rule.custom ? <span className="mt-ctx-badge">{e.rule.custom === 'added' ? '自定义' : '已覆盖'}</span> : null}</dd></div>
          <div><dt>有效期</dt><dd>{e.state === 'none' ? '—' : `${cacheDuration(e.lifetime)}${e.estimated && e.lifetime ? '（估算）' : ''}`}<small className="mt-faint">{FROM_LABELS[e.lifetimeFrom]}</small></dd></div>
          <div><dt>读取刷新</dt><dd>{e.refreshOnRead === null ? '未公开' : e.refreshOnRead ? '是' : '否（到期时间固定）'}</dd></div>
          <div><dt>最低长度</dt><dd>{e.rule.minTokens === null ? '未公开' : `${e.rule.minTokens} tokens`}</dd></div>
          <div><dt>最后读取</dt><dd>{new Date(e.readAt).toLocaleTimeString()}{e.renewals ? <small className="mt-faint">含 {e.renewals} 次续期</small> : null}</dd></div>
          <div><dt>到期</dt><dd>{e.expiresAt ? new Date(e.expiresAt).toLocaleTimeString() : '—'}</dd></div>
          {e.renewError ? <div className="warn"><dt>续期</dt><dd>已停止：{e.renewError}</dd></div> : null}
        </dl>
      ) : null}
    </div>
  );
}

/** Every API connection's cache lifetime, set by hand where requests cannot set it. */
function ConnectionsSection() {
  const session = useApp(x => x.session);
  const profiles = (st.settings?.profiles ?? []).filter(p => !p.draft);
  const ttls = cmSettings().cache.ttl;
  return (
    <Section title="API 连接" sub="能在请求中设置有效期的连接由 AI 回复配置决定；其余可手动填写，只用于估算">
      <div className="mt-cache-list mt-cache-conns" role="table" aria-label="API 连接">
        <div className="mt-cache-list-head" role="row">
          <span role="columnheader">连接</span><span role="columnheader">识别</span><span role="columnheader">有效期</span><span role="columnheader" className="mt-cache-head-end">设置</span>
        </div>
        {profiles.map(p => <ConnectionRow key={p.id} profile={p} model={modelOf(p, session)} manual={ttls[p.id]} />)}
      </div>
    </Section>
  );
}

function ConnectionRow({ profile, model, manual }: { profile: ConnectionProfile; model: string; manual?: number }) {
  const [open, setOpen] = useState(false);
  const policy = cacheTtl(profile.id, model, presetRetention());
  const active = profile.id === st.settings?.activeProfile;
  const setManual = (v: number | null) => void saveCmSettings(x => { if (v) x.cache.ttl[profile.id] = v; else delete x.cache.ttl[profile.id]; });
  const none = policy.rule.mode === 'none';
  return (
    <div className={`mt-cache-row-wrap ${active ? 'current' : ''}`}>
      <div className="mt-cache-row" role="row">
        <button type="button" className="mt-cache-cell-request mt-cache-expand" role="cell" aria-expanded={open} onClick={() => setOpen(x => !x)}>
          <i className={`fa-solid fa-chevron-${open ? 'down' : 'right'} mt-faint`}></i>
          <b>{profile.name}</b>
          {active ? <span className="mt-ctx-badge">当前</span> : null}
          <small className="mt-faint">{model || '未选择模型'}</small>
        </button>
        <div className="mt-cache-cell-setup" role="cell">
          <span>{policy.rule.service}{policy.rule.custom ? <span className="mt-ctx-badge">{policy.rule.custom === 'added' ? '自定义' : '已覆盖'}</span> : null}</span>
          <small className="mt-faint">{MODE_LABELS[policy.rule.mode]}{policy.confidence === 'inferred' ? ' · 推断' : ''}</small>
        </div>
        <div className="mt-cache-cell-state" role="cell">
          <span>{none ? '不缓存' : policy.seconds ? `${cacheDuration(policy.seconds)}${policy.estimated ? '（估算）' : ''}` : '未知'}</span>
          {!none ? <small className="mt-faint">{FROM_LABELS[policy.from]}</small> : null}
        </div>
        <div className="mt-cache-cell-ttl" role="cell">
          {none ? <span className="mt-faint">—</span> : policy.settable ? <small className="mt-faint" title="由 AI 回复配置的「提示词缓存时长」决定">在 AI 回复配置中设置</small> : (
            <span className="mt-cache-ttl">
              <select className="text_pole" value={manual ? 'manual' : 'builtin'} aria-label={`${profile.name} 的缓存有效期`} onChange={e => setManual(e.target.value === 'manual' ? policy.seconds || 300 : null)}>
                <option value="builtin">{policy.rule.custom === 'added' ? '按规则' : '内置'}（{(manual ? cacheTtlBuiltin(profile.id, model) : policy.seconds) ? cacheDuration(manual ? cacheTtlBuiltin(profile.id, model) : policy.seconds) : '未知'}）</option>
                <option value="manual">手动填写</option>
              </select>
              {manual ? <DurationInput value={manual} min={30} onCommit={v => setManual(v)} label={`${profile.name} 的缓存有效期`} /> : null}
            </span>
          )}
        </div>
      </div>
      {open ? (
        <div className="mt-cache-detail">
          <CacheRecognition policy={policy} profile={profile} onMode={async cacheMode => {
            if (!st.settings) return;
            try { await saveSettings({ profiles: st.settings.profiles.map(x => x.id === profile.id ? { ...x, cacheMode } : x) }, { reload: true }); }
            catch (error) { notify('error', error instanceof Error ? error.message : String(error)); }
          }} />
        </div>
      ) : null}
    </div>
  );
}

// ---- rules -------------------------------------------------------------------------------------------------

function RulesTab() {
  useVersion();
  const session = useApp(x => x.session);
  const profile = st.settings?.profiles.find(p => p.id === st.settings?.activeProfile);
  const model = profile ? modelOf(profile, session) : '';
  const policy = cacheTtl(profile?.id ?? '', model, presetRetention());
  return <RulesPage currentId={policy.rule.custom === 'added' ? undefined : policy.rule.id} current={{ service: policy.service, route: policy.route, host: policy.connection.host, model, normalizedModel: policy.normalizedModel }} />;
}
