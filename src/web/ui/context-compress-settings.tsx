/**
 * Compression settings, laid out like Claude's settings: pages in a side navigation, each with a
 * prominent title, groups with their own headings, and rows of label, description and control. 基础
 * and API 配置 hold for every chat; 时机, 提示词 and 其他 edit the compression preset, picked at the
 * bottom of the navigation.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { TextArea, TextInput, useVersion } from './kit';
import { st } from '../st/state';
import { api } from '../api';
import { useApp, notify } from '../store';
import { callGenericPopup, confirmPopup, POPUP_TYPE } from '../st/popup';
import { cmSettings, compactionTarget, compressionStatus, live, resetCmSettings, saveCmSettings } from '../st/context-manager';
import {
  allPrompts, BUILTIN_PROMPTS, presetBody, presetKey, type CompressionSettings, type ContextManagerSettings, type InjectionMode, type PromptEntry, type PromptRole, type Threshold, type ThresholdUnit,
} from '@core/context/settings';
import { COMPLETION_SOURCES } from '@core/llm/connections';
import { getTokenizerModel } from '@core/tokens';
import { TokenCount } from './token-count';
import { t } from '../i18n';
import { Group, NumberInput, PageHead, Row, SettingsLayout, Switch, fmtTokens, useContextManager } from './context-kit';

const save = (change: (s: ContextManagerSettings) => void) => void saveCmSettings(change);
const saveApi = (change: (a: CompressionSettings['api']) => void) => save(x => change(x.compression.api));
/** edit the preset in use (it applies without saving the preset) */
const savePreset = (change: (p: CompressionSettings['preset']) => void) => save(x => change(x.compression.preset));

const PAGES = [
  { id: 'basic', label: 'Basic', icon: 'fa-sliders' },
  { id: 'api', label: 'API', icon: 'fa-plug' },
  { id: 'timing', label: 'Timing', icon: 'fa-clock' },
  { id: 'prompt', label: 'Prompts', icon: 'fa-message' },
  { id: 'other', label: 'Other', icon: 'fa-ellipsis' },
] as const;
type PageId = (typeof PAGES)[number]['id'];
let lastPage: PageId = 'basic';

export function SettingsTab() {
  useContextManager();
  useVersion();
  const [page, setPage] = useState<PageId>(lastPage);
  const go = (p: PageId) => { lastPage = p; setPage(p); };
  return (
    <SettingsLayout label={t('Compression settings')} pages={PAGES} value={page} onChange={go} footer={<>
      <PresetPicker />
      <button type="button" className="mt-ctx-settings-reset" onClick={async () => { if (await confirmPopup(t('Restore all compression settings (including the connection and the current preset) to defaults? Custom presets are kept.'))) void resetCmSettings('compression'); }}>
        <i className="fa-solid fa-fw fa-rotate-left"></i><span>{t('Restore defaults')}</span>
      </button>
    </>}>
      {page === 'basic' ? <BasicPage /> : page === 'api' ? <ApiPage /> : page === 'timing' ? <TimingPage /> : page === 'prompt' ? <PromptPage /> : <OtherPage />}
    </SettingsLayout>
  );
}

// ---- the preset ------------------------------------------------------------------------------------

/** The compression preset that 时机, 提示词 and 其他 edit: edits apply at once, saving keeps them in the preset. */
function PresetPicker() {
  const s = cmSettings();
  const c = s.compression;
  const prompts = allPrompts(s);
  const current = prompts.find(p => p.id === c.preset.id);
  const dirty = !!current && presetKey(current) !== presetKey(c.preset);
  const custom = !!current && !current.builtin;
  const load = (id: string) => {
    const p = prompts.find(x => x.id === id);
    if (p) save(x => { x.compression.preset = { id: p.id, ...presetBody(p) }; });
  };
  const store = (id: string, name: string) => save(x => {
    const { id: _id, ...body } = structuredClone(x.compression.preset);
    x.prompts = [...x.prompts.filter(p => p.id !== id), { id, name, ...body }];
    x.compression.preset.id = id;
  });
  const saveAs = async () => {
    const name = await callGenericPopup(t('Name of the new preset:'), POPUP_TYPE.INPUT, custom ? t`${current.name} copy` : '');
    if (!name || typeof name !== 'string' || !name.trim()) return;
    const existing = s.prompts.find(p => p.name === name.trim());
    if (existing && !(await confirmPopup(t`A preset named "${existing.name}" already exists. Overwrite it?`))) return;
    store(existing?.id ?? `custom-${Date.now().toString(36)}`, name.trim());
  };
  const remove = async () => {
    if (!custom || !(await confirmPopup(t`Delete the compression preset "${current.name}"?`))) return;
    save(x => { x.prompts = x.prompts.filter(p => p.id !== current.id); x.compression.preset = { id: 'story', ...presetBody(BUILTIN_PROMPTS[0]) }; });
  };
  const button = (icon: string, title: string, run: () => void) => (
    <button type="button" className="mt-ctx-icon" title={title} aria-label={title} onClick={run}><i className={`fa-solid ${icon}`}></i></button>
  );
  return (
    <div className="mt-ctx-preset" title={t('The Timing, Prompts and Other pages switch with the preset')}>
      <div className="mt-ctx-preset-head">
        <span className="mt-ctx-preset-label">{t('Preset')}</span>
        {dirty ? <span className="mt-ctx-preset-dirty" title={custom ? t('Changes are in effect, and are written to the preset when saved') : t('Changes are in effect; built-in presets cannot be overwritten, save as a new preset instead')}>{t('Modified')}</span> : null}
      </div>
      <div className="mt-ctx-preset-row">
        <select className="text_pole" value={c.preset.id} onChange={e => load(e.target.value)} aria-label={t('Compression preset')}>
          <optgroup label={t('Built-in')}>{BUILTIN_PROMPTS.map(p => <option key={p.id} value={p.id}>{t(p.name)}</option>)}</optgroup>
          {s.prompts.length ? <optgroup label={t('Custom')}>{s.prompts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup> : null}
        </select>
        {custom && dirty ? button('fa-floppy-disk', t('Save to this preset'), () => store(current.id, current.name)) : null}
        {button('fa-file-circle-plus', t('Save as a new preset'), () => void saveAs())}
        {dirty ? button('fa-rotate-left', t('Discard changes and go back to the preset'), () => load(c.preset.id)) : null}
        {custom ? button('fa-trash-can', t('Delete this preset'), () => void remove()) : null}
      </div>
    </div>
  );
}

// ---- basic -------------------------------------------------------------------------------------

const ROLE_LABELS: Record<PromptRole, string> = { system: 'System', user: 'User', assistant: 'AI' };
const UNIT_LABELS: Record<ThresholdUnit, string> = { percent: '% of context', tokens: 'tokens', rounds: 'replies' };

function convert(t: Threshold, unit: ThresholdUnit, window: number): Threshold {
  if (unit === t.unit) return t;
  if (window > 0 && t.unit === 'percent' && unit === 'tokens') return { unit, value: Math.round(((t.value / 100) * window) / 1000) * 1000 };
  if (window > 0 && t.unit === 'tokens' && unit === 'percent') return { unit, value: Math.min(100, Math.round((t.value / window) * 100)) };
  return { unit, value: unit === 'rounds' ? 10 : unit === 'percent' ? 50 : 32000 };
}

function ThresholdInput({ value, window, onChange }: { value: Threshold; window: number; onChange: (t: Threshold) => void }) {
  return (
    <div className="mt-ctx-threshold">
      <NumberInput value={value.value} min={0} max={value.unit === 'percent' ? 100 : undefined} step={value.unit === 'tokens' ? 1000 : 1} onCommit={v => onChange({ ...value, value: v })} />
      <select className="text_pole" value={value.unit} onChange={e => onChange(convert(value, e.target.value as ThresholdUnit, window))} aria-label={t('Unit')}>
        {(Object.keys(UNIT_LABELS) as ThresholdUnit[]).map(u => <option key={u} value={u}>{t(UNIT_LABELS[u])}</option>)}
      </select>
    </div>
  );
}

/** The context window with both thresholds marked (token-based thresholds only). */
function ThresholdMap({ window, reserve }: { window: number; reserve: number }) {
  const c = cmSettings().compression.preset;
  const used = live.preview?.chat === st.session?.file ? live.preview?.tokens ?? 0 : 0;
  if (!window || c.prepareAt.unit === 'rounds') return null;
  const at = (t: Threshold) => (t.unit === 'percent' ? (t.value / 100) * window : t.value);
  // With a summary pending, the apply threshold counts chat tokens added since it was made, so anchor
  // both marks to where it was actually made (the prompt minus what came after), not the nominal threshold.
  const status = compressionStatus(undefined, true);
  const since = status?.pending && status.apply && used ? status.apply.current : null;
  const prepare = Math.min(window, since !== null ? Math.max(0, used - since) : at(c.prepareAt));
  const apply = c.applyAfter.unit === 'rounds' ? null : Math.min(window, prepare + at(c.applyAfter));
  const pct = (n: number) => `${Math.min(100, (n / window) * 100)}%`;
  return (
    <div className="mt-ctx-tmap">
      <div className="mt-ctx-tmap-bar">
        <div className="mt-ctx-tmap-used" style={{ width: pct(used) }} title={t`Current: ${fmtTokens(used)} tokens`} />
        {reserve > 0 ? <div className="mt-ctx-tmap-reserve mt-ctx-hatch" style={{ width: pct(reserve) }} title={t`Reserved for the reply: ${fmtTokens(reserve)} tokens`} /> : null}
        <i className="mt-ctx-tmap-mark prepare" style={{ left: pct(prepare) }} />
        {apply !== null ? <i className="mt-ctx-tmap-mark apply" style={{ left: pct(apply) }} /> : null}
      </div>
      <div className="mt-ctx-tmap-labels">
        <span><i className="mt-ctx-swatch" style={{ background: 'var(--ctx-1)' }} />{t`Current ${fmtTokens(used)}`}</span>
        <span><i className="mt-ctx-tmap-key prepare" />{since !== null ? t`Summary made at ${fmtTokens(prepare)}` : t`Summarize at ${fmtTokens(prepare)}`}</span>
        {apply !== null ? <span><i className="mt-ctx-tmap-key apply" />{t`Replace at about ${fmtTokens(apply)}`}</span> : null}
        <span className="mt-faint">{t`Window ${fmtTokens(window)}`}</span>
      </div>
    </div>
  );
}

const MODES: Array<{ value: InjectionMode; label: string }> = [
  { value: 'history', label: 'Start of chat history (in place of the replaced messages)' },
  { value: 'after_main', label: 'After the main prompt' },
  { value: 'before_main', label: 'Before the main prompt' },
  { value: 'macro', label: 'Not placed automatically (only via the {{context_summary}} macro)' },
];

function BasicPage() {
  const c = cmSettings().compression;
  return (
    <>
      <PageHead title={t('Basic')}>{t('When the context reaches the first threshold, the model writes a summary; once the second threshold\'s worth of content has been added after it, the summary replaces the earlier messages. The Timing, Prompts and Other pages switch with the preset at the bottom left.')}</PageHead>
      <Group>
        <Row label={t('Enable context compression')} hint={t('When off, existing summaries are not used and the chat history is sent whole')}><Switch checked={c.enabled} onChange={v => save(x => { x.compression.enabled = v; })} /></Row>
        <Row label={t('Compress automatically')} hint={t('Summarize and replace automatically at the thresholds. When off, do it by hand on the "This chat" page; summaries already made still replace when the context does not fit')}><Switch checked={c.auto} onChange={v => save(x => { x.compression.auto = v; })} /></Row>
        <Row label={t('Notify when done')} hint={t('Show a notice when summarizing and replacing')}><Switch checked={c.notify} onChange={v => save(x => { x.compression.notify = v; })} /></Row>
        <Row label={t('Mark in chat')} hint={t('Replaced messages are dimmed, the replacement boundary is dashed, and a pending summary\'s boundary is dotted')}><Switch checked={c.markChat} onChange={v => save(x => { x.compression.markChat = v; })} /></Row>
      </Group>
    </>
  );
}

function TimingPage() {
  const session = useApp(x => x.session);
  const p = cmSettings().compression.preset;
  const window = session?.config.maxContext ?? 0;
  return (
    <>
      <PageHead title={t('Timing')}>{t('When to make a summary, and when to replace earlier messages with it.')}</PageHead>
      <Group title={t('Thresholds')} hint={t('As a percentage of the context window, in tokens, or as replies after the summary')}>
        <Row label={<><span className="mt-ctx-step-num">1</span>{t('Summarize')}</>} hint={t('When the next request reaches this size, a summary is made right after the reply ends, while the cache is freshly written and hits best')}>
          <ThresholdInput value={p.prepareAt} window={window} onChange={v => savePreset(x => { x.prepareAt = v; })} />
        </Row>
        <Row label={<><span className="mt-ctx-step-num">2</span>{t('Replace')}</>} hint={t('Once this much has been added after the summary, it replaces the messages it covers; what was added stays as is. 0 replaces right after summarizing')}>
          <ThresholdInput value={p.applyAfter} window={window} onChange={v => savePreset(x => { x.applyAfter = v; })} />
        </Row>
        {window ? <ThresholdMap window={window} reserve={session?.config.maxTokens ?? 0} /> : <small className="mt-hint">{t('Open a chat to see where the thresholds fall in its context window.')}</small>}
      </Group>
    </>
  );
}

function OtherPage() {
  const session = useApp(x => x.session);
  const tc = cmSettings().compression.preset.toolClearing;
  const setTools = (change: (x: CompressionSettings['preset']['toolClearing']) => void) => savePreset(x => change(x.toolClearing));
  return (
    <>
      <PageHead title={t('Other')} />
      <Group title={t('Tool result clearing')} hint={t('Like Anthropic\'s context editing: only the latest tool results are kept, and large earlier results are replaced by placeholder text, without calling the model')}>
        <Row label={t('Clear earlier tool results')} hint={t('Cleared in batches, so the start of the request doesn\'t change with every tool call and the cache still hits')}><Switch checked={tc.enabled} onChange={v => setTools(x => { x.enabled = v; })} /></Row>
        {tc.enabled ? <>
          <Row label={t('Start clearing at')} hint={t('Clearing starts once the chat history (before clearing) reaches this size; until then all tool results are kept, so files read during a piece of work are not cleared and read again')}>
            <ThresholdInput value={tc.trigger} window={session?.config.maxContext ?? 0} onChange={v => setTools(x => { x.trigger = v; })} />
          </Row>
          <Row label={t('Keep the latest tool records')} hint={t('The latest this many tool records stay as they are')}><NumberInput value={tc.keep} min={0} onCommit={v => setTools(x => { x.keep = v; })} /></Row>
          <Row label={t('Clear per batch')} hint={t('Records are cleared together once this many have built up; 1 = clear every time (invalidating the cache every time)')}><NumberInput value={tc.batch} min={1} onCommit={v => setTools(x => { x.batch = v; })} /></Row>
          <Row label={t('Only clear at least (characters)')} hint={t('Shorter results are kept')}><NumberInput value={tc.minChars} min={0} step={100} onCommit={v => setTools(x => { x.minChars = v; })} /></Row>
          <Row label={t('Placeholder text')} hint={t('{{name}} is the tool name')}><TextInput value={tc.placeholder} onCommit={v => setTools(x => { x.placeholder = v; })} /></Row>
          <Row label={t('Also clear long call arguments')} hint={t('Such as a whole file\'s content being written; likewise only arguments at least as long as above')}><Switch checked={tc.params} onChange={v => setTools(x => { x.params = v; })} /></Row>
        </> : null}
      </Group>
    </>
  );
}

// ---- connection and parameters ----------------------------------------------------------------------------

function KeyInput() {
  const key = cmSettings().compression.api.connection.key;
  const [shown, setShown] = useState(false);
  return (
    <div className="flex-container alignItemsCenter flexNoWrap">
      <input className="text_pole" type={shown ? 'text' : 'password'} autoComplete="off" placeholder="sk-…" defaultValue={key} key={key}
        onBlur={e => e.target.value.trim() !== key && saveApi(a => { a.connection.key = e.target.value.trim(); })} aria-label={t('API key')} />
      <button type="button" className={`menu_button fa-solid ${shown ? 'fa-eye-slash' : 'fa-eye'}`} title={shown ? t('Hide') : t('Show')} aria-label={shown ? t('Hide key') : t('Show key')} onClick={() => setShown(!shown)} />
    </div>
  );
}

function ModelField() {
  const conn = cmSettings().compression.api.connection;
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const load = async () => {
    setLoading(true);
    try {
      setModels(await api.inlineModels(conn));
      notify('success', t('Got the model list; pick one in the input box'), t('Context compression'));
    } catch (err) { notify('error', (err as Error).message, t('Could not get models')); }
    setLoading(false);
  };
  return (
    <div className="flex-container alignItemsCenter flexNoWrap">
      <input className="text_pole" list="mt-ctx-models" placeholder={t('Model ID')} defaultValue={conn.model} key={conn.model}
        onBlur={e => e.target.value.trim() !== conn.model && saveApi(a => { a.connection.model = e.target.value.trim(); })} aria-label={t('Model')} />
      <datalist id="mt-ctx-models">{models.map(m => <option key={m} value={m} />)}</datalist>
      <button type="button" className={`menu_button fa-solid ${loading ? 'fa-spinner fa-spin' : 'fa-list'}`} title={t('Get model list')} aria-label={t('Get model list')} onClick={() => !loading && void load()} />
    </div>
  );
}

/** A JSON object field (extra headers / body). */
function JsonField({ label, value, onCommit }: { label: string; value: Record<string, unknown>; onCommit: (v: Record<string, any>) => void }) {
  const text = Object.keys(value).length ? JSON.stringify(value, null, 2) : '';
  return (
    <div className="mt-ctx-field">
      <small>{label}</small>
      <TextArea rows={3} className="mt-ctx-mono" placeholder="{ }" value={text} onCommit={v => {
        if (!v.trim()) return onCommit({});
        try {
          const parsed = JSON.parse(v);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(t('A JSON object is required'));
          onCommit(parsed);
        } catch (err) { notify('error', t`${label}: ${(err as Error).message}`, t('Context compression')); }
      }} />
    </div>
  );
}

const POST_PROCESSING: Array<[string, string]> = [
  ['none', 'None'], ['merge', 'Merge consecutive messages of the same role'], ['semi', 'Semi-strict (alternating roles)'], ['strict', 'Strict (user first, alternating roles)'], ['single', 'Single user message'],
];

function ConnectionTest() {
  const [state, setState] = useState<{ busy: boolean; text: string }>({ busy: false, text: '' });
  const run = async () => {
    const c = cmSettings().compression;
    const target = compactionTarget();
    setState({ busy: true, text: '' });
    const started = Date.now();
    let text = '';
    try {
      for await (const ev of api.stream(target.connection, { model: target.model || undefined, messages: [{ role: 'user', content: 'Reply with just "OK".' }], max_tokens: 32, stream: c.api.stream }, AbortSignal.timeout(60000), false, { source: 'test' })) {
        if (ev.type === 'text') text += ev.delta;
        else if (ev.type === 'error') throw new Error(ev.message);
      }
      setState({ busy: false, text: `✓ ${((Date.now() - started) / 1000).toFixed(1)} s: ${text.trim().slice(0, 60) || t('(empty reply)')}` });
    } catch (err) {
      setState({ busy: false, text: `✗ ${(err as Error).message}` });
    }
  };
  return (
    <div className="flex-container alignItemsCenter mt-ctx-test">
      <button type="button" className={`menu_button menu_button_icon ${state.busy ? 'disabled' : ''}`} onClick={() => !state.busy && void run()}><i className={`fa-solid ${state.busy ? 'fa-spinner fa-spin' : 'fa-plug'}`}></i><span>{t('Test connection')}</span></button>
      {state.text ? <small className={state.text.startsWith('✓') ? 'mt-ok' : 'mt-err'}>{state.text}</small> : null}
    </div>
  );
}

/** A form field: the label above its control, a hint below. */
function Field({ label, hint, wide, children }: { label: ReactNode; hint?: ReactNode; wide?: boolean; children: ReactNode }) {
  return (
    <div className={`mt-ctx-ffield ${wide ? 'wide' : ''}`}>
      <span className="mt-ctx-ffield-label">{label}</span>
      {children}
      {hint ? <small className="mt-hint">{hint}</small> : null}
    </div>
  );
}

/** One row of the parameter list; with `on`/`onToggle` the parameter is sent only while switched on. */
function ParamRow({ label, hint, on, onToggle, fixed, children }: { label: string; hint?: ReactNode; on?: boolean; onToggle?: (v: boolean) => void; fixed?: boolean; children: ReactNode }) {
  return (
    <div className={`mt-ctx-prow ${on === false ? 'off' : ''}`}>
      <div className="mt-ctx-prow-toggle">
        {onToggle ? <Switch checked={!!on} title={on ? t('Send this parameter') : t('Not sent (the provider default is used)')} onChange={onToggle} /> : fixed ? <i className="fa-solid fa-lock mt-faint" title={t('Always sent')}></i> : null}
      </div>
      <div className="mt-ctx-prow-label">
        <span>{label}</span>
        {hint ? <small>{hint}</small> : null}
      </div>
      <div className="mt-ctx-prow-control">{children}</div>
    </div>
  );
}

/** Slider and number for one value; commits when the drag or typing ends. */
function Slider({ value, min, max, step, disabled, onCommit, format }: { value: number; min: number; max: number; step: number; disabled?: boolean; onCommit: (v: number) => void; format?: (v: number) => string }) {
  const [draft, setDraft] = useState(value);
  const [text, setText] = useState<string | null>(null);
  useEffect(() => setDraft(value), [value]);
  const clamp = (v: number) => Math.min(max, Math.max(min, Math.round(v / step) * step));
  const commit = (v: number) => { const c = clamp(v); setDraft(c); if (c !== value) onCommit(Number(c.toFixed(4))); };
  return (
    <div className="mt-ctx-slider">
      <input type="range" min={min} max={max} step={step} value={draft} disabled={disabled} aria-label={t('Adjust')}
        onChange={e => setDraft(Number(e.target.value))} onPointerUp={() => commit(draft)} onKeyUp={() => commit(draft)} onBlur={() => commit(draft)} />
      <input className="text_pole mt-num" type="number" min={min} max={max} step={step} disabled={disabled}
        value={disabled ? '' : text ?? (format ? format(draft) : String(Number(draft.toFixed(4))))} placeholder={t('Default')}
        onFocus={() => setText(String(Number(draft.toFixed(4))))} onChange={e => setText(e.target.value)}
        onBlur={() => { const v = Number(text); setText(null); if (text !== null && text.trim() !== '' && Number.isFinite(v)) commit(v); }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </div>
  );
}

type OptionalKey = 'temperature' | 'topP' | 'topK' | 'frequencyPenalty' | 'presencePenalty';
const PARAMS: Array<{ key: OptionalKey; label: string; hint: string; min: number; max: number; step: number; start: number }> = [
  { key: 'temperature', label: 'Temperature', hint: 'Lower is steadier; 0.2–0.5 is recommended for summaries', min: 0, max: 2, step: 0.05, start: 0.3 },
  { key: 'topP', label: 'Top P', hint: 'Sample only from the words making up the top P of cumulative probability', min: 0, max: 1, step: 0.01, start: 1 },
  { key: 'topK', label: 'Top K', hint: 'Sample only from the K most likely words', min: 0, max: 200, step: 1, start: 40 },
  { key: 'frequencyPenalty', label: 'Frequency penalty', hint: 'Higher repeats the same words less', min: -2, max: 2, step: 0.05, start: 0 },
  { key: 'presencePenalty', label: 'Presence penalty', hint: 'Higher favors talking about new things', min: -2, max: 2, step: 0.05, start: 0 },
];

function OptionalParam({ spec }: { spec: (typeof PARAMS)[number] }) {
  const value = cmSettings().compression.api[spec.key];
  return (
    <ParamRow label={t(spec.label)} hint={value === null ? t('Not sent; the provider default is used') : t(spec.hint)} on={value !== null} onToggle={v => saveApi(x => { x[spec.key] = v ? spec.start : null; })}>
      <Slider value={value ?? spec.start} min={spec.min} max={spec.max} step={spec.step} disabled={value === null} onCommit={v => saveApi(x => { x[spec.key] = v; })} />
    </ParamRow>
  );
}

const EFFORTS: Array<[string, string]> = [['', 'Not sent'], ['low', 'Low'], ['medium', 'Medium'], ['high', 'High']];

/** Settings every summarizing request has (the output limit too when the chat sets the rest). */
function RequestForm({ withLimit }: { withLimit: boolean }) {
  const a = cmSettings().compression.api;
  return (
    <div className="mt-ctx-formcard">
      <div className={`mt-ctx-form ${withLimit ? 'cols-4' : 'cols-3'}`}>
        {withLimit ? <Field label={t('Max output tokens')} hint={t('Truncated summaries are not saved')}><NumberInput value={a.maxTokens} min={256} step={256} onCommit={v => saveApi(x => { x.maxTokens = v; })} /></Field> : null}
        <Field label={t('Timeout (seconds)')} hint={t('The longest a single request waits')}><NumberInput value={a.timeout} min={10} onCommit={v => saveApi(x => { x.timeout = v; })} /></Field>
        <Field label={t('Retries')} hint={t('How many times to retry after an error, at most 5')}><NumberInput value={a.retries} min={0} max={5} onCommit={v => saveApi(x => { x.retries = v; })} /></Field>
        <Field label={t('Streaming')} hint={t('Receive while generating, to show progress')}><Switch checked={a.stream} label={a.stream ? t('On') : t('Off')} onChange={v => saveApi(x => { x.stream = v; })} /></Field>
      </div>
    </div>
  );
}

function ApiPage() {
  const a = cmSettings().compression.api;
  const conn = a.connection;
  const source = COMPLETION_SOURCES.find(s => s.id === conn.source) ?? COMPLETION_SOURCES[1];
  const chat = compactionTarget();
  const modes = [
    { id: 'chat' as const, icon: 'fa-bolt', title: t('Same as chat'), desc: t('The chat\'s connection, model and generation parameters. The summary request reuses the chat request and can read its prompt cache.') },
    { id: 'custom' as const, icon: 'fa-plug', title: t('Custom'), desc: t('A separate API, key, model and generation parameters (like MVU\'s extra model parsing). Does not hit the chat request\'s cache.') },
  ];
  return (
    <>
      <PageHead title={t('API')}>{t('Where summary requests go, and with what parameters.')}</PageHead>
      <Group>
        <div className="mt-ctx-choice" role="radiogroup" aria-label={t('Connection')}>
          {modes.map(m => (
            <button key={m.id} type="button" role="radio" aria-checked={a.mode === m.id} className={a.mode === m.id ? 'active' : ''} onClick={() => saveApi(x => { x.mode = m.id; })}>
              <i className={`fa-solid ${m.icon}`}></i>
              <span><b>{m.title}</b><small>{m.desc}</small></span>
            </button>
          ))}
        </div>
      </Group>
      {a.mode === 'chat' ? (
        <Group title={t('Request')} hint={t('The model and generation parameters follow the chat request; only the output limit and how to request are set here')}>
          <div className="mt-ctx-formcard mt-ctx-current">
            <i className="fa-solid fa-link"></i>
            <span>{t('Current chat connection')} <b>{chat.name || '—'}</b> · {t('Model')} <b>{chat.model || '—'}</b></span>
            <div className="flex1" />
            <ConnectionTest />
          </div>
          <RequestForm withLimit />
        </Group>
      ) : (
        <>
          <Group title={t('Connection settings')}>
            <div className="mt-ctx-formcard">
              <div className="mt-ctx-form">
                <Field label={t('Source')}>
                  <select className="text_pole" value={conn.source} onChange={e => saveApi(x => { x.connection.source = e.target.value; })} aria-label={t('Source')}>
                    {COMPLETION_SOURCES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label={t('Name')} hint={t('Shown in usage statistics')}>
                  <TextInput value={conn.name} placeholder={source.label} onCommit={v => saveApi(x => { x.connection.name = v.trim(); })} />
                </Field>
                {source.provider !== 'mock' ? <>
                  <Field label={t('API URL')} wide hint={source.url ? t`Leave empty to use ${source.url}; anything filled in is used as a reverse proxy` : t('An OpenAI-compatible API, usually ending in /v1')}>
                    <TextInput value={conn.baseUrl} placeholder={source.url || 'http://localhost:1234/v1'} onCommit={v => saveApi(x => { x.connection.baseUrl = v.trim(); })} />
                  </Field>
                  <Field label={t('API key')} hint={<>{t('Kept in the extension settings and sent to the server with requests')}{source.keyUrl ? <> · <a href={source.keyUrl} target="_blank" rel="noopener noreferrer">{t('Get a key')}</a></> : null}</>}>
                    <KeyInput />
                  </Field>
                </> : null}
                <Field label={t('Model')} hint={t('Click the button on the right to get the model list')}><ModelField /></Field>
                <Field label={t('Prompt Post-Processing')} hint={t('Use when the API requires alternating roles')}>
                  <select className="text_pole" value={conn.postProcessing} onChange={e => saveApi(x => { x.connection.postProcessing = e.target.value; })} aria-label={t('Prompt Post-Processing')}>
                    {POST_PROCESSING.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
                  </select>
                </Field>
              </div>
              <details className="mt-ctx-advanced">
                <summary>{t('Extra headers and body')}</summary>
                <div className="mt-ctx-form">
                  <JsonField label={t('Extra headers (JSON)')} value={conn.extraHeaders} onCommit={v => saveApi(x => { x.connection.extraHeaders = v; })} />
                  <JsonField label={t('Extra body (JSON, merged into the request)')} value={conn.extraBody} onCommit={v => saveApi(x => { x.connection.extraBody = v; })} />
                </div>
              </details>
              <div className="mt-ctx-formcard-foot"><ConnectionTest /></div>
            </div>
          </Group>
          <Group title={t('Generation parameters')} hint={t('The switch on the left decides whether a parameter is sent; parameters not sent use the provider\'s defaults')}>
            <div className="mt-ctx-plist mt-ctx-prows">
              <ParamRow label={t('Max output tokens')} hint={t('The limit for the summary (and reasoning and analysis)')} fixed>
                <Slider value={a.maxTokens} min={256} max={32768} step={256} onCommit={v => saveApi(x => { x.maxTokens = v; })} />
              </ParamRow>
              {PARAMS.map(p => <OptionalParam key={p.key} spec={p} />)}
              <ParamRow label={t('Reasoning Effort')} hint={a.reasoningEffort ? t('Models that can reason use this effort') : t('Not sent; the model default is used')}>
                <div className="mt-ctx-seg mt-ctx-seg-fill" role="radiogroup" aria-label={t('Reasoning Effort')}>
                  {EFFORTS.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={a.reasoningEffort === v} className={a.reasoningEffort === v ? 'active' : ''} onClick={() => saveApi(x => { x.reasoningEffort = v; })}>{t(l)}</button>)}
                </div>
              </ParamRow>
            </div>
          </Group>
          <Group title={t('Request')}>
            <RequestForm withLimit={false} />
          </Group>
        </>
      )}
    </>
  );
}

// ---- prompt ------------------------------------------------------------------------------------------------

const MACROS: Array<[string, string]> = [
  ['{{target_length}}', 'Target length (characters)'],
  ['{{instructions}}', 'Extra instructions: the fixed instructions + this run\'s focus (empty when there are none)'],
  ['{{char}} / {{user}} …', 'SillyTavern macros work as usual'],
];

const setEntries = (change: (list: PromptEntry[]) => PromptEntry[]) => savePreset(x => { x.entries = change(structuredClone(x.entries)); });

function EntryEditor({ entry, index, count }: { entry: PromptEntry; index: number; count: number }) {
  const patch = (p: Partial<PromptEntry>) => setEntries(list => list.map(e => (e.id === entry.id ? { ...e, ...p } : e)));
  const move = (to: number) => setEntries(list => { const [e] = list.splice(index, 1); list.splice(to, 0, e); return list; });
  return (
    <div className="mt-ctx-pentry-editor">
      <div className="mt-ctx-pentry-fields">
        <label>{t('Name')}<TextInput value={entry.name} onCommit={v => patch({ name: v })} /></label>
        <label>{t('Role')}
          <select className="text_pole" value={entry.role} onChange={e => patch({ role: e.target.value as PromptRole })}>
            {(Object.keys(ROLE_LABELS) as PromptRole[]).map(r => <option key={r} value={r}>{t(ROLE_LABELS[r])}</option>)}
          </select>
        </label>
      </div>
      <TextArea rows={Math.min(18, Math.max(5, entry.content.split('\n').length + 1))} className="mt-ctx-mono" value={entry.content} onCommit={v => patch({ content: v })} placeholder={t('Message Content')} />
      <div className="flex-container">
        <button type="button" className={`menu_button menu_button_icon ${index ? '' : 'disabled'}`} disabled={!index} onClick={() => move(index - 1)}><i className="fa-solid fa-arrow-up"></i><span>{t('Move up')}</span></button>
        <button type="button" className={`menu_button menu_button_icon ${index < count - 1 ? '' : 'disabled'}`} disabled={index >= count - 1} onClick={() => move(index + 1)}><i className="fa-solid fa-arrow-down"></i><span>{t('Move down')}</span></button>
        <div className="flex1" />
        <button type="button" className="menu_button menu_button_icon redWarningBG" onClick={() => setEntries(list => list.filter(e => e.id !== entry.id))}><i className="fa-solid fa-trash-can"></i><span>{t('Delete')}</span></button>
      </div>
    </div>
  );
}

function PromptList() {
  const entries = cmSettings().compression.preset.entries;
  const [open, setOpen] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const session = st.session;
  const tokenizer = session ? session.config.tokenizerModel ?? getTokenizerModel(session.config.model, session.config.api) : undefined;
  const context = live.preview?.chat === session?.file ? live.preview?.tokens : undefined;
  const drop = (to: number) => {
    if (drag !== null && drag !== to) setEntries(list => { const [e] = list.splice(drag, 1); list.splice(to, 0, e); return list; });
    setDrag(null);
    setOver(null);
  };
  const add = () => {
    const id = `m-${Date.now().toString(36)}`;
    setEntries(list => [...list, { id, name: t('New message'), role: 'user', content: '', enabled: true }]);
    setOpen(id);
  };
  return (
    <>
      <div className="mt-ctx-plist" role="list">
        <div className="mt-ctx-plist-head"><span /><span /><span>{t('Message')}</span><span>{t('Role')}</span><span className="mt-ctx-num">Tokens</span><span /></div>
        {entries.map((e, i) => (
          <div key={e.id} role="listitem" className={`mt-ctx-pentry ${e.marker ? 'marker' : ''} ${e.enabled ? '' : 'off'} ${over === i && drag !== i ? 'over' : ''}`}
            onDragOver={ev => { if (drag === null) return; ev.preventDefault(); setOver(i); }} onDrop={ev => { ev.preventDefault(); drop(i); }}>
            <div className="mt-ctx-pentry-row">
              <i className="fa-solid fa-grip-vertical mt-ctx-grip" title={t('Drag to reorder')} draggable
                onDragStart={ev => { setDrag(i); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', e.id); const row = (ev.target as HTMLElement).closest('.mt-ctx-pentry'); if (row) ev.dataTransfer.setDragImage(row, 16, 16); }}
                onDragEnd={() => { setDrag(null); setOver(null); }} />
              {e.marker
                ? <span className="mt-ctx-pentry-icon" title={t('The chat context is always sent')}><i className="fa-solid fa-comments"></i></span>
                : <Switch checked={e.enabled} title={t('Send this message')} onChange={v => setEntries(list => list.map(x => (x.id === e.id ? { ...x, enabled: v } : x)))} />}
              <button type="button" className="mt-ctx-pentry-name" disabled={e.marker} onClick={() => setOpen(open === e.id ? null : e.id)} title={e.marker ? t('Everything the chat would send now: preset, character card, lorebooks, chat history (with summaries applied)') : t('Edit')}>
                <span>{e.name ? t(e.name) : t('(untitled)')}</span>
                {e.marker ? <small className="mt-faint">{t('Everything the chat would send now')}</small> : e.content ? <small className="mt-faint">{e.content.replace(/\s+/g, ' ').slice(0, 60)}</small> : null}
              </button>
              {e.marker ? <span className="mt-ctx-role marker">{t('Chat request')}</span> : <span className={`mt-ctx-role ${e.role}`}>{t(ROLE_LABELS[e.role])}</span>}
              <span className="mt-ctx-num mt-faint">{e.marker ? (context !== undefined ? `≈${fmtTokens(context)}` : '—') : <TokenCount text={e.content} model={tokenizer} format={fmtTokens} />}</span>
              {e.marker ? <span /> : <button type="button" className="mt-ctx-icon" title={open === e.id ? t('Collapse') : t('Edit')} aria-label={open === e.id ? t('Collapse') : t('Edit')} onClick={() => setOpen(open === e.id ? null : e.id)}><i className={`fa-solid ${open === e.id ? 'fa-chevron-up' : 'fa-pen'}`}></i></button>}
            </div>
            {open === e.id && !e.marker ? <EntryEditor entry={e} index={i} count={entries.length} /> : null}
          </div>
        ))}
      </div>
      <div className="flex-container">
        <button type="button" className="menu_button menu_button_icon" onClick={add}><i className="fa-solid fa-plus"></i><span>{t('Add message')}</span></button>
      </div>
    </>
  );
}

function PromptPage() {
  const c = cmSettings().compression;
  const p = c.preset;
  const at = c.preset.entries.findIndex(e => e.marker);
  const before = c.preset.entries.slice(0, at).filter(e => e.enabled && e.content.trim()).length;
  return (
    <>
      <PageHead title={t('Prompts')}>{t('How the compression request has the model write a summary, and how the summary goes into later requests once done.')}</PageHead>
      <Group title={t('Compression request')} hint={t('The summary request is made of these messages. "Chat context" is everything the chat would send now, and the other messages go before or after it in order; drag the handle on the left to reorder. If the last one is an AI message, it starts the reply (prefill)')}>
        {before && c.api.mode === 'chat' ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>{t`There are ${before} messages before "Chat context": the request starts differently from the chat request, so the summary request cannot hit the chat's prompt cache.`}</span></div> : null}
        <PromptList />
      </Group>
      <Group title={t('Variables')} hint={t('Filled into the compression request\'s messages')}>
        <Row label={t('Fixed extra instructions')} hint={t('Always filled into {{instructions}}, e.g. "keep names in the original" or "record every change in numbers"')}>
          <TextInput value={c.preset.instructions} onCommit={v => savePreset(x => { x.instructions = v; })} placeholder={t('(optional)')} />
        </Row>
        <Row label={t('Target length')} hint={t('Filled into {{target_length}}, in characters')}>
          <NumberInput value={c.preset.targetLength} min={50} step={100} onCommit={v => savePreset(x => { x.targetLength = v; })} />
        </Row>
        <details className="mt-ctx-macros">
          <summary>{t('Available macros')}</summary>
          <table className="mt-ctx-table"><tbody>{MACROS.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td>{t(v)}</td></tr>)}</tbody></table>
          <small className="mt-hint">{t('What is inside the <summary> tag in the model\'s reply is the summary; reasoning and the <analysis> part are removed.')}</small>
        </details>
      </Group>
      <Group title={t('After compression')} hint={t('Where and in what format the summary appears in later requests, once it replaces earlier messages')}>
        <Row label={t('Position')}>
          <select className="text_pole" value={p.injection.mode} onChange={e => savePreset(x => { x.injection.mode = e.target.value as InjectionMode; })}>
            {MODES.map(m => <option key={m.value} value={m.value}>{t(m.label)}</option>)}
          </select>
        </Row>
        {p.injection.mode !== 'macro' ? (
          <Row label={t('Role')}>
            <select className="text_pole" value={p.injection.role} onChange={e => savePreset(x => { x.injection.role = e.target.value as PromptRole; })}>
              {(Object.keys(ROLE_LABELS) as PromptRole[]).map(r => <option key={r} value={r}>{t(ROLE_LABELS[r])}</option>)}
            </select>
          </Row>
        ) : null}
        <div className="mt-ctx-field">
          <small dangerouslySetInnerHTML={{ __html: t('Template (<code>{{summary}}</code> is the summary, <code>{{message_count}}</code> the number of messages it replaces)') }} />
          <TextArea rows={Math.min(10, Math.max(3, p.injection.template.split('\n').length + 1))} className="mt-ctx-mono" value={p.injection.template} onCommit={v => savePreset(x => { x.injection.template = v || '{{summary}}'; })} />
        </div>
      </Group>
    </>
  );
}
