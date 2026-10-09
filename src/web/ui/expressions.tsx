import { useEffect, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { EXPRESSION_LABELS, EXPRESSION_EMOJI, validExpression, spriteStem } from '@core/expressions';
import { expressionSettings, expressionLabels, expressionCharacter, expressionFolder, expressionOverride, saveExpressionSettings, setExpressionFolder, getExpressionState, subscribeExpressions, syncExpressions, resetExpressions, refreshExpressions, setExpression, uploadSprite, deleteSprite } from '../st/expressions';
import { extensionEnabled } from '../st/extensions';
import { useApp, notify } from '../store';
import { InlineDrawer, TextArea, useVersion } from './kit';
import { confirmPopup } from '../st/popup';
import { escapeHtml } from '../st/util';
import './expressions.css';

const useExpressions = () => useSyncExternalStore(subscribeExpressions, getExpressionState);
const emoji = (label: string) => EXPRESSION_EMOJI[EXPRESSION_LABELS.indexOf(label)] ?? '😐';
const report = (err: unknown) => notify('error', (err as Error).message, 'Character Expressions');

/** Keep the sprite outside drawers; it survives closing the extension settings. */
export function ExpressionStage() {
  const version = useVersion();
  const session = useApp(s => s.session);
  const state = useExpressions();
  useEffect(() => { void syncExpressions().catch(report); }, [version, session]);
  useEffect(() => () => resetExpressions(), []);
  const cfg = expressionSettings();
  if (!extensionEnabled('expressions') || !cfg.visible || !expressionCharacter() || (!state.sprite && cfg.fallback_expression !== '#emoji') || !state.label) return null;
  return createPortal(<div id="expression-holder" className={`mt-expression-stage mt-expression-${cfg.position}`} style={{ width: `${Math.max(120, Math.min(650, cfg.size))}px` }} data-expression={state.label} data-sprite-folder-name={state.folder} aria-label={`${expressionCharacter()?.name}：${state.label}`}>
    {state.sprite ? <img id="expression-image" src={state.sprite.path} alt={`${expressionCharacter()?.name} — ${state.label}`} data-sprite-filename={state.sprite.fileName} /> : <span className="mt-expression-emoji" role="img" aria-label={state.label}>{emoji(state.label)}</span>}
  </div>, document.body);
}

export function ExpressionSettingsPanel() {
  useVersion();
  const state = useExpressions();
  const cfg = expressionSettings();
  const character = expressionCharacter();
  const folder = expressionFolder();
  const [override, setOverride] = useState(expressionOverride());
  const [custom, setCustom] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => setOverride(expressionOverride()), [character?.avatar, folder]);
  const run = async (fn: () => Promise<unknown>) => { setBusy(true); try { await fn(); } catch (err) { report(err); } finally { setBusy(false); } };
  const save = (patch: Parameters<typeof saveExpressionSettings>[0]) => void run(() => saveExpressionSettings(patch));
  const labels = [...new Set([...expressionLabels(), ...state.sprites.map(s => s.label)])];
  const upload = (files: FileList | null, label?: string) => {
    if (!files?.length || !folder) return;
    const target = folder;
    void run(async () => {
      let added = state.sprites.some(s => s.label === label);
      for (const file of Array.from(files)) {
        const stem = label ? (cfg.allowMultiple && added ? `${label}-${crypto.randomUUID().slice(0, 8)}` : label) : undefined;
        await uploadSprite(target, file, stem); added = true;
      }
      notify('success', '表情图片已导入');
    });
  };
  const removeCustom = (label: string) => save({ custom: cfg.custom.filter(s => s !== label), ...(cfg.fallback_expression === label ? { fallback_expression: 'joy' } : {}) });
  return <InlineDrawer id="expression_settings" title="Character Expressions · 角色表情">
    <div className="mt-expression-settings">
      <label className="checkbox_label"><input type="checkbox" checked={cfg.visible} onChange={e => save({ visible: e.target.checked })} />显示角色表情</label>
      <label>表情识别来源<select className="text_pole" aria-label="表情识别来源" value={cfg.api === 2 ? 2 : 99} onChange={e => save({ api: Number(e.target.value) })}>
        <option value={99}>手动 / 脚本</option><option value={2}>主 API</option>
      </select></label>
      <small className="mt-hint">主 API 在每次角色回复完成后单独识别最新消息，会产生额外 API 用量。手动模式可点击图片或使用 /expression-set。</small>
      {cfg.api === 2 ? <label>识别提示词（{'{{labels}}'} 会替换成表情列表）<TextArea value={cfg.llmPrompt} onCommit={llmPrompt => save({ llmPrompt })} rows={3} /></label> : null}
      <label>默认 / 回退表情<select className="text_pole" aria-label="默认 / 回退表情" value={cfg.fallback_expression || '#none'} onChange={e => save({ fallback_expression: e.target.value })}>
        <option value="#none">无图片时隐藏</option><option value="#emoji">默认 Emoji</option>{labels.map(label => <option key={label} value={label}>{label}</option>)}
      </select></label>
      <div className="flex-container">
        <label>位置<select className="text_pole" aria-label="表情位置" value={cfg.position} onChange={e => save({ position: e.target.value as 'left' | 'right' })}><option value="left">聊天左侧</option><option value="right">聊天右侧</option></select></label>
        <label className="flex1">图片宽度：{cfg.size}px<input aria-label="表情图片宽度" type="range" min="120" max="650" step="10" value={cfg.size} onChange={e => save({ size: Number(e.target.value) })} /></label>
      </div>
      <label className="checkbox_label"><input type="checkbox" checked={cfg.allowMultiple} onChange={e => save({ allowMultiple: e.target.checked })} />每个表情允许多张图片</label>
      <label className="checkbox_label"><input type="checkbox" checked={cfg.rerollIfSame} onChange={e => save({ rerollIfSame: e.target.checked })} />连续出现相同表情时重新随机选择图片</label>
      <form className="flex-container" onSubmit={e => { e.preventDefault(); const label = custom.trim().toLowerCase(); if (!validExpression(label)) { report(new Error('表情名称限 1–64 个文字、数字或下划线')); return; } save({ custom: [...new Set([...cfg.custom, label])].filter(s => !EXPRESSION_LABELS.includes(s)) }); setCustom(''); }}>
        <input className="text_pole flex1" aria-label="自定义表情名称" placeholder="自定义表情名称" value={custom} onChange={e => setCustom(e.target.value)} /><button className="menu_button" disabled={busy || !custom.trim()}>添加</button>
      </form>
      {!character ? <div className="mt-hint">打开角色聊天后，即可管理与预览该角色的表情图片。</div> : <>
        <b>图片集：{folder} · {state.sprites.length} 张</b>
        <form className="flex-container" onSubmit={e => { e.preventDefault(); void run(() => setExpressionFolder(override.trim())); }}>
          <input className="text_pole flex1" aria-label="表情图片文件夹覆盖" placeholder="文件夹覆盖（留空恢复角色名）" value={override} onChange={e => setOverride(e.target.value)} /><button className="menu_button" disabled={busy}>应用</button>
        </form>
        <small className="mt-hint">支持 /costume 切换图片集。可读取 SillyTavern 的图片；编辑时保存为 myTavern 自己的副本。</small>
        <label className="mt-expression-upload">批量导入图片 / ZIP 表情包<input type="file" aria-label="导入表情图片或 ZIP" accept=".png,.jpg,.jpeg,.webp,.gif,.avif,.zip" multiple disabled={busy} onChange={e => { upload(e.target.files); e.target.value = ''; }} /></label>
        <small className="mt-hint">ZIP 中图片放在根目录，按 joy.png、joy-1.webp、joy.expressive.gif 等格式命名。</small>
        <div className="flex-container"><button type="button" className="menu_button" disabled={busy || state.busy} onClick={() => void run(refreshExpressions)}>{state.busy ? '识别中…' : '刷新 / 重新识别'}</button><span role="status">当前：{state.label || '未显示'}</span></div>
        {state.error ? <div className="mt-err" role="alert">{state.error}</div> : null}
        <input className="text_pole" aria-label="搜索表情" placeholder="搜索表情" value={query} onChange={e => setQuery(e.target.value)} />
        <div className="mt-expression-grid">{labels.filter(label => label.includes(query.toLowerCase())).map(label => {
          const sprites = state.sprites.filter(s => s.label === label);
          return <section key={label} className={`mt-expression-card ${state.label === label ? 'mt-expression-selected' : ''}`} data-label={label}>
            <button type="button" className="mt-expression-preview" title={`显示 ${label}`} aria-label={`显示 ${label}`} onClick={() => void run(() => setExpression(label))}>
              {sprites.length ? <img src={sprites[0].path} alt={label} loading="lazy" /> : <span>{emoji(label)}</span>}
            </button>
            <strong>{label}</strong>
            {cfg.custom.includes(label) ? <button type="button" className="menu_button" title="移除自定义标签（保留图片）" disabled={busy} onClick={() => removeCustom(label)}>移除标签</button> : null}
            <label className="mt-expression-upload">上传<input type="file" aria-label={`上传 ${label}`} accept=".png,.jpg,.jpeg,.webp,.gif,.avif" multiple={cfg.allowMultiple} disabled={busy} onChange={e => { upload(e.target.files, label); e.target.value = ''; }} /></label>
            {sprites.map(sprite => <div className="mt-expression-file" key={sprite.fileName}>
              <button type="button" className="menu_button" title={sprite.fileName} onClick={() => void run(() => setExpression(sprite.fileName, 'sprite'))}>{spriteStem(sprite.fileName)}</button>
              <button type="button" className="menu_button fa-solid fa-trash-can" aria-label={`删除 ${sprite.fileName}`} disabled={busy} onClick={() => { const target = folder; void run(async () => { if (await confirmPopup(`删除表情图片 ${escapeHtml(sprite.fileName)}？`)) await deleteSprite(target, sprite.fileName); }); }} />
            </div>)}
          </section>;
        })}</div>
      </>}
    </div>
  </InlineDrawer>;
}
