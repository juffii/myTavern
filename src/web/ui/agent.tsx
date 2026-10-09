/**
 * myTavern-specific agent options, separate from SillyTavern's formatting settings: how tools are
 * offered to the model (for every connection), whether the process is shown in chat, and the
 * tools scripts and extensions have registered.
 */
import { postProcessingAllowsTools, type PostProcessing } from '@core/prompt/postprocess';
import type { AppSettings } from '../api';
import { functionTools } from '../st/context';
import { st } from '../st/state';
import { chatRenderer, TOOL_CALL_RENDERS } from '../st/chat-dom';
import { activeProfile, saveSettings } from '../store';
import { t } from '../i18n';
import { InlineDrawer, Range, useExternal, useVersion } from './kit';

const TOOL_MODES: Array<[AppSettings['toolMode'], string]> = [
  ['native', '原生工具调用'],
  ['text', '文本协议（用于不支持工具调用的接口）'],
  ['off', '关闭'],
];

const json = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? '');

/** "TH-script--name--id" → "name", "TH-message--3--0" → "第3楼-第0个界面" */
function sourceName(owner: string): string {
  const m = owner.match(/^TH-(script|message)--(.*)--(.*)$/);
  if (!m) return owner;
  return m[1] === 'script' ? m[2] || '未命名脚本' : `第${m[2]}楼-第${m[3]}个界面`;
}

function ToolRow({ tool }: { tool: (typeof functionTools.tools)[number] }) {
  const owner = functionTools.ownerOf(tool.name);
  const params = Object.keys(tool.parameters?.properties ?? {});
  const on = functionTools.isToolEnabled(tool.name);
  return (
    <details className={on ? 'mt-agent-tool' : 'mt-agent-tool mt-agent-tool-off'}>
      <summary>
        <input
          type="checkbox"
          checked={on}
          aria-label={`启用 ${tool.name}`}
          title={on ? '已启用：取消勾选后不再提供给模型' : '已停用：不会提供给模型'}
          onChange={e => functionTools.setToolEnabled(tool.name, e.target.checked)}
        />
        <code>{tool.name}</code>
        {tool.displayName && tool.displayName !== tool.name ? <span>{tool.displayName}</span> : null}
        {tool.stealth ? <span className="mt-agent-badge" title="调用后不再请求模型继续作答，结果也不显示在聊天中">隐身</span> : null}
        <span className="mt-agent-badge" title={owner ? `注册者：${owner}` : undefined}>{owner ? sourceName(owner) : '扩展 / STscript'}</span>
      </summary>
      {tool.description ? <div className="mt-agent-desc">{tool.description}</div> : null}
      <small className="mt-faint">参数：{params.length ? params.join('、') : '无'}</small>
      {params.length ? <pre>{json(tool.parameters)}</pre> : null}
    </details>
  );
}

export function AgentPanel() {
  useVersion();
  const tools = useExternal(functionTools.subscribe, () => functionTools.tools);
  const s = st.settings;
  if (!s) return null;
  const mode = s.toolMode ?? 'native';
  const ui = s.ui;
  const post = (activeProfile(s)?.postProcessing || 'none') as PostProcessing;
  return (
    <div className="flex-container flexFlowColumn mt-agent-panel">
      <h3 className="margin0">智能体</h3>

      <label className="flex-container flexFlowColumn flexNoGap">
        <small>工具调用方式</small>
        <select className="text_pole" aria-label="工具调用方式" value={mode} onChange={e => void saveSettings({ toolMode: e.target.value as AppSettings['toolMode'] }, { reload: true })}>
          {TOOL_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>
      <small className="mt-hint">原生调用被接口拒绝时，会自动改用文本协议重试。</small>
      {mode !== 'off' && !postProcessingAllowsTools(post) ? (
        <div className="mt-agent-status mt-warn">
          <i className="fa-solid fa-fw fa-triangle-exclamation"></i>
          <span>{`提示词后处理「${post}」会去掉工具，需在 API 连接中改为「无」或带“with tools”的选项。`}</span>
        </div>
      ) : null}
      <Range
        label={t('Tool Call Recurse Limit', '工具调用递归上限')}
        title="每次生成最多请求模型的次数（含最终作答）。到达上限时最后一步不再提供工具。与 AI 配置中的 Tool Call Recurse Limit 是同一项。"
        value={s.maxSteps}
        min={1}
        max={50}
        onChange={v => Number.isFinite(v) && void saveSettings({ maxSteps: Math.max(1, Math.min(50, Math.round(v))) }, { reload: true })}
      />
      <label className="flex-container flexFlowColumn flexNoGap" title={'逐行：每次思考、每次调用各占一行，下方附结果摘要，可展开查看全部\n折叠块：思考与工具调用收在一个可展开的块里，生成时实时显示进度\nSillyTavern 式：与 SillyTavern 相同的“Tool calls: …”和 JSON\n隐藏：不显示工具调用消息'}>
        <small>消息渲染方式</small>
        <select
          className="text_pole"
          aria-label="消息渲染方式"
          value={ui.toolCallRender ?? 'block'}
          onChange={e => {
            void saveSettings({ ui: { ...ui, toolCallRender: e.target.value as typeof ui.toolCallRender } });
            chatRenderer.reloaded();
          }}
        >
          {TOOL_CALL_RENDERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
      </label>

      <InlineDrawer title={`可用工具（${tools.length}）`} open>
        {tools.length ? tools.map(t => <ToolRow key={t.name} tool={t} />) : <small className="mt-hint">当前没有注册工具。工具由角色卡脚本（酒馆助手）、扩展或 /tools-register 注册。</small>}
        {tools.length ? <small className="mt-hint">取消勾选的工具不会提供给模型。开关只作用于当前已注册的工具：工具被注销（如脚本停止）后开关随之清除，再次注册时默认启用。</small> : null}
      </InlineDrawer>
    </div>
  );
}
