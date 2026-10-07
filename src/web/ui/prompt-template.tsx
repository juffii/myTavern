/** Markup and control IDs follow ST-Prompt-Template/settings.html (1.17.8.1). */
import { useState } from 'react';
import { st } from '../st/state';
import { settings, setFeatures, handlePreloadWorldInfo, type Features } from '../st/ejs';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { notify } from '../store';
import { InlineDrawer, useVersion } from './kit';
import './prompt-template.css';

type Flag = { key: keyof Features; id: string; label: string; title: string; unsupported?: boolean };
const flags: Flag[][] = [
  [{ key: 'enabled', id: 'pt_enabled', label: '启用扩展', title: '提示词模板总开关' }],
  [
    { key: 'generate_enabled', id: 'pt_generate_enabled', label: '处理生成内容', title: '生成时求值提示词中的模板' },
    { key: 'generate_loader_enabled', id: 'pt_generate_loader_enabled', label: '启用 [GENERATE] 功能', title: '将 [GENERATE:BEFORE] 和 [GENERATE:AFTER] 世界书条目注入提示词' },
    { key: 'inject_loader_enabled', id: 'pt_inject_loader_enabled', label: '启用 @INJECT 功能', title: '按位置、角色或正则匹配，将 @INJECT 世界书条目作为独立消息注入提示词' },
  ],
  [
    { key: 'render_enabled', id: 'pt_render_enabled', label: '处理楼层消息', title: '渲染时求值楼层消息中的模板' },
    { key: 'render_loader_enabled', id: 'pt_render_loader_enabled', label: '启用 [RENDER] 功能', title: '将 [RENDER:BEFORE] 和 [RENDER:AFTER] 条目注入楼层显示；不改变发送给模型的消息' },
    { key: 'code_blocks_enabled', id: 'pt_code_blocks', label: '处理楼层消息中的 <pre> 代码块', title: '允许对代码块内的模板求值' },
    { key: 'raw_message_evaluation_enabled', id: 'pt_permanent_evaluation', label: '处理原始消息内容', title: '求值结果会修改原始消息，避免反复执行；建议开启' },
    { key: 'filter_message_enabled', id: 'pt_filter_chat_message', label: '生成时忽略楼层消息模板', title: '生成前从聊天消息中隐藏模板语句' },
  ],
  [
    { key: 'autosave_enabled', id: 'pt_autosave_enabled', label: '自动保存聊天', title: '模板处理完成后立即保存聊天及变量更新' },
    { key: 'preload_worldinfo_enabled', id: 'pt_preload_worldinfo', label: '预加载世界书', title: '打开聊天时加载并处理世界书，初始化变量和 define' },
    { key: 'preload_only', id: 'pt_worldinfo_preload_only', label: '仅预加载 PRELOAD 条目', title: '关闭后还会预加载普通世界书条目；@@dont_preload 始终排除' },
    { key: 'with_context_disabled', id: 'pt_with_context_disabled', label: '禁用 with 语句块', title: '用于解决 getvar is not defined；开启后可能出现 define 与 const 冲突' },
    { key: 'debug_enabled', id: 'pt_debug_enabled', label: '在控制台显示详细日志', title: '显示模板编译和求值的调试信息' },
    { key: 'invert_enabled', id: 'pt_invert_enabled', label: '兼容旧功能', title: '将世界书中禁用的 GENERATE / RENDER / INJECT 特殊条目视为启用' },
    { key: 'compile_workers', id: 'pt_compile_workers', label: '在 Web Worker 中编译', title: '在后台线程编译模板，仍在当前模板上下文中执行' },
    { key: 'sandbox', id: 'pt_sandbox', label: '环境隔离', title: '在独立 iframe 环境中执行模板；同一处理批次共享环境，处理完毕后释放' },
    { key: 'code_editor', id: 'pt_code_editor', label: '世界书代码编辑器', title: '使用 Monaco 编辑世界书内容，支持 EJS 高亮、补全和查找' },
  ],
];

function Counter({ id, value, min, max, step = 1, onChange }: { id: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const change = (v: string) => { if (v !== '' && Number.isFinite(Number(v))) onChange(Math.max(min, Math.min(max, Math.round(Number(v))))); };
  return <div className="flex-container">
    <div className="range-block-range"><input type="range" id={id} min={min} max={max} step={step} data-for={`${id}_counter`} value={value} onChange={e => change(e.target.value)} /></div>
    <div className="range-block-counter" data-randomization-disabled="true"><input type="number" aria-label={id === 'pt_chat_depth' ? '楼层处理最大深度' : '缓存大小'} id={`${id}_counter`} min={min} max={max} step={step} data-for={id} value={value} onChange={e => change(e.target.value)} /></div>
  </div>;
}

export function PromptTemplateSettings() {
  useVersion();
  const f = settings();
  const [preloading, setPreloading] = useState(false);
  const reset = async () => {
    if (await callGenericPopup('恢复提示词模板的默认设置？', POPUP_TYPE.CONFIRM, '', { okButton: '恢复默认', cancelButton: '取消' }) === POPUP_RESULT.AFFIRMATIVE) setFeatures({}, true);
  };
  const preload = async () => {
    setPreloading(true);
    try { await handlePreloadWorldInfo(st.session?.file, true); notify('success', '已重新预加载世界书'); }
    catch (err) { notify('error', (err as Error).message); }
    finally { setPreloading(false); }
  };
  return <div id="prompt_template_settings">
    <InlineDrawer title={<><span>提示词模板设置</span> <button type="button" className="notes-link mt-pt-reset" id="pt_reset" title="恢复默认设置" aria-label="恢复提示词模板默认设置" onClick={e => { e.stopPropagation(); void reset(); }}><i className="fa fa-rotate-left" /></button></>}>
      {flags.map((group, i) => <div key={i} className="mt-pt-group">
        {i > 0 ? <hr /> : null}
        {group.map(flag => <label key={flag.key} className={`flex-container${flag.unsupported ? ' mt-faint' : ''}`} title={flag.title} htmlFor={flag.id}>
          <input type="checkbox" id={flag.id} checked={!!f[flag.key]} disabled={flag.unsupported} onChange={e => setFeatures({ [flag.key]: e.target.checked })} />
          <span>{flag.label}{flag.unsupported ? '（未移植）' : ''}</span>
          {flag.key !== 'enabled' && flag.key !== 'generate_enabled' && flag.key !== 'render_enabled' ? <span className="fa-solid fa-circle-question note-link-span" aria-hidden="true" /> : null}
        </label>)}
        {i === 2 ? <label title="仅处理深度不大于此值的楼层；-1 表示不限" htmlFor="pt_chat_depth_counter"><span>楼层处理最大深度</span><Counter id="pt_chat_depth" value={Number(f.depth_limit)} min={-1} max={100} onChange={depth_limit => setFeatures({ depth_limit })} /></label> : null}
      </div>)}
      <hr />
      <label className="flex-container" title="缓存编译后的模板函数；每次仍会重新求值" htmlFor="pt_cache_enabled">
        <span>缓存（实验性）</span><span className="fa-solid fa-circle-question note-link-span" aria-hidden="true" />
        <select id="pt_cache_enabled" value={f.cache_enabled} onChange={e => setFeatures({ cache_enabled: Number(e.target.value) })}><option value={0}>禁用</option><option value={1}>启用</option><option value={2}>仅世界书</option></select>
      </label>
      <label title="缓存条数上限；0 表示不限" htmlFor="pt_cache_size_counter"><span>缓存大小</span><Counter id="pt_cache_size" value={Number(f.cache_size)} min={0} max={512} step={8} onChange={cache_size => setFeatures({ cache_size })} /></label>
      <label className="flex-container mt-faint" title="myTavern 使用完整模板及编译参数区分缓存；保留 ST 的哈希算法设置" htmlFor="pt_cache_hasher"><span>缓存 Hash 函数</span><select id="pt_cache_hasher" value={f.cache_hasher} disabled><option value="h32ToString">h32</option><option value="h64ToString">h64</option></select></label>
      <button type="button" className="menu_button menu_button_icon" id="pt_refresh_worldinfo" disabled={preloading || !st.session || !f.enabled} onClick={() => void preload()}><i className={`fa-solid ${preloading ? 'fa-spinner fa-spin' : 'fa-rotate'}`} /><span>重新预加载世界书</span></button>
    </InlineDrawer>
  </div>;
}
