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

export function runCompress(opts: Parameters<typeof compress>[0] = {}): void {
  void compress(opts).then(made => {
    if (!made) notify('info', '摘要之后还没有新的消息', '上下文压缩');
    else notify('success', opts.apply ? `已用摘要替换 ${made.messages} 条消息` : `已生成摘要，覆盖 ${made.messages} 条消息`, '上下文压缩');
  }, err => { if (!isAbort(err)) notify('error', (err as Error).message, '上下文压缩失败'); });
}

export function CompressView() {
  const [tab, setTab] = useState<'chat' | 'settings'>('chat');
  return (
    <div className="mt-ctx-view">
      <TabBar tabs={[{ id: 'chat', label: '本聊天' }, { id: 'settings', label: '设置' }]} value={tab} onChange={setTab} />
      {tab === 'chat' ? <ChatTab onSettings={() => setTab('settings')} /> : <SettingsTab />}
    </div>
  );
}

const phrase = (kind: 'prepare' | 'apply', t: Threshold, window: number) => thresholdPhrase(kind, t, window, fmtTokens);

function progressText(p: Progress | null): string {
  if (!p) return '—';
  return p.unit === 'rounds' ? `${p.current} / ${p.target} 轮` : `${fmtTokens(p.current)} / ${fmtTokens(p.target)}`;
}

const ratio = (p: Progress | null) => (p && p.target > 0 ? Math.min(1, p.current / p.target) : p?.due ? 1 : 0);
const range = (r: { from: number; to: number }) => (r.from === r.to ? `#${r.from}` : `#${r.from}–#${r.to}`);

// ---- this chat -------------------------------------------------------------------------------------

function ChatTab({ onSettings }: { onSettings: () => void }) {
  useContextManager();
  useVersion();
  const session = useApp(x => x.session);
  useEffect(() => { void refreshPreview(); }, [session]);
  if (!session) return <div className="mt-empty">打开一个聊天后管理它的上下文压缩</div>;
  const status = compressionStatus(session)!;
  const state = chatContext.state()!;
  const outdated = status.cov.pending?.outdated ? status.cov.pending : null;
  return (
    <>
      <FlowCard status={status} disabledForChat={!!state.disabled} onSettings={onSettings} />
      <TimelineCard status={status} />
      {live.lastError && status.phase !== 'running' ? <div className="mt-ctx-note bad"><i className="fa-solid fa-circle-exclamation"></i><span>上次生成摘要失败：{live.lastError}</span></div> : null}
      {status.pending ? <SummaryCard kind="pending" summary={status.pending} status={status} /> : null}
      {outdated ? <SummaryCard kind="outdated" summary={outdated.summary} status={status} /> : null}
      {status.cov.summary ? <SummaryCard kind="applied" summary={status.cov.summary} status={status} /> : null}
      <RunCard status={status} />
      <div className="mt-ctx-footer">
        <Switch label="本聊天停用压缩" checked={!!state.disabled} onChange={v => chatContext.setDisabled(v)} />
        <div className="flex1" />
        {state.summaries.length || state.pending ? (
          <button type="button" className="mt-ctx-link" onClick={async () => { if (await confirmPopup('删除本聊天的全部摘要后，聊天记录会重新完整发送。聊天记录本身不受影响。', '清除全部摘要？')) chatContext.clear(); }}>清除本聊天的全部摘要</button>
        ) : null}
      </div>
      <small className="mt-hint">斜杠命令：<code>/compact [重点说明]</code> 生成并立即替换（<code>apply=false</code> 只生成），<code>/ctx-apply</code> 应用待替换的摘要，<code>/ctx-undo</code> 撤销，<code>/ctx-summary</code> 取当前摘要；宏 <code>{'{{context_summary}}'}</code> 可在预设中引用摘要。</small>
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
    off: { icon: 'fa-circle-pause', tone: 'muted', title: '压缩已停用', sub: disabledForChat ? '本聊天停用了压缩，聊天记录完整发送' : '在设置中启用后，摘要才会用于发送' },
    collecting: c.auto
      ? { icon: 'fa-layer-group', tone: 'accent', title: '正在积累上下文', sub: <>{phrase('prepare', c.prepareAt, status.window)}时，用聊天模型生成摘要</> }
      : { icon: 'fa-hand', tone: 'muted', title: '自动压缩已关闭', sub: '需要时在下方手动生成摘要' },
    running: { icon: 'fa-spinner fa-spin', tone: 'accent', title: '正在生成摘要', sub: job ? <>已用时 {fmtMs(now - job.startedAt)} · 已接收 {fmtInt(job.chars)} 字</> : null },
    waiting: { icon: 'fa-hourglass-half', tone: 'pending', title: '摘要已就绪，等待替换', sub: !c.auto ? '自动压缩已关闭，点“立即替换”应用' : c.applyAfter.value ? <>{phrase('apply', c.applyAfter, status.window)}后替换较早的消息；在此之前请求不变，缓存保持命中</> : '下一次发送前替换较早的消息' },
  };
  const h = head[phase];
  const stepOne: StepState = phase === 'waiting' ? 'done' : phase === 'running' || phase === 'collecting' ? 'active' : 'todo';
  const stepTwo: StepState = phase === 'waiting' ? 'active' : 'todo';
  return (
    <section className={`mt-ctx-card mt-ctx-flow tone-${h.tone}`}>
      <div className="mt-ctx-flow-head">
        <span className="mt-ctx-flow-icon"><i className={`fa-solid ${h.icon}`}></i></span>
        <div className="mt-ctx-card-title">
          <h4>{h.title}</h4>
          {h.sub ? <small className="mt-faint">{h.sub}</small> : null}
        </div>
        <button type="button" className="menu_button menu_button_icon" onClick={onSettings} title="阈值、连接与提示词"><i className="fa-solid fa-sliders"></i><span>设置</span></button>
      </div>
      <ol className={`mt-ctx-steps ${phase === 'off' ? 'off' : ''}`}>
        <Step n={1} state={stepOne} icon={phase === 'running' ? 'fa-spinner fa-spin' : undefined} title="生成摘要" desc={phrase('prepare', c.prepareAt, status.window)}>
          {phase === 'collecting' && c.auto ? <StepProgress p={status.prepare} /> : null}
          {phase === 'waiting' && status.pending ? <small className="mt-faint">已覆盖 {status.pending.messages} 条消息 · {fmtTime(status.pending.createdAt)}</small> : null}
        </Step>
        <Step n={2} state={stepTwo} title="等待" desc={phrase('apply', c.applyAfter, status.window)}>
          {phase === 'waiting' ? <StepProgress p={status.apply} /> : null}
        </Step>
        <Step n={3} state="todo" title="替换" desc="摘要代替它覆盖的消息">
          {status.cov.summary ? <small className="mt-faint">当前已替换 {status.cov.summary.messages} 条</small> : null}
        </Step>
      </ol>
      {status.overflow && status.pending ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>下一次请求已放不下完整的聊天记录，发送时会提前替换。</span></div> : null}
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
      <div className="mt-ctx-split" role="img" aria-label={`${label}：${shown.map(p => `${p.label} ${fmtTokens(p.tokens)}`).join('，')}`}>
        {shown.map(p => <div key={p.id} title={`${p.label}：${fmtTokens(p.tokens)} tokens${p.detail ? `（${p.detail}）` : ''}`} style={{ width: `${(p.tokens / scale) * 100}%`, background: p.color }} />)}
      </div>
      <small className="mt-ctx-num mt-ctx-split-total">{fmtTokens(shown.reduce((n, p) => n + p.tokens, 0))}</small>
    </div>
  );
}

function TimelineCard({ status }: { status: CompressionStatus }) {
  const { compressed, pending, recent } = status.regions;
  const summary = status.cov.summary;
  const chatPieces: Piece[] = [
    { id: 'compressed', label: '已替换', tokens: compressed?.tokens ?? 0, color: 'var(--ctx-other)', detail: compressed ? range(compressed) : undefined },
    { id: 'pending', label: '已生成摘要', tokens: pending?.tokens ?? 0, color: 'var(--ctx-4)', detail: pending ? range(pending) : undefined },
    { id: 'recent', label: '尚未总结', tokens: recent?.tokens ?? 0, color: 'var(--ctx-1)', detail: recent ? range(recent) : undefined },
  ];
  const sentPieces: Piece[] = [
    { id: 'summary', label: '摘要', tokens: status.active && summary ? summary.tokens : 0, color: 'var(--ctx-3)' },
    { id: 'pending', label: '已生成摘要（原文）', tokens: pending?.tokens ?? 0, color: 'var(--ctx-4)' },
    { id: 'recent', label: '尚未总结', tokens: recent?.tokens ?? 0, color: 'var(--ctx-1)' },
    ...(!status.active ? [{ id: 'compressed', label: '已替换（未启用）', tokens: compressed?.tokens ?? 0, color: 'var(--ctx-other)' }] : []),
  ];
  const total = chatPieces.reduce((n, p) => n + p.tokens, 0);
  const sent = sentPieces.reduce((n, p) => n + p.tokens, 0);
  const scale = Math.max(1, total, sent);
  const legend: Array<{ color: string; label: string; region: ChatRegion | null; extra?: ReactNode }> = [
    { color: 'var(--ctx-other)', label: '已替换', region: compressed, extra: summary ? <>→ 摘要 {fmtTokens(summary.tokens)}</> : null },
    { color: 'var(--ctx-4)', label: '已生成摘要，待替换', region: pending },
    { color: 'var(--ctx-1)', label: '尚未总结', region: recent },
  ];
  return (
    <Section title="聊天记录" sub="只计聊天消息，不含预设、角色卡与世界书" actions={total > sent ? <span className="mt-ctx-stat good"><i className="fa-solid fa-arrow-down"></i>节省 {fmtTokens(total - sent)} tokens（{fmtPct((total - sent) / total)}）</span> : null}>
      <div className="mt-ctx-splits">
        <Bar label="聊天记录" pieces={chatPieces} scale={scale} />
        <Bar label="实际发送" pieces={sentPieces} scale={scale} />
      </div>
      <div className="mt-ctx-split-legend">
        {legend.map(l => (
          <div key={l.label} className={l.region ? '' : 'mt-ctx-off'}>
            <i className="mt-ctx-swatch" style={{ background: l.color }} />
            <span>{l.label}</span>
            <span className="mt-faint">{l.region ? <>{range(l.region)} · {l.region.messages} 条 · {fmtTokens(l.region.tokens)}</> : '—'}</span>
            {l.region && l.extra ? <span className="mt-faint">{l.extra}</span> : null}
          </div>
        ))}
        {summary && status.active ? <div><i className="mt-ctx-swatch" style={{ background: 'var(--ctx-3)' }} /><span>摘要</span><span className="mt-faint">{fmtTokens(summary.tokens)} tokens，代替 {summary.messages} 条消息</span></div> : null}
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
        <textarea className="text_pole textarea_compact" rows={Math.min(18, Math.max(6, Math.ceil(draft.length / 60)))} value={draft} onChange={e => setDraft(e.target.value)} aria-label="摘要内容" />
        <div className="flex-container">
          <button type="button" className="menu_button mt-ctx-primary" onClick={() => { chatContext.edit(summary.id, draft.trim()); setEditing(false); }}>保存</button>
          <button type="button" className="menu_button" onClick={() => { setDraft(summary.text); setEditing(false); }}>取消</button>
        </div>
      </div>
    );
  }
  const long = summary.text.length > 360 || summary.text.split('\n').length > 7;
  return (
    <div className={`mt-ctx-sum-text ${long && !open ? 'clamped' : ''}`}>
      <div className="mt-ctx-sum-body">{summary.text}</div>
      <div className="mt-ctx-sum-tools">
        {long ? <button type="button" className="mt-ctx-link" onClick={() => setOpen(!open)}>{open ? '收起' : '展开全文'}</button> : null}
        <button type="button" className="mt-ctx-link" onClick={() => setEditing(true)}>编辑</button>
        <button type="button" className="mt-ctx-link" onClick={() => void navigator.clipboard?.writeText(summary.text).then(() => notify('success', '已复制摘要'))}>复制</button>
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
      {hit !== null ? <span className={`mt-ctx-stat ${hit >= 0.5 ? 'good' : ''}`} title={`请求 ${fmtInt(u!.input)} tokens，其中 ${fmtInt(u!.cacheRead ?? 0)} 从缓存读取`}><i className="fa-solid fa-bolt"></i>缓存命中 {fmtPct(hit)}</span> : null}
      {u?.duration ? <span className="mt-ctx-stat"><i className="fa-regular fa-clock"></i>{fmtMs(u.duration)}</span> : null}
      {summary.model ? <span className="mt-ctx-stat" title={summary.profile}><i className="fa-solid fa-microchip"></i>{summary.model}</span> : null}
      {summary.auto ? <span className="mt-ctx-stat">自动</span> : <span className="mt-ctx-stat">手动</span>}
    </div>
  );
}

const OUTDATED: Record<string, string> = {
  changed: '它覆盖的消息之后被编辑、滑动或隐藏过',
  gone: '它覆盖的最后一条消息已被删除或重新生成',
  covered: '当前摘要已经覆盖了它的范围',
};

function SummaryCard({ kind, summary, status }: { kind: 'pending' | 'applied' | 'outdated'; summary: Summary; status: CompressionStatus }) {
  const head = {
    pending: { title: '待替换的摘要', badge: <span className="mt-ctx-badge pending">待替换</span> },
    outdated: { title: '待替换的摘要', badge: <span className="mt-ctx-badge warn">已过期</span> },
    applied: { title: '当前摘要', badge: <span className="mt-ctx-badge good">生效中</span> },
  }[kind];
  const to = kind === 'applied' ? status.cov.boundary : kind === 'pending' ? status.cov.pending?.to ?? summary.toIndex : summary.toIndex;
  const previous = kind === 'applied' && (chatContext.state()?.summaries.length ?? 0) > 1;
  return (
    <section className={`mt-ctx-card mt-ctx-sum ${kind}`}>
      <div className="mt-ctx-card-head">
        <div className="mt-ctx-card-title">
          <h4>{head.title}{head.badge}</h4>
          <small className="mt-faint">覆盖 #0–#{to} · {summary.messages} 条消息 · {kind === 'applied' && summary.appliedAt ? `替换于 ${fmtTime(summary.appliedAt)}` : `生成于 ${fmtTime(summary.createdAt)}`}{summary.instructions ? ` · 重点：${summary.instructions}` : ''}</small>
        </div>
        <div className="mt-ctx-card-actions">
          {kind === 'pending' ? <button type="button" className="menu_button menu_button_icon mt-ctx-primary" onClick={() => chatContext.apply()}><i className="fa-solid fa-right-left"></i><span>立即替换</span></button> : null}
          {kind !== 'applied' ? <button type="button" className="menu_button menu_button_icon" title="丢弃这份摘要" onClick={() => chatContext.discard()}><i className="fa-solid fa-trash-can"></i><span>丢弃</span></button> : null}
          {kind === 'applied' ? (
            <button type="button" className="menu_button menu_button_icon" title={previous ? '撤销后由上一份摘要生效' : '撤销后聊天记录完整发送'}
              onClick={async () => { if (await confirmPopup(previous ? '撤销这份摘要？上一份摘要会重新生效。' : '撤销这份摘要？被替换的消息会重新完整发送。', '撤销替换')) chatContext.undo(); }}>
              <i className="fa-solid fa-rotate-left"></i><span>撤销</span>
            </button>
          ) : null}
        </div>
      </div>
      {kind === 'outdated' ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>这份摘要不会被应用：{OUTDATED[status.cov.pending?.outdated ?? 'changed']}。{cmSettings().compression.auto ? '下次回复后会按阈值重新生成。' : '可以重新生成。'}</span></div> : null}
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
      <Section title="正在生成摘要" sub={`${job.target.name || '—'} · ${job.target.model || '—'}`}>
        <div className="mt-ctx-job">
          <i className="fa-solid fa-spinner fa-spin"></i>
          <span className="flex1">覆盖 #0–#{job.to}（{job.messages} 条消息）{job.promptTokens ? ` · 请求 ${fmtTokens(job.promptTokens)} tokens` : ''} · 已接收 {fmtInt(job.chars)} 字 · {fmtMs(now - job.startedAt)}{hit !== null ? ` · 缓存命中 ${fmtPct(hit)}` : ''}</span>
          <button type="button" className="menu_button" onClick={cancelCompression}>取消</button>
        </div>
      </Section>
    );
  }
  const can = status.next >= 0 && !st.session?.generating;
  return (
    <Section title="手动压缩" sub={!can ? (status.next < 0 ? '摘要之后还没有新的消息' : '回复生成中') : status.cov.summary ? `将总结 #0–#${status.next}：当前摘要和之后的 ${added} 条消息` : `将总结 #0–#${status.next}，共 ${added} 条消息`}>
      {target.same
        ? <div className="mt-ctx-note good"><i className="fa-solid fa-bolt"></i><span>发给聊天模型 <b>{target.model || '—'}</b>：复用聊天请求的提示词，只在末尾追加总结指令{warm !== null ? <>，预计缓存命中约 <b>{fmtPct(warm)}</b></> : cache?.lastAt ? '（缓存可能已过期）' : ''}。</span></div>
        : <div className="mt-ctx-note warn"><i className="fa-solid fa-circle-info"></i><span>发给 <b>{target.name} · {target.model || '—'}</b>：与聊天的连接或模型不同，不会命中聊天请求的缓存，整段上下文按原价计费。</span></div>}
      <input className="text_pole" placeholder="本次的重点说明（可选），如：保留战斗细节与所有数值" value={focus} onChange={e => setFocus(e.target.value)} aria-label="本次压缩的重点说明" />
      <div className="flex-container">
        <button type="button" className={`menu_button menu_button_icon ${can ? '' : 'disabled'}`} disabled={!can} onClick={() => runCompress({ instructions: focus.trim() || undefined })}><i className="fa-solid fa-wand-magic-sparkles"></i><span>生成摘要</span></button>
        <button type="button" className={`menu_button menu_button_icon mt-ctx-primary ${can ? '' : 'disabled'}`} disabled={!can} onClick={() => runCompress({ instructions: focus.trim() || undefined, apply: true })}><i className="fa-solid fa-compress"></i><span>生成并立即替换</span></button>
      </div>
      <small className="mt-hint">“生成摘要”只保存为待替换，按阈值替换；“生成并立即替换”相当于 Claude Code 的 /compact。{status.pending ? '已有的待替换摘要会被新的取代。' : ''}</small>
    </Section>
  );
}
