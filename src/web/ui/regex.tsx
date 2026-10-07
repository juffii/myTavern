/** SillyTavern-compatible regex manager. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { RegexScript } from '@core/st/types';
import { findRegexFor, normalizeRegexScript, regexSkipReason, runRegexScript, type RegexRunOptions } from '@core/regex';
import { captureRegexPreset, importRegexScripts, moveRegexScripts, REGEX_SCOPES, regexPresetChanged, type RegexLists, type RegexScope } from '@core/regex-management';
import { st } from '../st/state';
import { regexLists, regexPresets, regexPreviewHooks, regexScopeAllowed, saveRegexLists, saveRegexPresets, selectRegexPreset } from '../st/regex';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { download, getFileText, pickFile, uuidv4 } from '../st/util';
import { chatRenderer } from '../st/chat-dom';
import { notify, saveSettings } from '../store';
import { Checkbox, InlineDrawer, Modal, useVersion } from './kit';

const SCOPE_NAMES: Record<RegexScope, string> = { global: '全局正则', preset: '预设正则', character: '局部正则' };
const PLACEMENTS: Array<[number, string]> = [[1, '用户输入'], [2, 'AI 输出'], [3, '斜杠命令'], [5, '世界书'], [6, '推理']];
const emptySelection = (): Record<RegexScope, string[]> => ({ global: [], preset: [], character: [] });
const available = (scope: RegexScope) => scope === 'global' || (scope === 'preset' ? !!st.preset : !!st.character);
const exportScripts = (data: RegexScript | RegexScript[], name: string) => download(JSON.stringify(data, null, 4), `regex-${name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'script'}.json`, 'application/json');

function RegexButton({ children, icon, title, onClick, disabled, id }: { children?: ReactNode; icon?: string; title?: string; onClick: () => void; disabled?: boolean; id?: string }) {
  return <button type="button" id={id} className={`menu_button ${children ? 'menu_button_icon' : ''}`} title={title} aria-label={title} disabled={disabled} onClick={onClick}>
    {icon && <i className={`fa-solid ${icon}`} aria-hidden="true" />}{children && <small>{children}</small>}
  </button>;
}

function RegexToggle({ on, title, onClick, disabled, scope }: { on: boolean; title: string; onClick: () => void; disabled?: boolean; scope?: RegexScope }) {
  return <button type="button" className="checkbox flex-container margin-r5 mt-regex-toggle" role="switch" aria-label={title} aria-checked={on} disabled={disabled} onClick={onClick}>
    <input type="checkbox" readOnly tabIndex={-1} aria-hidden="true" id={scope === 'preset' ? 'regex_preset_toggle' : scope === 'character' ? 'regex_scoped_toggle' : undefined} className={scope ? 'enable_scoped' : 'disable_regex'} checked={scope ? on : !on} />
    <span className="regex-toggle-on fa-solid fa-toggle-on" /><span className="regex-toggle-off fa-solid fa-toggle-off" />
  </button>;
}

async function confirm(message: string): Promise<boolean> {
  // The popup accepts HTML strings; use a text node for imported names.
  const body = document.createElement('div'); body.textContent = message;
  return await callGenericPopup(body, POPUP_TYPE.CONFIRM) === POPUP_RESULT.AFFIRMATIVE;
}

function RegexEditor({ script, scope, onSave, onClose }: { script: RegexScript; scope: RegexScope; onSave: (s: RegexScript, scope: RegexScope) => Promise<boolean>; onClose: () => void }) {
  const [d, setD] = useState(() => normalizeRegexScript(structuredClone(script)));
  const [target, setTarget] = useState(scope);
  const [test, setTest] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  let preview = '', regexError = '';
  try {
    const hooks = regexPreviewHooks();
    const compiled = findRegexFor(d, hooks);
    if (d.findRegex && !compiled) regexError = '正则无效，请检查表达式及标志。';
    preview = runRegexScript({ ...d, disabled: false }, test, hooks, compiled);
  } catch (err) { regexError = (err as Error).message; }
  const save = async () => {
    if (saving) return;
    if (!d.scriptName.trim()) return setError('请填写脚本名称。');
    if (!d.findRegex.trim()) return setError('请填写查找表达式。');
    if (regexError && !(Number(d.substituteRegex) > 0 && d.findRegex.includes('{{'))) return setError(regexError);
    if (!d.placement.length) return setError('请至少选择一个作用范围。');
    if ([d.minDepth, d.maxDepth].some(v => v !== null && (!Number.isInteger(v) || v < -1))) return setError('深度应为空或大于等于 -1 的整数。');
    if (d.minDepth !== null && d.maxDepth !== null && d.maxDepth >= 0 && d.minDepth > d.maxDepth) return setError('最小深度不能大于最大深度。');
    setError(''); setSaving(true);
    try { if (await onSave({ ...d, scriptName: d.scriptName.trim() }, target)) onClose(); }
    finally { setSaving(false); }
  };
  const toggle = (p: number, on: boolean) => setD({ ...d, placement: on ? [...new Set([...d.placement, p])] : d.placement.filter(x => x !== p) });
  return <Modal title="正则脚本编辑" wide onClose={() => { if (!saving) onClose(); }} footer={<>
    <RegexButton onClick={onClose} disabled={saving}>取消</RegexButton><RegexButton onClick={() => void save()} disabled={saving}>{saving ? '保存中…' : '保存'}</RegexButton>
  </>}>
    <div className="flex-container flexFlowColumn mt-regex-editor">
      <label>脚本名称<input className="text_pole" value={d.scriptName} onChange={e => setD({ ...d, scriptName: e.target.value })} /></label>
      <label>保存到<select className="text_pole" value={target} onChange={e => setTarget(e.target.value as RegexScope)}>
        {REGEX_SCOPES.map(s => <option key={s} value={s} disabled={!available(s)}>{SCOPE_NAMES[s]}</option>)}
      </select></label>
      <label>查找表达式<textarea className="text_pole mt-code" rows={3} placeholder="/正则/标志，也支持裸正则表达式" value={d.findRegex} onChange={e => setD({ ...d, findRegex: e.target.value })} /></label>
      <label>替换为<textarea className="text_pole mt-code" rows={5} value={d.replaceString} onChange={e => setD({ ...d, replaceString: e.target.value })} /></label>
      <small className="mt-hint">支持 {'{{match}}'}、$0、$1 和 $&lt;分组名&gt;；留空表示删除匹配内容。替换文本支持宏。</small>
      <label>修剪掉（每行一个）<textarea className="text_pole" rows={2} value={d.trimStrings.join('\n')} onChange={e => setD({ ...d, trimStrings: e.target.value.split('\n').filter(Boolean) })} /></label>
      <div className="mt-regex-columns">
        <div className="flex-container flexFlowColumn"><strong>作用范围</strong>
          {PLACEMENTS.map(([p, label]) => <Checkbox key={p} label={label} checked={d.placement.includes(p)} onChange={v => toggle(p, v)} />)}
        </div>
        <div className="flex-container flexFlowColumn"><strong>其他选项</strong>
          <Checkbox label="禁用" checked={d.disabled} onChange={v => setD({ ...d, disabled: v })} />
          <Checkbox label="仅格式显示" checked={d.markdownOnly} onChange={v => setD({ ...d, markdownOnly: v })} />
          <Checkbox label="仅格式提示词" checked={d.promptOnly} onChange={v => setD({ ...d, promptOnly: v })} />
          <Checkbox label="编辑时运行" checked={d.runOnEdit} onChange={v => setD({ ...d, runOnEdit: v })} />
        </div>
      </div>
      <small className="mt-hint">两项「仅格式」都未勾选时修改消息正文；都勾选时分别用于显示与发送给模型的提示词。</small>
      <label>查找中的宏<select className="text_pole" value={Number(d.substituteRegex)} onChange={e => setD({ ...d, substituteRegex: Number(e.target.value) })}>
        <option value={0}>不替换</option><option value={1}>原样替换</option><option value={2}>转义后替换</option>
      </select></label>
      <div className="mt-regex-columns">{(['minDepth', 'maxDepth'] as const).map(key => <label key={key}>
        {key === 'minDepth' ? '最小深度' : '最大深度'}<input className="text_pole" type="number" min={-1} step={1} value={d[key] ?? ''} onChange={e => setD({ ...d, [key]: e.target.value === '' ? null : Number(e.target.value) })} />
      </label>)}</div>
      <small className="mt-hint">0 为最新消息，向上逐条增加；留空或 -1 表示不限。深度限制用于显示和提示词处理。</small>
      <InlineDrawer title="测试" open>
        <label>测试文本<textarea className="text_pole" rows={4} value={test} placeholder="输入测试文本" onChange={e => setTest(e.target.value)} /></label>
        <small className="mt-hint">直接测试当前表达式，忽略禁用和作用范围；内置宏使用当前角色和隔离变量，自定义脚本宏保持原文。</small>
        {regexError ? <div className="mt-warn" role="alert">{regexError}</div> : null}
        <label htmlFor="regex_test_output">测试结果</label><textarea id="regex_test_output" className="text_pole mt-code" rows={4} readOnly value={preview} />
      </InlineDrawer>
      {error && <div className="mt-warn" role="alert">{error}</div>}
    </div>
  </Modal>;
}

type DebugStep = { scope: RegexScope; script: RegexScript; before: string; after: string; reason: string | null };
function RegexDebugger({ onClose }: { onClose: () => void }) {
  const [input, setInput] = useState('');
  const [placement, setPlacement] = useState(2);
  const [stage, setStage] = useState('markdown');
  const [depth, setDepth] = useState('0');
  const [edit, setEdit] = useState(false);
  const [steps, setSteps] = useState<DebugStep[] | null>(null);
  const [output, setOutput] = useState('');
  const [excluded, setExcluded] = useState<string[]>([]);
  const lists = regexLists();
  const run = () => {
    const hooks = regexPreviewHooks();
    const opts: RegexRunOptions = { isMarkdown: stage === 'markdown', isPrompt: stage === 'prompt', isEdit: edit, depth: depth === '' ? undefined : Number(depth) };
    let text = input;
    const trace: DebugStep[] = [];
    for (const scope of REGEX_SCOPES) for (const script of lists[scope]) {
      let reason = !regexScopeAllowed(scope) ? '当前范围未允许运行' : excluded.includes(`${scope}:${script.id}`) ? '本次测试已排除' : regexSkipReason(script, placement, opts);
      const before = text;
      try {
        if (!reason && !script.findRegex) reason = '查找表达式为空';
        const compiled = reason ? null : findRegexFor(script, hooks);
        if (!reason && !compiled) reason = '正则表达式无效';
        if (!reason) text = runRegexScript(script, text, hooks, compiled);
      } catch (err) { reason = `运行出错：${(err as Error).message}`; }
      trace.push({ scope, script, before, after: text, reason });
    }
    setSteps(trace); setOutput(text);
  };
  return <Modal title="正则调试工具" wide onClose={onClose} footer={<RegexButton icon="fa-play" onClick={run}>运行测试</RegexButton>}>
    <div className="flex-container flexFlowColumn mt-regex-debugger">
      <div className="mt-regex-columns">
        <label>作用范围<select className="text_pole" value={placement} onChange={e => setPlacement(Number(e.target.value))}>{PLACEMENTS.map(([p, label]) => <option key={p} value={p}>{label}</option>)}</select></label>
        <label>处理阶段<select className="text_pole" value={stage} onChange={e => setStage(e.target.value)}><option value="markdown">格式显示</option><option value="prompt">格式提示词</option><option value="raw">消息正文</option></select></label>
      </div>
      <label>消息深度<input className="text_pole" type="number" min={-1} step={1} value={depth} onChange={e => setDepth(e.target.value)} /></label>
      <Checkbox label="模拟编辑消息" checked={edit} onChange={setEdit} />
      <label>输入文本<textarea className="text_pole mt-code" rows={5} value={input} onChange={e => setInput(e.target.value)} /></label>
      <details><summary>本次测试的规则（全局 → 预设 → 局部）</summary>
        {REGEX_SCOPES.map(scope => <div key={scope}><strong>{SCOPE_NAMES[scope]}</strong>{lists[scope].map(s => {
          const key = `${scope}:${s.id}`;
          return <Checkbox key={key} label={`${s.scriptName}${s.disabled ? '（已禁用）' : ''}`} checked={!excluded.includes(key)} onChange={v => setExcluded(v ? excluded.filter(x => x !== key) : [...excluded, key])} />;
        })}</div>)}
      </details>
      <small className="mt-hint">按当前保存顺序和范围开关执行；取消勾选仅影响本次测试。内置宏使用隔离变量，自定义脚本宏保持原文。</small>
      {steps && <>
        <strong>执行步骤 · {steps.filter(s => !s.reason).length} 条执行，{steps.filter(s => s.before !== s.after).length} 条改变文本</strong>
        {steps.map((step, i) => <details className="mt-regex-step" key={`${step.scope}:${step.script.id}`}>
          <summary>{i + 1}. [{SCOPE_NAMES[step.scope]}] {step.script.scriptName} — {step.reason ?? (step.before === step.after ? '文本未改变' : '文本已改变')}</summary>
          <strong>处理前</strong><pre className="mt-pre">{step.before}</pre><strong>处理后</strong><pre className="mt-pre">{step.after}</pre>
        </details>)}
        {!steps.length && <small className="mt-faint">没有找到脚本</small>}
        <label htmlFor="regex_debugger_final_output">最终结果</label><textarea id="regex_debugger_final_output" className="text_pole mt-code" rows={6} readOnly value={output} />
      </>}
    </div>
  </Modal>;
}

export function RegexSettings() {
  useVersion();
  const [editing, setEditing] = useState<{ script: RegexScript; scope: RegexScope; existing: boolean } | null>(null);
  const [debugging, setDebugging] = useState(false);
  const [bulk, setBulk] = useState(false);
  const [selected, setSelected] = useState(emptySelection);
  const [importScope, setImportScope] = useState<RegexScope | null>(null);
  const [menu, setMenu] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);
  const drag = useRef<{ scope: RegexScope; id: string } | null>(null);
  const context = `${st.presetName}:${st.character?.avatar ?? ''}`;
  useEffect(() => { setSelected(emptySelection()); setMenu(null); setEditing(null); setImportScope(null); }, [context]);
  const settings = st.settings;
  if (!settings) return null;
  const lists = regexLists();
  const presets = regexPresets();
  const preset = presets.find(p => p.isSelected);
  const selectedRows = REGEX_SCOPES.flatMap(scope => lists[scope].filter(s => selected[scope].includes(s.id)).map(script => ({ scope, script })));
  const count = selectedRows.length;
  const dirty = preset && regexPresetChanged(lists, preset);
  const act = async (fn: () => Promise<void>): Promise<boolean> => {
    if (locked.current) return false;
    locked.current = true; setBusy(true);
    try { await fn(); return true; }
    catch (err) { notify('error', `正则操作失败：${(err as Error).message}`); return false; }
    finally { locked.current = false; setBusy(false); }
  };
  const add = (scope: RegexScope) => setEditing({ scope, existing: false, script: normalizeRegexScript({ id: uuidv4(), scriptName: '新正则', placement: [2] }) });
  const saveEditor = (script: RegexScript, target: RegexScope) => act(async () => {
    if (!editing) return;
    const current = regexLists();
    const source = editing.scope;
    if (editing.existing && !current[source].some(s => s.id === editing.script.id)) throw new Error('原脚本已被删除，请重新打开编辑器');
    if (source === target) {
      await saveRegexLists({ [target]: editing.existing ? current[target].map(s => s.id === script.id ? script : s) : [...current[target], script] });
    } else {
      const id = current[target].some(s => s.id === script.id) ? uuidv4() : script.id;
      await saveRegexLists({ [target]: [...current[target], { ...script, id }], ...(editing.existing ? { [source]: current[source].filter(s => s.id !== editing.script.id) } : {}) }, target);
    }
  });
  const allow = (scope: RegexScope, value: boolean) => void act(async () => {
    if (scope === 'preset') await saveSettings({ allowedPresetRegex: value ? [...new Set([...settings.allowedPresetRegex, st.presetName])] : settings.allowedPresetRegex.filter(x => x !== st.presetName) }, { reload: true });
    if (scope === 'character' && st.character) {
      const avatar = st.character.avatar;
      await saveSettings({ allowedRegex: value ? [...new Set([...settings.allowedRegex, avatar])] : settings.allowedRegex.filter(x => x !== avatar) }, { reload: true });
    }
    chatRenderer.reloaded();
  });
  const importFiles = (target: RegexScope) => void act(async () => {
    const files = await pickFile('.json', true);
    if (!files.length) return;
    if (!available(target)) throw new Error('导入目标不可用');
    const current = regexLists();
    const next = [...current[target]];
    const used = REGEX_SCOPES.flatMap(scope => current[scope].map(s => s.id));
    let imported = 0;
    for (const file of files) {
      try {
        const incoming = importRegexScripts(JSON.parse(await getFileText(file)), used);
        next.push(...incoming); used.push(...incoming.map(s => s.id)); imported += incoming.length;
      } catch (err) { notify('error', `导入 ${file.name} 失败：${(err as Error).message}`); }
    }
    if (imported) { await saveRegexLists({ [target]: next }); notify('success', `已导入 ${imported} 个正则脚本`); }
  });
  const reorder = (scope: RegexScope, id: string, to: number) => void act(async () => {
    const next = [...regexLists()[scope]];
    const from = next.findIndex(s => s.id === id);
    if (from < 0 || to < 0 || to >= next.length || from === to) return;
    next.splice(to, 0, next.splice(from, 1)[0]);
    await saveRegexLists({ [scope]: next });
  });
  const move = (selection: Record<RegexScope, string[]>, target: RegexScope) => void act(async () => {
    if (!available(target)) throw new Error('移动目标不可用');
    const current = regexLists();
    const next = moveRegexScripts(current, selection, target);
    const changed = Object.fromEntries(REGEX_SCOPES.filter(scope => scope === target || selection[scope].length).map(scope => [scope, next[scope]]));
    await saveRegexLists(changed, target); setSelected(emptySelection()); setMenu(null);
  });
  const batch = (action: 'enable' | 'disable' | 'delete') => void act(async () => {
    if (!count) return;
    if (action === 'delete' && !await confirm(`删除选中的 ${count} 个正则脚本？`)) return;
    const current = regexLists();
    const changes: Partial<RegexLists> = {};
    for (const scope of REGEX_SCOPES) if (selected[scope].length) {
      changes[scope] = action === 'delete' ? current[scope].filter(s => !selected[scope].includes(s.id)) : current[scope].map(s => selected[scope].includes(s.id) ? { ...s, disabled: action === 'disable' } : s);
    }
    await saveRegexLists(changes);
    if (action === 'delete') setSelected(emptySelection());
  });
  const saveSwitchPreset = (update: boolean) => void act(async () => {
    const name = update ? preset?.name : await callGenericPopup('输入新的正则预设名称', POPUP_TYPE.INPUT, '');
    if (typeof name !== 'string' || !name.trim()) return;
    const current = regexPresets();
    if (!update && current.some(p => p.name === name.trim())) throw new Error('已存在同名预设，请使用更新按钮');
    const id = update ? preset!.id : uuidv4();
    const next = captureRegexPreset(regexLists(), id, name.trim());
    await saveRegexPresets([...current.filter(p => p.id !== id).map(p => ({ ...p, isSelected: false })), next]);
  });
  const applyPreset = (id: string, reapply = false) => void act(async () => {
    if (dirty && !reapply && !await confirm('当前正则开关或顺序有未保存的修改。切换预设将覆盖这些修改，继续？')) return;
    await selectRegexPreset(id);
  });
  return <InlineDrawer title="正则">
    <div className="regex_settings mt-regex-panel" aria-busy={busy}>
      <div className="flex-container mt-regex-toolbar">
        {REGEX_SCOPES.map(scope => <RegexButton key={scope} id={scope === 'global' ? 'open_regex_editor' : scope === 'preset' ? 'open_preset_editor' : 'open_scoped_editor'} icon={scope === 'global' ? 'fa-pen-to-square' : scope === 'preset' ? 'fa-sliders' : 'fa-address-card'} disabled={busy || !available(scope)} onClick={() => add(scope)}>新建{SCOPE_NAMES[scope]}</RegexButton>)}
        <RegexButton id="import_regex" icon="fa-file-import" disabled={busy} onClick={() => setImportScope('global')}>导入正则</RegexButton>
        <RegexButton id="regex_bulk_edit" icon="fa-pen-to-square" disabled={busy} onClick={() => { setBulk(!bulk); setSelected(emptySelection()); setMenu(null); }}>{bulk ? '结束批量编辑' : '批量编辑'}</RegexButton>
        <RegexButton id="open_regex_debugger" icon="fa-bug-slash" onClick={() => setDebugging(true)}>调试工具</RegexButton>
      </div>
      {bulk && <div className="mt-regex-bulk flex-container">
        <span className="mt-hint">已选择 {count} 项</span>
        <RegexButton disabled={busy} onClick={() => setSelected(count === REGEX_SCOPES.reduce((n, s) => n + lists[s].length, 0) ? emptySelection() : { global: lists.global.map(s => s.id), preset: lists.preset.map(s => s.id), character: lists.character.map(s => s.id) })}>全选 / 取消全选</RegexButton>
        <RegexButton disabled={busy || !count} onClick={() => batch('enable')}>启用</RegexButton><RegexButton disabled={busy || !count} onClick={() => batch('disable')}>禁用</RegexButton>
        {REGEX_SCOPES.map(scope => <RegexButton key={scope} disabled={busy || !available(scope) || !selectedRows.some(row => row.scope !== scope)} onClick={() => move(selected, scope)}>移至{SCOPE_NAMES[scope]}</RegexButton>)}
        <RegexButton icon="fa-file-export" disabled={!count} onClick={() => exportScripts(selectedRows.map(r => r.script), 'selected')}>导出</RegexButton>
        <RegexButton icon="fa-trash" disabled={busy || !count} onClick={() => batch('delete')}>删除</RegexButton>
      </div>}
      <hr />
      <div className="mt-regex-section" id="regex_presets_block">
        <strong>正则预设{dirty ? ' · 已修改' : ''}</strong><small>可以轻松保存并切换多组正则开关状态。</small>
        <div className="flex-container marginTop5 mt-regex-preset-controls">
          <select id="regex_presets" aria-label="正则预设" className="text_pole flex1" value={preset?.id ?? ''} disabled={busy || !presets.length} onChange={e => applyPreset(e.target.value)}>
            {!preset && <option value="">{presets.length ? '[请选择预设]' : '[没有保存的预设]'}</option>}
            {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <RegexButton id="regex_preset_create" icon="fa-file-circle-plus" title="新建正则预设" disabled={busy} onClick={() => saveSwitchPreset(false)} />
          <RegexButton id="regex_preset_update" icon="fa-save" title="更新正则预设" disabled={busy || !preset} onClick={() => saveSwitchPreset(true)} />
          <RegexButton id="regex_preset_apply" icon="fa-recycle" title="重新应用正则预设" disabled={busy || !preset} onClick={() => applyPreset(preset!.id, true)} />
          <RegexButton id="regex_preset_delete" icon="fa-trash" title="删除正则预设" disabled={busy || !preset} onClick={() => void act(async () => {
            if (await confirm(`删除正则预设「${preset!.name}」？脚本本身会保留。`)) await saveRegexPresets(regexPresets().filter(p => p.id !== preset!.id));
          })} />
        </div>
      </div>
      {REGEX_SCOPES.map(scope => <div key={scope}>
        <hr />
        <div className="mt-regex-section" id={scope === 'global' ? 'global_scripts_block' : scope === 'preset' ? 'preset_scripts_block' : 'scoped_scripts_block'}>
        <div className="flex-container alignItemsCenter"><strong className="flex1">{SCOPE_NAMES[scope]}</strong>
          {scope !== 'global' && available(scope) && <RegexToggle scope={scope} on={regexScopeAllowed(scope)} title={`允许运行${SCOPE_NAMES[scope]}`} disabled={busy} onClick={() => allow(scope, !regexScopeAllowed(scope))} />}
        </div>
        <small>{scope === 'global' ? '影响所有角色，保存在本地设定中' : scope === 'preset' ? '只影响当前预设，保存在预设中' : '只影响当前角色，保存在角色卡中'}</small>
        <div className="mt-list regex-script-container" id={scope === 'global' ? 'saved_regex_scripts' : scope === 'preset' ? 'saved_preset_scripts' : 'saved_scoped_scripts'}>
          {!lists[scope].length && <div className="mt-empty">{available(scope) ? '没有找到脚本' : scope === 'preset' ? '请先选择 AI 回复预设' : '请先选择角色'}</div>}
          {lists[scope].map((s, i) => {
            const key = `${scope}:${s.id}`;
            return <div key={s.id} className="mt-regex-row" data-regex-id={s.id}>
              <div className={`regex-script-label flex-container flexnowrap ${s.disabled ? 'disabled' : ''}`} onDragOver={e => { if (drag.current?.scope === scope) e.preventDefault(); }} onDrop={e => {
                e.preventDefault(); if (drag.current?.scope === scope) reorder(scope, drag.current.id, i); drag.current = null;
              }}>
                {bulk && <input type="checkbox" aria-label={`选择 ${s.scriptName}`} checked={selected[scope].includes(s.id)} disabled={busy} onChange={e => setSelected({ ...selected, [scope]: e.target.checked ? [...selected[scope], s.id] : selected[scope].filter(id => id !== s.id) })} />}
                <span className="drag-handle menu-handle" draggable={!busy} title="拖动排序；方向键上移或下移" tabIndex={0} onDragStart={e => { drag.current = { scope, id: s.id }; e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { drag.current = null; }} onKeyDown={e => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); if (!busy) reorder(scope, s.id, i + (e.key === 'ArrowUp' ? -1 : 1)); }
                }}>☰</span>
                <span className="regex_script_name flex1 mt-ellipsis" title={s.findRegex}>{s.scriptName || '未命名正则'}</span>
                <div className="flex-container flexnowrap">
                <RegexToggle on={!s.disabled} title={`启用 ${s.scriptName}`} disabled={busy} onClick={() => void act(() => saveRegexLists({ [scope]: regexLists()[scope].map(x => x.id === s.id ? { ...x, disabled: !x.disabled } : x) }))} />
                <RegexButton icon="fa-ellipsis" title={`更多操作 ${s.scriptName}`} disabled={busy} onClick={() => setMenu(menu === key ? null : key)} />
                <RegexButton icon="fa-pencil" title={`编辑 ${s.scriptName}`} disabled={busy} onClick={() => setEditing({ script: s, scope, existing: true })} />
                <RegexButton icon="fa-trash-can" title={`删除 ${s.scriptName}`} disabled={busy} onClick={() => void act(async () => { if (await confirm(`删除正则「${s.scriptName}」？`)) await saveRegexLists({ [scope]: regexLists()[scope].filter(x => x.id !== s.id) }); })} />
                </div>
              </div>
              {menu === key && <div className="mt-regex-row-menu flex-container">
                <RegexButton disabled={busy || i === 0} onClick={() => reorder(scope, s.id, i - 1)}>上移</RegexButton><RegexButton disabled={busy || i === lists[scope].length - 1} onClick={() => reorder(scope, s.id, i + 1)}>下移</RegexButton>
                <RegexButton disabled={busy} onClick={() => void act(() => saveRegexLists({ [scope]: [...regexLists()[scope], { ...structuredClone(s), id: uuidv4(), scriptName: `${s.scriptName}（副本）` }] }))}>复制</RegexButton>
                <RegexButton onClick={() => exportScripts(s, s.scriptName)}>导出</RegexButton>
                {REGEX_SCOPES.filter(x => x !== scope).map(target => <RegexButton key={target} disabled={busy || !available(target)} onClick={() => move({ ...emptySelection(), [scope]: [s.id] }, target)}>移至{SCOPE_NAMES[target]}</RegexButton>)}
              </div>}
            </div>;
          })}
        </div>
        </div>
      </div>)}
      {importScope && <Modal title="导入正则" onClose={() => { if (!busy) setImportScope(null); }} footer={<RegexButton disabled={busy} icon="fa-file-import" onClick={() => { const scope = importScope; setImportScope(null); importFiles(scope); }}>选择 JSON 文件</RegexButton>}>
        <label>导入到<select className="text_pole" value={importScope} onChange={e => setImportScope(e.target.value as RegexScope)}>{REGEX_SCOPES.map(scope => <option key={scope} value={scope} disabled={!available(scope)}>{SCOPE_NAMES[scope]}</option>)}</select></label>
        <small className="mt-hint">支持 SillyTavern 单个脚本或脚本数组，可同时选择多个文件；已有脚本会保留。</small>
      </Modal>}
      {editing && <RegexEditor script={editing.script} scope={editing.scope} onSave={saveEditor} onClose={() => setEditing(null)} />}
      {debugging && <RegexDebugger onClose={() => setDebugging(false)} />}
    </div>
  </InlineDrawer>;
}
