/**
 * Compression settings, laid out like Claude's settings: three pages in a side navigation (基础,
 * API 配置, 提示词), each with a prominent title, groups with their own headings, and rows of label,
 * description and control.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { TextArea, TextInput, useVersion } from './kit';
import { st } from '../st/state';
import { api } from '../api';
import { useApp, notify } from '../store';
import { callGenericPopup, confirmPopup, POPUP_TYPE } from '../st/popup';
import { cmSettings, compactionTarget, compressionStatus, live, resetCmSettings, saveCmSettings } from '../st/context-manager';
import {
  allPrompts, BUILTIN_PROMPTS, entriesKey, type CompressionSettings, type ContextManagerSettings, type InjectionMode, type PromptEntry, type PromptRole, type Threshold, type ThresholdUnit,
} from '@core/context/settings';
import { COMPLETION_SOURCES } from '@core/llm/connections';
import { getTokenizerModel } from '@core/tokens';
import { TokenCount } from './token-count';
import { Group, NumberInput, PageHead, Row, SettingsLayout, Switch, fmtTokens, useContextManager } from './context-kit';

const save = (change: (s: ContextManagerSettings) => void) => void saveCmSettings(change);
const saveApi = (change: (a: CompressionSettings['api']) => void) => save(x => change(x.compression.api));

const PAGES = [
  { id: 'basic', label: '基础', icon: 'fa-sliders' },
  { id: 'api', label: 'API 配置', icon: 'fa-plug' },
  { id: 'prompt', label: '提示词', icon: 'fa-message' },
] as const;
type PageId = (typeof PAGES)[number]['id'];
let lastPage: PageId = 'basic';

export function SettingsTab() {
  useContextManager();
  useVersion();
  const [page, setPage] = useState<PageId>(lastPage);
  const go = (p: PageId) => { lastPage = p; setPage(p); };
  return (
    <SettingsLayout label="压缩设置" pages={PAGES} value={page} onChange={go} footer={
      <button type="button" className="mt-ctx-settings-reset" onClick={async () => { if (await confirmPopup('把所有压缩设置（包括连接和提示词）恢复为默认值？')) void resetCmSettings('compression'); }}>
        <i className="fa-solid fa-fw fa-rotate-left"></i><span>恢复默认</span>
      </button>
    }>
      {page === 'basic' ? <BasicPage /> : page === 'api' ? <ApiPage /> : <PromptPage />}
    </SettingsLayout>
  );
}

// ---- basic -------------------------------------------------------------------------------------

const ROLE_LABELS: Record<PromptRole, string> = { system: '系统', user: '用户', assistant: 'AI' };
const UNIT_LABELS: Record<ThresholdUnit, string> = { percent: '% 上下文', tokens: 'tokens', rounds: '轮回复' };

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
      <select className="text_pole" value={value.unit} onChange={e => onChange(convert(value, e.target.value as ThresholdUnit, window))} aria-label="单位">
        {(Object.keys(UNIT_LABELS) as ThresholdUnit[]).map(u => <option key={u} value={u}>{UNIT_LABELS[u]}</option>)}
      </select>
    </div>
  );
}

/** The context window with both thresholds marked (token-based thresholds only). */
function ThresholdMap({ window, reserve }: { window: number; reserve: number }) {
  const c = cmSettings().compression;
  const used = live.preview?.chat === st.session?.file ? live.preview?.tokens ?? 0 : 0;
  if (!window || c.prepareAt.unit === 'rounds') return null;
  const at = (t: Threshold) => (t.unit === 'percent' ? (t.value / 100) * window : t.value);
  // With a summary pending, the apply threshold counts chat tokens added since it was made, so anchor
  // both marks to where it was actually made (the prompt minus what came after), not the nominal threshold.
  const status = compressionStatus();
  const since = status?.pending && status.apply && used ? status.apply.current : null;
  const prepare = Math.min(window, since !== null ? Math.max(0, used - since) : at(c.prepareAt));
  const apply = c.applyAfter.unit === 'rounds' ? null : Math.min(window, prepare + at(c.applyAfter));
  const pct = (n: number) => `${Math.min(100, (n / window) * 100)}%`;
  return (
    <div className="mt-ctx-tmap">
      <div className="mt-ctx-tmap-bar">
        <div className="mt-ctx-tmap-used" style={{ width: pct(used) }} title={`当前 ${fmtTokens(used)} tokens`} />
        {reserve > 0 ? <div className="mt-ctx-tmap-reserve mt-ctx-hatch" style={{ width: pct(reserve) }} title={`预留回复 ${fmtTokens(reserve)} tokens`} /> : null}
        <i className="mt-ctx-tmap-mark prepare" style={{ left: pct(prepare) }} />
        {apply !== null ? <i className="mt-ctx-tmap-mark apply" style={{ left: pct(apply) }} /> : null}
      </div>
      <div className="mt-ctx-tmap-labels">
        <span><i className="mt-ctx-swatch" style={{ background: 'var(--ctx-1)' }} />当前 {fmtTokens(used)}</span>
        <span><i className="mt-ctx-tmap-key prepare" />{since !== null ? '摘要生成于' : '生成摘要'} {fmtTokens(prepare)}</span>
        {apply !== null ? <span><i className="mt-ctx-tmap-key apply" />约在 {fmtTokens(apply)} 替换</span> : null}
        <span className="mt-faint">窗口 {fmtTokens(window)}</span>
      </div>
    </div>
  );
}

const MODES: Array<{ value: InjectionMode; label: string }> = [
  { value: 'history', label: '聊天记录开头（代替被替换的消息）' },
  { value: 'after_main', label: '主提示词之后' },
  { value: 'before_main', label: '主提示词之前' },
  { value: 'macro', label: '不自动放置（仅用 {{context_summary}} 宏）' },
];

function BasicPage() {
  const session = useApp(x => x.session);
  const c = cmSettings().compression;
  const t = c.toolClearing;
  const setTools = (change: (x: CompressionSettings['toolClearing']) => void) => save(x => change(x.compression.toolClearing));
  const window = session?.config.maxContext ?? 0;
  return (
    <>
      <PageHead title="基础">上下文达到第一个阈值时用模型生成摘要；摘要之后又新增第二个阈值的内容时，用它替换较早的消息。</PageHead>
      <Group title="压缩">
        <Row label="启用上下文压缩" hint="关闭后已有摘要不再用于发送，聊天记录完整发送"><Switch checked={c.enabled} onChange={v => save(x => { x.compression.enabled = v; })} /></Row>
        <Row label="自动压缩" hint="到阈值时自动生成摘要、自动替换。关闭后改为在“本聊天”页手动操作；上下文放不下时，已生成的摘要仍会替换"><Switch checked={c.auto} onChange={v => save(x => { x.compression.auto = v; })} /></Row>
        <Row label="完成后通知" hint="生成摘要和替换时弹出提示"><Switch checked={c.notify} onChange={v => save(x => { x.compression.notify = v; })} /></Row>
        <Row label="在聊天中标记" hint="已替换的消息变暗，替换边界显示虚线，待替换摘要的边界显示点线"><Switch checked={c.markChat} onChange={v => save(x => { x.compression.markChat = v; })} /></Row>
      </Group>
      <Group title="阈值" hint="按上下文窗口的百分比、tokens，或摘要之后的回复轮数">
        <Row label={<><span className="mt-ctx-step-num">1</span>生成摘要</>} hint="下一次请求达到这个大小时，在回复结束后立即生成摘要——这时缓存刚写入，命中率最高">
          <ThresholdInput value={c.prepareAt} window={window} onChange={v => save(x => { x.compression.prepareAt = v; })} />
        </Row>
        <Row label={<><span className="mt-ctx-step-num">2</span>替换</>} hint="摘要生成后又新增这么多内容时，用它替换覆盖的消息，新增的部分保持原文。设为 0 则生成后立即替换">
          <ThresholdInput value={c.applyAfter} window={window} onChange={v => save(x => { x.compression.applyAfter = v; })} />
        </Row>
        {window ? <ThresholdMap window={window} reserve={session?.config.maxTokens ?? 0} /> : <small className="mt-hint">打开聊天后按它的上下文窗口显示阈值位置。</small>}
      </Group>
      <Group title="摘要放置" hint="替换后，摘要在提示词中的位置和格式">
        <Row label="位置">
          <select className="text_pole" value={c.injection.mode} onChange={e => save(x => { x.compression.injection.mode = e.target.value as InjectionMode; })}>
            {MODES.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}
          </select>
        </Row>
        {c.injection.mode !== 'macro' ? (
          <Row label="身份">
            <select className="text_pole" value={c.injection.role} onChange={e => save(x => { x.compression.injection.role = e.target.value as PromptRole; })}>
              {(Object.keys(ROLE_LABELS) as PromptRole[]).map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
            </select>
          </Row>
        ) : null}
        <div className="mt-ctx-field">
          <small>模板（<code>{'{{summary}}'}</code> 为摘要，<code>{'{{message_count}}'}</code> 为它代替的消息数）</small>
          <TextArea rows={3} className="mt-ctx-mono" value={c.injection.template} onCommit={v => save(x => { x.compression.injection.template = v || '{{summary}}'; })} />
        </div>
      </Group>
      <Group title="工具结果清理" hint="类似 Anthropic 的上下文编辑：只保留最近几次工具调用的结果，更早的大段结果换成占位文本，不调用模型">
        <Row label="清理较早的工具结果" hint="按批清理：请求开头不会随每次工具调用变化，缓存仍能命中"><Switch checked={t.enabled} onChange={v => setTools(x => { x.enabled = v; })} /></Row>
        {t.enabled ? <>
          <Row label="保留最近的工具记录" hint="最新的这些工具记录保持原样"><NumberInput value={t.keep} min={0} onCommit={v => setTools(x => { x.keep = v; })} /></Row>
          <Row label="每批清理" hint="可清理的记录攒够这么多条才一起清理；1 = 每次都清理（每次都会让缓存失效一次）"><NumberInput value={t.batch} min={1} onCommit={v => setTools(x => { x.batch = v; })} /></Row>
          <Row label="只清理不少于（字）" hint="较短的结果保留"><NumberInput value={t.minChars} min={0} step={100} onCommit={v => setTools(x => { x.minChars = v; })} /></Row>
          <Row label="占位文本" hint="{{name}} 为工具名"><TextInput value={t.placeholder} onCommit={v => setTools(x => { x.placeholder = v; })} /></Row>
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
        onBlur={e => e.target.value.trim() !== key && saveApi(a => { a.connection.key = e.target.value.trim(); })} aria-label="API 密钥" />
      <button type="button" className={`menu_button fa-solid ${shown ? 'fa-eye-slash' : 'fa-eye'}`} title={shown ? '隐藏' : '显示'} aria-label={shown ? '隐藏密钥' : '显示密钥'} onClick={() => setShown(!shown)} />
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
      notify('success', '已获取模型列表，在输入框中选择', '上下文压缩');
    } catch (err) { notify('error', (err as Error).message, '获取模型失败'); }
    setLoading(false);
  };
  return (
    <div className="flex-container alignItemsCenter flexNoWrap">
      <input className="text_pole" list="mt-ctx-models" placeholder="模型 ID" defaultValue={conn.model} key={conn.model}
        onBlur={e => e.target.value.trim() !== conn.model && saveApi(a => { a.connection.model = e.target.value.trim(); })} aria-label="模型" />
      <datalist id="mt-ctx-models">{models.map(m => <option key={m} value={m} />)}</datalist>
      <button type="button" className={`menu_button fa-solid ${loading ? 'fa-spinner fa-spin' : 'fa-list'}`} title="获取模型列表" aria-label="获取模型列表" onClick={() => !loading && void load()} />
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
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('需要一个 JSON 对象');
          onCommit(parsed);
        } catch (err) { notify('error', `${label}：${(err as Error).message}`, '上下文压缩'); }
      }} />
    </div>
  );
}

const POST_PROCESSING: Array<[string, string]> = [
  ['none', '无'], ['merge', '合并连续的同身份消息'], ['semi', '半严格（身份交替）'], ['strict', '严格（用户开头，身份交替）'], ['single', '合并为一条用户消息'],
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
      for await (const ev of api.stream(target.connection, { model: target.model || undefined, messages: [{ role: 'user', content: '请只回复“OK”。' }], max_tokens: 32, stream: c.api.stream }, AbortSignal.timeout(60000), false, { source: 'test' })) {
        if (ev.type === 'text') text += ev.delta;
        else if (ev.type === 'error') throw new Error(ev.message);
      }
      setState({ busy: false, text: `✓ ${((Date.now() - started) / 1000).toFixed(1)} s：${text.trim().slice(0, 60) || '（空回复）'}` });
    } catch (err) {
      setState({ busy: false, text: `✗ ${(err as Error).message}` });
    }
  };
  return (
    <div className="flex-container alignItemsCenter mt-ctx-test">
      <button type="button" className={`menu_button menu_button_icon ${state.busy ? 'disabled' : ''}`} onClick={() => !state.busy && void run()}><i className={`fa-solid ${state.busy ? 'fa-spinner fa-spin' : 'fa-plug'}`}></i><span>测试连接</span></button>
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
        {onToggle ? <Switch checked={!!on} title={on ? '发送这个参数' : '不发送（使用服务商默认值）'} onChange={onToggle} /> : fixed ? <i className="fa-solid fa-lock mt-faint" title="始终发送"></i> : null}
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
      <input type="range" min={min} max={max} step={step} value={draft} disabled={disabled} aria-label="调整"
        onChange={e => setDraft(Number(e.target.value))} onPointerUp={() => commit(draft)} onKeyUp={() => commit(draft)} onBlur={() => commit(draft)} />
      <input className="text_pole mt-num" type="number" min={min} max={max} step={step} disabled={disabled}
        value={disabled ? '' : text ?? (format ? format(draft) : String(Number(draft.toFixed(4))))} placeholder="默认"
        onFocus={() => setText(String(Number(draft.toFixed(4))))} onChange={e => setText(e.target.value)}
        onBlur={() => { const v = Number(text); setText(null); if (text !== null && text.trim() !== '' && Number.isFinite(v)) commit(v); }}
        onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
    </div>
  );
}

type OptionalKey = 'temperature' | 'topP' | 'topK' | 'frequencyPenalty' | 'presencePenalty';
const PARAMS: Array<{ key: OptionalKey; label: string; hint: string; min: number; max: number; step: number; start: number }> = [
  { key: 'temperature', label: '温度', hint: '越低越稳定，摘要建议 0.2–0.5', min: 0, max: 2, step: 0.05, start: 0.3 },
  { key: 'topP', label: 'Top P', hint: '只从累计概率前 P 的词中取样', min: 0, max: 1, step: 0.01, start: 1 },
  { key: 'topK', label: 'Top K', hint: '只从概率最高的 K 个词中取样', min: 0, max: 200, step: 1, start: 40 },
  { key: 'frequencyPenalty', label: '频率惩罚', hint: '越高越少重复同样的词', min: -2, max: 2, step: 0.05, start: 0 },
  { key: 'presencePenalty', label: '存在惩罚', hint: '越高越倾向谈论新内容', min: -2, max: 2, step: 0.05, start: 0 },
];

function OptionalParam({ spec }: { spec: (typeof PARAMS)[number] }) {
  const value = cmSettings().compression.api[spec.key];
  return (
    <ParamRow label={spec.label} hint={value === null ? '不发送，使用服务商默认值' : spec.hint} on={value !== null} onToggle={v => saveApi(x => { x[spec.key] = v ? spec.start : null; })}>
      <Slider value={value ?? spec.start} min={spec.min} max={spec.max} step={spec.step} disabled={value === null} onCommit={v => saveApi(x => { x[spec.key] = v; })} />
    </ParamRow>
  );
}

const EFFORTS: Array<[string, string]> = [['', '不发送'], ['low', '低'], ['medium', '中'], ['high', '高']];

/** Settings every summarizing request has (the output limit too when the chat sets the rest). */
function RequestForm({ withLimit }: { withLimit: boolean }) {
  const a = cmSettings().compression.api;
  return (
    <div className="mt-ctx-formcard">
      <div className={`mt-ctx-form ${withLimit ? 'cols-4' : 'cols-3'}`}>
        {withLimit ? <Field label="最大输出 tokens" hint="被截断的摘要不会保存"><NumberInput value={a.maxTokens} min={256} step={256} onCommit={v => saveApi(x => { x.maxTokens = v; })} /></Field> : null}
        <Field label="超时（秒）" hint="单次请求的最长等待"><NumberInput value={a.timeout} min={10} onCommit={v => saveApi(x => { x.timeout = v; })} /></Field>
        <Field label="失败重试" hint="出错后再试的次数，最多 5"><NumberInput value={a.retries} min={0} max={5} onCommit={v => saveApi(x => { x.retries = v; })} /></Field>
        <Field label="流式请求" hint="边生成边接收，能显示进度"><Switch checked={a.stream} label={a.stream ? '已开启' : '已关闭'} onChange={v => saveApi(x => { x.stream = v; })} /></Field>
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
    { id: 'chat' as const, icon: 'fa-bolt', title: '跟随聊天', desc: '与聊天相同的连接、模型和生成参数。摘要请求复用聊天请求，能读取它的提示词缓存。' },
    { id: 'custom' as const, icon: 'fa-plug', title: '自定义', desc: '单独的接口、密钥、模型和生成参数（同 MVU 的额外模型解析）。不会命中聊天请求的缓存。' },
  ];
  return (
    <>
      <PageHead title="API 配置">摘要请求发到哪里、用什么参数。</PageHead>
      <Group>
        <div className="mt-ctx-choice" role="radiogroup" aria-label="连接">
          {modes.map(m => (
            <button key={m.id} type="button" role="radio" aria-checked={a.mode === m.id} className={a.mode === m.id ? 'active' : ''} onClick={() => saveApi(x => { x.mode = m.id; })}>
              <i className={`fa-solid ${m.icon}`}></i>
              <span><b>{m.title}</b><small>{m.desc}</small></span>
            </button>
          ))}
        </div>
      </Group>
      {a.mode === 'chat' ? (
        <Group title="请求" hint="模型和生成参数与聊天请求一致，这里只设输出上限和请求方式">
          <div className="mt-ctx-formcard mt-ctx-current">
            <i className="fa-solid fa-link"></i>
            <span>当前聊天的连接 <b>{chat.name || '—'}</b> · 模型 <b>{chat.model || '—'}</b></span>
            <div className="flex1" />
            <ConnectionTest />
          </div>
          <RequestForm withLimit />
        </Group>
      ) : (
        <>
          <Group title="连接配置">
            <div className="mt-ctx-formcard">
              <div className="mt-ctx-form">
                <Field label="来源">
                  <select className="text_pole" value={conn.source} onChange={e => saveApi(x => { x.connection.source = e.target.value; })} aria-label="来源">
                    {COMPLETION_SOURCES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
                  </select>
                </Field>
                <Field label="名称" hint="显示在使用统计中">
                  <TextInput value={conn.name} placeholder={source.label} onCommit={v => saveApi(x => { x.connection.name = v.trim(); })} />
                </Field>
                {source.provider !== 'mock' ? <>
                  <Field label="接口地址" wide hint={source.url ? `留空使用 ${source.url}；填写则作为反向代理` : '兼容 OpenAI 的接口，通常以 /v1 结尾'}>
                    <TextInput value={conn.baseUrl} placeholder={source.url || 'http://localhost:1234/v1'} onCommit={v => saveApi(x => { x.connection.baseUrl = v.trim(); })} />
                  </Field>
                  <Field label="API 密钥" hint={<>存在扩展设置里，随请求发给服务端{source.keyUrl ? <> · <a href={source.keyUrl} target="_blank" rel="noopener noreferrer">获取密钥</a></> : null}</>}>
                    <KeyInput />
                  </Field>
                </> : null}
                <Field label="模型" hint="可点右侧按钮获取模型列表"><ModelField /></Field>
                <Field label="提示词后处理" hint="接口要求消息身份交替时使用">
                  <select className="text_pole" value={conn.postProcessing} onChange={e => saveApi(x => { x.connection.postProcessing = e.target.value; })} aria-label="提示词后处理">
                    {POST_PROCESSING.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                  </select>
                </Field>
              </div>
              <details className="mt-ctx-advanced">
                <summary>额外请求头与请求体</summary>
                <div className="mt-ctx-form">
                  <JsonField label="额外请求头（JSON）" value={conn.extraHeaders} onCommit={v => saveApi(x => { x.connection.extraHeaders = v; })} />
                  <JsonField label="额外请求体（JSON，合并进请求）" value={conn.extraBody} onCommit={v => saveApi(x => { x.connection.extraBody = v; })} />
                </div>
              </details>
              <div className="mt-ctx-formcard-foot"><ConnectionTest /></div>
            </div>
          </Group>
          <Group title="生成参数" hint="左侧开关决定是否发送；不发送的参数使用服务商的默认值">
            <div className="mt-ctx-plist mt-ctx-prows">
              <ParamRow label="最大输出 tokens" hint="摘要（以及思考、分析）的上限" fixed>
                <Slider value={a.maxTokens} min={256} max={32768} step={256} onCommit={v => saveApi(x => { x.maxTokens = v; })} />
              </ParamRow>
              {PARAMS.map(p => <OptionalParam key={p.key} spec={p} />)}
              <ParamRow label="推理强度" hint={a.reasoningEffort ? '支持思考的模型按此强度思考' : '不发送，使用模型默认'}>
                <div className="mt-ctx-seg mt-ctx-seg-fill" role="radiogroup" aria-label="推理强度">
                  {EFFORTS.map(([v, l]) => <button key={v} type="button" role="radio" aria-checked={a.reasoningEffort === v} className={a.reasoningEffort === v ? 'active' : ''} onClick={() => saveApi(x => { x.reasoningEffort = v; })}>{l}</button>)}
                </div>
              </ParamRow>
            </div>
          </Group>
          <Group title="请求">
            <RequestForm withLimit={false} />
          </Group>
        </>
      )}
    </>
  );
}

// ---- prompt ------------------------------------------------------------------------------------------------

const MACROS: Array<[string, string]> = [
  ['{{target_length}}', '目标长度（字）'],
  ['{{instructions}}', '额外要求：固定要求 + 本次的重点说明（没有时为空）'],
  ['{{char}} / {{user}} 等', 'SillyTavern 宏照常可用'],
];

const setEntries = (change: (list: PromptEntry[]) => PromptEntry[]) => save(x => { x.compression.prompt.entries = change(structuredClone(x.compression.prompt.entries)); });

function EntryEditor({ entry, index, count }: { entry: PromptEntry; index: number; count: number }) {
  const patch = (p: Partial<PromptEntry>) => setEntries(list => list.map(e => (e.id === entry.id ? { ...e, ...p } : e)));
  const move = (to: number) => setEntries(list => { const [e] = list.splice(index, 1); list.splice(to, 0, e); return list; });
  return (
    <div className="mt-ctx-pentry-editor">
      <div className="mt-ctx-pentry-fields">
        <label>名称<TextInput value={entry.name} onCommit={v => patch({ name: v })} /></label>
        <label>身份
          <select className="text_pole" value={entry.role} onChange={e => patch({ role: e.target.value as PromptRole })}>
            {(Object.keys(ROLE_LABELS) as PromptRole[]).map(r => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
          </select>
        </label>
      </div>
      <TextArea rows={Math.min(18, Math.max(5, entry.content.split('\n').length + 1))} className="mt-ctx-mono" value={entry.content} onCommit={v => patch({ content: v })} placeholder="消息内容" />
      <div className="flex-container">
        <button type="button" className={`menu_button menu_button_icon ${index ? '' : 'disabled'}`} disabled={!index} onClick={() => move(index - 1)}><i className="fa-solid fa-arrow-up"></i><span>上移</span></button>
        <button type="button" className={`menu_button menu_button_icon ${index < count - 1 ? '' : 'disabled'}`} disabled={index >= count - 1} onClick={() => move(index + 1)}><i className="fa-solid fa-arrow-down"></i><span>下移</span></button>
        <div className="flex1" />
        <button type="button" className="menu_button menu_button_icon redWarningBG" onClick={() => setEntries(list => list.filter(e => e.id !== entry.id))}><i className="fa-solid fa-trash-can"></i><span>删除</span></button>
      </div>
    </div>
  );
}

function PromptList() {
  const entries = cmSettings().compression.prompt.entries;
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
    setEntries(list => [...list, { id, name: '新消息', role: 'user', content: '', enabled: true }]);
    setOpen(id);
  };
  return (
    <>
      <div className="mt-ctx-plist" role="list">
        <div className="mt-ctx-plist-head"><span /><span /><span>消息</span><span>身份</span><span className="mt-ctx-num">Tokens</span><span /></div>
        {entries.map((e, i) => (
          <div key={e.id} role="listitem" className={`mt-ctx-pentry ${e.marker ? 'marker' : ''} ${e.enabled ? '' : 'off'} ${over === i && drag !== i ? 'over' : ''}`}
            onDragOver={ev => { if (drag === null) return; ev.preventDefault(); setOver(i); }} onDrop={ev => { ev.preventDefault(); drop(i); }}>
            <div className="mt-ctx-pentry-row">
              <i className="fa-solid fa-grip-vertical mt-ctx-grip" title="拖动排序" draggable
                onDragStart={ev => { setDrag(i); ev.dataTransfer.effectAllowed = 'move'; ev.dataTransfer.setData('text/plain', e.id); const row = (ev.target as HTMLElement).closest('.mt-ctx-pentry'); if (row) ev.dataTransfer.setDragImage(row, 16, 16); }}
                onDragEnd={() => { setDrag(null); setOver(null); }} />
              {e.marker
                ? <span className="mt-ctx-pentry-icon" title="对话上下文始终发送"><i className="fa-solid fa-comments"></i></span>
                : <Switch checked={e.enabled} title="发送这条消息" onChange={v => setEntries(list => list.map(x => (x.id === e.id ? { ...x, enabled: v } : x)))} />}
              <button type="button" className="mt-ctx-pentry-name" disabled={e.marker} onClick={() => setOpen(open === e.id ? null : e.id)} title={e.marker ? '聊天本次会发送的全部内容：预设、角色卡、世界书、聊天记录（已应用摘要）' : '编辑'}>
                <span>{e.name || '（未命名）'}</span>
                {e.marker ? <small className="mt-faint">聊天本次会发送的全部内容</small> : e.content ? <small className="mt-faint">{e.content.replace(/\s+/g, ' ').slice(0, 60)}</small> : null}
              </button>
              {e.marker ? <span className="mt-ctx-role marker">聊天请求</span> : <span className={`mt-ctx-role ${e.role}`}>{ROLE_LABELS[e.role]}</span>}
              <span className="mt-ctx-num mt-faint">{e.marker ? (context !== undefined ? `≈${fmtTokens(context)}` : '—') : <TokenCount text={e.content} model={tokenizer} format={fmtTokens} />}</span>
              {e.marker ? <span /> : <button type="button" className="mt-ctx-icon" title={open === e.id ? '收起' : '编辑'} aria-label={open === e.id ? '收起' : '编辑'} onClick={() => setOpen(open === e.id ? null : e.id)}><i className={`fa-solid ${open === e.id ? 'fa-chevron-up' : 'fa-pen'}`}></i></button>}
            </div>
            {open === e.id && !e.marker ? <EntryEditor entry={e} index={i} count={entries.length} /> : null}
          </div>
        ))}
      </div>
      <div className="flex-container">
        <button type="button" className="menu_button menu_button_icon" onClick={add}><i className="fa-solid fa-plus"></i><span>添加消息</span></button>
      </div>
    </>
  );
}

function PromptPage() {
  const s = cmSettings();
  const c = s.compression;
  const prompts = allPrompts(s);
  const current = prompts.find(p => p.id === c.prompt.id);
  const dirty = !!current && entriesKey(current.entries) !== entriesKey(c.prompt.entries);
  const at = c.prompt.entries.findIndex(e => e.marker);
  const before = c.prompt.entries.slice(0, at).filter(e => e.enabled && e.content.trim()).length;
  const load = (id: string) => {
    const p = prompts.find(x => x.id === id);
    if (p) save(x => { x.compression.prompt.id = p.id; x.compression.prompt.entries = structuredClone(p.entries); });
  };
  const saveAs = async () => {
    const name = await callGenericPopup('预设名称：', POPUP_TYPE.INPUT, current && !current.builtin ? current.name : '');
    if (!name || typeof name !== 'string') return;
    const existing = s.prompts.find(p => p.name === name.trim());
    const id = existing?.id ?? `custom-${Date.now().toString(36)}`;
    save(x => {
      x.prompts = [...x.prompts.filter(p => p.id !== id), { id, name: name.trim(), entries: structuredClone(x.compression.prompt.entries) }];
      x.compression.prompt.id = id;
    });
  };
  const remove = async () => {
    if (!current || current.builtin || !(await confirmPopup(`删除提示词预设「${current.name}」？`))) return;
    save(x => { x.prompts = x.prompts.filter(p => p.id !== current.id); x.compression.prompt.id = 'story'; });
  };
  return (
    <>
      <PageHead title="提示词">摘要请求由下面的消息组成。“对话上下文”是聊天本次会发送的全部内容，其他消息按顺序放在它前后；拖动左侧把手调整顺序。最后一条若是 AI 消息，会作为回复开头（预填充）。</PageHead>
      <Group>
        <Row label="预设" hint={dirty ? '当前内容与预设不同（不另存也会生效）' : '内置预设不能覆盖，修改后可另存为自定义预设'}>
          <div className="flex-container alignItemsCenter flexNoWrap">
            <select className="text_pole" value={c.prompt.id} onChange={e => load(e.target.value)} aria-label="提示词预设">
              <optgroup label="内置">{BUILTIN_PROMPTS.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup>
              {s.prompts.length ? <optgroup label="自定义">{s.prompts.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</optgroup> : null}
            </select>
            <button type="button" className="menu_button fa-solid fa-floppy-disk" title="另存为预设" aria-label="另存为预设" onClick={() => void saveAs()} />
            {current && !current.builtin ? <button type="button" className="menu_button fa-solid fa-trash-can" title="删除预设" aria-label="删除预设" onClick={() => void remove()} /> : null}
            {dirty ? <button type="button" className="menu_button fa-solid fa-rotate-left" title="恢复为预设内容" aria-label="恢复为预设内容" onClick={() => load(c.prompt.id)} /> : null}
          </div>
        </Row>
      </Group>
      <Group title="消息">
        {before && c.api.mode === 'chat' ? <div className="mt-ctx-note warn"><i className="fa-solid fa-triangle-exclamation"></i><span>“对话上下文”之前有 {before} 条消息：请求开头与聊天请求不同，摘要请求无法命中聊天的提示词缓存。</span></div> : null}
        <PromptList />
      </Group>
      <Group title="变量">
        <Row label="固定的额外要求" hint="每次都会填入 {{instructions}}，例如“人名保留原文”“记录所有数值变化”">
          <TextInput value={c.prompt.instructions} onCommit={v => save(x => { x.compression.prompt.instructions = v; })} placeholder="（可选）" />
        </Row>
        <Row label="目标长度" hint="填入 {{target_length}}，单位为字">
          <NumberInput value={c.prompt.targetLength} min={50} step={100} onCommit={v => save(x => { x.compression.prompt.targetLength = v; })} />
        </Row>
        <details className="mt-ctx-macros">
          <summary>可用的宏</summary>
          <table className="mt-ctx-table"><tbody>{MACROS.map(([k, v]) => <tr key={k}><td><code>{k}</code></td><td>{v}</td></tr>)}</tbody></table>
          <small className="mt-hint">模型回复中 &lt;summary&gt; 标签内的内容会作为摘要；思考与 &lt;analysis&gt; 部分会被去掉。</small>
        </details>
      </Group>
    </>
  );
}
