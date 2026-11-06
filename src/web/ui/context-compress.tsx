/**
 * Context compression view. 本聊天: where the chat stands in the two steps (make a summary at the
 * first threshold, let it replace the older messages once the second one followed), the chat as
 * replaced / summarized / sent verbatim, the summaries and manual runs. 设置: see
 * context-compress-settings.tsx.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { useVersion } from './kit';
import { st } from '../st/state';
import { useApp, notify } from '../store';
import { confirmPopup } from '../st/popup';
import {
  cancelCompression, chatContext, cmSettings, compactionTarget, compress, compressionStatus, isAbort, live, refreshPreview, thresholdPhrase,
  type CompressionStatus, type ChatRegion,
} from '../st/context-manager';
import type { Threshold } from '@core/context/settings';
import type { Progress, Summary } from '@core/context/compress';
import { Section, Switch, TabBar, fmtInt, fmtMs, fmtPct, fmtTime, fmtTokens, useContextManager, useNow } from './context-kit';
import { SettingsTab } from './context-compress-settings';
import { t } from '../i18n';

export function runCompress(opts: Parameters<typeof compress>[0] = {}): void {
  void compress(opts).then(made => {
    if (!made) notify('info', t('No new messages since the summary'), t('Context compression'));
    else notify('success', opts.apply ? t`Replaced ${made.messages} messages with the summary` : t`Summarized ${made.messages} messages`, t('Context compression'));
  }, err => { if (!isAbort(err)) notify('error', (err as Error).message, t('Context compression failed')); });
}

export function CompressView() {
  const [tab, setTab] = useState<'chat' | 'settings'>('chat');
  return (
    <div className="mt-ctx-view">
      <TabBar tabs={[{ id: 'chat', label: 'This chat' }, { id: 'settings', label: 'Settings' }]} value={tab} onChange={setTab} />
      {tab === 'chat' ? <ChatTab onSettings={() => setTab('settings')} /> : <SettingsTab />}
    </div>
  );
}

const phrase = (kind: 'prepare' | 'apply', t: Threshold, window: number) => thresholdPhrase(kind, t, window, fmtTokens);

function progressText(p: Progress | null): string {
  if (!p) return '—';
  return p.unit === 'rounds' ? t`${p.current} / ${p.target} replies` : `${fmtTokens(p.current)} / ${fmtTokens(p.target)}`;
}

const ratio = (p: Progress | null) => (p && p.target > 0 ? Math.min(1, p.current / p.target) : p?.due ? 1 : 0);
const range = (r: { from: number; to: number }) => (r.from === r.to ? `#${r.from}` : `#${r.from}–#${r.to}`);

// ---- this chat -------------------------------------------------------------------------------------

function ChatTab({ onSettings }: { onSettings: () => void }) {
  useContextManager();
  useVersion();
  const session = useApp(x => x.session);
  useEffect(() => { void refreshPreview(); }, [session]);
  if (!session) return <div className="mt-empty">{t('Open a chat to manage its context compression')}</div>;
  const status = compressionStatus(session, true)!;
  const state = chatContext.state()!;
  const outdated = status.cov.pending?.outdated ? status.cov.pending : null;
  return (
    <>
      <FlowCard status={status} disabledForChat={!!state.disabled} onSettings={onSettings} />
      <TimelineCard status={status} />
      {live.lastError && status.phase !== 'running' ? <div className="mt-ctx-note bad"><i className="fa-solid fa-circle-exclamation"></i><span>{t`The last summary failed: ${live.lastError}`}</span></div> : null}
      {status.pending ? <SummaryCard kind="pending" summary={status.pending} status={status} /> : null}
      {outdated ? <SummaryCard kind="outdated" summary={outdated.summary} status={status} /> : null}
      {status.cov.summary ? <SummaryCard kind="applied" summary={status.cov.summary} status={status} /> : null}
      <RunCard status={status} />
      <div className="mt-ctx-footer">
        <Switch label={t('Turn off compression for this chat')} checked={!!state.disabled} onChange={v => chatContext.setDisabled(v)} />
        <div className="flex1" />
        {state.summaries.length || state.pending ? (
          <button type="button" className="mt-ctx-link" onClick={async () => { if (await confirmPopup(t('Once all of this chat\'s summaries are deleted, the chat history is sent in full again. The chat history itself is not affected.'), t('Clear all summaries?'))) chatContext.clear(); }}>{t('Clear all summaries of this chat')}</button>
        ) : null}
      </div>
      <small className="mt-hint" dangerouslySetInnerHTML={{ __html: t('Slash commands: <code>/compact [focus]</code> summarizes and replaces right away (<code>apply=false</code> only summarizes), <code>/ctx-apply</code> applies the pending summary, <code>/ctx-undo</code> undoes, <code>/ctx-summary</code> gets the current summary; the <code>{{context_summary}}</code> macro puts the summary in a preset.') }} />
    </>
  );
}

type StepState = 'todo' | 'active' | 'done';

function Step({ n, state, icon, title, desc, children }: { n: number; state: StepState; icon?: string; title: string; desc: ReactNode; children?: ReactNode }) {
  return (
    <li className={`mt-ctx-step ${state}`}>
      <span className="mt-ctx-step-dot" aria-hidden="true">{state === 'done' ? <i className="fa-solid fa-check"></i> : icon ? <i className={`fa-solid ${icon}`}></i> : n}</span>
      <div className="mt-ctx-step-body">
        <b>{title}</b>
        <small>{desc}</small>
        {children}
      </div>
    </li>
  );
}

function StepProgress({ p, label }: { p: Progress | null; label?: string }) {
  return (
    <div className="mt-ctx-step-progress">
      <div className="mt-ctx-meter mt-ctx-meter-accent"><div style={{ width: `${ratio(p) * 100}%` }} /></div>
      <small className="mt-ctx-num">{label ?? progressText(p)}</small>
    </div>
  );
}

function FlowCard({ status, disabledForChat, onSettings }: { status: CompressionStatus; disabledForChat: boolean; onSettings: () => void }) {
  const now = useNow(1000);
  const c = cmSettings().compression;
  const job = live.job;
  const { phase } = status;
  const head: Record<CompressionStatus['phase'], { icon: string; tone: string; title: string; sub: ReactNode }> = {
    off: { icon: 'fa-circle-pause', tone: 'muted', title: 'Compression is off', sub: disabledForChat ? 'Compression is off for this chat; the chat history is sent in full' : 'Summaries are used once enabled in the settings' },
    collecting: c.auto
      ? { icon: 'fa-layer-group', tone: 'accent', title: 'Building up context', sub: t`The chat model writes a summary ${phrase('prepare', c.preset.prepareAt, status.window)}` }
      : { icon: 'fa-hand', tone: 'muted', title: 'Automatic compression is off', sub: 'Make a summary by hand below when needed' },
    running: { icon: 'fa-spinner fa-spin', tone: 'accent', title: 'Summarizing', sub: job ? t`${fmtMs(now - job.startedAt)} so far · ${fmtInt(job.chars)} characters received` : null },
    waiting: { icon: 'fa-hourglass-half', tone: 'pending', title: 'Summary ready, waiting to replace', sub: !c.auto ? 'Automatic compression is off; click "Replace now" to apply' : c.preset.applyAfter.value ? t`Replaces earlier messages ${phrase('apply', c.preset.applyAfter, status.window)}; until then requests stay the same and the cache keeps hitting` : t('Replaces earlier messages before the next request') },
  };
  const h = head[phase];
  const stepOne: StepState = phase === 'waiting' ? 'done' : phase === 'running' || phase === 'collecting' ? 'active' : 'todo';
  const stepTwo: StepState = phase === 'waiting' ? 'active' : 'todo';
  return (
    <section className={`mt-ctx-card mt-ctx-flow tone-${h.tone}`}>
      <div className="mt-ctx-flow-head">
        <span className="mt-ctx-flow-icon"><i className={`fa-solid ${h.icon}`}></i></span>
        <div className="mt-ctx-card-title">
          <h4>{t(h.title)}</h4>
          {h.sub ? <small className="mt-faint">{typeof h.sub === 'string' ? t(h.sub) : h.sub}</small> : null}
        </div>
        <button type="button" className="menu_button menu_button_icon" onClick={onSettings} title={t('Thresholds, connection and prompts')}><i className="fa-solid fa-sliders"></i><span>{t('Settings')}</span></button>
      </div>
      <ol className={`mt-ctx-steps ${phase === 'off' ? 'off' : ''}`}>
        <Step n={1} state={stepOne} icon={phase === 'running' ? 'fa-spinner fa-spin' : undefined} title={t('Summarize')} desc={phrase('prepare', c.preset.prepareAt, status.window)}>
          {phase === 'collecting' && c.auto ? <StepProgress p={status.prepare} /> : null}
          {phase === 'waiting' && status.pending ? <small className="mt-faint">{t`Covers ${status.pending.messages} messages · ${fmtTime(status.pending.createdAt)}`}</small> : null}
        </Step>
        <Step n={2} state={stepTwo} title={t('Wait')} desc={phrase('apply', c.preset.applyAfter, status.window)}>
          {phase === 'waiting' ? <StepProgress p={status.apply} /> : null}
        </Step>
        <Step n={3} state="todo" title={t('Replace')} desc={t('The summary takes the place of the messages it covers')}>
          {status.cov.summary ? <small className="mt-faint">{t`${status.cov.summary.messages} replaced now`}</small> : null}
        </Step>
      </ol>
      {status.overflow && status.pending ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>{t('The next request can\'t fit the whole chat history, so it is replaced early when sending.')}</span></div> : null}
    </section>
  );
}

// ---- the chat, as compressed --------------------------------------------------------------------------

interface Piece { id: string; label: string; tokens: number; color: string; detail?: string }

function Bar({ pieces, scale, label }: { pieces: Piece[]; scale: number; label: string }) {
  const shown = pieces.filter(p => p.tokens > 0);
  return (
    <div className="mt-ctx-split-row">
      <small className="mt-ctx-split-label">{label}</small>
      <div className="mt-ctx-split" role="img" aria-label={t`${label}: ${shown.map(p => `${t(p.label)} ${fmtTokens(p.tokens)}`).join(t(', '))}`}>
        {shown.map(p => <div key={p.id} title={t`${t(p.label)}: ${p.detail ? t`${`${fmtTokens(p.tokens)} tokens`} (${p.detail})` : `${fmtTokens(p.tokens)} tokens`}`} style={{ width: `${(p.tokens / scale) * 100}%`, background: p.color }} />)}
      </div>
      <small className="mt-ctx-num mt-ctx-split-total">{fmtTokens(shown.reduce((n, p) => n + p.tokens, 0))}</small>
    </div>
  );
}

function TimelineCard({ status }: { status: CompressionStatus }) {
  const { compressed, pending, recent } = status.regions;
  const summary = status.cov.summary;
  const chatPieces: Piece[] = [
    { id: 'compressed', label: 'Replaced', tokens: compressed?.tokens ?? 0, color: 'var(--ctx-other)', detail: compressed ? range(compressed) : undefined },
    { id: 'pending', label: 'Summarized', tokens: pending?.tokens ?? 0, color: 'var(--ctx-4)', detail: pending ? range(pending) : undefined },
    { id: 'recent', label: 'Not summarized yet', tokens: recent?.tokens ?? 0, color: 'var(--ctx-1)', detail: recent ? range(recent) : undefined },
  ];
  const sentPieces: Piece[] = [
    { id: 'summary', label: 'Summary', tokens: status.active && summary ? summary.tokens : 0, color: 'var(--ctx-3)' },
    { id: 'pending', label: 'Summarized (original text)', tokens: pending?.tokens ?? 0, color: 'var(--ctx-4)' },
    { id: 'recent', label: 'Not summarized yet', tokens: recent?.tokens ?? 0, color: 'var(--ctx-1)' },
    ...(!status.active ? [{ id: 'compressed', label: 'Replaced (not enabled)', tokens: compressed?.tokens ?? 0, color: 'var(--ctx-other)' }] : []),
  ];
  const total = chatPieces.reduce((n, p) => n + p.tokens, 0);
  const sent = sentPieces.reduce((n, p) => n + p.tokens, 0);
  const scale = Math.max(1, total, sent);
  const legend: Array<{ color: string; label: string; region: ChatRegion | null; extra?: ReactNode }> = [
    { color: 'var(--ctx-other)', label: 'Replaced', region: compressed, extra: summary ? <>→ {t`summary ${fmtTokens(summary.tokens)}`}</> : null },
    { color: 'var(--ctx-4)', label: 'Summarized, pending replacement', region: pending },
    { color: 'var(--ctx-1)', label: 'Not summarized yet', region: recent },
  ];
  return (
    <Section title={t('Chat History')} sub={t('Chat messages only, without the preset, character card and lorebooks')} actions={total > sent ? <span className="mt-ctx-stat good"><i className="fa-solid fa-arrow-down"></i>{t`Saves ${fmtTokens(total - sent)} tokens (${fmtPct((total - sent) / total)})`}</span> : null}>
      <div className="mt-ctx-splits">
        <Bar label={t('Chat History')} pieces={chatPieces} scale={scale} />
        <Bar label={t('Actually sent')} pieces={sentPieces} scale={scale} />
      </div>
      <div className="mt-ctx-split-legend">
        {legend.map(l => (
          <div key={l.label} className={l.region ? '' : 'mt-ctx-off'}>
            <i className="mt-ctx-swatch" style={{ background: l.color }} />
            <span>{t(l.label)}</span>
            <span className="mt-faint">{l.region ? <>{range(l.region)} · {t`${l.region.messages} messages`} · {fmtTokens(l.region.tokens)}</> : '—'}</span>
            {l.region && l.extra ? <span className="mt-faint">{l.extra}</span> : null}
          </div>
        ))}
        {summary && status.active ? <div><i className="mt-ctx-swatch" style={{ background: 'var(--ctx-3)' }} /><span>{t('Summary')}</span><span className="mt-faint">{t`${fmtTokens(summary.tokens)} tokens, in place of ${summary.messages} messages`}</span></div> : null}
      </div>
    </Section>
  );
}

// ---- summaries ----------------------------------------------------------------------------------------

function SummaryText({ summary }: { summary: Summary }) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(summary.text);
  useEffect(() => setDraft(summary.text), [summary.text]);
  if (editing) {
    return (
      <div className="mt-ctx-field">
        <textarea className="text_pole textarea_compact" rows={Math.min(18, Math.max(6, Math.ceil(draft.length / 60)))} value={draft} onChange={e => setDraft(e.target.value)} aria-label={t('Summary text')} />
        <div className="flex-container">
          <button type="button" className="menu_button mt-ctx-primary" onClick={() => { chatContext.edit(summary.id, draft.trim()); setEditing(false); }}>{t('Save')}</button>
          <button type="button" className="menu_button" onClick={() => { setDraft(summary.text); setEditing(false); }}>{t('Cancel')}</button>
        </div>
      </div>
    );
  }
  const long = summary.text.length > 360 || summary.text.split('\n').length > 7;
  return (
    <div className={`mt-ctx-sum-text ${long && !open ? 'clamped' : ''}`}>
      <div className="mt-ctx-sum-body">{summary.text}</div>
      <div className="mt-ctx-sum-tools">
        {long ? <button type="button" className="mt-ctx-link" onClick={() => setOpen(!open)}>{open ? t('Collapse') : t('Show all')}</button> : null}
        <button type="button" className="mt-ctx-link" onClick={() => setEditing(true)}>{t('Edit')}</button>
        <button type="button" className="mt-ctx-link" onClick={() => void navigator.clipboard?.writeText(summary.text).then(() => notify('success', t('Summary copied')))}>{t('Copy')}</button>
      </div>
    </div>
  );
}

function SummaryStats({ summary }: { summary: Summary }) {
  const u = summary.usage;
  const hit = u?.input ? (u.cacheRead ?? 0) / u.input : null;
  return (
    <div className="mt-ctx-stats">
      <span className="mt-ctx-stat"><i className="fa-solid fa-compress"></i>{fmtTokens(summary.sourceTokens)} → {fmtTokens(summary.tokens)} tokens</span>
      {hit !== null ? <span className={`mt-ctx-stat ${hit >= 0.5 ? 'good' : ''}`} title={t`${fmtInt(u!.input)} request tokens, ${fmtInt(u!.cacheRead ?? 0)} of them read from cache`}><i className="fa-solid fa-bolt"></i>{t`Cache hit ${fmtPct(hit)}`}</span> : null}
      {u?.duration ? <span className="mt-ctx-stat"><i className="fa-regular fa-clock"></i>{fmtMs(u.duration)}</span> : null}
      {summary.model ? <span className="mt-ctx-stat" title={summary.profile}><i className="fa-solid fa-microchip"></i>{summary.model}</span> : null}
      {summary.auto ? <span className="mt-ctx-stat">{t('Auto')}</span> : <span className="mt-ctx-stat">{t('Manual')}</span>}
    </div>
  );
}

const OUTDATED: Record<string, string> = {
  changed: 'messages it covers were edited, swiped or hidden since',
  gone: 'the last message it covers was deleted or regenerated',
  covered: 'the current summary already covers its range',
};

function SummaryCard({ kind, summary, status }: { kind: 'pending' | 'applied' | 'outdated'; summary: Summary; status: CompressionStatus }) {
  const head = {
    pending: { title: 'Pending summary', badge: <span className="mt-ctx-badge pending">{t('Pending')}</span> },
    outdated: { title: 'Pending summary', badge: <span className="mt-ctx-badge warn">{t('Outdated')}</span> },
    applied: { title: 'Current summary', badge: <span className="mt-ctx-badge good">{t('In effect')}</span> },
  }[kind];
  const to = kind === 'applied' ? status.cov.boundary : kind === 'pending' ? status.cov.pending?.to ?? summary.toIndex : summary.toIndex;
  const previous = kind === 'applied' && (chatContext.state()?.summaries.length ?? 0) > 1;
  return (
    <section className={`mt-ctx-card mt-ctx-sum ${kind}`}>
      <div className="mt-ctx-card-head">
        <div className="mt-ctx-card-title">
          <h4>{t(head.title)}{head.badge}</h4>
          <small className="mt-faint">{t`Covers #0–#${to}`} · {t`${summary.messages} messages`} · {kind === 'applied' && summary.appliedAt ? t`replaced ${fmtTime(summary.appliedAt)}` : t`made ${fmtTime(summary.createdAt)}`}{summary.instructions ? ` · ${t`focus: ${summary.instructions}`}` : ''}</small>
        </div>
        <div className="mt-ctx-card-actions">
          {kind === 'pending' ? <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => chatContext.apply()}><i className="fa-solid fa-right-left"></i><span>{t('Replace now')}</span></button> : null}
          {kind !== 'applied' ? <button type="button" className="menu_button menu_button_icon" title={t('Discard this summary')} onClick={() => chatContext.discard()}><i className="fa-solid fa-trash-can"></i><span>{t('Discard')}</span></button> : null}
          {kind === 'applied' ? (
            <button type="button" className="menu_button menu_button_icon" title={previous ? t('Undoing puts the previous summary back in effect') : t('Undoing sends the chat history in full')}
              onClick={async () => { if (await confirmPopup(previous ? t('Undo this summary? The previous summary takes effect again.') : t('Undo this summary? The replaced messages are sent in full again.'), t('Undo replacement'))) chatContext.undo(); }}>
              <i className="fa-solid fa-rotate-left"></i><span>{t('Undo')}</span>
            </button>
          ) : null}
        </div>
      </div>
      {kind === 'outdated' ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>{t`This summary won't be applied: ${t(OUTDATED[status.cov.pending?.outdated ?? 'changed'])}.`} {cmSettings().compression.auto ? t('It is made again by the thresholds after the next reply.') : t('You can make it again.')}</span></div> : null}
      <SummaryStats summary={summary} />
      <SummaryText summary={summary} />
    </section>
  );
}

// ---- manual runs -----------------------------------------------------------------------------------------

function RunCard({ status }: { status: CompressionStatus }) {
  const now = useNow(1000);
  const [focus, setFocus] = useState('');
  const job = live.job;
  const target = compactionTarget();
  const preview = live.preview;
  const cache = preview?.cache;
  const warm = cache && cache.lastAt && now < cache.expiresAt && cache.hitTokens > 0 && cache.totalTokens ? cache.hitTokens / cache.totalTokens : null;
  const added = status.next >= 0 ? (status.regions.pending?.messages ?? 0) + (status.regions.recent?.messages ?? 0) : 0;
  if (job) {
    const hit = job.usage.input ? (job.usage.cacheRead ?? 0) / job.usage.input : null;
    return (
      <Section title={t('Summarizing')} sub={`${job.target.name || '—'} · ${job.target.model || '—'}`}>
        <div className="mt-ctx-job">
          <i className="fa-solid fa-spinner fa-spin"></i>
          <span className="flex1">{t`Covers #0–#${job.to} (${job.messages} messages)`}{job.promptTokens ? ` · ${t`request ${fmtTokens(job.promptTokens)} tokens`}` : ''} · {t`${fmtInt(job.chars)} characters received`} · {fmtMs(now - job.startedAt)}{hit !== null ? ` · ${t`cache hit ${fmtPct(hit)}`}` : ''}</span>
          <button type="button" className="menu_button" onClick={cancelCompression}>{t('Cancel')}</button>
        </div>
      </Section>
    );
  }
  const can = status.next >= 0 && !st.session?.generating;
  return (
    <Section title={t('Compress manually')} sub={!can ? (status.next < 0 ? t('No new messages since the summary') : t('A reply is being generated')) : status.cov.summary ? t`Will summarize #0–#${status.next}: the current summary and the ${added} messages after it` : t`Will summarize #0–#${status.next}, ${added} messages`}>
      {target.same
        ? <div className="mt-ctx-note good"><i className="fa-solid fa-bolt"></i><span>{t('Sent to the chat model')} <b>{target.model || '—'}</b>: {t('reuses the chat request\'s prompt and only appends the summary instructions')}{warm !== null ? <>, {t('expected cache hit about')} <b>{fmtPct(warm)}</b></> : cache?.lastAt ? ` ${t('(the cache may have expired)')}` : ''}.</span></div>
        : <div className="mt-ctx-note warn"><i className="fa-solid fa-circle-info"></i><span>{t('Sent to')} <b>{target.name} · {target.model || '—'}</b>: {t('a different connection or model than the chat, so it won\'t hit the chat request\'s cache, and the whole context is billed at full price.')}</span></div>}
      <input className="text_pole" placeholder={t('What to focus on this time (optional), e.g. keep the battle details and all numbers')} value={focus} onChange={e => setFocus(e.target.value)} aria-label={t('Focus for this compression')} />
      <div className="flex-container">
        <button type="button" className={`menu_button menu_button_icon ${can ? '' : 'disabled'}`} disabled={!can} onClick={() => runCompress({ instructions: focus.trim() || undefined })}><i className="fa-solid fa-wand-magic-sparkles"></i><span>{t('Summarize')}</span></button>
        <button type="button" className={`menu_button menu_button_icon mt-ctx-primary ${can ? '' : 'disabled'}`} disabled={!can} onClick={() => runCompress({ instructions: focus.trim() || undefined, apply: true })}><i className="fa-solid fa-compress"></i><span>{t('Summarize and replace now')}</span></button>
      </div>
      <small className="mt-hint">{t('"Summarize" only saves it as pending, replaced by the thresholds; "Summarize and replace now" is like Claude Code\'s /compact.')}{status.pending ? ` ${t('The existing pending summary is superseded by the new one.')}` : ''}</small>
    </Section>
  );
}
