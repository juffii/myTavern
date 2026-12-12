/**
 * Prompt cache rules: what a connection is recognized as (and what that means for its cache), the
 * user's own rules and overrides with their editor, the bundled rules, and checks of their sources.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { CACHE_RULES, CACHE_RULES_VERIFIED_AT, userCacheRuleErrors, type CachePolicy, type CacheMode, type CacheRule, type BreakpointStyle } from '@core/context/cache-rules';
import { blankUserRule, userRuleError, type UserCacheRule } from '@core/context/cache-user-rules';
import { CACHE_RULE_SOURCES, CACHE_SOURCE_REVIEW_DAYS, cacheRuleReview, type CacheSourceId, type CacheSourceStatus } from '@core/context/cache-rule-sources';
import { CONNECTION_SERVICES as CACHE_SERVICES, parseRoute } from '@core/llm/connection-id';
import type { ConnectionProfile } from '@core/llm/types';
import { api } from '../api';
import { notify, saveSettings } from '../store';
import { st } from '../st/state';
import { confirmPopup } from '../st/popup';
import { useVersion } from './kit';
import { t } from '../i18n';
import { isAdminUser } from '../account';
import { DurationInput, NumberInput, Row, Section, Switch } from './context-kit';

const MODE_NAMES: Record<CacheMode, string> = { implicit: 'Automatic prefix', explicit: 'Explicit breakpoints', none: 'No caching', unknown: 'Unknown' };
const modes = (m: CacheMode) => t(MODE_NAMES[m]);
export const cacheDuration = (seconds: number | null) => seconds === null ? t('Unpublished') : seconds === 0 ? t('Unknown or not applicable') : seconds % 3600 === 0 ? t`${seconds / 3600} h` : seconds % 60 === 0 ? t`${seconds / 60} min` : t`${seconds} s`;
/** `openrouter>amazon bedrock` → OpenRouter → amazon bedrock */
const routeLabel = (pattern: string) => {
  const r = parseRoute(pattern);
  return `${CACHE_SERVICES[r.service]?.name ?? r.service}${r.protocol ? ` ${t`(${r.protocol} protocol)`}` : ''}${r.upstream ? ` → ${r.upstream}` : ''}`;
};
function SourceLinks({ ids }: { ids?: readonly string[] }) {
  const links = (ids ?? []).flatMap(id => {
    const source = CACHE_RULE_SOURCES[id as CacheSourceId];
    return source ? [<a key={id} href={source.url} target="_blank" rel="noreferrer">{source.name}</a>] : [];
  });
  return <>{links.flatMap((link, i) => i ? [' · ', link] : [link])}</>;
}

/**
 * How a connection was recognized and what its rule says, beyond what the connection's row already
 * shows (service, cache method, lifetime): the recognition path, the rule's models and specs, notes.
 */
export function CacheRecognition({ policy, profile, onMode }: { policy: CachePolicy; profile?: ConnectionProfile; onMode?: (mode: ConnectionProfile['cacheMode']) => Promise<void> }) {
  const rule = policy.rule;
  const review = cacheRuleReview(rule.sourceIds ?? []);
  const matched = { endpoint: t('API URL'), source: t('API source (inferred for proxies)'), protocol: t('API protocol'), none: t('Not recognized') }[policy.matchedBy];
  const notes: string[] = [];
  if (policy.confidence === 'inferred') notes.push(policy.matchedBy === 'source' ? t('Inferred from the API source; check that the proxy passes the cache parameters through.') : t('Inferred from a general rule; the provider\'s usage is what counts.'));
  if (policy.maxRetentionSeconds) notes.push(t`Requested retention is at most ${cacheDuration(policy.maxRetentionSeconds)}; the countdown assumes ${cacheDuration(policy.seconds)}, and hits are not guaranteed throughout.`);
  if (rule.adapterSupported === false) notes.push(`${rule.serviceNote ?? t('This API has no request adapter yet.')} ${t('Hit prediction and renewal are paused.')}`);
  else if (rule.serviceNote) notes.push(rule.serviceNote);
  if (policy.service === 'openrouter') notes.push(policy.upstreamFixed ? t`Fixed upstream: ${policy.upstream}` : t('The upstream is not fixed, so the actual provider is unknown and renewal is paused. Pin a single upstream with provider.only, turn off allow_fallbacks, and recognize again.'));
  if (!policy.predictable) notes.push(t('Extra parameters change what is cached, so hit prediction is paused; actual hits are what the provider reports.'));
  if (review.stale && !rule.custom) notes.push(t`The rule was not reviewed in over ${CACHE_SOURCE_REVIEW_DAYS} days or has no official source; check it on the Cache rules page.`);
  const known = rule.id !== 'unknown';
  const specs: Array<[string, ReactNode]> = known ? [
    [t('Minimum length'), rule.minTokens === null ? t('Unpublished') : `${rule.minTokens} tokens`],
    [t('Breakpoints'), rule.mode === 'explicit' ? t`Up to ${rule.maxBreakpoints}` : t('Not used')],
    [t('Refreshed on read'), policy.refreshOnRead === null ? t('Unpublished') : policy.refreshOnRead ? t('Yes') : t('No')],
    [t('Long cache'), rule.longTtl ? cacheDuration(rule.longTtl) : t('Not supported')],
    [t('Rule verified'), rule.custom === 'added' ? t('Custom') : review.verifiedAt ?? t('Not verified')],
  ] : [];
  const showMode = profile && onMode && ((rule.supportedModes?.length ?? 0) > 1 || (profile.cacheMode && profile.cacheMode !== 'auto'));
  return (
    <div className="mt-cache-recog">
      <div className="mt-cache-path" aria-label={t('Recognition path')}>
        <span className="mt-cache-label">{t('Recognition path')}</span>
        <code>{policy.route}</code><i>›</i><code>{policy.normalizedModel || policy.model || t('No model selected')}</code><i>›</i><code>{known ? rule.id : t('No rule matched')}</code>
        <small className="mt-faint">{t`By ${matched}`}{rule.custom ? ` · ${rule.custom === 'added' ? t('Custom rule') : t('Overridden')}` : ''}</small>
      </div>
      {known ? <p className="mt-cache-scope"><span className="mt-cache-label">{t('Rule applies to')}</span>{rule.models}</p> : null}
      {specs.length ? <dl className="mt-cache-facts">{specs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl> : null}
      {rule.note ? <p className="mt-cache-note">{t(rule.note)}{rule.sourceIds?.length ? <> {t('Official docs:')} <SourceLinks ids={rule.sourceIds} /></> : null}</p> : null}
      {notes.map(n => <p key={n} className="mt-cache-warn"><i className="fa-solid fa-triangle-exclamation"></i>{n}</p>)}
      {showMode ? (
        <Row label={t('Cache mode')} hint={t('Choose when the provider supports several')}>
          <select className="text_pole" aria-label={t('Cache mode')} value={profile.cacheMode ?? 'auto'} onChange={e => void onMode(e.target.value as ConnectionProfile['cacheMode'])}>
            <option value="auto">{t('Provider default')}</option>
            {(['implicit', 'explicit'] as const).map(mode => <option key={mode} value={mode} disabled={!(rule.supportedModes ?? [rule.mode]).includes(mode)}>{modes(mode)}</option>)}
          </select>
        </Row>
      ) : null}
    </div>
  );
}

const ruleServices = [...new Set(CACHE_RULES.flatMap(r => r.routes.map(p => parseRoute(p).service)))];
const BUNDLED = new Set(CACHE_RULES.map(r => r.id));
const STYLE_LABELS: Record<BreakpointStyle, string> = { tail: 'Last few messages', 'last-safe': 'Before the latest turn', 'first-last': 'First and last (OpenAI)' };
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 显式断点 · 5 分钟 · 1024 起 */
const capsText = (r: { mode: CacheMode; ttl: number | null; minTokens: number | null; maxBreakpoints: number }) =>
  [modes(r.mode), r.mode === 'explicit' ? t`${r.maxBreakpoints} breakpoints` : '', r.mode === 'none' ? '' : cacheDuration(r.ttl), r.minTokens ? t`from ${r.minTokens} tokens` : ''].filter(Boolean).join(' · ');

/** The open connection, for testing a rule against it and filling one in from it. */
export interface CurrentConnection { service: string; route: string; host: string; model: string; normalizedModel: string }

/** The user's rules, the bundled ones (each can be overridden), and checks of the official sources. */
export function RulesPage({ currentId, current }: { currentId?: string; current: CurrentConnection }) {
  useVersion();
  const [editing, setEditing] = useState<UserCacheRule | null>(null);
  const rules = st.settings?.cacheRules ?? [];
  const save = (next: UserCacheRule[]) => saveSettings({ cacheRules: next }).catch(err => notify('error', (err as Error).message, t('Could not save cache rules')));
  const upsert = (rule: UserCacheRule) => void save(rules.some(r => r.id === rule.id) ? rules.map(r => (r.id === rule.id ? rule : r)) : [rule, ...rules]);
  if (editing) return <RuleEditor rule={editing} current={current} onCancel={() => setEditing(null)} onSave={rule => { upsert(rule); setEditing(null); }} />;
  const overrideOf = (bundled: CacheRule) => rules.find(r => r.overrides === bundled.id) ?? {
    ...blankUserRule(), overrides: bundled.id, models: bundled.models, mode: bundled.mode, minTokens: bundled.minTokens, ttl: bundled.ttl,
    refreshOnRead: bundled.refreshOnRead, maxBreakpoints: bundled.maxBreakpoints, breakpoints: bundled.breakpoints,
  };
  return (
    <>
      <UserRules rules={rules} onSave={save} onEdit={setEditing} />
      <BundledRules currentId={currentId} overridden={new Set(rules.filter(r => r.overrides && r.enabled).map(r => r.overrides!))} onOverride={r => setEditing(overrideOf(r))} />
      <SourceChecks />
    </>
  );
}

function UserRules({ rules, onSave, onEdit }: { rules: UserCacheRule[]; onSave: (next: UserCacheRule[]) => void; onEdit: (rule: UserCacheRule) => void }) {
  const errors = userCacheRuleErrors();
  const move = (i: number, by: number) => {
    const next = [...rules];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    onSave(next);
  };
  const remove = async (rule: UserCacheRule) => {
    if (await confirmPopup(t`Delete the rule "${rule.models || rule.id}"?`)) onSave(rules.filter(r => r.id !== rule.id));
  };
  return (
    <Section title={t('My rules')} sub={t('New rules are matched before built-in ones, and the first match in list order applies; overrides only replace the parameters of their built-in rule')} actions={
      <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => onEdit(blankUserRule())}><i className="fa-solid fa-plus"></i><span>{t('New rule')}</span></button>
    }>
      {rules.length ? (
        <div className="mt-rule-list">
          {rules.map((r, i) => {
            const base = r.overrides ? CACHE_RULES.find(b => b.id === r.overrides) : undefined;
            const added = !r.overrides;
            return (
              <div key={r.id} className={`mt-rule-item ${r.enabled ? '' : 'off'}`}>
                <Switch checked={r.enabled} onChange={v => onSave(rules.map(x => (x.id === r.id ? { ...x, enabled: v } : x)))} title={r.enabled ? t('Disable') : t('Enable')} />
                <div className="mt-rule-main">
                  <div className="mt-rule-name">
                    <b>{r.models || base?.models || t('Untitled rule')}</b>
                    <span className="mt-ctx-badge">{added ? t('New rule') : t`Overrides ${r.overrides}`}</span>
                  </div>
                  <small className="mt-faint">
                    {added ? [r.routes.map(routeLabel).join(t(', ')), r.endpoint ? t`URL contains ${r.endpoint}` : '', r.match ? t`Model /${r.match}/` : t('All models')].filter(Boolean).join(' · ') : base ? base.routes.map(routeLabel).join(t(', ')) : ''}
                  </small>
                  <small>{capsText(r)}{r.note ? <span className="mt-faint"> — {r.note}</span> : null}</small>
                  {errors[r.id] ? <small className="mt-err"><i className="fa-solid fa-triangle-exclamation"></i> {t`Not in effect: ${t(errors[r.id])}`}</small> : null}
                </div>
                <div className="mt-rule-actions">
                  {added ? <>
                    <button type="button" className="mt-ctx-icon" title={t('Move up')} aria-label={t('Move up')} disabled={i === 0} onClick={() => move(i, -1)}><i className="fa-solid fa-arrow-up"></i></button>
                    <button type="button" className="mt-ctx-icon" title={t('Move down')} aria-label={t('Move down')} disabled={i === rules.length - 1} onClick={() => move(i, 1)}><i className="fa-solid fa-arrow-down"></i></button>
                  </> : null}
                  <button type="button" className="mt-ctx-icon" title={t('Edit')} aria-label={t`Edit ${r.models || r.id}`} onClick={() => onEdit(r)}><i className="fa-solid fa-pen"></i></button>
                  <button type="button" className="mt-ctx-icon mt-err" title={t('Delete')} aria-label={t`Delete ${r.models || r.id}`} onClick={() => void remove(r)}><i className="fa-regular fa-trash-can"></i></button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-cache-empty">
          <i className="fa-solid fa-pen-ruler"></i>
          <span>{t('No custom rules yet')}</span>
          <small className="mt-faint">{t('A new rule can set the caching method and duration for an unrecognized relay API; you can also click "Override" on a built-in rule below to change its parameters')}</small>
        </div>
      )}
    </Section>
  );
}

function BundledRules({ currentId, overridden, onOverride }: { currentId?: string; overridden: ReadonlySet<string>; onOverride: (rule: CacheRule) => void }) {
  const [query, setQuery] = useState('');
  const [service, setService] = useState('');
  const q = query.trim().toLowerCase();
  const list = CACHE_RULES.filter(r => (!service || r.routes.some(p => parseRoute(p).service === service))
    && (!q || `${r.id} ${r.vendor} ${r.models} ${r.note} ${r.routes.map(routeLabel).join(' ')}`.toLowerCase().includes(q)));
  return (
    <Section title={t('Built-in rules')} sub={t`${list.length} / ${CACHE_RULES.length} rules · matched in order · verified ${CACHE_RULES_VERIFIED_AT}`} actions={
      <>
        <select className="text_pole mt-cache-filter" aria-label={t('Filter by API')} value={service} onChange={e => setService(e.target.value)}>
          <option value="">{t('All APIs')}</option>
          {ruleServices.map(id => <option key={id} value={id}>{CACHE_SERVICES[id]?.name ?? id}</option>)}
        </select>
        <input className="text_pole mt-cache-search" type="search" aria-label={t('Search cache rules')} placeholder={t('Search models, APIs or notes')} value={query} onChange={e => setQuery(e.target.value)} />
      </>
    }>
      <div className="mt-ctx-table-wrap mt-cache-rules-scroll">
        <table className="mt-ctx-table mt-cache-rule-table">
          <thead><tr><th>{t('Model')}</th><th>{t('APIs')}</th><th>{t('Method')}</th><th>{t('Minimum length')}</th><th>{t('Lifetime')}</th><th>{t('Notes')}</th><th></th></tr></thead>
          <tbody>{list.map(r => (
            <tr key={r.id} className={r.id === currentId ? 'active' : undefined} aria-current={r.id === currentId ? 'true' : undefined}>
              <td><strong>{r.vendor}</strong><small>{r.models}</small><small className="mt-faint"><code>{r.id}</code>{r.id === currentId ? ` · ${t('Current connection')}` : ''}</small></td>
              <td>{r.routes.map(p => <small key={p}>{routeLabel(p)}</small>)}</td>
              <td>{modes(r.mode)}{(r.supportedModes?.length ?? 0) > 1 ? <small className="mt-faint">{t`Optional: ${r.supportedModes!.filter(m => m !== r.mode).map(m => modes(m)).join(t(', '))}`}</small> : null}{r.maxBreakpoints ? <small className="mt-faint">{t`Up to ${r.maxBreakpoints} breakpoints`}</small> : null}</td>
              <td className="mt-ctx-nowrap">{r.minTokens ?? <span className="mt-faint">{t('Per request or unpublished')}</span>}{r.tokenStep > 1 ? <small className="mt-faint">{t`In steps of ${r.tokenStep}`}</small> : null}</td>
              <td>{cacheDuration(r.ttl)}{r.ttlKind === 'estimate' ? ` ${t('(estimated)')}` : ''}<small className="mt-faint">{r.refreshOnRead === null ? t('Refresh unpublished') : r.refreshOnRead ? t('Refreshed on read') : t('Not refreshed on read')}</small>{r.longTtl ? <small className="mt-faint">{t`Long cache ${cacheDuration(r.longTtl)}`}</small> : null}{r.maxRetention ? <small className="mt-faint">{t`Retained at most ${cacheDuration(r.maxRetention)}`}</small> : null}</td>
              <td>{r.note}<small className="mt-faint">{t`Verified ${r.verifiedAt ?? t('never')}`}{cacheRuleReview(r.sourceIds ?? []).stale ? ` ${t('(needs review)')}` : ''}{r.sourceIds?.length ? <> · <SourceLinks ids={r.sourceIds} /></> : null}</small></td>
              <td className="mt-ctx-nowrap">
                {overridden.has(r.id) ? <span className="mt-ctx-badge">{t('Overridden')}</span> : null}
                <button type="button" className="mt-ctx-link" onClick={() => onOverride(r)}>{overridden.has(r.id) ? t('Edit override') : t('Override')}</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!list.length ? <div className="mt-empty">{t('No matching rules')}</div> : null}
      </div>
    </Section>
  );
}

function SourceChecks() {
  const [status, setStatus] = useState<CacheSourceStatus>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void api.cacheRuleStatus().then(value => { if (live) setStatus(value); }).catch(err => { if (live) setError(String(err)); });
    return () => { live = false; };
  }, []);
  const check = async () => {
    setBusy(true); setError('');
    try { setStatus(await api.checkCacheRules()); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  const setAuto = async (auto: boolean) => {
    if (!status) return;
    const previous = status;
    setStatus({ ...status, auto }); setBusy(true); setError('');
    try { setStatus(await api.autoCheckCacheRules(auto)); }
    catch (err) { setStatus(previous); setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  const changed = Object.values(status?.sources ?? {}).filter(x => x?.changedAt).length;
  // the checks are the server's, for every user: only an admin runs them or turns them on and off
  const admin = isAdminUser();
  return (
    <Section title={t('Official sources')} sub={`${t('Only compares the documents; rules are not changed automatically')}${changed ? ` · ${t`${changed} sources changed, needs review`}` : ''}${admin ? '' : ` · ${t('Only an admin may run the checks')}`}`} actions={admin ? (
      <>
        <Switch checked={status?.auto ?? false} disabled={busy || !status} onChange={v => void setAuto(v)} label={t('Check daily')} title={t('Check the caching docs every day')} />
        <button type="button" className="menu_button menu_button_icon" disabled={busy} onClick={() => void check()}>
          <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}`}></i><span>{busy ? t('Checking…') : t('Check for changes')}</span>
        </button>
      </>
    ) : undefined}>
      {error ? <div className="mt-ctx-note warn" role="alert"><i className="fa-solid fa-triangle-exclamation"></i><span>{error}</span></div> : null}
      <div className="mt-cache-sources">
        {Object.entries(CACHE_RULE_SOURCES).map(([id, source]) => {
          const checked = status?.sources[id as CacheSourceId];
          const [cls, text] = checked?.error ? ['bad', t`Check failed: ${checked.error}`] : checked?.checkedAt ? checked.changedAt ? ['warn', t('Changed, needs review')] : ['good', t('No changes')] : ['', t('Not checked yet')];
          return (
            <div key={id} className={`mt-cache-source ${cls}`} title={checked?.checkedAt ? t`Checked ${new Date(checked.checkedAt).toLocaleString()}` : undefined}>
              <a href={source.url} target="_blank" rel="noreferrer">{source.name}</a>
              <small>{text}</small>
              <small className="mt-faint">{t`Verified ${source.verifiedAt}`}</small>
            </div>
          );
        })}
      </div>
    </Section>
  );
}

/** A number, or null for "unpublished" / "unknown". */
function OptionalNumber({ value, onChange, unknown, label, min = 0 }: { value: number | null; onChange: (v: number | null) => void; unknown: string; label: string; min?: number }) {
  return (
    <span className="mt-rule-optional">
      {value === null ? null : <NumberInput value={value} min={min} onCommit={onChange} title={label} />}
      <label className="checkbox_label"><input type="checkbox" checked={value === null} onChange={e => onChange(e.target.checked ? null : min || 1024)} />{unknown}</label>
    </span>
  );
}

function RuleEditor({ rule, current, onCancel, onSave }: { rule: UserCacheRule; current: CurrentConnection; onCancel: () => void; onSave: (rule: UserCacheRule) => void }) {
  const [d, setD] = useState(rule);
  const set = (patch: Partial<UserCacheRule>) => setD(x => ({ ...x, ...patch }));
  const base = d.overrides ? CACHE_RULES.find(r => r.id === d.overrides) : undefined;
  const isNew = !(st.settings?.cacheRules ?? []).some(r => r.id === rule.id);
  const error = userRuleError(d, BUNDLED);
  const [routesText, setRoutesText] = useState(d.routes.join(', '));
  const setRoutes = (text: string) => { setRoutesText(text); set({ routes: text.split(/[,，\s]+/).map(x => x.trim().toLowerCase()).filter(Boolean) }); };
  // whether the open connection would use this rule
  let test: string | null = null;
  if (!d.overrides && !error) {
    const route = current.route ? parseRoute(current.route) : null;
    const byRoute = !d.routes.length || (!!route && d.routes.some(p => { const r = parseRoute(p); return r.service === route.service && (!r.protocol || r.protocol === route.protocol) && (!r.upstream || r.upstream === route.upstream); }));
    const byEndpoint = !d.endpoint || current.host.includes(d.endpoint.toLowerCase());
    const byModel = new RegExp(d.match).test(current.normalizedModel);
    test = byRoute && byEndpoint && byModel ? t('The current connection would use this rule') : t`The current connection does not match: ${[!byRoute ? t('API') : '', !byEndpoint ? t('URL') : '', !byModel ? t('Model') : ''].filter(Boolean).join(t(', '))}`;
  }
  const fromCurrent = () => {
    const known = current.service && current.service !== 'unknown';
    const routes = known ? [current.route] : [];
    setRoutesText(routes.join(', '));
    set({ routes, endpoint: known ? '' : current.host, match: current.normalizedModel ? `^${escapeRegex(current.normalizedModel)}$` : '', models: d.models || current.model });
  };
  return (
    <Section title={d.overrides ? t`Override built-in rule ${d.overrides}` : isNew ? t('New rule') : t('Edit Rule')} sub={d.overrides ? t('Only the cache parameters are replaced; the APIs and models come from the built-in rule') : t('Matched before built-in rules; applies only when the API route, API URL and model all match (empty ones are not restricted)')} actions={
      <>
        <button type="button" className="menu_button" onClick={onCancel}>{t('Cancel')}</button>
        <button type="button" className="menu_button menu_button_icon mt-ctx-primary" disabled={!!error} onClick={() => onSave(d)}><i className="fa-solid fa-check"></i><span>{t('Save')}</span></button>
      </>
    }>
      <div className="mt-rule-editor">
        <div className="mt-rule-form">
          <h4>{t('Scope')}</h4>
          {base ? (
            <dl className="mt-cache-facts">
              <div><dt>{t('Model')}</dt><dd>{base.models}</dd></div>
              <div><dt>{t('APIs')}</dt><dd>{base.routes.map(routeLabel).join(t(', '))}</dd></div>
              <div><dt>{t('Current parameters')}</dt><dd>{capsText(base)}</dd></div>
            </dl>
          ) : <>
            <label className="mt-rule-field"><span>{t('Name')}</span><input className="text_pole" value={d.models} placeholder={t('e.g. My relay Claude')} onChange={e => set({ models: e.target.value })} /></label>
            <label className="mt-rule-field">
              <span>{t('API route')}</span>
              <span className="mt-rule-inline">
                <input className="text_pole" value={routesText} placeholder={t('e.g. anthropic, openrouter>anthropic (optional)')} onChange={e => setRoutes(e.target.value)} />
                <select className="text_pole" value="" aria-label={t('Add API')} onChange={e => e.target.value && setRoutes([...d.routes, e.target.value].join(', '))}>
                  <option value="">{t('Add API…')}</option>
                  {Object.values(CACHE_SERVICES).map(svc => <option key={svc.id} value={svc.id}>{svc.name}</option>)}
                </select>
              </span>
              <small className="mt-faint">{t('Format: api[@protocol][>upstream], several separated by commas')}</small>
            </label>
            <label className="mt-rule-field"><span>{t('API URL contains')}</span><input className="text_pole" value={d.endpoint} placeholder={t('e.g. my-proxy.example.com (optional)')} onChange={e => set({ endpoint: e.target.value.trim() })} /><small className="mt-faint">{t('For relay URLs whose service can\'t be recognized')}</small></label>
            <label className="mt-rule-field"><span>{t('Model match')}</span><input className="text_pole mt-ctx-mono" value={d.match} placeholder={t('Regex; empty matches all models')} onChange={e => set({ match: e.target.value })} /><small className="mt-faint">{t('Matches the normalized model ID (lowercase, without the provider prefix);')} {t('current:')} <code>{current.normalizedModel || '—'}</code></small></label>
            <div className="mt-rule-inline">
              <button type="button" className="menu_button menu_button_icon" onClick={fromCurrent}><i className="fa-solid fa-wand-magic-sparkles"></i><span>{t('Fill in from the current connection')}</span></button>
              {test ? <small className={test === t('The current connection would use this rule') ? 'mt-good' : 'mt-faint'}>{test}</small> : null}
            </div>
          </>}
        </div>
        <div className="mt-rule-form">
          <h4>{t('Cache parameters')}</h4>
          <Row label={t('Caching method')}>
            <select className="text_pole" value={d.mode} onChange={e => set({ mode: e.target.value as CacheMode, ...(e.target.value === 'explicit' && !d.maxBreakpoints ? { maxBreakpoints: 4 } : {}) })}>
              {(Object.keys(MODE_NAMES) as CacheMode[]).map(m => <option key={m} value={m}>{modes(m)}</option>)}
            </select>
          </Row>
          {d.mode === 'explicit' ? <>
            <Row label={t('Breakpoint count')} hint={t('The most cache breakpoints marked in a request')}><NumberInput value={d.maxBreakpoints} min={1} max={64} onCommit={v => set({ maxBreakpoints: v })} title={t('count')} /></Row>
            <Row label={t('Breakpoint placement')}>
              <select className="text_pole" value={d.breakpoints} onChange={e => set({ breakpoints: e.target.value as BreakpointStyle })}>
                {(Object.keys(STYLE_LABELS) as BreakpointStyle[]).map(b => <option key={b} value={b}>{t(STYLE_LABELS[b])}</option>)}
              </select>
            </Row>
          </> : null}
          {d.mode !== 'none' ? <>
            <Row label={t('Lifetime')} hint={t('Used for the countdown, hit prediction and when to renew')}>
              <span className="mt-rule-optional">
                {d.ttl === null ? null : <DurationInput value={d.ttl} min={1} onCommit={v => set({ ttl: v })} label={t('Lifetime')} />}
                <label className="checkbox_label"><input type="checkbox" checked={d.ttl === null} onChange={e => set({ ttl: e.target.checked ? null : 300 })} />{t('Unknown')}</label>
              </span>
            </Row>
            <Row label={t('Refreshed on read')} hint={t('Whether a cache hit restarts the timer; caches that don\'t refresh can\'t be renewed')}>
              <select className="text_pole" value={d.refreshOnRead === null ? 'null' : String(d.refreshOnRead)} onChange={e => set({ refreshOnRead: e.target.value === 'null' ? null : e.target.value === 'true' })}>
                <option value="true">{t('Yes')}</option><option value="false">{t('No')}</option><option value="null">{t('Unpublished')}</option>
              </select>
            </Row>
            <Row label={t('Minimum length')} hint={t('Prefixes shorter than this many tokens are not cached')}>
              <OptionalNumber value={d.minTokens} onChange={v => set({ minTokens: v })} unknown={t('Unpublished')} label="tokens" />
            </Row>
          </> : null}
          <label className="mt-rule-field"><span>{t('Notes')}</span><textarea className="text_pole textarea_compact" rows={2} value={d.note} placeholder={t('Optional')} onChange={e => set({ note: e.target.value })} /></label>
        </div>
      </div>
      {error ? <div className="mt-ctx-note warn" role="alert"><i className="fa-solid fa-triangle-exclamation"></i><span>{error}</span></div> : null}
    </Section>
  );
}
