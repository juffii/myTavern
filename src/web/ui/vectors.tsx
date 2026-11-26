/**
 * Vector Storage settings (ST extensions/vectors/settings.html), in the extensions drawer: the
 * embedding source and its model / URL / key, World Info, file (Data Bank and attachments) and chat
 * vectorization, and the actions on their indexes.
 */
import { useEffect, useReducer, useState } from 'react';
import { Button, Checkbox, Field, InlineDrawer, Select, TextArea, TextInput, useVersion } from './kit';
import { confirmPopup } from '../st/popup';
import { notify } from '../store';
import { api } from '../api';
import { COMPLETION_SOURCES, type InlineConnection } from '@core/llm/connections';
import {
  SOURCES, onVectors, progress, testSummaryConnection, purgeAllFiles, purgeChat, purgeEverything, saveVectorKey, vectorizeAllFiles, saveVectorSettings, sourceInfo, vectorKeys, vectorModels, vectorSettings, vectorizeAll, viewStats,
  type VectorSettings,
} from '../st/vectors';
import { t } from '../i18n';

function NumberInput({ value, min, max, step = 1, onChange, title }: { value: number; min: number; max?: number; step?: number; onChange: (v: number) => void; title?: string }) {
  return (
    <input type="number" className="text_pole" title={title} min={min} max={max} step={step} value={Number.isFinite(value) ? value : min}
      onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
  );
}

const KEY_STATUS: Record<string, { text: string; tone: string }> = {
  vectors: { text: 'Key saved', tone: 'mt-ok' },
  connection: { text: 'Uses the same provider\'s key saved in API Connections', tone: 'mt-ok' },
  none: { text: 'No key set', tone: 'mt-warn' },
};

/** Model, address and key of the selected source. */
function SourceOptions({ s, set }: { s: VectorSettings; set: (c: Partial<VectorSettings>) => void }) {
  const info = sourceInfo(s.source);
  const [keys, setKeys] = useState<Record<string, string | null>>({});
  const [key, setKey] = useState('');
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const refreshKeys = () => void vectorKeys().then(setKeys).catch(() => {});
  useEffect(refreshKeys, []);
  useEffect(() => setModels([]), [s.source]);
  const status = KEY_STATUS[keys[s.source] ?? 'none'];
  const commitKey = async (value: string) => {
    try {
      await saveVectorKey(s.source, value.trim());
      setKey('');
      refreshKeys();
      notify('success', value.trim() ? t('API key saved') : t('API key deleted'), t('Vector Storage'));
    } catch (err) {
      notify('error', (err as Error).message, t('Vector Storage'));
    }
  };
  const loadModels = async () => {
    setLoading(true);
    try {
      const list = await vectorModels();
      setModels(list);
      if (!list.length) notify('info', t('The API returned no model list; fill it in by hand'), t('Vector Storage'));
    } catch (err) {
      notify('error', (err as Error).message, t('Could not get models'));
    } finally {
      setLoading(false);
    }
  };
  const canList = ['custom', 'openai', 'siliconflow', 'openrouter', 'togetherai', 'electronhub', 'nanogpt'].includes(s.source);
  const modelKey = info?.model;
  return (
    <>
      {s.source === 'transformers' ? (
        <small className="mt-hint">{t('Computes embeddings on the server with transformers.js from the local SillyTavern install; the model comes from ST\'s config.yaml (extensions.models.embedding) and is downloaded on first use.')}</small>
      ) : null}
      {s.source === 'custom' ? (
        <Field label={t('API URL')} hint={t('An OpenAI-compatible /v1 URL; requests go to {URL}/embeddings')}>
          <TextInput value={s.custom_url} placeholder="https://example.com/v1" onCommit={v => set({ custom_url: v.trim() })} />
        </Field>
      ) : null}
      {info?.url ? (
        <Field label={t('Server URL')}>
          <TextInput value={s.alt_endpoint_url} placeholder={info.url} onCommit={v => set({ alt_endpoint_url: v.trim(), use_alt_endpoint: !!v.trim() })} />
        </Field>
      ) : null}
      {s.source === 'siliconflow' ? (
        <Field label={t('SiliconFlow endpoint')}>
          <Select value={s.siliconflow_endpoint} options={[{ value: 'cn', label: t('China site api.siliconflow.cn') }, { value: 'com', label: t('International site api.siliconflow.com') }]} onChange={v => set({ siliconflow_endpoint: v })} />
        </Field>
      ) : null}
      {modelKey ? (
        <Field label={t('Vectorization model')}>
          <div className="flex-container flexNoWrap alignItemsCenter">
            <div className="flex1">
              <TextInput value={String(s[modelKey] ?? '')} onCommit={v => set({ [modelKey]: v.trim() } as Partial<VectorSettings>)} />
            </div>
            {canList ? <Button icon={loading ? 'fa-spinner fa-spin' : 'fa-list'} title={t('Get model list')} onClick={() => void loadModels()}>{''}</Button> : null}
          </div>
          {models.length ? (
            <Select value={String(s[modelKey] ?? '')} options={[...(models.includes(String(s[modelKey])) ? [] : [{ value: String(s[modelKey] ?? ''), label: String(s[modelKey] || t('(choose a model)')) }]), ...models.map(m => ({ value: m, label: m }))]}
              onChange={v => set({ [modelKey]: v } as Partial<VectorSettings>)} />
          ) : null}
        </Field>
      ) : null}
      {s.source === 'ollama' ? <Checkbox label={t('Keep the model in memory')} checked={s.ollama_keep} onChange={v => set({ ollama_keep: v })} /> : null}
      {info?.key ? (
        <Field label="API Key" hint={<span className={status.tone}>{t(status.text)}{s.source === 'custom' ? ` ${t('(optional for local services)')}` : ''}</span>}>
          <div className="flex-container flexNoWrap alignItemsCenter">
            <input className="text_pole flex1" type="password" autoComplete="off" placeholder={t('Enter a new key, then save')} value={key} onChange={e => setKey(e.target.value)} />
            <Button icon="fa-floppy-disk" title={t('Save key')} onClick={() => key.trim() && void commitKey(key)}>{''}</Button>
            {keys[s.source] === 'vectors' ? <Button icon="fa-trash-can" title={t('Delete Vector Storage\'s own key')} onClick={() => void commitKey('')}>{''}</Button> : null}
          </div>
        </Field>
      ) : null}
    </>
  );
}

const POST_PROCESSING: Array<{ value: string; label: string }> = [
  { value: 'none', label: 'None' }, { value: 'merge', label: 'Merge consecutive messages of the same role' }, { value: 'semi', label: 'Semi-strict (alternating roles)' },
  { value: 'strict', label: 'Strict (user first, alternating roles)' }, { value: 'single', label: 'Single user message' },
];

/** The summary's own connection, sent inline like the context manager's custom API. */
function SummaryConnection({ s, set }: { s: VectorSettings; set: (c: Partial<VectorSettings>) => void }) {
  const conn = s.summary_connection;
  const source = COMPLETION_SOURCES.find(x => x.id === conn.source) ?? COMPLETION_SOURCES[1];
  const setConn = (change: Partial<InlineConnection>) => set({ summary_connection: { ...conn, ...change } as VectorSettings['summary_connection'] });
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState('');
  useEffect(() => setModels([]), [conn.source, conn.baseUrl]);
  const loadModels = async () => {
    setBusy('models');
    try {
      const list = await api.inlineModels(conn);
      setModels(list);
      if (!list.length) notify('info', t('The API returned no model list; fill it in by hand'), t('Vector Storage'));
    } catch (err) {
      notify('error', (err as Error).message, t('Could not get models'));
    } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test');
    try {
      notify('success', t`Reply: ${(await testSummaryConnection()) || t('(empty)')}`, t('The summary connection works'));
    } catch (err) {
      notify('error', (err as Error).message, t('Summary connection test failed'));
    } finally { setBusy(''); }
  };
  return (
    <div className="flex-container flexFlowColumn">
      <Field label={t('Source')}>
        <Select value={conn.source} options={COMPLETION_SOURCES.map(x => ({ value: x.id, label: x.label }))} onChange={v => setConn({ source: v })} />
      </Field>
      {source.provider !== 'mock' ? (
        <>
          <Field label={t('API URL')} hint={source.url ? t`Leave empty to use ${source.url}; anything filled in is used as a reverse proxy` : t('An OpenAI-compatible API, usually ending in /v1')}>
            <TextInput value={conn.baseUrl} placeholder={source.url || 'http://localhost:1234/v1'} onCommit={v => setConn({ baseUrl: v.trim() })} />
          </Field>
          <Field label={t('API key')} hint={t('Kept in the extension settings and sent to the server with requests')}>
            <TextInput type="password" value={conn.key} onCommit={v => setConn({ key: v.trim() })} />
          </Field>
        </>
      ) : null}
      <Field label={t('Model')}>
        <div className="flex-container flexNoWrap alignItemsCenter">
          <div className="flex1"><TextInput value={conn.model} onCommit={v => setConn({ model: v.trim() })} /></div>
          <Button icon={busy === 'models' ? 'fa-spinner fa-spin' : 'fa-list'} title={t('Get model list')} onClick={() => !busy && void loadModels()}>{''}</Button>
        </div>
        {models.length ? (
          <Select value={conn.model} options={[...(models.includes(conn.model) ? [] : [{ value: conn.model, label: conn.model || t('(choose a model)') }]), ...models.map(m => ({ value: m, label: m }))]} onChange={v => setConn({ model: v })} />
        ) : null}
      </Field>
      <div className="flex-container">
        <Field label={t('Prompt Post-Processing')}>
          <Select value={conn.postProcessing || 'none'} options={POST_PROCESSING.map(o => ({ ...o, label: t(o.label) }))} onChange={v => setConn({ postProcessing: v })} />
        </Field>
        <Field label={t('Max response tokens')} hint={t('0 means no limit')}>
          <NumberInput value={s.summary_max_tokens} min={0} max={65536} onChange={v => set({ summary_max_tokens: Math.floor(v) })} />
        </Field>
      </div>
      <div className="flex-container">
        <Button icon={busy === 'test' ? 'fa-spinner fa-spin' : 'fa-plug'} onClick={() => !busy && void test()}>{t('Test connection')}</Button>
      </div>
    </div>
  );
}

const POSITIONS = [
  { value: 2, label: 'Before the main prompt' },
  { value: 0, label: 'After the main prompt' },
  { value: 1, label: 'In chat @ depth' },
];

export function VectorsSettings() {
  useVersion();
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => onVectors(refresh), []);
  const s = vectorSettings();
  const set = (change: Partial<VectorSettings>) => saveVectorSettings(change);
  return (
    <InlineDrawer title={t('Vector Storage')} id="mt_vectors_settings">
      <div className="flex-container flexFlowColumn mt-vectors">
        <Field label={t('Vectorization source')} hint={t('Indexes are kept separately per source and model, so switching means vectorizing again')}>
          <Select value={s.source} options={[...(sourceInfo(s.source) ? [] : [{ value: s.source, label: t`${s.source} (not supported in myTavern)` }]), ...SOURCES.map(x => ({ value: x.value, label: t(x.label) }))]} onChange={v => set({ source: v })} />
        </Field>
        <SourceOptions s={s} set={set} />

        <div className="flex-container">
          <Field label={t('Query messages')} hint={t('How many recent messages to search with')}>
            <NumberInput value={s.query} min={1} max={99} onChange={v => set({ query: v })} />
          </Field>
          <Field label={t('Score threshold')} hint={t('0–1; results scoring below it are ignored')}>
            <NumberInput value={s.score_threshold} min={0} max={1} step={0.05} onChange={v => set({ score_threshold: v })} />
          </Field>
        </div>
        <Field label={t('Chunk boundary')} hint={t('A custom separator preferred when splitting text (optional)')}>
          <TextInput value={s.force_chunk_delimiter} placeholder={t('e.g. ###')} onCommit={v => set({ force_chunk_delimiter: v })} />
        </Field>
        <Checkbox label={t('Include in World Info Scanning')} checked={s.include_wi} onChange={v => set({ include_wi: v })} />

        <hr className="sysHR" />
        <h4 className="margin0">{t('World Info')}</h4>
        <Checkbox label={t('Enable for World Info')} checked={s.enabled_world_info} onChange={v => set({ enabled_world_info: v })} />
        {s.enabled_world_info ? (
          <>
            <small className="mt-hint">{t('Set a lorebook entry\'s status to "🔗 Vectorized", and the entries most similar to the latest messages are activated (keyword rules still apply).')}</small>
            <Checkbox label={t('Enable for all entries (not only vectorized ones)')} checked={s.enabled_for_all} onChange={v => set({ enabled_for_all: v })} />
            <Field label={t('Max entries')}>
              <NumberInput value={s.max_entries} min={1} max={9999} onChange={v => set({ max_entries: v })} />
            </Field>
          </>
        ) : null}

        <hr className="sysHR" />
        <h4 className="margin0">{t('Files')}</h4>
        <Checkbox label={t('Enable for files')} checked={s.enabled_files} onChange={v => set({ enabled_files: v })} />
        {s.enabled_files ? (
          <>
            <small className="mt-hint">{t('Data Bank files are split into chunks, and the chunks most similar to the latest messages are inserted with the template. A file attached to a message and larger than its size threshold is replaced in the prompt by its most similar chunks.')}</small>
            <Checkbox label={t('Only chunk on custom boundary')} checked={s.only_custom_boundary} onChange={v => set({ only_custom_boundary: v })} />
            <Checkbox label={t('Translate files into English before processing')} checked={s.translate_files} onChange={v => set({ translate_files: v })} />
            <strong>{t('Message attachments')}</strong>
            <div className="flex-container">
              <Field label={t('Size threshold (KB)')}>
                <NumberInput value={s.size_threshold} min={1} max={99999} step={0.1} onChange={v => set({ size_threshold: v })} />
              </Field>
              <Field label={t('Chunk size (chars)')}>
                <NumberInput value={s.chunk_size} min={1} max={99999} onChange={v => set({ chunk_size: v })} />
              </Field>
              <Field label={t('Chunk overlap (%)')}>
                <NumberInput value={s.overlap_percent} min={0} max={50} onChange={v => set({ overlap_percent: v })} />
              </Field>
              <Field label={t('Retrieve chunks')}>
                <NumberInput value={s.chunk_count} min={1} max={99999} onChange={v => set({ chunk_count: v })} />
              </Field>
            </div>
            <strong>{t('Data Bank files')}</strong>
            <div className="flex-container">
              <Field label={t('Size threshold (KB)')}>
                <NumberInput value={s.size_threshold_db} min={1} max={99999} step={0.1} onChange={v => set({ size_threshold_db: v })} />
              </Field>
              <Field label={t('Chunk size (chars)')}>
                <NumberInput value={s.chunk_size_db} min={1} max={99999} onChange={v => set({ chunk_size_db: v })} />
              </Field>
              <Field label={t('Chunk overlap (%)')}>
                <NumberInput value={s.overlap_percent_db} min={0} max={50} onChange={v => set({ overlap_percent_db: v })} />
              </Field>
              <Field label={t('Retrieve chunks')}>
                <NumberInput value={s.chunk_count_db} min={1} max={99999} onChange={v => set({ chunk_count_db: v })} />
              </Field>
            </div>
            <Field label={t('Injection Template')} hint={t('{{text}} is the retrieved chunks')}>
              <TextArea rows={3} value={s.file_template_db} onCommit={v => set({ file_template_db: v })} />
            </Field>
            <Field label={t('Injection Position')}>
              <div className="flex-container flexFlowColumn">
                {POSITIONS.map(p => (
                  <label key={p.value} className="checkbox_label">
                    <input type="radio" name="mt_vectors_file_position_db" checked={s.file_position_db === p.value} onChange={() => set({ file_position_db: p.value })} />
                    <span>{t(p.label)}</span>
                  </label>
                ))}
              </div>
            </Field>
            {s.file_position_db === 1 ? (
              <div className="flex-container">
                <Field label={t('Depth')}>
                  <NumberInput value={s.file_depth_db} min={0} max={999} onChange={v => set({ file_depth_db: v })} />
                </Field>
                <Field label={t('Role')}>
                  <Select value={s.file_depth_role_db} options={[{ value: 0, label: t('System') }, { value: 1, label: t('User') }, { value: 2, label: 'AI' }]} onChange={v => set({ file_depth_role_db: v })} />
                </Field>
              </div>
            ) : null}
            <div className="flex-container">
              <Button icon="fa-database" onClick={() => void vectorizeAllFiles()} title={t('Vectorize the Data Bank files and the files attached to messages of the current chat')}>{t('Vectorize All Files')}</Button>
              <Button icon="fa-eraser" onClick={async () => { if (await confirmPopup(t('Delete the vectors of the Data Bank files and of the files attached to messages of the current chat?'), t('Purge Files'))) await purgeAllFiles(); }}>{t('Purge Files')}</Button>
            </div>
          </>
        ) : null}

        <hr className="sysHR" />
        <h4 className="margin0">{t('Chat vectorization')}</h4>
        <Checkbox label={t('Enable for chat messages')} checked={s.enabled_chats} onChange={v => set({ enabled_chats: v })} />
        {s.enabled_chats ? (
          <>
            <small className="mt-hint">{t('Relevant earlier messages are taken out of this request\'s chat history and inserted at the chosen position with the template. The chat file itself does not change.')}</small>
            <Checkbox label={t('Include hidden messages')} checked={s.keep_hidden} onChange={v => set({ keep_hidden: v })} />
            <Field label={t('Injection Template')} hint={t('{{text}} is the retrieved messages')}>
              <TextArea rows={3} value={s.template} onCommit={v => set({ template: v })} />
            </Field>
            <Field label={t('Injection Position')}>
              <div className="flex-container flexFlowColumn">
                {POSITIONS.map(p => (
                  <label key={p.value} className="checkbox_label">
                    <input type="radio" name="mt_vectors_position" checked={s.position === p.value} onChange={() => set({ position: p.value })} />
                    <span>{t(p.label)}</span>
                  </label>
                ))}
              </div>
            </Field>
            {s.position === 1 ? (
              <div className="flex-container">
                <Field label={t('Depth')}>
                  <NumberInput value={s.depth} min={0} max={999} onChange={v => set({ depth: v })} />
                </Field>
                <Field label={t('Role')}>
                  <Select value={s.depth_role} options={[{ value: 0, label: t('System') }, { value: 1, label: t('User') }, { value: 2, label: 'AI' }]} onChange={v => set({ depth_role: v })} />
                </Field>
              </div>
            ) : null}
            <div className="flex-container">
              <Field label={t('Retain#')} hint={t('The latest this many messages are never taken out')}>
                <NumberInput value={s.protect} min={1} max={9999} onChange={v => set({ protect: v })} />
              </Field>
              <Field label={t('Insert#')}>
                <NumberInput value={s.insert} min={1} max={9999} onChange={v => set({ insert: v })} />
              </Field>
              <Field label={t('Chunk size (chars)')} hint={t('0 means no chunking')}>
                <NumberInput value={s.message_chunk_size} min={0} max={99999} onChange={v => set({ message_chunk_size: v })} />
              </Field>
            </div>

            <Checkbox label={t('Summarize chat messages for vector generation')} checked={s.summarize} onChange={v => set({ summarize: v })} />
            {s.summarize ? (
              <>
                <Checkbox label={t('Summarize chat messages when sending')} checked={s.summarize_sent} onChange={v => set({ summarize_sent: v })} />
                <Field label={t('Summary source')}>
                  <Select value={s.summary_source}
                    options={[{ value: 'main', label: t('Main API (the current chat connection)') }, { value: 'custom', label: t('Custom connection') }, ...(['main', 'custom'].includes(s.summary_source) ? [] : [{ value: s.summary_source, label: t`${s.summary_source} (not supported in myTavern)` }])]}
                    onChange={v => set({ summary_source: v })} />
                </Field>
                {s.summary_source === 'custom' ? <SummaryConnection s={s} set={set} /> : null}
                <Field label={t('Summary prompt')}>
                  <TextArea rows={4} value={s.summary_prompt} onCommit={v => set({ summary_prompt: v })} />
                </Field>
                <div className="flex-container">
                  <Field label={t('Minimum length')} hint={t('Messages shorter than this many characters are not summarized')}>
                    <NumberInput value={s.summary_threshold} min={0} max={99999} onChange={v => set({ summary_threshold: Math.floor(v) })} />
                  </Field>
                  <Field label={t('Retries')}>
                    <NumberInput value={s.summary_retries} min={1} max={10} onChange={v => set({ summary_retries: Math.max(1, Math.floor(v)) })} />
                  </Field>
                </div>
              </>
            ) : null}

            <div className="flex-container">
              <Button icon="fa-database" onClick={() => void vectorizeAll()} title={t('Vectorize all messages of the current chat')}>{t('Vectorize All')}</Button>
              <Button icon="fa-chart-simple" onClick={() => void viewStats()}>{t('View Stats')}</Button>
              <Button icon="fa-eraser" onClick={async () => { if (await confirmPopup(t('Delete all vectors of the current chat? You can vectorize again later.'), t('Purge Vectors'))) await purgeChat(); }}>{t('Purge Vectors')}</Button>
            </div>
            {progress.running ? <small>{t`Vectorizing: ${progress.percent}%`}{progress.eta !== null ? t`, ${t`about ${progress.eta} s left`}` : ''}</small> : null}
          </>
        ) : null}

        <hr className="sysHR" />
        <div className="flex-container">
          <Button icon="fa-skull" className="redOverlayGlow" title={t('Delete the vector indexes of every source, chat and lorebook')} onClick={async () => { if (await confirmPopup(t('Delete all vector indexes myTavern has saved? This cannot be undone.'), t('Purge all vector indexes'))) await purgeEverything(); }}>{t('Purge all indexes')}</Button>
        </div>
      </div>
    </InlineDrawer>
  );
}
