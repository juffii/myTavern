/**
 * Why a world info entry was or was not activated: the last scans of the open chat (ChatSession.loreTraces,
 * recorded by core/worldinfo/scan.ts), shown on an entry's page and as the explorer's Last scan column.
 */
import { useState } from 'react';
import type { WITraceEntry, WITraceMatch } from '@core/worldinfo/scan';
import type { LoreTraceRecord } from '@core/session';
import { st } from '../st/state';
import { t } from '../i18n';
import { useVersion } from './kit';

const VIA: Record<NonNullable<WITraceEntry['via']>, string> = {
  constant: 'Constant',
  decorator: '@@activate decorator',
  forced: 'Activated by a script',
  sticky: 'Sticky',
  keyword: 'Keyword matched',
  reused: 'Activated by this turn\'s first scan',
  extension: 'Added by an extension',
};

const REASON: Record<NonNullable<WITraceEntry['reason']>, string> = {
  disabled: 'Disabled',
  trigger: 'Not for this generation type',
  character_filter: 'Filtered out for this character',
  delay: 'Delayed: the chat is not long enough yet',
  cooldown: 'Cooling down',
  delay_recursion: 'Delayed until recursion',
  exclude_recursion: 'Excluded from recursion',
  dont_activate: '@@dont_activate decorator',
  no_keys: 'No keywords',
  vector: 'Not matched by vectors',
  no_match: 'No keyword matched',
  secondary: 'Secondary keywords failed',
  group: 'Lost in its inclusion group',
  group_score: 'Lower group score',
  probability: 'Failed the trigger % roll',
  budget: 'Over the world info budget',
  not_reused: 'Not activated by this turn\'s first scan',
  removed: 'Removed by an extension',
};

/** Left out after its keywords matched: what a writer most wants to know about. */
const NEAR: Array<WITraceEntry['reason']> = ['secondary', 'group', 'group_score', 'probability', 'budget', 'removed', 'cooldown', 'delay'];

export type TraceTone = 'on' | 'near' | 'off';

export function traceTone(e: WITraceEntry): TraceTone {
  return e.activated ? 'on' : NEAR.includes(e.reason) ? 'near' : 'off';
}

export function traceLabel(e: WITraceEntry): string {
  return e.activated ? t(VIA[e.via ?? 'keyword']) : t(REASON[e.reason ?? 'no_match']);
}

function whereLabel(where: string): string {
  if (where.startsWith('message:')) {
    const n = Number(where.slice(8));
    return n === 0 ? t('the latest message') : t('message ${0} back').replace('${0}', String(n));
  }
  const fields: Record<string, string> = {
    persona: 'Persona Description', description: 'Character Description', personality: 'Character Personality',
    depth_prompt: 'Character\'s Note', scenario: 'Scenario', creator_notes: 'Creator\'s Notes',
    injection: 'an extension prompt', recursion: 'other activated entries (recursion)', scan: 'the scanned text',
  };
  return t(fields[where] ?? where);
}

const TYPE: Record<string, string> = { normal: 'Send', swipe: 'Swipe', regenerate: 'Regenerate', continue: 'Continue', impersonate: 'Impersonate', quiet: 'Quiet' };

/** The open chat's scans that saw `book`, newest first. */
function tracesOf(book: string): LoreTraceRecord[] {
  return [...(st.session?.loreTraces ?? [])].reverse().filter(r => Object.values(r.trace.entries).some(e => e.world === book));
}

/** The entry in the latest scan that saw its book (explorer column). */
export function lastTrace(book: string, uid: number): WITraceEntry | undefined {
  return tracesOf(book)[0]?.trace.entries[`${book}#${uid}`];
}

export function LastScanCell({ book, uid }: { book: string; uid: number }) {
  const e = lastTrace(book, uid);
  if (!e) return <span className="mt-wi-c-scan" />;
  const label = traceLabel(e);
  return <span className={`mt-wi-c-scan mt-wi-trace-${traceTone(e)}`} title={label}>{label}</span>;
}

/** The Last scan column folded into the name, for lists too narrow for it: activated, or left out after a key matched. */
export function LastScanDot({ book, uid }: { book: string; uid: number }) {
  const e = lastTrace(book, uid);
  if (!e || traceTone(e) === 'off') return null;
  return <span className={`mt-wi-scan-dot mt-wi-trace-${traceTone(e)}`} title={`${t('Last scan')}: ${traceLabel(e)}`} />;
}

function Match({ m }: { m: WITraceMatch }) {
  return (
    <div className="mt-wi-trace-match">
      <code>{m.key}</code> <span className="mt-wi-trace-where">{t('in ${0}').replace('${0}', whereLabel(m.where))}</span>
      <div className="mt-wi-trace-snippet">{m.snippet}</div>
    </div>
  );
}

function TraceRow({ record, entry }: { record: LoreTraceRecord; entry: WITraceEntry | undefined }) {
  const time = new Date(record.at).toLocaleTimeString();
  const kind = record.dryRun ? t('Test scan') : t(TYPE[record.type] ?? record.type);
  if (!entry) return (
    <div className="mt-wi-trace-row mt-wi-trace-off">
      <div className="mt-wi-trace-head"><span className="mt-wi-trace-time">{time} · {kind}</span><b>{t('Not scanned')}</b></div>
    </div>
  );
  return (
    <div className={`mt-wi-trace-row mt-wi-trace-${traceTone(entry)}`}>
      <div className="mt-wi-trace-head">
        <span className="mt-wi-trace-time">{time} · {kind}</span>
        <b>{traceLabel(entry)}</b>
        {entry.detail ? <span className="mt-wi-trace-detail">{entry.detail}</span> : null}
        {entry.activated && entry.loop > 1 ? <span className="mt-wi-trace-detail">{t('scan loop ${0}').replace('${0}', String(entry.loop))}</span> : null}
        {entry.scanDepth != null ? <span className="mt-wi-trace-detail">{t('scanned ${0} messages').replace('${0}', String(entry.scanDepth))}</span> : null}
      </div>
      {entry.matches?.map((m, i) => <Match key={i} m={m} />)}
      {record.trace.reused && !entry.activated && entry.reason === 'not_reused' ? (
        <div className="mt-wi-trace-note">{t('Keyword activations are decided once per turn, by its first request; swipes, regenerations and tool steps reuse them. Send a new message to scan again.')}</div>
      ) : null}
    </div>
  );
}

/** An entry page's activation history in the open chat. */
export function EntryTrace({ book, uid }: { book: string; uid: number }) {
  useVersion();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const session = st.session;
  const records = tracesOf(book).slice(0, 10);
  const latest = records[0]?.trace.entries[`${book}#${uid}`];
  const scan = async () => {
    if (!session) return;
    setBusy(true);
    setError('');
    try {
      await session.traceLore();
      setOpen(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-wi-trace">
      <div className="mt-wi-trace-bar">
        <span className="mt-click" onClick={() => setOpen(!open)}>
          <i className={`fa-solid fa-fw ${open ? 'fa-chevron-down' : 'fa-chevron-right'}`} /> {t('Activation history')}
        </span>
        {latest ? <span className={`mt-wi-trace-badge mt-wi-trace-${traceTone(latest)}`}>{traceLabel(latest)}</span> : null}
        <span className="flex1" />
        <button type="button" className="menu_button menu_button_icon margin0" disabled={!session || busy} title={t('Scan the world info against the open chat as the next message would, without sending anything')} onClick={() => void scan()}>
          <i className={`fa-solid ${busy ? 'fa-spinner fa-spin' : 'fa-magnifying-glass'}`} /> {t('Test scan')}
        </button>
      </div>
      {error ? <div className="mt-wi-trace-note warning">{error}</div> : null}
      {open ? (
        <div className="mt-wi-trace-list">
          {!session ? <div className="mt-wi-trace-note">{t('Open a chat to see when this entry is activated.')}</div>
            : !records.length ? <div className="mt-wi-trace-note">{t('No scan of the open chat has included this book yet. Send a message or run a test scan; a book that is not active in this chat is never scanned.')}</div>
            : records.map(r => <TraceRow key={r.at + (r.dryRun ? 'd' : '')} record={r} entry={r.trace.entries[`${book}#${uid}`]} />)}
        </div>
      ) : null}
    </div>
  );
}
