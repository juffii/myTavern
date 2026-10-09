/** Default Author's Note lives alongside the current chat's note, as in SillyTavern. */
import { st } from '../st/state';
import { saveSettings } from '../store';
import { InlineDrawer, Range, TextArea, useVersion } from './kit';

export function AuthorNoteDefaults({ open = false }: { open?: boolean }) {
  useVersion();
  const an = st.settings?.authorNote;
  if (!an) return null;
  const save = (patch: Partial<typeof an>) => void saveSettings({ authorNote: { ...an, ...patch } });
  return <InlineDrawer title="默认作者注释（新聊天）" open={open}>
    <div className="flex-container flexFlowColumn">
      <small className="mt-hint">自动用于新聊天。已有聊天保留各自的作者注释。此处修改后自动保存，文本在离开输入框时保存。</small>
      <label>默认注释内容<TextArea value={an.prompt} rows={5} placeholder="例如：用第三人称叙述，侧重人物的动作与对话。" onCommit={prompt => save({ prompt })} /></label>
      <Range label="插入频率（0 = 禁用，1 = 每次）" value={an.interval} min={0} max={100} onChange={interval => save({ interval })} />
      <label>默认插入位置<select className="text_pole" value={an.position} onChange={e => save({ position: Number(e.target.value) })}><option value={0}>主提示词之后</option><option value={1}>聊天中 @深度</option><option value={2}>主提示词之前</option></select></label>
      {an.position === 1 && <Range label="默认插入深度" value={an.depth} min={0} max={100} onChange={depth => save({ depth })} />}
      <label>默认角色<select className="text_pole" value={an.role} onChange={e => save({ role: Number(e.target.value) })}><option value={0}>系统</option><option value={1}>用户</option><option value={2}>AI</option></select></label>
    </div>
  </InlineDrawer>;
}
