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
import { DurationInput, NumberInput, Row, Section, Switch } from './context-kit';

const modes: Record<CacheMode, string> = { implicit: '自动前缀', explicit: '显式断点', none: '无缓存', unknown: '未知' };
export const cacheDuration = (seconds: number | null) => seconds === null ? '未公开' : seconds === 0 ? '未知或不适用' : seconds % 3600 === 0 ? `${seconds / 3600} 小时` : seconds % 60 === 0 ? `${seconds / 60} 分钟` : `${seconds} 秒`;
/** `openrouter>amazon bedrock` → OpenRouter → amazon bedrock */
const routeLabel = (pattern: string) => {
  const r = parseRoute(pattern);
  return `${CACHE_SERVICES[r.service]?.name ?? r.service}${r.protocol ? `（${r.protocol} 协议）` : ''}${r.upstream ? ` → ${r.upstream}` : ''}`;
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
  const matched = { endpoint: '接口地址', source: 'API 来源（代理推断）', protocol: '接口协议', none: '未识别' }[policy.matchedBy];
  const notes: string[] = [];
  if (policy.confidence === 'inferred') notes.push(policy.matchedBy === 'source' ? '按 API 来源推断，需确认代理是否透传缓存参数。' : '按通用规则推断，实际以服务商 usage 为准。');
  if (policy.maxRetentionSeconds) notes.push(`请求最长保留 ${cacheDuration(policy.maxRetentionSeconds)}；倒计时按 ${cacheDuration(policy.seconds)} 估算，不保证一直命中。`);
  if (rule.adapterSupported === false) notes.push(`${rule.serviceNote ?? '此接口尚未接入请求适配器。'}命中预测与续期已暂停。`);
  else if (rule.serviceNote) notes.push(rule.serviceNote);
  if (policy.service === 'openrouter') notes.push(policy.upstreamFixed ? `固定上游：${policy.upstream}` : '上游未固定，无法确认实际服务商，续期暂停。用 provider.only 指定单一上游并关闭 allow_fallbacks 后重新识别。');
  if (!policy.predictable) notes.push('额外参数改变了缓存内容，命中预测已暂停；实际命中以服务商返回为准。');
  if (review.stale && !rule.custom) notes.push(`规则超过 ${CACHE_SOURCE_REVIEW_DAYS} 天未复核或缺少官方来源，可在「缓存规则」页检查。`);
  const known = rule.id !== 'unknown';
  const specs: Array<[string, ReactNode]> = known ? [
    ['最低长度', rule.minTokens === null ? '未公开' : `${rule.minTokens} tokens`],
    ['断点', rule.mode === 'explicit' ? `最多 ${rule.maxBreakpoints} 个` : '不使用'],
    ['读取刷新', policy.refreshOnRead === null ? '未公开' : policy.refreshOnRead ? '是' : '否'],
    ['长缓存', rule.longTtl ? cacheDuration(rule.longTtl) : '不支持'],
    ['规则核实', rule.custom === 'added' ? '自定义' : review.verifiedAt ?? '未核实'],
  ] : [];
  const showMode = profile && onMode && ((rule.supportedModes?.length ?? 0) > 1 || (profile.cacheMode && profile.cacheMode !== 'auto'));
  return (
    <div className="mt-cache-recog">
      <div className="mt-cache-path" aria-label="识别路径">
        <span className="mt-cache-label">识别路径</span>
        <code>{policy.route}</code><i>›</i><code>{policy.normalizedModel || policy.model || '未选择模型'}</code><i>›</i><code>{known ? rule.id : '未命中规则'}</code>
        <small className="mt-faint">依据 {matched}{rule.custom ? ` · ${rule.custom === 'added' ? '自定义规则' : '已覆盖'}` : ''}</small>
      </div>
      {known ? <p className="mt-cache-scope"><span className="mt-cache-label">规则适用</span>{rule.models}</p> : null}
      {specs.length ? <dl className="mt-cache-facts">{specs.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl> : null}
      {rule.note ? <p className="mt-cache-note">{rule.note}{rule.sourceIds?.length ? <> 官方说明：<SourceLinks ids={rule.sourceIds} /></> : null}</p> : null}
      {notes.map(n => <p key={n} className="mt-cache-warn"><i className="fa-solid fa-triangle-exclamation"></i>{n}</p>)}
      {showMode ? (
        <Row label="缓存模式" hint="服务商同时支持多种方式时可指定">
          <select className="text_pole" aria-label="缓存模式" value={profile.cacheMode ?? 'auto'} onChange={e => void onMode(e.target.value as ConnectionProfile['cacheMode'])}>
            <option value="auto">服务商默认</option>
            {(['implicit', 'explicit'] as const).map(mode => <option key={mode} value={mode} disabled={!(rule.supportedModes ?? [rule.mode]).includes(mode)}>{modes[mode]}</option>)}
          </select>
        </Row>
      ) : null}
    </div>
  );
}

const ruleServices = [...new Set(CACHE_RULES.flatMap(r => r.routes.map(p => parseRoute(p).service)))];
const BUNDLED = new Set(CACHE_RULES.map(r => r.id));
const STYLE_LABELS: Record<BreakpointStyle, string> = { tail: '最后几条消息', 'last-safe': '最新回合之前', 'first-last': '首尾（OpenAI）' };
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 显式断点 · 5 分钟 · 1024 起 */
const capsText = (r: { mode: CacheMode; ttl: number | null; minTokens: number | null; maxBreakpoints: number }) =>
  [modes[r.mode], r.mode === 'explicit' ? `${r.maxBreakpoints} 个断点` : '', r.mode === 'none' ? '' : cacheDuration(r.ttl), r.minTokens ? `${r.minTokens} tokens 起` : ''].filter(Boolean).join(' · ');

/** The open connection, for testing a rule against it and filling one in from it. */
export interface CurrentConnection { service: string; route: string; host: string; model: string; normalizedModel: string }

/** The user's rules, the bundled ones (each can be overridden), and checks of the official sources. */
export function RulesPage({ currentId, current }: { currentId?: string; current: CurrentConnection }) {
  useVersion();
  const [editing, setEditing] = useState<UserCacheRule | null>(null);
  const rules = st.settings?.cacheRules ?? [];
  const save = (next: UserCacheRule[]) => saveSettings({ cacheRules: next }).catch(err => notify('error', (err as Error).message, '保存缓存规则失败'));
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
    if (await confirmPopup(`删除规则「${rule.models || rule.id}」？`)) onSave(rules.filter(r => r.id !== rule.id));
  };
  return (
    <Section title="我的规则" sub="新规则先于内置规则匹配，按列表顺序先命中者生效；覆盖只替换对应内置规则的参数" actions={
      <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => onEdit(blankUserRule())}><i className="fa-solid fa-plus"></i><span>新建规则</span></button>
    }>
      {rules.length ? (
        <div className="mt-rule-list">
          {rules.map((r, i) => {
            const base = r.overrides ? CACHE_RULES.find(b => b.id === r.overrides) : undefined;
            const added = !r.overrides;
            return (
              <div key={r.id} className={`mt-rule-item ${r.enabled ? '' : 'off'}`}>
                <Switch checked={r.enabled} onChange={v => onSave(rules.map(x => (x.id === r.id ? { ...x, enabled: v } : x)))} title={r.enabled ? '停用' : '启用'} />
                <div className="mt-rule-main">
                  <div className="mt-rule-name">
                    <b>{r.models || base?.models || '未命名规则'}</b>
                    <span className="mt-ctx-badge">{added ? '新规则' : `覆盖 ${r.overrides}`}</span>
                  </div>
                  <small className="mt-faint">
                    {added ? [r.routes.map(routeLabel).join('、'), r.endpoint ? `地址含 ${r.endpoint}` : '', r.match ? `模型 /${r.match}/` : '全部模型'].filter(Boolean).join(' · ') : base ? base.routes.map(routeLabel).join('、') : ''}
                  </small>
                  <small>{capsText(r)}{r.note ? <span className="mt-faint"> — {r.note}</span> : null}</small>
                  {errors[r.id] ? <small className="mt-err"><i className="fa-solid fa-triangle-exclamation"></i> 未生效：{errors[r.id]}</small> : null}
                </div>
                <div className="mt-rule-actions">
                  {added ? <>
                    <button type="button" className="mt-ctx-icon" title="上移" aria-label="上移" disabled={i === 0} onClick={() => move(i, -1)}><i className="fa-solid fa-arrow-up"></i></button>
                    <button type="button" className="mt-ctx-icon" title="下移" aria-label="下移" disabled={i === rules.length - 1} onClick={() => move(i, 1)}><i className="fa-solid fa-arrow-down"></i></button>
                  </> : null}
                  <button type="button" className="mt-ctx-icon" title="编辑" aria-label={`编辑 ${r.models || r.id}`} onClick={() => onEdit(r)}><i className="fa-solid fa-pen"></i></button>
                  <button type="button" className="mt-ctx-icon mt-err" title="删除" aria-label={`删除 ${r.models || r.id}`} onClick={() => void remove(r)}><i className="fa-regular fa-trash-can"></i></button>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="mt-cache-empty">
          <i className="fa-solid fa-pen-ruler"></i>
          <span>还没有自定义规则</span>
          <small className="mt-faint">新建规则可为未识别的中转接口指定缓存方式和时长；也可以在下方内置规则中点「覆盖」修改参数</small>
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
    <Section title="内置规则" sub={`${list.length} / ${CACHE_RULES.length} 条 · 按顺序匹配 · 核实于 ${CACHE_RULES_VERIFIED_AT}`} actions={
      <>
        <select className="text_pole mt-cache-filter" aria-label="按接口筛选" value={service} onChange={e => setService(e.target.value)}>
          <option value="">全部接口</option>
          {ruleServices.map(id => <option key={id} value={id}>{CACHE_SERVICES[id]?.name ?? id}</option>)}
        </select>
        <input className="text_pole mt-cache-search" type="search" aria-label="搜索缓存规则" placeholder="搜索模型、接口或说明" value={query} onChange={e => setQuery(e.target.value)} />
      </>
    }>
      <div className="mt-ctx-table-wrap mt-cache-rules-scroll">
        <table className="mt-ctx-table mt-cache-rule-table">
          <thead><tr><th>模型</th><th>适用接口</th><th>方式</th><th>最低长度</th><th>有效期</th><th>说明</th><th></th></tr></thead>
          <tbody>{list.map(r => (
            <tr key={r.id} className={r.id === currentId ? 'active' : undefined} aria-current={r.id === currentId ? 'true' : undefined}>
              <td><strong>{r.vendor}</strong><small>{r.models}</small><small className="mt-faint"><code>{r.id}</code>{r.id === currentId ? ' · 当前连接' : ''}</small></td>
              <td>{r.routes.map(p => <small key={p}>{routeLabel(p)}</small>)}</td>
              <td>{modes[r.mode]}{(r.supportedModes?.length ?? 0) > 1 ? <small className="mt-faint">可选{r.supportedModes!.filter(m => m !== r.mode).map(m => modes[m]).join('、')}</small> : null}{r.maxBreakpoints ? <small className="mt-faint">最多 {r.maxBreakpoints} 个断点</small> : null}</td>
              <td className="mt-ctx-nowrap">{r.minTokens ?? <span className="mt-faint">依请求或未公开</span>}{r.tokenStep > 1 ? <small className="mt-faint">按 {r.tokenStep} 递增</small> : null}</td>
              <td>{cacheDuration(r.ttl)}{r.ttlKind === 'estimate' ? '（估算）' : ''}<small className="mt-faint">{r.refreshOnRead === null ? '刷新未公开' : r.refreshOnRead ? '读取刷新' : '读取不刷新'}</small>{r.longTtl ? <small className="mt-faint">长缓存 {cacheDuration(r.longTtl)}</small> : null}{r.maxRetention ? <small className="mt-faint">最长保留 {cacheDuration(r.maxRetention)}</small> : null}</td>
              <td>{r.note}<small className="mt-faint">核实 {r.verifiedAt ?? '未核实'}{cacheRuleReview(r.sourceIds ?? []).stale ? '（待复核）' : ''}{r.sourceIds?.length ? <> · <SourceLinks ids={r.sourceIds} /></> : null}</small></td>
              <td className="mt-ctx-nowrap">
                {overridden.has(r.id) ? <span className="mt-ctx-badge">已覆盖</span> : null}
                <button type="button" className="mt-ctx-link" onClick={() => onOverride(r)}>{overridden.has(r.id) ? '编辑覆盖' : '覆盖'}</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
        {!list.length ? <div className="mt-empty">没有匹配的规则</div> : null}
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
  return (
    <Section title="官方来源" sub={`只比较文档内容，不自动修改规则${changed ? ` · ${changed} 个来源有变化，待复核` : ''}`} actions={
      <>
        <Switch checked={status?.auto ?? false} disabled={busy || !status} onChange={v => void setAuto(v)} label="每天检查" title="每天检查缓存文档" />
        <button type="button" className="menu_button menu_button_icon" disabled={busy} onClick={() => void check()}>
          <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}`}></i><span>{busy ? '正在检查…' : '检查变化'}</span>
        </button>
      </>
    }>
      {error ? <div className="mt-ctx-note warn" role="alert"><i className="fa-solid fa-triangle-exclamation"></i><span>{error}</span></div> : null}
      <div className="mt-cache-sources">
        {Object.entries(CACHE_RULE_SOURCES).map(([id, source]) => {
          const checked = status?.sources[id as CacheSourceId];
          const [cls, text] = checked?.error ? ['bad', `检查失败：${checked.error}`] : checked?.checkedAt ? checked.changedAt ? ['warn', '有变化，待复核'] : ['good', '无变化'] : ['', '尚未检查'];
          return (
            <div key={id} className={`mt-cache-source ${cls}`} title={checked?.checkedAt ? `检查于 ${new Date(checked.checkedAt).toLocaleString()}` : undefined}>
              <a href={source.url} target="_blank" rel="noreferrer">{source.name}</a>
              <small>{text}</small>
              <small className="mt-faint">核实 {source.verifiedAt}</small>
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
    test = byRoute && byEndpoint && byModel ? '当前连接会使用这条规则' : `当前连接不匹配：${[!byRoute ? '接口' : '', !byEndpoint ? '地址' : '', !byModel ? '模型' : ''].filter(Boolean).join('、')}`;
  }
  const fromCurrent = () => {
    const known = current.service && current.service !== 'unknown';
    const routes = known ? [current.route] : [];
    setRoutesText(routes.join(', '));
    set({ routes, endpoint: known ? '' : current.host, match: current.normalizedModel ? `^${escapeRegex(current.normalizedModel)}$` : '', models: d.models || current.model });
  };
  return (
    <Section title={d.overrides ? `覆盖内置规则 ${d.overrides}` : isNew ? '新建规则' : '编辑规则'} sub={d.overrides ? '只替换缓存参数；适用接口和模型沿用内置规则' : '先于内置规则匹配；接口路由、接口地址、模型三项都满足才生效（留空的项不限制）'} actions={
      <>
        <button type="button" className="menu_button" onClick={onCancel}>取消</button>
        <button type="button" className="menu_button menu_button_icon mt-ctx-primary" disabled={!!error} onClick={() => onSave(d)}><i className="fa-solid fa-check"></i><span>保存</span></button>
      </>
    }>
      <div className="mt-rule-editor">
        <div className="mt-rule-form">
          <h4>适用范围</h4>
          {base ? (
            <dl className="mt-cache-facts">
              <div><dt>模型</dt><dd>{base.models}</dd></div>
              <div><dt>适用接口</dt><dd>{base.routes.map(routeLabel).join('、')}</dd></div>
              <div><dt>当前参数</dt><dd>{capsText(base)}</dd></div>
            </dl>
          ) : <>
            <label className="mt-rule-field"><span>名称</span><input className="text_pole" value={d.models} placeholder="例如：我的中转 Claude" onChange={e => set({ models: e.target.value })} /></label>
            <label className="mt-rule-field">
              <span>接口路由</span>
              <span className="mt-rule-inline">
                <input className="text_pole" value={routesText} placeholder="例如 anthropic, openrouter>anthropic（可留空）" onChange={e => setRoutes(e.target.value)} />
                <select className="text_pole" value="" aria-label="添加接口" onChange={e => e.target.value && setRoutes([...d.routes, e.target.value].join(', '))}>
                  <option value="">添加接口…</option>
                  {Object.values(CACHE_SERVICES).map(svc => <option key={svc.id} value={svc.id}>{svc.name}</option>)}
                </select>
              </span>
              <small className="mt-faint">格式 接口[@协议][&gt;上游]，多个用逗号分隔</small>
            </label>
            <label className="mt-rule-field"><span>接口地址包含</span><input className="text_pole" value={d.endpoint} placeholder="例如 my-proxy.example.com（可留空）" onChange={e => set({ endpoint: e.target.value.trim() })} /><small className="mt-faint">用于识别不出服务的中转地址</small></label>
            <label className="mt-rule-field"><span>模型匹配</span><input className="text_pole mt-ctx-mono" value={d.match} placeholder="正则，留空匹配全部模型" onChange={e => set({ match: e.target.value })} /><small className="mt-faint">匹配规范化后的模型 ID（小写、去掉服务商前缀）；当前：<code>{current.normalizedModel || '—'}</code></small></label>
            <div className="mt-rule-inline">
              <button type="button" className="menu_button menu_button_icon" onClick={fromCurrent}><i className="fa-solid fa-wand-magic-sparkles"></i><span>按当前连接填写</span></button>
              {test ? <small className={test.startsWith('当前连接会') ? 'mt-good' : 'mt-faint'}>{test}</small> : null}
            </div>
          </>}
        </div>
        <div className="mt-rule-form">
          <h4>缓存参数</h4>
          <Row label="缓存方式">
            <select className="text_pole" value={d.mode} onChange={e => set({ mode: e.target.value as CacheMode, ...(e.target.value === 'explicit' && !d.maxBreakpoints ? { maxBreakpoints: 4 } : {}) })}>
              {(Object.keys(modes) as CacheMode[]).map(m => <option key={m} value={m}>{modes[m]}</option>)}
            </select>
          </Row>
          {d.mode === 'explicit' ? <>
            <Row label="断点数" hint="请求里最多标记几处缓存断点"><NumberInput value={d.maxBreakpoints} min={1} max={64} onCommit={v => set({ maxBreakpoints: v })} title="个" /></Row>
            <Row label="断点位置">
              <select className="text_pole" value={d.breakpoints} onChange={e => set({ breakpoints: e.target.value as BreakpointStyle })}>
                {(Object.keys(STYLE_LABELS) as BreakpointStyle[]).map(b => <option key={b} value={b}>{STYLE_LABELS[b]}</option>)}
              </select>
            </Row>
          </> : null}
          {d.mode !== 'none' ? <>
            <Row label="有效期" hint="用于倒计时、命中预测和续期时机">
              <span className="mt-rule-optional">
                {d.ttl === null ? null : <DurationInput value={d.ttl} min={1} onCommit={v => set({ ttl: v })} label="有效期" />}
                <label className="checkbox_label"><input type="checkbox" checked={d.ttl === null} onChange={e => set({ ttl: e.target.checked ? null : 300 })} />未知</label>
              </span>
            </Row>
            <Row label="读取刷新" hint="命中缓存是否会重新计时；不刷新的缓存无法续期">
              <select className="text_pole" value={d.refreshOnRead === null ? 'null' : String(d.refreshOnRead)} onChange={e => set({ refreshOnRead: e.target.value === 'null' ? null : e.target.value === 'true' })}>
                <option value="true">是</option><option value="false">否</option><option value="null">未公开</option>
              </select>
            </Row>
            <Row label="最低长度" hint="前缀少于这么多 tokens 不缓存">
              <OptionalNumber value={d.minTokens} onChange={v => set({ minTokens: v })} unknown="未公开" label="tokens" />
            </Row>
          </> : null}
          <label className="mt-rule-field"><span>说明</span><textarea className="text_pole textarea_compact" rows={2} value={d.note} placeholder="可留空" onChange={e => set({ note: e.target.value })} /></label>
        </div>
      </div>
      {error ? <div className="mt-ctx-note warn" role="alert"><i className="fa-solid fa-triangle-exclamation"></i><span>{error}</span></div> : null}
    </Section>
  );
}
