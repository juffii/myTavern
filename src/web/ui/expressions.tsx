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
import { t } from '../i18n';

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
  return createPortal(<div id="expression-holder" className={`mt-expression-stage mt-expression-${cfg.position}`} style={{ width: `${Math.max(120, Math.min(650, cfg.size))}px` }} data-expression={state.label} data-sprite-folder-name={state.folder} aria-label={`${expressionCharacter()?.name}: ${state.label}`}>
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
      notify('success', t('Expression images imported'));
    });
  };
  const removeCustom = (label: string) => save({ custom: cfg.custom.filter(s => s !== label), ...(cfg.fallback_expression === label ? { fallback_expression: 'joy' } : {}) });
  return <InlineDrawer id="expression_settings" title={t('Character Expressions')}>
    <div className="mt-expression-settings">
      <label className="checkbox_label"><input type="checkbox" checked={cfg.visible} onChange={e => save({ visible: e.target.checked })} />{t('Show character expressions')}</label>
      <label>{t('Classifier API')}<select className="text_pole" aria-label={t('Classifier API')} value={cfg.api === 2 ? 2 : 99} onChange={e => save({ api: Number(e.target.value) })}>
        <option value={99}>{t('Manual / scripts')}</option><option value={2}>{t('Main API')}</option>
      </select></label>
      <small className="mt-hint">{t('The main API classifies the latest message separately after each character reply, which uses extra API calls. In manual mode, click an image or use /expression-set.')}</small>
      {cfg.api === 2 ? <label>{t('Classifier prompt ({{labels}} is replaced by the list of expressions)')}<TextArea value={cfg.llmPrompt} onCommit={llmPrompt => save({ llmPrompt })} rows={3} /></label> : null}
      <label>{t('Default / fallback expression')}<select className="text_pole" aria-label={t('Default / fallback expression')} value={cfg.fallback_expression || '#none'} onChange={e => save({ fallback_expression: e.target.value })}>
        <option value="#none">{t('Hide when there is no image')}</option><option value="#emoji">{t('Default emoji')}</option>{labels.map(label => <option key={label} value={label}>{label}</option>)}
      </select></label>
      <div className="flex-container">
        <label>{t('Position')}<select className="text_pole" aria-label={t('Expression position')} value={cfg.position} onChange={e => save({ position: e.target.value as 'left' | 'right' })}><option value="left">{t('Left of the chat')}</option><option value="right">{t('Right of the chat')}</option></select></label>
        <label className="flex1">{t`Image width: ${cfg.size}px`}<input aria-label={t('Expression image width')} type="range" min="120" max="650" step="10" value={cfg.size} onChange={e => save({ size: Number(e.target.value) })} /></label>
      </div>
      <label className="checkbox_label"><input type="checkbox" checked={cfg.allowMultiple} onChange={e => save({ allowMultiple: e.target.checked })} />{t('Allow multiple images per expression')}</label>
      <label className="checkbox_label"><input type="checkbox" checked={cfg.rerollIfSame} onChange={e => save({ rerollIfSame: e.target.checked })} />{t('Reroll the image when the same expression repeats')}</label>
      <form className="flex-container" onSubmit={e => { e.preventDefault(); const label = custom.trim().toLowerCase(); if (!validExpression(label)) { report(new Error(t('Expression names are 1–64 letters, digits or underscores'))); return; } save({ custom: [...new Set([...cfg.custom, label])].filter(s => !EXPRESSION_LABELS.includes(s)) }); setCustom(''); }}>
        <input className="text_pole flex1" aria-label={t('Custom expression name')} placeholder={t('Custom expression name')} value={custom} onChange={e => setCustom(e.target.value)} /><button className="menu_button" disabled={busy || !custom.trim()}>{t('Add')}</button>
      </form>
      {!character ? <div className="mt-hint">{t('Open a character\'s chat to manage and preview its expression images.')}</div> : <>
        <b>{t`Sprite set: ${folder} · ${state.sprites.length} images`}</b>
        <form className="flex-container" onSubmit={e => { e.preventDefault(); void run(() => setExpressionFolder(override.trim())); }}>
          <input className="text_pole flex1" aria-label={t('Expression image folder override')} placeholder={t('Folder override (empty for the character name)')} value={override} onChange={e => setOverride(e.target.value)} /><button className="menu_button" disabled={busy}>{t('Apply')}</button>
        </form>
        <small className="mt-hint">{t('/costume switches the sprite set. SillyTavern\'s images can be read; edits are saved as myTavern\'s own copy.')}</small>
        <label className="mt-expression-upload">{t('Import images / ZIP sprite pack')}<input type="file" aria-label={t('Import expression images or a ZIP')} accept=".png,.jpg,.jpeg,.webp,.gif,.avif,.zip" multiple disabled={busy} onChange={e => { upload(e.target.files); e.target.value = ''; }} /></label>
        <small className="mt-hint">{t('Put the images at the root of the ZIP, named like joy.png, joy-1.webp or joy.expressive.gif.')}</small>
        <div className="flex-container"><button type="button" className="menu_button" disabled={busy || state.busy} onClick={() => void run(refreshExpressions)}>{state.busy ? t('Classifying…') : t('Refresh / classify again')}</button><span role="status">{t`Current: ${state.label || t('not shown')}`}</span></div>
        {state.error ? <div className="mt-err" role="alert">{state.error}</div> : null}
        <input className="text_pole" aria-label={t('Search expressions')} placeholder={t('Search expressions')} value={query} onChange={e => setQuery(e.target.value)} />
        <div className="mt-expression-grid">{labels.filter(label => label.includes(query.toLowerCase())).map(label => {
          const sprites = state.sprites.filter(s => s.label === label);
          return <section key={label} className={`mt-expression-card ${state.label === label ? 'mt-expression-selected' : ''}`} data-label={label}>
            <button type="button" className="mt-expression-preview" title={t`Show ${label}`} aria-label={t`Show ${label}`} onClick={() => void run(() => setExpression(label))}>
              {sprites.length ? <img src={sprites[0].path} alt={label} loading="lazy" /> : <span>{emoji(label)}</span>}
            </button>
            <strong>{label}</strong>
            {cfg.custom.includes(label) ? <button type="button" className="menu_button" title={t('Remove the custom label (images are kept)')} disabled={busy} onClick={() => removeCustom(label)}>{t('Remove label')}</button> : null}
            <label className="mt-expression-upload">{t('Upload')}<input type="file" aria-label={t`Upload ${label}`} accept=".png,.jpg,.jpeg,.webp,.gif,.avif" multiple={cfg.allowMultiple} disabled={busy} onChange={e => { upload(e.target.files, label); e.target.value = ''; }} /></label>
            {sprites.map(sprite => <div className="mt-expression-file" key={sprite.fileName}>
              <button type="button" className="menu_button" title={sprite.fileName} onClick={() => void run(() => setExpression(sprite.fileName, 'sprite'))}>{spriteStem(sprite.fileName)}</button>
              <button type="button" className="menu_button fa-solid fa-trash-can" aria-label={t`Delete ${sprite.fileName}`} disabled={busy} onClick={() => { const target = folder; void run(async () => { if (await confirmPopup(t`Delete the expression image ${escapeHtml(sprite.fileName)}?`)) await deleteSprite(target, sprite.fileName); }); }} />
            </div>)}
          </section>;
        })}</div>
      </>}
    </div>
  </InlineDrawer>;
}
