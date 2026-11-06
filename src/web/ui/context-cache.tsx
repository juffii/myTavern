/**
 * Cache tools, three pages: the cache monitor (each chat's last request and its
 * cache, and every connection's cache lifetime), automatic renewal per chat, and the cache rules.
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
import { t } from '../i18n';

type Tab = 'monitor' | 'renewal' | 'rules';
let lastTab: Tab = 'monitor';

export function CacheView() {
  const [tab, setTab] = useState<Tab>(lastTab);
  return (
    <div className="mt-ctx-view mt-cache-view">
      <TabBar tabs={[{ id: 'monitor', label: 'Cache monitor' }, { id: 'renewal', label: 'Auto renewal' }, { id: 'rules', label: 'Cache rules' }]} value={tab} onChange={id => { lastTab = id; setTab(id); }} />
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
  idle: 'Waiting for a request',
  changed: 'Connection settings changed',
  unconfirmed: 'The provider did not report caching',
  unsupported: 'Cannot renew',
  expired: 'Cache expired',
  renewing: 'Renewing…',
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
            <b>{t('Cache renewal')}</b>
            <small>{t('Resends the listed requests before they expire to refresh the cache, billed as cache reads')}</small>
          </div>
          <Switch checked={r.enabled} onChange={v => save(x => { x.enabled = v; })} label={r.enabled ? t('On') : t('Off')} title={t('Enable cache renewal')} />
        </div>
        <dl className="mt-cache-stats">
          <div><dt>{t('Entries')}</dt><dd>{rows.length} / {r.maxItems}</dd></div>
          <div><dt>{t('Next renewal')}</dt><dd>{r.enabled && next ? fmtClock((next - now) / 1000) : '—'}</dd></div>
          <div><dt>{t('Renewed')}</dt><dd>{t`${total} times`}</dd></div>
        </dl>
      </div>
      <Section title={t('Renewal list')} sub={t('Each entry is a chat: when the cache of its last request is about to expire, that request is resent as is')} actions={<AddPicker full={rows.length >= r.maxItems} />}>
        {rows.length ? (
          <div className="mt-cache-list" role="table" aria-label={t('Renewal list')}>
            <div className="mt-cache-list-head" role="row">
              <span role="columnheader">{t('Request')}</span><span role="columnheader">{t('Connection · model · preset')}</span><span role="columnheader">{t('Status')}</span>
              <span role="columnheader" className="mt-ctx-num">{t('Renewed')}</span><span role="columnheader">{t('Kept')}</span><span role="columnheader"></span>
            </div>
            {rows.map(row => <RenewalRow key={row.key} row={row} now={now} enabled={r.enabled} />)}
          </div>
        ) : (
          <div className="mt-cache-empty">
            <i className="fa-solid fa-inbox"></i>
            <span>{t('No renewal entries yet')}</span>
            <small className="mt-faint">{r.autoAdd ? t('Requests are added automatically once sent; you can also add them at the top right') : t('Pick a request to renew with "Add…" at the top right, or turn on automatic adding in the settings')}</small>
          </div>
        )}
      </Section>
      <Section title={t('Settings')}>
        <div className="mt-cache-settings">
          <Row label={t('Add automatically')} hint={t('Added once a request is sent; when full, replaces the automatic entry expiring first')}>
            <Switch checked={r.autoAdd} onChange={v => save(x => { x.autoAdd = v; })} />
          </Row>
          <Row label={t('Maximum entries')} hint={t('The most entries the list keeps')}>
            <NumberInput value={r.maxItems} min={1} max={20} onCommit={v => save(x => { x.maxItems = v; })} title={t('entries')} />
          </Row>
          <Row label={t('Default retention')} hint={t('Entries stay this long after being added, then are removed; each can be adjusted')}>
            <DurationInput value={r.retention} min={60} max={86400} onCommit={v => save(x => { x.retention = v; })} label={t('Default retention')} />
          </Row>
          <Row label={t('Renew ahead')} hint={t('At most half the lifetime; background pages only check about once a minute')}>
            <DurationInput value={r.before} min={5} max={3600} onCommit={v => save(x => { x.before = v; })} label={t('Renew ahead')} />
          </Row>
          <Row label={t('Require the provider to report caching')} hint={t('When off, providers that don\'t report caching are renewed too; if nothing is actually cached, the full input is billed')}>
            <Switch checked={r.requireReported} onChange={v => save(x => { x.requireReported = v; })} />
          </Row>
          <Row label={t('Notifications')} hint={t('Renewal stops on failure or when the cache is lost, and resumes after the next request')}>
            <select className="text_pole" value={r.notify} aria-label={t('Renewal notifications')} onChange={e => save(x => { x.notify = e.target.value as RenewalNotify; })}>
              <option value="off">{t('None')}</option>
              <option value="failure">{t('Only when stopped')}</option>
              <option value="every">{t('Every renewal')}</option>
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
    <select className="text_pole mt-cache-add" value="" aria-label={t('Add to the renewal list')} disabled={full || !candidates.length} onChange={e => addRenewal(e.target.value)}>
      <option value="">{full ? t('The list is full') : candidates.length ? t('+ Add…') : t('No requests to add')}</option>
      {candidates.map(c => (
        <option key={c.key} value={c.key}>{c.current ? `${t('Current')} · ` : ''}{c.character ? `${c.character} · ` : ''}{c.model ? t`${chatName(c.chat)} (${[c.connection, c.model, c.preset].filter(Boolean).join(' · ')})` : chatName(c.chat)}</option>
      ))}
    </select>
  );
}

function RenewalRow({ row, now, enabled }: { row: RenewalEntry; now: number; enabled: boolean }) {
  const r = row.status;
  const paused = !enabled && r.state === 'waiting';
  const text = paused ? t('Renewal is off') : r.state === 'waiting' ? t`Renews in ${fmtClock((r.at! - now) / 1000)}` : r.state === 'stopped' ? t`Stopped: ${r.error || t('renewal failed')}`
    : r.state === 'unsupported' && r.error ? t`Cannot renew: ${r.error}` : t(RENEWAL_TEXT[r.state]);
  const warn = WARN_STATES.includes(r.state);
  const icon = paused ? 'fa-pause' : r.state === 'renewing' ? 'fa-spinner fa-spin' : r.state === 'waiting' ? 'fa-hourglass-half' : warn ? 'fa-triangle-exclamation' : 'fa-circle-info';
  return (
    <div className={`mt-cache-row ${warn ? 'mt-warn' : ''} ${row.current ? 'current' : ''}`} role="row">
      <div className="mt-cache-cell-request" role="cell">
        <b>{row.character || chatName(row.chat)}</b>
        {row.current ? <span className="mt-ctx-badge">{t('Current')}</span> : null}
        {row.auto ? <span className="mt-ctx-badge" title={t('Added automatically after sending a request')}>{t('Auto')}</span> : null}
        <small className="mt-faint" title={row.chat}>{chatName(row.chat)}</small>
      </div>
      <div className="mt-cache-cell-setup" role="cell">
        <span>{row.connection} · {row.model}</span>
        {row.preset ? <small className="mt-faint">{row.preset}</small> : null}
      </div>
      <div className="mt-cache-cell-status" role="cell"><i className={`fa-solid fa-fw ${icon}`}></i><span>{text}</span></div>
      <div className="mt-cache-cell-count mt-ctx-num" role="cell">{r.renewals}</div>
      <div className="mt-cache-cell-keep" role="cell">
        <DurationInput value={row.retention} min={60} max={86400} onCommit={v => setRenewalRetention(row.key, v)} label={t('Retention')} />
        <small className="mt-faint">{t`until ${clockTime(row.keptUntil)}`}</small>
      </div>
      <div className="mt-cache-cell-actions" role="cell">
        <button type="button" className="mt-ctx-icon" title={t('Remove from the renewal list')} aria-label={t`Remove ${row.character || row.chat}`} onClick={() => removeRenewal(row.key)}><i className="fa-solid fa-xmark"></i></button>
      </div>
    </div>
  );
}

// ---- monitor ---------------------------------------------------------------------------------------------

const MODE_LABELS: Record<string, string> = { implicit: 'Automatic prefix', explicit: 'Explicit breakpoints', none: 'No caching', unknown: 'Unknown' };
const FROM_LABELS: Record<CacheTtl['from'], string> = { request: 'Request parameter', builtin: 'Built-in rule', rule: 'Custom rule', manual: 'Manual' };

/** 刚刚, 3 分钟前, 2 小时前 */
function ago(ms: number, now: number): string {
  const s = Math.max(0, (now - ms) / 1000);
  if (s < 60) return t('just now');
  if (s < 3600) return t`${Math.floor(s / 60)} min ago`;
  if (s < 86400) return t`${Math.floor(s / 3600)} h ago`;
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
      <Section title={t('Cache by chat')} sub={t('Each chat\'s last request (whatever connection, model and preset it used); only requests sent from this browser are recorded')} actions={entries.length ? (
        <dl className="mt-cache-summary" aria-label={t('Overview')}>
          <div><dt>{t('Warm')}</dt><dd>{warm.length}<small>/{entries.length}</small></dd></div>
          <div className={soon ? 'warn' : ''}><dt>{t('Expiring soon')}</dt><dd>{soon}</dd></div>
          <div><dt>{t('Hit rate')}</dt><dd>{input ? fmtPct(read / input) : '—'}</dd></div>
          <div><dt>{t('Renewing')}</dt><dd>{entries.filter(e => e.listed).length}</dd></div>
        </dl>
      ) : null}>
        {entries.length ? (
          <div className="mt-cache-list mt-cache-monitor" role="table" aria-label={t('Cache by chat')}>
            <div className="mt-cache-list-head" role="row">
              <span role="columnheader">{t('Request')}</span><span role="columnheader">{t('Connection · model')}</span><span role="columnheader">{t('Cache')}</span>
              <span role="columnheader">{t('Last request')}</span><span role="columnheader">{t('Sent')}</span><span role="columnheader"></span>
            </div>
            {entries.map(e => <CacheRow key={e.key} e={e} now={now} />)}
          </div>
        ) : (
          <div className="mt-cache-empty">
            <i className="fa-solid fa-satellite-dish"></i>
            <span>{t('Nothing recorded yet')}</span>
            <small className="mt-faint">{t('Once you send a request, its cache shows up here')}</small>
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
  const status = e.state === 'warm' ? t`${fmtClock(left / 1000)} left` : e.state === 'expired' ? t`Expired · ${ago(e.expiresAt, now)}` : e.state === 'none' ? t('Not cached') : t('Lifetime unknown');
  const rate = e.input ? (e.cacheRead ?? 0) / e.input : null;
  const full = renewalEntries().length >= cmSettings().cache.renewal.maxItems;
  return (
    <div className={`mt-cache-row-wrap ${e.current ? 'current' : ''}`}>
      <div className={`mt-cache-row ${e.state}`} role="row">
        <button type="button" className="mt-cache-cell-request mt-cache-expand" role="cell" aria-expanded={open} onClick={() => setOpen(x => !x)}>
          <i className={`fa-solid fa-chevron-${open ? 'down' : 'right'} mt-faint`}></i>
          <b>{e.character || e.chat}</b>
          {e.current ? <span className="mt-ctx-badge">{t('Current')}</span> : null}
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
            <span>{rate !== null ? t`Hit ${fmtPct(rate)}` : '—'}</span>
            <small className="mt-faint">{t`Read ${fmtTokens(e.cacheRead ?? 0)} · write ${fmtTokens(e.cacheWrite ?? 0)} / ${fmtTokens(e.input)}`}</small>
          </> : <small className="mt-faint">{t('Not reported by the provider')}</small>}
        </div>
        <div className="mt-cache-cell-time" role="cell" title={new Date(e.sentAt).toLocaleString()}>{ago(e.sentAt, now)}</div>
        <div className="mt-cache-cell-actions" role="cell">
          {e.listed
            ? <button type="button" className="mt-ctx-icon active" title={t('Being renewed automatically; click to remove')} aria-label={t('Remove from auto renewal')} onClick={() => removeRenewal(e.key)}><i className="fa-solid fa-arrows-rotate"></i></button>
            : <button type="button" className="mt-ctx-icon" title={full ? t('The renewal list is full') : e.state === 'none' ? t('Not cached, no renewal needed') : t('Add to auto renewal')} aria-label={t('Add to auto renewal')} disabled={full || e.state === 'none'} onClick={() => addRenewal(e.key)}><i className="fa-solid fa-arrows-rotate"></i></button>}
          <button type="button" className="mt-ctx-icon" title={t('Clear this record')} aria-label={t`Clear ${e.character || e.chat}`} onClick={() => forgetCacheEntry(e.key)}><i className="fa-solid fa-xmark"></i></button>
        </div>
      </div>
      {open ? (
        <dl className="mt-cache-facts mt-cache-detail">
          <div><dt>{t('Rule')}</dt><dd>{t(e.rule.service)} · {MODE_LABELS[e.rule.mode] ? t(MODE_LABELS[e.rule.mode]) : e.rule.mode}{e.rule.custom ? <span className="mt-ctx-badge">{e.rule.custom === 'added' ? t('Custom') : t('Overridden')}</span> : null}</dd></div>
          <div><dt>{t('Lifetime')}</dt><dd>{e.state === 'none' ? '—' : `${cacheDuration(e.lifetime)}${e.estimated && e.lifetime ? ` ${t('(estimated)')}` : ''}`}<small className="mt-faint">{t(FROM_LABELS[e.lifetimeFrom])}</small></dd></div>
          <div><dt>{t('Refreshed on read')}</dt><dd>{e.refreshOnRead === null ? t('Unpublished') : e.refreshOnRead ? t('Yes') : t('No (fixed expiry)')}</dd></div>
          <div><dt>{t('Minimum length')}</dt><dd>{e.rule.minTokens === null ? t('Unpublished') : `${e.rule.minTokens} tokens`}</dd></div>
          <div><dt>{t('Last read')}</dt><dd>{new Date(e.readAt).toLocaleTimeString()}{e.renewals ? <small className="mt-faint">{t`including ${e.renewals} renewals`}</small> : null}</dd></div>
          <div><dt>{t('Expires')}</dt><dd>{e.expiresAt ? new Date(e.expiresAt).toLocaleTimeString() : '—'}</dd></div>
          {e.renewError ? <div className="warn"><dt>{t('Renewal')}</dt><dd>{t`Stopped: ${e.renewError}`}</dd></div> : null}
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
    <Section title={t('API Connections')} sub={t('For connections that can set the lifetime in the request, AI Response Configuration decides it; for the rest you can fill it in, only for estimates')}>
      <div className="mt-cache-list mt-cache-conns" role="table" aria-label={t('API Connections')}>
        <div className="mt-cache-list-head" role="row">
          <span role="columnheader">{t('Connection')}</span><span role="columnheader">{t('Recognized as')}</span><span role="columnheader">{t('Lifetime')}</span><span role="columnheader" className="mt-cache-head-end">{t('Settings')}</span>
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
          {active ? <span className="mt-ctx-badge">{t('Current')}</span> : null}
          <small className="mt-faint">{model || t('No model selected')}</small>
        </button>
        <div className="mt-cache-cell-setup" role="cell">
          <span>{t(policy.rule.service)}{policy.rule.custom ? <span className="mt-ctx-badge">{policy.rule.custom === 'added' ? t('Custom') : t('Overridden')}</span> : null}</span>
          <small className="mt-faint">{t(MODE_LABELS[policy.rule.mode])}{policy.confidence === 'inferred' ? ` · ${t('inferred')}` : ''}</small>
        </div>
        <div className="mt-cache-cell-state" role="cell">
          <span>{none ? t('Not cached') : policy.seconds ? `${cacheDuration(policy.seconds)}${policy.estimated ? ` ${t('(estimated)')}` : ''}` : t('Unknown')}</span>
          {!none ? <small className="mt-faint">{t(FROM_LABELS[policy.from])}</small> : null}
        </div>
        <div className="mt-cache-cell-ttl" role="cell">
          {none ? <span className="mt-faint">—</span> : policy.settable ? <small className="mt-faint" title={t('Set by the prompt cache duration in AI Response Configuration')}>{t('Set in AI Response Configuration')}</small> : (
            <span className="mt-cache-ttl">
              <select className="text_pole" value={manual ? 'manual' : 'builtin'} aria-label={t`Cache lifetime for ${profile.name}`} onChange={e => setManual(e.target.value === 'manual' ? policy.seconds || 300 : null)}>
                <option value="builtin">{policy.rule.custom === 'added' ? t('By rule') : t('Built-in')} ({(manual ? cacheTtlBuiltin(profile.id, model) : policy.seconds) ? cacheDuration(manual ? cacheTtlBuiltin(profile.id, model) : policy.seconds) : t('Unknown')})</option>
                <option value="manual">{t('Enter manually')}</option>
              </select>
              {manual ? <DurationInput value={manual} min={30} onCommit={v => setManual(v)} label={t`Cache lifetime for ${profile.name}`} /> : null}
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
