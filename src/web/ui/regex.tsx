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
import { t } from '../i18n';

/** SillyTavern's locale keys for the scopes and placements, with their English text. */
const SCOPE_NAMES: Record<RegexScope, [string, string]> = { global: ['ext_regex_global_scripts', 'Global Scripts'], preset: ['ext_regex_preset_scripts', 'Preset Scripts'], character: ['ext_regex_scoped_scripts', 'Scoped Scripts'] };
const scopeName = (scope: RegexScope) => t(...SCOPE_NAMES[scope]);
const PLACEMENTS: Array<[number, string, string]> = [[1, 'ext_regex_user_input', 'User Input'], [2, 'ext_regex_ai_output', 'AI Output'], [3, 'Slash Commands', 'Slash Commands'], [5, 'World Info', 'World Info'], [6, 'Reasoning', 'Reasoning']];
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
    if (d.findRegex && !compiled) regexError = t('Invalid regex; check the expression and flags.');
    preview = runRegexScript({ ...d, disabled: false }, test, hooks, compiled);
  } catch (err) { regexError = (err as Error).message; }
  const save = async () => {
    if (saving) return;
    if (!d.scriptName.trim()) return setError(t('Enter a script name.'));
    if (!d.findRegex.trim()) return setError(t('Enter a find regex.'));
    if (regexError && !(Number(d.substituteRegex) > 0 && d.findRegex.includes('{{'))) return setError(regexError);
    if (!d.placement.length) return setError(t('Choose at least one placement.'));
    if ([d.minDepth, d.maxDepth].some(v => v !== null && (!Number.isInteger(v) || v < -1))) return setError(t('Depths must be empty or integers of at least -1.'));
    if (d.minDepth !== null && d.maxDepth !== null && d.maxDepth >= 0 && d.minDepth > d.maxDepth) return setError(t('Min depth can\'t be greater than max depth.'));
    setError(''); setSaving(true);
    try { if (await onSave({ ...d, scriptName: d.scriptName.trim() }, target)) onClose(); }
    finally { setSaving(false); }
  };
  const toggle = (p: number, on: boolean) => setD({ ...d, placement: on ? [...new Set([...d.placement, p])] : d.placement.filter(x => x !== p) });
  return <Modal title={t('Regex Script Editor')} wide onClose={() => { if (!saving) onClose(); }} footer={<>
    <RegexButton onClick={onClose} disabled={saving}>{t('Cancel')}</RegexButton><RegexButton onClick={() => void save()} disabled={saving}>{saving ? t('Saving…') : t('Save')}</RegexButton>
  </>}>
    <div className="flex-container flexFlowColumn mt-regex-editor">
      <label>{t('Script Name')}<input className="text_pole" value={d.scriptName} onChange={e => setD({ ...d, scriptName: e.target.value })} /></label>
      <label>{t('Save to')}<select className="text_pole" value={target} onChange={e => setTarget(e.target.value as RegexScope)}>
        {REGEX_SCOPES.map(s => <option key={s} value={s} disabled={!available(s)}>{scopeName(s)}</option>)}
      </select></label>
      <label>{t('Find Regex')}<textarea className="text_pole mt-code" rows={3} placeholder={t('/regex/flags, or a bare regex')} value={d.findRegex} onChange={e => setD({ ...d, findRegex: e.target.value })} /></label>
      <label>{t('Replace With')}<textarea className="text_pole mt-code" rows={5} value={d.replaceString} onChange={e => setD({ ...d, replaceString: e.target.value })} /></label>
      <small className="mt-hint">{t('Supports {{match}}, $0, $1 and $<group name>; leave empty to delete what matches. Macros work in the replacement.')}</small>
      <label>{t('Trim Out (one per line)')}<textarea className="text_pole" rows={2} value={d.trimStrings.join('\n')} onChange={e => setD({ ...d, trimStrings: e.target.value.split('\n').filter(Boolean) })} /></label>
      <div className="mt-regex-columns">
        <div className="flex-container flexFlowColumn"><strong>{t('ext_regex_affects', 'Affects')}</strong>
          {PLACEMENTS.map(([p, key, fallback]) => <Checkbox key={p} label={t(key, fallback)} checked={d.placement.includes(p)} onChange={v => toggle(p, v)} />)}
        </div>
        <div className="flex-container flexFlowColumn"><strong>{t('ext_regex_other_options', 'Other Options')}</strong>
          <Checkbox label={t('Disabled')} checked={d.disabled} onChange={v => setD({ ...d, disabled: v })} />
          <Checkbox label={t('Only Format Display')} checked={d.markdownOnly} onChange={v => setD({ ...d, markdownOnly: v })} />
          <Checkbox label={t('Only Format Prompt')} checked={d.promptOnly} onChange={v => setD({ ...d, promptOnly: v })} />
          <Checkbox label={t('Run On Edit')} checked={d.runOnEdit} onChange={v => setD({ ...d, runOnEdit: v })} />
        </div>
      </div>
      <small className="mt-hint">{t('With neither "Only Format" checked, the message text is changed; with both checked, it applies to both the display and the prompt sent to the model.')}</small>
      <label>{t('Macros in Find Regex')}<select className="text_pole" value={Number(d.substituteRegex)} onChange={e => setD({ ...d, substituteRegex: Number(e.target.value) })}>
        <option value={0}>{t('Don\'t substitute')}</option><option value={1}>{t('Substitute (raw)')}</option><option value={2}>{t('Substitute (escaped)')}</option>
      </select></label>
      <div className="mt-regex-columns">{(['minDepth', 'maxDepth'] as const).map(key => <label key={key}>
        {key === 'minDepth' ? t('Min Depth') : t('Max Depth')}<input className="text_pole" type="number" min={-1} step={1} value={d[key] ?? ''} onChange={e => setD({ ...d, [key]: e.target.value === '' ? null : Number(e.target.value) })} />
      </label>)}</div>
      <small className="mt-hint">{t('0 is the latest message, counting up one by one; empty or -1 means no limit. Depth limits apply to display and prompt processing.')}</small>
      <InlineDrawer title={t('Test')} open>
        <label>{t('Test text')}<textarea className="text_pole" rows={4} value={test} placeholder={t('Enter test text')} onChange={e => setTest(e.target.value)} /></label>
        <small className="mt-hint">{t('Tests the current expression directly, ignoring Disabled and placements; built-in macros use the current character and isolated variables, custom script macros stay as they are.')}</small>
        {regexError ? <div className="mt-warn" role="alert">{regexError}</div> : null}
        <label htmlFor="regex_test_output">{t('Test result')}</label><textarea id="regex_test_output" className="text_pole mt-code" rows={4} readOnly value={preview} />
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
      let reason = !regexScopeAllowed(scope) ? t('This scope is not allowed to run') : excluded.includes(`${scope}:${script.id}`) ? t('Excluded from this test') : regexSkipReason(script, placement, opts);
      if (reason) reason = t(reason);
      const before = text;
      try {
        if (!reason && !script.findRegex) reason = t('The find regex is empty');
        const compiled = reason ? null : findRegexFor(script, hooks);
        if (!reason && !compiled) reason = t('Invalid regex');
        if (!reason) text = runRegexScript(script, text, hooks, compiled);
      } catch (err) { reason = t`Error while running: ${(err as Error).message}`; }
      trace.push({ scope, script, before, after: text, reason });
    }
    setSteps(trace); setOutput(text);
  };
  return <Modal title={t('Regex debugger')} wide onClose={onClose} footer={<RegexButton icon="fa-play" onClick={run}>{t('ext_regex_debugger_run_test', 'Run test')}</RegexButton>}>
    <div className="flex-container flexFlowColumn mt-regex-debugger">
      <div className="mt-regex-columns">
        <label>{t('ext_regex_affects', 'Affects')}<select className="text_pole" value={placement} onChange={e => setPlacement(Number(e.target.value))}>{PLACEMENTS.map(([p, key, label]) => <option key={p} value={p}>{t(key, label)}</option>)}</select></label>
        <label>{t('Stage')}<select className="text_pole" value={stage} onChange={e => setStage(e.target.value)}><option value="markdown">{t('Alter Chat Display')}</option><option value="prompt">{t('Alter Outgoing Prompt')}</option><option value="raw">{t('Message text')}</option></select></label>
      </div>
      <label>{t('Message depth')}<input className="text_pole" type="number" min={-1} step={1} value={depth} onChange={e => setDepth(e.target.value)} /></label>
      <Checkbox label={t('Simulate editing a message')} checked={edit} onChange={setEdit} />
      <label>{t('Input text')}<textarea className="text_pole mt-code" rows={5} value={input} onChange={e => setInput(e.target.value)} /></label>
      <details><summary>{t('Scripts in this test (global → preset → scoped)')}</summary>
        {REGEX_SCOPES.map(scope => <div key={scope}><strong>{scopeName(scope)}</strong>{lists[scope].map(s => {
          const key = `${scope}:${s.id}`;
          return <Checkbox key={key} label={`${s.scriptName}${s.disabled ? ` ${t('(disabled)')}` : ''}`} checked={!excluded.includes(key)} onChange={v => setExcluded(v ? excluded.filter(x => x !== key) : [...excluded, key])} />;
        })}</div>)}
      </details>
      <small className="mt-hint">{t('Runs in the saved order with the scope switches; unchecking only affects this test. Built-in macros use isolated variables, custom script macros stay as they are.')}</small>
      {steps && <>
        <strong>{t`Steps · ${steps.filter(s => !s.reason).length} ran, ${steps.filter(s => s.before !== s.after).length} changed the text`}</strong>
        {steps.map((step, i) => <details className="mt-regex-step" key={`${step.scope}:${step.script.id}`}>
          <summary>{i + 1}. [{scopeName(step.scope)}] {step.script.scriptName} — {step.reason ?? (step.before === step.after ? t('text unchanged') : t('text changed'))}</summary>
          <strong>{t('Before')}</strong><pre className="mt-pre">{step.before}</pre><strong>{t('After')}</strong><pre className="mt-pre">{step.after}</pre>
        </details>)}
        {!steps.length && <small className="mt-faint">{t('No scripts found')}</small>}
        <label htmlFor="regex_debugger_final_output">{t('Final result')}</label><textarea id="regex_debugger_final_output" className="text_pole mt-code" rows={6} readOnly value={output} />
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
    catch (err) { notify('error', t`Regex operation failed: ${(err as Error).message}`); return false; }
    finally { locked.current = false; setBusy(false); }
  };
  const add = (scope: RegexScope) => setEditing({ scope, existing: false, script: normalizeRegexScript({ id: uuidv4(), scriptName: t('New regex'), placement: [2] }) });
  const saveEditor = (script: RegexScript, target: RegexScope) => act(async () => {
    if (!editing) return;
    const current = regexLists();
    const source = editing.scope;
    if (editing.existing && !current[source].some(s => s.id === editing.script.id)) throw new Error(t('The original script was deleted; open the editor again'));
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
    if (!available(target)) throw new Error(t('The import target is not available'));
    const current = regexLists();
    const next = [...current[target]];
    const used = REGEX_SCOPES.flatMap(scope => current[scope].map(s => s.id));
    let imported = 0;
    for (const file of files) {
      try {
        const incoming = importRegexScripts(JSON.parse(await getFileText(file)), used);
        next.push(...incoming); used.push(...incoming.map(s => s.id)); imported += incoming.length;
      } catch (err) { notify('error', t`Could not import ${file.name}: ${(err as Error).message}`); }
    }
    if (imported) { await saveRegexLists({ [target]: next }); notify('success', t`Imported ${imported} regex scripts`); }
  });
  const reorder = (scope: RegexScope, id: string, to: number) => void act(async () => {
    const next = [...regexLists()[scope]];
    const from = next.findIndex(s => s.id === id);
    if (from < 0 || to < 0 || to >= next.length || from === to) return;
    next.splice(to, 0, next.splice(from, 1)[0]);
    await saveRegexLists({ [scope]: next });
  });
  const move = (selection: Record<RegexScope, string[]>, target: RegexScope) => void act(async () => {
    if (!available(target)) throw new Error(t('The move target is not available'));
    const current = regexLists();
    const next = moveRegexScripts(current, selection, target);
    const changed = Object.fromEntries(REGEX_SCOPES.filter(scope => scope === target || selection[scope].length).map(scope => [scope, next[scope]]));
    await saveRegexLists(changed, target); setSelected(emptySelection()); setMenu(null);
  });
  const batch = (action: 'enable' | 'disable' | 'delete') => void act(async () => {
    if (!count) return;
    if (action === 'delete' && !await confirm(t`Delete the ${count} selected regex scripts?`)) return;
    const current = regexLists();
    const changes: Partial<RegexLists> = {};
    for (const scope of REGEX_SCOPES) if (selected[scope].length) {
      changes[scope] = action === 'delete' ? current[scope].filter(s => !selected[scope].includes(s.id)) : current[scope].map(s => selected[scope].includes(s.id) ? { ...s, disabled: action === 'disable' } : s);
    }
    await saveRegexLists(changes);
    if (action === 'delete') setSelected(emptySelection());
  });
  const saveSwitchPreset = (update: boolean) => void act(async () => {
    const name = update ? preset?.name : await callGenericPopup(t('Enter a name for the new regex preset'), POPUP_TYPE.INPUT, '');
    if (typeof name !== 'string' || !name.trim()) return;
    const current = regexPresets();
    if (!update && current.some(p => p.name === name.trim())) throw new Error(t('A preset with that name exists; use the update button'));
    const id = update ? preset!.id : uuidv4();
    const next = captureRegexPreset(regexLists(), id, name.trim());
    await saveRegexPresets([...current.filter(p => p.id !== id).map(p => ({ ...p, isSelected: false })), next]);
  });
  const applyPreset = (id: string, reapply = false) => void act(async () => {
    if (dirty && !reapply && !await confirm(t('The regex switches or order have unsaved changes. Switching presets overwrites them. Continue?'))) return;
    await selectRegexPreset(id);
  });
  return <InlineDrawer title={t('ext_regex_title', 'Regex')}>
    <div className="regex_settings mt-regex-panel" aria-busy={busy}>
      <div className="flex-container mt-regex-toolbar">
        {REGEX_SCOPES.map(scope => <RegexButton key={scope} id={scope === 'global' ? 'open_regex_editor' : scope === 'preset' ? 'open_preset_editor' : 'open_scoped_editor'} icon={scope === 'global' ? 'fa-pen-to-square' : scope === 'preset' ? 'fa-sliders' : 'fa-address-card'} disabled={busy || !available(scope)} onClick={() => add(scope)}>{t`New ${scopeName(scope)}`}</RegexButton>)}
        <RegexButton id="import_regex" icon="fa-file-import" disabled={busy} onClick={() => setImportScope('global')}>{t('ext_regex_import_script', 'Import')}</RegexButton>
        <RegexButton id="regex_bulk_edit" icon="fa-pen-to-square" disabled={busy} onClick={() => { setBulk(!bulk); setSelected(emptySelection()); setMenu(null); }}>{bulk ? t('Finish Bulk Edit') : t('Bulk Edit')}</RegexButton>
        <RegexButton id="open_regex_debugger" icon="fa-bug-slash" onClick={() => setDebugging(true)}>{t('ext_regex_debugger', 'Debugger')}</RegexButton>
      </div>
      {bulk && <div className="mt-regex-bulk flex-container">
        <span className="mt-hint">{t`${count} selected`}</span>
        <RegexButton disabled={busy} onClick={() => setSelected(count === REGEX_SCOPES.reduce((n, s) => n + lists[s].length, 0) ? emptySelection() : { global: lists.global.map(s => s.id), preset: lists.preset.map(s => s.id), character: lists.character.map(s => s.id) })}>{t('Select all / none')}</RegexButton>
        <RegexButton disabled={busy || !count} onClick={() => batch('enable')}>{t('Enable')}</RegexButton><RegexButton disabled={busy || !count} onClick={() => batch('disable')}>{t('Disable')}</RegexButton>
        {REGEX_SCOPES.map(scope => <RegexButton key={scope} disabled={busy || !available(scope) || !selectedRows.some(row => row.scope !== scope)} onClick={() => move(selected, scope)}>{t`Move to ${scopeName(scope)}`}</RegexButton>)}
        <RegexButton icon="fa-file-export" disabled={!count} onClick={() => exportScripts(selectedRows.map(r => r.script), 'selected')}>{t('Export')}</RegexButton>
        <RegexButton icon="fa-trash" disabled={busy || !count} onClick={() => batch('delete')}>{t('Delete')}</RegexButton>
      </div>}
      <hr />
      <div className="mt-regex-section" id="regex_presets_block">
        <strong>{t('ext_regex_presets', 'Regex Presets')}{dirty ? ` · ${t('Modified')}` : ''}</strong><small>{t('ext_regex_presets_desc', 'Save and switch between groups of enabled regex scripts.')}</small>
        <div className="flex-container marginTop5 mt-regex-preset-controls">
          <select id="regex_presets" aria-label={t('ext_regex_presets', 'Regex Presets')} className="text_pole flex1" value={preset?.id ?? ''} disabled={busy || !presets.length} onChange={e => applyPreset(e.target.value)}>
            {!preset && <option value="">{presets.length ? t('[Select a preset]') : t('[No presets saved]')}</option>}
            {presets.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <RegexButton id="regex_preset_create" icon="fa-file-circle-plus" title={t('New regex preset')} disabled={busy} onClick={() => saveSwitchPreset(false)} />
          <RegexButton id="regex_preset_update" icon="fa-save" title={t('Update regex preset')} disabled={busy || !preset} onClick={() => saveSwitchPreset(true)} />
          <RegexButton id="regex_preset_apply" icon="fa-recycle" title={t('Reapply regex preset')} disabled={busy || !preset} onClick={() => applyPreset(preset!.id, true)} />
          <RegexButton id="regex_preset_delete" icon="fa-trash" title={t('Delete regex preset')} disabled={busy || !preset} onClick={() => void act(async () => {
            if (await confirm(t`Delete the regex preset "${preset!.name}"? The scripts themselves are kept.`)) await saveRegexPresets(regexPresets().filter(p => p.id !== preset!.id));
          })} />
        </div>
      </div>
      {REGEX_SCOPES.map(scope => <div key={scope}>
        <hr />
        <div className="mt-regex-section" id={scope === 'global' ? 'global_scripts_block' : scope === 'preset' ? 'preset_scripts_block' : 'scoped_scripts_block'}>
        <div className="flex-container alignItemsCenter"><strong className="flex1">{scopeName(scope)}</strong>
          {scope !== 'global' && available(scope) && <RegexToggle scope={scope} on={regexScopeAllowed(scope)} title={t`Allow ${scopeName(scope)} to run`} disabled={busy} onClick={() => allow(scope, !regexScopeAllowed(scope))} />}
        </div>
        <small>{scope === 'global' ? t('ext_regex_global_scripts_desc', 'Available for all characters. Saved to local settings.') : scope === 'preset' ? t('ext_regex_preset_scripts_desc', 'Only available for this preset. Saved to the preset data.') : t('ext_regex_scoped_scripts_desc', 'Only available for this character. Saved to the card data.')}</small>
        <div className="mt-list regex-script-container" id={scope === 'global' ? 'saved_regex_scripts' : scope === 'preset' ? 'saved_preset_scripts' : 'saved_scoped_scripts'}>
          {!lists[scope].length && <div className="mt-empty">{available(scope) ? t('No scripts found') : scope === 'preset' ? t('Select an AI response preset first') : t('Select a character first')}</div>}
          {lists[scope].map((s, i) => {
            const key = `${scope}:${s.id}`;
            return <div key={s.id} className="mt-regex-row" data-regex-id={s.id}>
              <div className={`regex-script-label flex-container flexnowrap ${s.disabled ? 'disabled' : ''}`} onDragOver={e => { if (drag.current?.scope === scope) e.preventDefault(); }} onDrop={e => {
                e.preventDefault(); if (drag.current?.scope === scope) reorder(scope, drag.current.id, i); drag.current = null;
              }}>
                {bulk && <input type="checkbox" aria-label={t`Select ${s.scriptName}`} checked={selected[scope].includes(s.id)} disabled={busy} onChange={e => setSelected({ ...selected, [scope]: e.target.checked ? [...selected[scope], s.id] : selected[scope].filter(id => id !== s.id) })} />}
                <span className="drag-handle menu-handle" draggable={!busy} title={t('Drag to reorder; arrow keys move up or down')} tabIndex={0} onDragStart={e => { drag.current = { scope, id: s.id }; e.dataTransfer.setData('text/plain', key); e.dataTransfer.effectAllowed = 'move'; }} onDragEnd={() => { drag.current = null; }} onKeyDown={e => {
                  if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); if (!busy) reorder(scope, s.id, i + (e.key === 'ArrowUp' ? -1 : 1)); }
                }}>☰</span>
                <span className="regex_script_name flex1 mt-ellipsis" title={s.findRegex}>{s.scriptName || t('Untitled regex')}</span>
                <div className="flex-container flexnowrap">
                <RegexToggle on={!s.disabled} title={t`Enable ${s.scriptName}`} disabled={busy} onClick={() => void act(() => saveRegexLists({ [scope]: regexLists()[scope].map(x => x.id === s.id ? { ...x, disabled: !x.disabled } : x) }))} />
                <RegexButton icon="fa-ellipsis" title={t`More actions for ${s.scriptName}`} disabled={busy} onClick={() => setMenu(menu === key ? null : key)} />
                <RegexButton icon="fa-pencil" title={t`Edit ${s.scriptName}`} disabled={busy} onClick={() => setEditing({ script: s, scope, existing: true })} />
                <RegexButton icon="fa-trash-can" title={t`Delete ${s.scriptName}`} disabled={busy} onClick={() => void act(async () => { if (await confirm(t`Delete the regex "${s.scriptName}"?`)) await saveRegexLists({ [scope]: regexLists()[scope].filter(x => x.id !== s.id) }); })} />
                </div>
              </div>
              {menu === key && <div className="mt-regex-row-menu flex-container">
                <RegexButton disabled={busy || i === 0} onClick={() => reorder(scope, s.id, i - 1)}>{t('Move up')}</RegexButton><RegexButton disabled={busy || i === lists[scope].length - 1} onClick={() => reorder(scope, s.id, i + 1)}>{t('Move down')}</RegexButton>
                <RegexButton disabled={busy} onClick={() => void act(() => saveRegexLists({ [scope]: [...regexLists()[scope], { ...structuredClone(s), id: uuidv4(), scriptName: t`${s.scriptName} (copy)` }] }))}>{t('Duplicate')}</RegexButton>
                <RegexButton onClick={() => exportScripts(s, s.scriptName)}>{t('Export')}</RegexButton>
                {REGEX_SCOPES.filter(x => x !== scope).map(target => <RegexButton key={target} disabled={busy || !available(target)} onClick={() => move({ ...emptySelection(), [scope]: [s.id] }, target)}>{t`Move to ${scopeName(target)}`}</RegexButton>)}
              </div>}
            </div>;
          })}
        </div>
        </div>
      </div>)}
      {importScope && <Modal title={t('ext_regex_import_script', 'Import')} onClose={() => { if (!busy) setImportScope(null); }} footer={<RegexButton disabled={busy} icon="fa-file-import" onClick={() => { const scope = importScope; setImportScope(null); importFiles(scope); }}>{t('Choose JSON files')}</RegexButton>}>
        <label>{t('Import to')}<select className="text_pole" value={importScope} onChange={e => setImportScope(e.target.value as RegexScope)}>{REGEX_SCOPES.map(scope => <option key={scope} value={scope} disabled={!available(scope)}>{scopeName(scope)}</option>)}</select></label>
        <small className="mt-hint">{t('Accepts a single SillyTavern script or an array of scripts, from several files at once; existing scripts are kept.')}</small>
      </Modal>}
      {editing && <RegexEditor script={editing.script} scope={editing.scope} onSave={saveEditor} onClose={() => setEditing(null)} />}
      {debugging && <RegexDebugger onClose={() => setDebugging(false)} />}
    </div>
  </InlineDrawer>;
}
