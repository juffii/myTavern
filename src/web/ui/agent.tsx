/** myTavern-specific agent options, separate from SillyTavern's formatting settings. */
import { functionTools } from '../st/context';
import { st } from '../st/state';
import { saveSettings } from '../store';
import { InlineDrawer, Range, useVersion } from './kit';

export function AgentPanel() {
  useVersion();
  const s = st.settings;
  if (!s) return null;
  const tools = functionTools.tools;
  const saveSteps = (value: number) => {
    if (Number.isFinite(value)) void saveSettings({ maxSteps: Math.max(1, Math.min(16, Math.round(value))) }, { reload: true });
  };
  return <div className="flex-container flexFlowColumn">
    <h3 className="margin0">智能体</h3>
    <small className="mt-hint">设置适用于所有聊天。AI 可以调用工具，再根据工具结果继续作答。</small>
    <h4 className="standoutHeader">执行设置</h4>
    <Range label="智能体最大步数" value={s.maxSteps} min={1} max={16} onChange={saveSteps} />
    <small className="mt-hint">每步代表一次模型请求，包含最终作答。增加步数也可能增加耗时与用量。</small>
    <InlineDrawer title={`可用工具（${tools.length}）`} open>
      {tools.map(t => <div key={t.name}>{t.displayName || t.name}</div>)}
      {!tools.length && <small>当前没有注册工具。</small>}
      <small className="mt-hint">工具由角色卡脚本和扩展注册，实际调用取决于当前连接与模型的支持。</small>
    </InlineDrawer>
  </div>;
}
