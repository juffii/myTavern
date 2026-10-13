/** Markup and control IDs follow ST-Prompt-Template/settings.html (1.17.8.1). */
import { useState } from 'react';
import { st } from '../st/state';
import { settings, setFeatures, handlePreloadWorldInfo, type Features } from '../st/ejs';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { notify } from '../store';
import { InlineDrawer, useVersion } from './kit';
import './prompt-template.css';
import { t } from '../i18n';

type Flag = { key: keyof Features; id: string; label: string; title: string; unsupported?: boolean };
const flags: Flag[][] = [
  [{ key: 'enabled', id: 'pt_enabled', label: 'Enable extension', title: 'The main switch of Prompt Template' }],
  [
    { key: 'generate_enabled', id: 'pt_generate_enabled', label: 'Process generated content', title: 'Evaluate templates in the prompt when generating' },
    { key: 'generate_loader_enabled', id: 'pt_generate_loader_enabled', label: 'Enable [GENERATE]', title: 'Inject [GENERATE:BEFORE] and [GENERATE:AFTER] lorebook entries into the prompt' },
    { key: 'inject_loader_enabled', id: 'pt_inject_loader_enabled', label: 'Enable @INJECT', title: 'Inject @INJECT lorebook entries into the prompt as separate messages, by position, role or regex match' },
  ],
  [
    { key: 'render_enabled', id: 'pt_render_enabled', label: 'Process chat messages', title: 'Evaluate templates in chat messages when rendering' },
    { key: 'render_loader_enabled', id: 'pt_render_loader_enabled', label: 'Enable [RENDER]', title: 'Inject [RENDER:BEFORE] and [RENDER:AFTER] entries into the message display; the messages sent to the model don\'t change' },
    { key: 'code_blocks_enabled', id: 'pt_code_blocks', label: 'Process <pre> code blocks in chat messages', title: 'Allow evaluating templates inside code blocks' },
    { key: 'raw_message_evaluation_enabled', id: 'pt_permanent_evaluation', label: 'Process the raw message content', title: 'The results change the raw message, so templates don\'t run again and again; recommended' },
    { key: 'filter_message_enabled', id: 'pt_filter_chat_message', label: 'Ignore chat message templates when generating', title: 'Hide template statements from chat messages before generating' },
  ],
  [
    { key: 'autosave_enabled', id: 'pt_autosave_enabled', label: 'Autosave the chat', title: 'Save the chat and variable updates as soon as templates are processed' },
    { key: 'preload_worldinfo_enabled', id: 'pt_preload_worldinfo', label: 'Preload lorebooks', title: 'Load and process lorebooks when a chat opens, to initialize variables and defines' },
    { key: 'preload_only', id: 'pt_worldinfo_preload_only', label: 'Only preload PRELOAD entries', title: 'When off, ordinary lorebook entries are preloaded too; @@dont_preload is always excluded' },
    { key: 'with_context_disabled', id: 'pt_with_context_disabled', label: 'Disable with blocks', title: 'Fixes "getvar is not defined"; when on, define may conflict with const' },
    { key: 'debug_enabled', id: 'pt_debug_enabled', label: 'Show detailed logs in the console', title: 'Show debug info on template compilation and evaluation' },
    { key: 'invert_enabled', id: 'pt_invert_enabled', label: 'Legacy compatibility', title: 'Treat disabled GENERATE / RENDER / INJECT special entries in lorebooks as enabled' },
    { key: 'compile_workers', id: 'pt_compile_workers', label: 'Compile in a Web Worker', title: 'Compile templates in a background thread; they still run in the current template context' },
    { key: 'sandbox', id: 'pt_sandbox', label: 'Isolated environment', title: 'Run templates in a separate iframe environment; a processing batch shares one, released when done' },
    { key: 'code_editor', id: 'pt_code_editor', label: 'Lorebook code editor', title: 'Edit lorebook content with Monaco, with EJS highlighting, completion and search' },
  ],
];

function Counter({ id, value, min, max, step = 1, onChange }: { id: string; value: number; min: number; max: number; step?: number; onChange: (v: number) => void }) {
  const change = (v: string) => { if (v !== '' && Number.isFinite(Number(v))) onChange(Math.max(min, Math.min(max, Math.round(Number(v))))); };
  return <div className="flex-container">
    <div className="range-block-range"><input type="range" id={id} min={min} max={max} step={step} data-for={`${id}_counter`} value={value} onChange={e => change(e.target.value)} /></div>
    <div className="range-block-counter" data-randomization-disabled="true"><input type="number" aria-label={id === 'pt_chat_depth' ? t('Max message depth to process') : t('Cache size')} id={`${id}_counter`} min={min} max={max} step={step} data-for={id} value={value} onChange={e => change(e.target.value)} /></div>
  </div>;
}

export function PromptTemplateSettings() {
  useVersion();
  const f = settings();
  const [preloading, setPreloading] = useState(false);
  const reset = async () => {
    if (await callGenericPopup(t('Restore the prompt template defaults?'), POPUP_TYPE.CONFIRM, '', { okButton: t('Restore defaults'), cancelButton: t('Cancel') }) === POPUP_RESULT.AFFIRMATIVE) setFeatures({}, true);
  };
  const preload = async () => {
    setPreloading(true);
    try { await handlePreloadWorldInfo(st.session?.file, true); notify('success', t('Lorebooks preloaded again')); }
    catch (err) { notify('error', (err as Error).message); }
    finally { setPreloading(false); }
  };
  return <div id="prompt_template_settings">
    <InlineDrawer title={<><span>{t('Prompt Template settings')}</span> <button type="button" className="notes-link mt-pt-reset" id="pt_reset" title={t('Restore defaults')} aria-label={t('Restore the Prompt Template defaults')} onClick={e => { e.stopPropagation(); void reset(); }}><i className="fa fa-rotate-left" /></button></>}>
      {flags.map((group, i) => <div key={i} className="mt-pt-group">
        {i > 0 ? <hr /> : null}
        {group.map(flag => <label key={flag.key} className={`flex-container${flag.unsupported ? ' mt-faint' : ''}`} title={t(flag.title)} htmlFor={flag.id}>
          <input type="checkbox" id={flag.id} checked={!!f[flag.key]} disabled={flag.unsupported} onChange={e => setFeatures({ [flag.key]: e.target.checked })} />
          <span>{t(flag.label)}{flag.unsupported ? ` ${t('(not ported)')}` : ''}</span>
          {flag.key !== 'enabled' && flag.key !== 'generate_enabled' && flag.key !== 'render_enabled' ? <span className="fa-solid fa-circle-question note-link-span" aria-hidden="true" /> : null}
        </label>)}
        {i === 2 ? <label title={t('Only process messages at this depth or less; -1 means no limit')} htmlFor="pt_chat_depth_counter"><span>{t('Max message depth to process')}</span><Counter id="pt_chat_depth" value={Number(f.depth_limit)} min={-1} max={100} onChange={depth_limit => setFeatures({ depth_limit })} /></label> : null}
      </div>)}
      <hr />
      <label className="flex-container" title={t('Cache compiled template functions; they are still evaluated every time')} htmlFor="pt_cache_enabled">
        <span>{t('Cache (experimental)')}</span><span className="fa-solid fa-circle-question note-link-span" aria-hidden="true" />
        <select id="pt_cache_enabled" value={f.cache_enabled} onChange={e => setFeatures({ cache_enabled: Number(e.target.value) })}><option value={0}>{t('Disabled')}</option><option value={1}>{t('Enabled')}</option><option value={2}>{t('Lorebooks only')}</option></select>
      </label>
      <label title={t('The most cached entries; 0 means no limit')} htmlFor="pt_cache_size_counter"><span>{t('Cache size')}</span><Counter id="pt_cache_size" value={Number(f.cache_size)} min={0} max={512} step={8} onChange={cache_size => setFeatures({ cache_size })} /></label>
      <label className="flex-container mt-faint" title={t('myTavern keys the cache by the full template and compile options; ST\'s hash setting is kept')} htmlFor="pt_cache_hasher"><span>{t('Cache hash function')}</span><select id="pt_cache_hasher" value={f.cache_hasher} disabled><option value="h32ToString">h32</option><option value="h64ToString">h64</option></select></label>
      <button type="button" className="menu_button menu_button_icon" id="pt_refresh_worldinfo" disabled={preloading || !st.session || !f.enabled} onClick={() => void preload()}><i className={`fa-solid ${preloading ? 'fa-spinner fa-spin' : 'fa-rotate'}`} /><span>{t('Preload lorebooks again')}</span></button>
    </InlineDrawer>
  </div>;
}
