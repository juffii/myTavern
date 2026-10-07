/** "A" drawer (#AdvancedFormatting): myTavern's agent / prompt-layout options and author's-note defaults. */
import { functionTools } from '../st/context';
import { st } from '../st/state';
import { saveSettings } from '../store';
import { InlineDrawer, Range, Select, TextArea, useVersion } from './kit';
import { useEffect, useState } from 'react';
import { api } from '../api';
import { executeSlashCommands } from '../st/slash';

function Templates() {
  useVersion();
  const [instruct, setInstruct] = useState<string[]>([]), [context, setContext] = useState<string[]>([]), [reasoning, setReasoning] = useState<string[]>([]), [sysprompt, setSysprompt] = useState<string[]>([]);
  useEffect(() => { void api.templates('instruct').then(list => setInstruct(list.map(t => t.name))); void api.templates('context').then(list => setContext(list.map(t => t.name))); void api.templates('reasoning').then(list => setReasoning(list.map(t => t.name))); void api.templates('sysprompt').then(list => setSysprompt(list.map(t => t.name))); }, []);
  const pu = st.settings!.powerUser;
  const select = (kind: 'instruct' | 'context' | 'reasoning-template' | 'sysprompt', name: string) => void executeSlashCommands(`/${kind} ${JSON.stringify(name)}`);
  const reasoningField = (key: string, value: string) => void saveSettings({ powerUser: { ...pu, reasoning: { ...pu.reasoning, [key]: value } } });
  return <InlineDrawer title="上下文与指令模板">
    <label htmlFor="context_presets">上下文模板</label><select id="context_presets" className="text_pole" value={pu.context?.preset ?? ''} onChange={e => select('context', e.target.value)}><option value="">选择模板…</option>{context.map(name => <option key={name}>{name}</option>)}</select>
    <label className="checkbox_label"><input id="instruct_enabled" type="checkbox" checked={!!pu.instruct?.enabled} onChange={e => void executeSlashCommands(e.target.checked ? '/instruct-on' : '/instruct-off')} />启用指令模式</label>
    <select id="instruct_presets" className="text_pole" aria-label="指令模板" value={pu.instruct?.preset ?? ''} onChange={e => select('instruct', e.target.value)}><option value="">选择模板…</option>{instruct.map(name => <option key={name}>{name}</option>)}</select>
    <label className="checkbox_label"><input id="sysprompt_enabled" type="checkbox" checked={!!pu.sysprompt?.enabled} onChange={e => void executeSlashCommands(e.target.checked ? '/sysprompt-on' : '/sysprompt-off')} />启用系统提示词</label>
    <select id="sysprompt_select" className="text_pole" aria-label="系统提示词模板" value={pu.sysprompt?.name ?? ''} onChange={e => select('sysprompt', e.target.value)}><option value="">选择模板…</option>{sysprompt.map(name => <option key={name}>{name}</option>)}</select>
    <label htmlFor="reasoning_template">推理格式模板</label><select id="reasoning_template" className="text_pole" value={pu.reasoning?.name ?? ''} onChange={e => select('reasoning-template', e.target.value)}><option value="">选择模板…</option>{reasoning.map(name => <option key={name}>{name}</option>)}</select>
    {(['prefix', 'suffix', 'separator'] as const).map(key => <label key={key}><span>{{ prefix: '推理前缀', suffix: '推理后缀', separator: '推理与正文分隔符' }[key]}</span><TextArea value={pu.reasoning?.[key] ?? ''} rows={1} onCommit={value => reasoningField(key, value)} /></label>)}
    <label>回复前缀<TextArea value={pu.user_prompt_bias ?? ''} rows={2} onCommit={value => void saveSettings({ powerUser: { ...pu, user_prompt_bias: value } }, { reload: true })} /></label>
    <label>自定义停止字符串（JSON 数组）<TextArea value={pu.custom_stopping_strings ?? ''} rows={2} onCommit={value => void executeSlashCommands(`/stop-strings force=true ${value}`)} /></label>
    <label className="checkbox_label"><input type="checkbox" checked={pu.custom_stopping_strings_macro !== false} onChange={e => void saveSettings({ powerUser: { ...pu, custom_stopping_strings_macro: e.target.checked } }, { reload: true })} />展开停止字符串中的宏</label>
  </InlineDrawer>;
}

export function FormattingPanel() {
  useVersion();
  const s = st.settings;
  if (!s) return null;
  const save = (patch: Partial<typeof s>) => void saveSettings(patch, { reload: true });
  const an = s.authorNote;
  return (
    <div className="flex-container flexFlowColumn">
      <Templates />
      <h3 className="margin0">提示词布局与智能体</h3>
      <small>完整消息历史驱动对话；工具由脚本和扩展注册。</small>
      <Range label="智能体最大步数" value={s.maxSteps} min={1} max={16} onChange={v => save({ maxSteps: v })} />
      <InlineDrawer title="可用工具">
        {functionTools.tools.map(t => <div key={t.name}>{t.displayName || t.name}</div>)}
        {!functionTools.tools.length && <small>当前没有注册工具。</small>}
        <small className="mt-hint">角色卡脚本通过 SillyTavern 的 ToolManager 注册的函数工具（例如 MVU 的工具调用更新模式）也会自动加入。</small>
      </InlineDrawer>
      <InlineDrawer title="作者注释默认值（新聊天）">
        <TextArea value={an.prompt} rows={4} onCommit={v => save({ authorNote: { ...an, prompt: v } })} />
        <Range label="插入频率（每 N 条消息）" value={an.interval} min={0} max={100} onChange={v => save({ authorNote: { ...an, interval: v } })} />
        <Range label="深度" value={an.depth} min={0} max={100} onChange={v => save({ authorNote: { ...an, depth: v } })} />
        <div className="range-block">
          <div className="range-block-title">位置</div>
          <Select
            value={an.position}
            options={[
              { value: 0, label: '主提示词之后' },
              { value: 1, label: '聊天中 @深度' },
              { value: 2, label: '主提示词之前' },
            ]}
            onChange={v => save({ authorNote: { ...an, position: v } })}
          />
        </div>
      </InlineDrawer>
    </div>
  );
}
