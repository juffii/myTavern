/**
 * Vector Storage settings (ST extensions/vectors/settings.html), in the extensions drawer: the
 * embedding source and its model / URL / key, World Info and chat vectorization, and the actions on
 * the open chat's index.
 */
import { useEffect, useReducer, useState } from 'react';
import { Button, Checkbox, Field, InlineDrawer, Select, TextArea, TextInput, useVersion } from './kit';
import { confirmPopup } from '../st/popup';
import { notify } from '../store';
import { api } from '../api';
import { COMPLETION_SOURCES, type InlineConnection } from '@core/llm/connections';
import {
  SOURCES, onVectors, progress, testSummaryConnection, purgeChat, purgeEverything, saveVectorKey, saveVectorSettings, sourceInfo, vectorKeys, vectorModels, vectorSettings, vectorizeAll, viewStats,
  type VectorSettings,
} from '../st/vectors';

function NumberInput({ value, min, max, step = 1, onChange, title }: { value: number; min: number; max?: number; step?: number; onChange: (v: number) => void; title?: string }) {
  return (
    <input type="number" className="text_pole" title={title} min={min} max={max} step={step} value={Number.isFinite(value) ? value : min}
      onChange={e => { const n = Number(e.target.value); if (Number.isFinite(n)) onChange(n); }} />
  );
}

const KEY_STATUS: Record<string, { text: string; tone: string }> = {
  vectors: { text: '已保存密钥', tone: 'mt-ok' },
  connection: { text: '使用 API 连接里保存的同一服务商密钥', tone: 'mt-ok' },
  none: { text: '未设置密钥', tone: 'mt-warn' },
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
      notify('success', value.trim() ? '已保存 API Key' : '已删除 API Key', '向量存储');
    } catch (err) {
      notify('error', (err as Error).message, '向量存储');
    }
  };
  const loadModels = async () => {
    setLoading(true);
    try {
      const list = await vectorModels();
      setModels(list);
      if (!list.length) notify('info', '接口没有返回模型列表，请手动填写', '向量存储');
    } catch (err) {
      notify('error', (err as Error).message, '获取模型失败');
    } finally {
      setLoading(false);
    }
  };
  const canList = ['custom', 'openai', 'siliconflow', 'openrouter', 'togetherai', 'electronhub', 'nanogpt'].includes(s.source);
  const modelKey = info?.model;
  return (
    <>
      {s.source === 'transformers' ? (
        <small className="mt-hint">使用本机 SillyTavern 安装的 transformers.js 在服务端计算嵌入，模型取自 ST 的 config.yaml（extensions.models.embedding），首次使用会下载模型。</small>
      ) : null}
      {s.source === 'custom' ? (
        <Field label="接口地址" hint="OpenAI 兼容的 /v1 地址，会请求 {地址}/embeddings">
          <TextInput value={s.custom_url} placeholder="https://example.com/v1" onCommit={v => set({ custom_url: v.trim() })} />
        </Field>
      ) : null}
      {info?.url ? (
        <Field label="服务地址">
          <TextInput value={s.alt_endpoint_url} placeholder={info.url} onCommit={v => set({ alt_endpoint_url: v.trim(), use_alt_endpoint: !!v.trim() })} />
        </Field>
      ) : null}
      {s.source === 'siliconflow' ? (
        <Field label="SiliconFlow 端点">
          <Select value={s.siliconflow_endpoint} options={[{ value: 'cn', label: '中国站 api.siliconflow.cn' }, { value: 'com', label: '国际站 api.siliconflow.com' }]} onChange={v => set({ siliconflow_endpoint: v })} />
        </Field>
      ) : null}
      {modelKey ? (
        <Field label="向量模型">
          <div className="flex-container flexNoWrap alignItemsCenter">
            <div className="flex1">
              <TextInput value={String(s[modelKey] ?? '')} onCommit={v => set({ [modelKey]: v.trim() } as Partial<VectorSettings>)} />
            </div>
            {canList ? <Button icon={loading ? 'fa-spinner fa-spin' : 'fa-list'} title="获取模型列表" onClick={() => void loadModels()}>{''}</Button> : null}
          </div>
          {models.length ? (
            <Select value={String(s[modelKey] ?? '')} options={[...(models.includes(String(s[modelKey])) ? [] : [{ value: String(s[modelKey] ?? ''), label: String(s[modelKey] || '（选择模型）') }]), ...models.map(m => ({ value: m, label: m }))]}
              onChange={v => set({ [modelKey]: v } as Partial<VectorSettings>)} />
          ) : null}
        </Field>
      ) : null}
      {s.source === 'ollama' ? <Checkbox label="保持模型常驻内存" checked={s.ollama_keep} onChange={v => set({ ollama_keep: v })} /> : null}
      {info?.key ? (
        <Field label="API Key" hint={<span className={status.tone}>{status.text}{s.source === 'custom' ? '（本地服务可不填）' : ''}</span>}>
          <div className="flex-container flexNoWrap alignItemsCenter">
            <input className="text_pole flex1" type="password" autoComplete="off" placeholder="输入新的密钥后保存" value={key} onChange={e => setKey(e.target.value)} />
            <Button icon="fa-floppy-disk" title="保存密钥" onClick={() => key.trim() && void commitKey(key)}>{''}</Button>
            {keys[s.source] === 'vectors' ? <Button icon="fa-trash-can" title="删除向量存储自己的密钥" onClick={() => void commitKey('')}>{''}</Button> : null}
          </div>
        </Field>
      ) : null}
    </>
  );
}

const POST_PROCESSING: Array<{ value: string; label: string }> = [
  { value: 'none', label: '无' }, { value: 'merge', label: '合并连续的同身份消息' }, { value: 'semi', label: '半严格（身份交替）' },
  { value: 'strict', label: '严格（用户开头，身份交替）' }, { value: 'single', label: '合并为一条用户消息' },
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
      if (!list.length) notify('info', '接口没有返回模型列表，请手动填写', '向量存储');
    } catch (err) {
      notify('error', (err as Error).message, '获取模型失败');
    } finally { setBusy(''); }
  };
  const test = async () => {
    setBusy('test');
    try {
      notify('success', `回复：${(await testSummaryConnection()) || '（空）'}`, '摘要连接可用');
    } catch (err) {
      notify('error', (err as Error).message, '摘要连接测试失败');
    } finally { setBusy(''); }
  };
  return (
    <div className="flex-container flexFlowColumn">
      <Field label="来源">
        <Select value={conn.source} options={COMPLETION_SOURCES.map(x => ({ value: x.id, label: x.label }))} onChange={v => setConn({ source: v })} />
      </Field>
      {source.provider !== 'mock' ? (
        <>
          <Field label="接口地址" hint={source.url ? `留空使用 ${source.url}；填写则作为反向代理` : '兼容 OpenAI 的接口，通常以 /v1 结尾'}>
            <TextInput value={conn.baseUrl} placeholder={source.url || 'http://localhost:1234/v1'} onCommit={v => setConn({ baseUrl: v.trim() })} />
          </Field>
          <Field label="API 密钥" hint="存在扩展设置里，随请求发给服务端">
            <TextInput type="password" value={conn.key} onCommit={v => setConn({ key: v.trim() })} />
          </Field>
        </>
      ) : null}
      <Field label="模型">
        <div className="flex-container flexNoWrap alignItemsCenter">
          <div className="flex1"><TextInput value={conn.model} onCommit={v => setConn({ model: v.trim() })} /></div>
          <Button icon={busy === 'models' ? 'fa-spinner fa-spin' : 'fa-list'} title="获取模型列表" onClick={() => !busy && void loadModels()}>{''}</Button>
        </div>
        {models.length ? (
          <Select value={conn.model} options={[...(models.includes(conn.model) ? [] : [{ value: conn.model, label: conn.model || '（选择模型）' }]), ...models.map(m => ({ value: m, label: m }))]} onChange={v => setConn({ model: v })} />
        ) : null}
      </Field>
      <div className="flex-container">
        <Field label="提示词后处理">
          <Select value={conn.postProcessing || 'none'} options={POST_PROCESSING} onChange={v => setConn({ postProcessing: v })} />
        </Field>
        <Field label="最大回复 tokens" hint="0 表示不限制">
          <NumberInput value={s.summary_max_tokens} min={0} max={65536} onChange={v => set({ summary_max_tokens: Math.floor(v) })} />
        </Field>
      </div>
      <div className="flex-container">
        <Button icon={busy === 'test' ? 'fa-spinner fa-spin' : 'fa-plug'} onClick={() => !busy && void test()}>测试连接</Button>
      </div>
    </div>
  );
}

const POSITIONS = [
  { value: 2, label: '主提示词之前' },
  { value: 0, label: '主提示词之后' },
  { value: 1, label: '聊天中 @ 深度' },
];

export function VectorsSettings() {
  useVersion();
  const [, refresh] = useReducer((x: number) => x + 1, 0);
  useEffect(() => onVectors(refresh), []);
  const s = vectorSettings();
  const set = (change: Partial<VectorSettings>) => saveVectorSettings(change);
  return (
    <InlineDrawer title="向量存储" id="mt_vectors_settings">
      <div className="flex-container flexFlowColumn mt-vectors">
        <Field label="向量化来源" hint="更换来源或模型后索引分开保存，需要重新向量化">
          <Select value={s.source} options={[...(sourceInfo(s.source) ? [] : [{ value: s.source, label: `${s.source}（myTavern 不支持）` }]), ...SOURCES.map(x => ({ value: x.value, label: x.label }))]} onChange={v => set({ source: v })} />
        </Field>
        <SourceOptions s={s} set={set} />

        <div className="flex-container">
          <Field label="查询消息数" hint="用最近几条消息作为检索内容">
            <NumberInput value={s.query} min={1} max={99} onChange={v => set({ query: v })} />
          </Field>
          <Field label="相似度阈值" hint="0–1，低于此分数的结果被忽略">
            <NumberInput value={s.score_threshold} min={0} max={1} step={0.05} onChange={v => set({ score_threshold: v })} />
          </Field>
        </div>
        <Field label="分块边界" hint="切分文本时优先使用的自定义分隔符（可选）">
          <TextInput value={s.force_chunk_delimiter} placeholder="例如 ###" onCommit={v => set({ force_chunk_delimiter: v })} />
        </Field>
        <Checkbox label="插入的内容参与世界书扫描" checked={s.include_wi} onChange={v => set({ include_wi: v })} />

        <hr className="sysHR" />
        <h4 className="margin0">世界书</h4>
        <Checkbox label="启用世界书向量检索" checked={s.enabled_world_info} onChange={v => set({ enabled_world_info: v })} />
        {s.enabled_world_info ? (
          <>
            <small className="mt-hint">在世界书条目的状态中选择“🔗 向量化”，与最近消息最相似的条目会被激活（关键词规则照常生效）。</small>
            <Checkbox label="对所有条目启用（不只是向量化条目）" checked={s.enabled_for_all} onChange={v => set({ enabled_for_all: v })} />
            <Field label="最多激活条目数">
              <NumberInput value={s.max_entries} min={1} max={9999} onChange={v => set({ max_entries: v })} />
            </Field>
          </>
        ) : null}

        <hr className="sysHR" />
        <h4 className="margin0">聊天向量化</h4>
        <Checkbox label="启用聊天向量化" checked={s.enabled_chats} onChange={v => set({ enabled_chats: v })} />
        {s.enabled_chats ? (
          <>
            <small className="mt-hint">较早的相关消息从本次请求的聊天记录中取出，按模板插入到指定位置。聊天文件本身不变。</small>
            <Checkbox label="包括隐藏的消息" checked={s.keep_hidden} onChange={v => set({ keep_hidden: v })} />
            <Field label="插入模板" hint="{{text}} 为检索到的消息">
              <TextArea rows={3} value={s.template} onCommit={v => set({ template: v })} />
            </Field>
            <Field label="插入位置">
              <div className="flex-container flexFlowColumn">
                {POSITIONS.map(p => (
                  <label key={p.value} className="checkbox_label">
                    <input type="radio" name="mt_vectors_position" checked={s.position === p.value} onChange={() => set({ position: p.value })} />
                    <span>{p.label}</span>
                  </label>
                ))}
              </div>
            </Field>
            {s.position === 1 ? (
              <div className="flex-container">
                <Field label="深度">
                  <NumberInput value={s.depth} min={0} max={999} onChange={v => set({ depth: v })} />
                </Field>
                <Field label="身份">
                  <Select value={s.depth_role} options={[{ value: 0, label: '系统' }, { value: 1, label: '用户' }, { value: 2, label: 'AI' }]} onChange={v => set({ depth_role: v })} />
                </Field>
              </div>
            ) : null}
            <div className="flex-container">
              <Field label="保留最近消息数" hint="最近这些消息不会被取出">
                <NumberInput value={s.protect} min={1} max={9999} onChange={v => set({ protect: v })} />
              </Field>
              <Field label="插入消息数">
                <NumberInput value={s.insert} min={1} max={9999} onChange={v => set({ insert: v })} />
              </Field>
              <Field label="分块大小（字符）" hint="0 表示不分块">
                <NumberInput value={s.message_chunk_size} min={0} max={99999} onChange={v => set({ message_chunk_size: v })} />
              </Field>
            </div>

            <Checkbox label="向量化前先摘要消息" checked={s.summarize} onChange={v => set({ summarize: v })} />
            {s.summarize ? (
              <>
                <Checkbox label="检索时也摘要最近的消息" checked={s.summarize_sent} onChange={v => set({ summarize_sent: v })} />
                <Field label="摘要来源">
                  <Select value={s.summary_source}
                    options={[{ value: 'main', label: '主 API（当前聊天连接）' }, { value: 'custom', label: '自定义连接' }, ...(['main', 'custom'].includes(s.summary_source) ? [] : [{ value: s.summary_source, label: `${s.summary_source}（myTavern 不支持）` }])]}
                    onChange={v => set({ summary_source: v })} />
                </Field>
                {s.summary_source === 'custom' ? <SummaryConnection s={s} set={set} /> : null}
                <Field label="摘要提示词">
                  <TextArea rows={4} value={s.summary_prompt} onCommit={v => set({ summary_prompt: v })} />
                </Field>
                <div className="flex-container">
                  <Field label="最短长度" hint="短于此字符数的消息不摘要">
                    <NumberInput value={s.summary_threshold} min={0} max={99999} onChange={v => set({ summary_threshold: Math.floor(v) })} />
                  </Field>
                  <Field label="重试次数">
                    <NumberInput value={s.summary_retries} min={1} max={10} onChange={v => set({ summary_retries: Math.max(1, Math.floor(v)) })} />
                  </Field>
                </div>
              </>
            ) : null}

            <div className="flex-container">
              <Button icon="fa-database" onClick={() => void vectorizeAll()} title="把当前聊天的全部消息向量化">全部向量化</Button>
              <Button icon="fa-chart-simple" onClick={() => void viewStats()}>查看统计</Button>
              <Button icon="fa-eraser" onClick={async () => { if (await confirmPopup('删除当前聊天的所有向量？之后可以重新向量化。', '清除向量')) await purgeChat(); }}>清除向量</Button>
            </div>
            {progress.running ? <small>正在向量化：{progress.percent}%{progress.eta !== null ? `，预计还需 ${progress.eta} 秒` : ''}</small> : null}
          </>
        ) : null}

        <hr className="sysHR" />
        <div className="flex-container">
          <Button icon="fa-skull" className="redOverlayGlow" title="删除所有来源、所有聊天和世界书的向量索引" onClick={async () => { if (await confirmPopup('删除 myTavern 保存的全部向量索引？此操作不可撤销。', '清除所有向量索引')) await purgeEverything(); }}>清除所有索引</Button>
        </div>
      </div>
    </InlineDrawer>
  );
}
