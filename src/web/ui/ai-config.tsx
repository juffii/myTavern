/**
 * Left drawer (#left-nav-panel), laid out like ST's Chat Completion settings: preset manager,
 * samplers, quick prompt edits, utility prompts, the per-preset behaviour switches and the prompt
 * manager with ST's slide-down edit / inspect forms. Labels come from ST's locale (see i18n.ts).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { debounce } from 'lodash-es';
import { getPromptOrder } from '@core/prompt/assemble';
import { lifecycleOf, setLifecycle, messageDepth, migratePromptLifecycle } from '@core/prompt/lifecycle';
import { useTokenCounts } from './token-count';
import { resolveCachePolicy, type LongCache } from '@core/context/cache-rules';
import type { Preset, PresetPrompt, PromptOrderEntry } from '@core/st/types';
import { st } from '../st/state';
import { presetNames, savePresetData, deletePresetData, loadPresetData, invalidatePreset } from '../st/data';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { download, getFileText, pickFile, uuidv4 } from '../st/util';
import { api, type Profile } from '../api';
import { t } from '../i18n';
import { activeProfile, applyLiveEdits, notify, saveSettings, selectPreset, refreshSession } from '../store';
import { Range, Select2, useVersion } from './kit';

const persistPreset = debounce(() => {
  if (st.preset && st.presetName) void savePresetData(st.presetName, st.preset).catch(err => notify('error', `${(err as Error).message}`));
}, 1500);

/** Edit the live preset and keep the open chat in sync; saved to the preset file shortly after. */
function editPreset(fn: (p: Preset) => void): void {
  if (!st.preset) return;
  fn(st.preset);
  applyLiveEdits();
  persistPreset();
}

const MARKERS = new Set(['chatHistory', 'worldInfoBefore', 'worldInfoAfter', 'charDescription', 'charPersonality', 'scenario', 'personaDescription', 'dialogueExamples']);
/** ST PromptManager.isPromptEditAllowed: these markers open the edit form (content read-only). */
const FORCE_EDIT = new Set(['charDescription', 'charPersonality', 'scenario', 'personaDescription', 'worldInfoBefore', 'worldInfoAfter']);
const FORCE_TOGGLE = new Set([...FORCE_EDIT, 'main', 'chatHistory', 'dialogueExamples']);
const OVERRIDABLE = new Set(['main', 'jailbreak']);
const SOURCES: Record<string, [string, string]> = {
  charDescription: ['Character Description', 'Character Description'],
  charPersonality: ['Character Personality', 'Character Personality'],
  scenario: ['Character Scenario', 'Character Scenario'],
  personaDescription: ['Persona Description', 'Persona Description'],
  worldInfoBefore: ['World Info (↑Char)', 'World Info (↑Char)'],
  worldInfoAfter: ['World Info (↓Char)', 'World Info (↓Char)'],
};

/** ST openai.js defaults, used by the "restore default" buttons. */
const DEFAULTS: Record<string, string> = {
  main: "Write {{char}}'s next reply in a fictional chat between {{charIfNotGroup}} and {{user}}.",
  nsfw: '',
  jailbreak: '',
  enhanceDefinitions: "If you have more knowledge of {{char}}, add to the character's lore and personality to enhance them but keep the Character Sheet's definitions absolute.",
  impersonation_prompt:
    "[Write your next reply from the point of view of {{user}}, using the chat history so far as a guideline for the writing style of {{user}}. Don't write as {{char}} or system. Don't describe actions of {{char}}.]",
  wi_format: '{0}',
  scenario_format: '{{scenario}}',
  personality_format: '{{personality}}',
  group_nudge_prompt: '[Write the next reply only as {{char}}.]',
  new_chat_prompt: '[Start a new Chat]',
  new_group_chat_prompt: '[Start a new group chat. Group members: {{group}}]',
  new_example_chat_prompt: '[Example Chat]',
  continue_nudge_prompt: '[Continue your last message without repeating its original content.]',
};
/** ST promptManagerDefaultPromptOrder, restored by "Reset current character". */
const DEFAULT_ORDER: PromptOrderEntry[] = ['main', 'worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario',
  'enhanceDefinitions', 'nsfw', 'worldInfoAfter', 'dialogueExamples', 'chatHistory', 'jailbreak'].map(identifier => ({ identifier, enabled: identifier !== 'enhanceDefinitions' }));
const DEFAULT_NAMES: Record<string, string> ={ main: 'Main Prompt', nsfw: 'Nsfw Prompt', jailbreak: 'Jailbreak Prompt', enhanceDefinitions: 'Enhance Definitions' };

const CONTEXT_LOCKED_MAX = 131072;
const CONTEXT_UNLOCKED_MAX = 2_000_000;

function orderEntry(p: Preset) {
  let o = p.prompt_order?.find(x => Number(x.character_id) === 100001) ?? p.prompt_order?.find(x => Number(x.character_id) === 100000) ?? p.prompt_order?.[0];
  if (!o) {
    p.prompt_order = [{ character_id: 100001, order: [] }];
    o = p.prompt_order[0];
  }
  return o;
}

// ---- small ST building blocks -------------------------------------------------------------------------

function Description({ children }: { children: ReactNode }) {
  return <div className="toggle-description justifyLeft">{children}</div>;
}

function ToggleBlock({ label, checked, onChange, children }: { label: ReactNode; checked: boolean; onChange: (v: boolean) => void; children?: ReactNode }) {
  return (
    <div className="range-block">
      <label className="checkbox_label widthFreeExpand">
        <input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
        <span>{label}</span>
      </label>
      {children ? <Description>{children}</Description> : null}
    </div>
  );
}

/** Textarea that keeps a local draft and commits on blur. */
function PromptArea({ value, onCommit, rows = 3, placeholder = '—', disabled }: { value: string; onCommit: (v: string) => void; rows?: number; placeholder?: string; disabled?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return <textarea className="text_pole textarea_compact autoSetHeight" rows={rows} placeholder={placeholder} value={v} disabled={disabled} onChange={e => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} />;
}

/** ST `.inline-drawer` with React-owned open state. */
export function Drawer({ header, children, className = '', headerClassName = '' }: { header: ReactNode; children: ReactNode; className?: string; headerClassName?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`inline-drawer wide100p ${className}`}>
      <div className={`inline-drawer-header mt-click-header ${headerClassName}`} onClick={() => setOpen(!open)}>
        {header}
        <div className={`fa-solid inline-drawer-icon ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
      </div>
      {open ? (
        <div className="inline-drawer-content" style={{ display: 'block' }}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

function ChoiceDrawer<T extends string | number>({ title, info, value, options, onChange }: { title: string; info: string; value: T; options: Array<{ value: T; label: string; hint?: string }>; onChange: (v: T) => void }) {
  const current = options.find(o => o.value === value)?.label ?? String(value);
  return (
    <Drawer
      className="flexFlowColumn"
      header={
        <div className="flex-container alignItemsCenter">
          <b>{title}</b>
          <span title={info} className="opacity50p fa-solid fa-circle-info"></span>
          <small className="flexBasis100p">({current})</small>
        </div>
      }
    >
      {options.map(o => (
        <label key={String(o.value)} className="checkbox_label flexWrap alignItemsCenter">
          <input type="radio" checked={o.value === value} onChange={() => onChange(o.value)} />
          <span>{o.label}</span>
          {o.hint ? <small className="flexBasis100p">{o.hint}</small> : null}
        </label>
      ))}
    </Drawer>
  );
}

// ---- prompt manager -------------------------------------------------------------------------------------

const TRIGGERS: Array<[string, string]> = [
  ['normal', 'Normal'],
  ['continue', 'Continue'],
  ['impersonate', 'Impersonate'],
  ['swipe', 'Swipe'],
  ['regenerate', 'Regenerate'],
  ['quiet', 'Quiet'],
];

/** The last prompt's text for an identifier (ST PromptManager.messages, used by tokens and Inspect). */
function lastPromptParts(id: string): import('@core/llm/types').LLMMessage[] {
  const snapshot = st.session?.lastPrompt;
  if (!snapshot) return [];
  return snapshot.result.blocks.filter(b => b.source === id
    || (b.source?.startsWith('history-entry:') && b.source.includes(`:preset:${id}:`))
    || (id === 'chatHistory' && b.source?.startsWith('chatHistory-'))
    || (id === 'dialogueExamples' && b.kind === 'examples'))
    .map(b => snapshot.messages[b.message]).filter((m): m is import('@core/llm/types').LLMMessage => !!m);
}

function PopupShell({ children }: { children: ReactNode }) {
  return createPortal(
    <div id="completion_prompt_manager_popup" className="drawer-content mt-pm-popup">
      {children}
    </div>,
    document.body,
  );
}

/** ST #completion_prompt_manager_popup_inspect: the messages a marker produced in the last prompt. */
function PromptInspector({ id, onClose }: { id: string; onClose: () => void }) {
  const parts = lastPromptParts(id);
  const counts = useTokenCounts(parts.map(message => ({ message, model: st.session?.lastPrompt?.plan.tokenizerModel })));
  return (
    <PopupShell>
      <div id="completion_prompt_manager_popup_inspect">
        <h3>{t('Inspect')}</h3>
        <div className="completion_prompt_manager_popup_entry">
          <form className="completion_prompt_manager_popup_entry_form" onSubmit={e => e.preventDefault()}>
            <div className="completion_prompt_manager_popup_entry_form_control">
              <div className="completion_prompt_manager_popup_header">
                <label>
                  <span>{t('Prompt List')}</span>
                </label>
                <a title={t('close')} className="fa-solid fa-close menu_button" onClick={onClose}></a>
              </div>
              <div className="text_muted">{t('The list of prompts associated with this marker.')}</div>
              <div id="completion_prompt_manager_popup_entry_form_inspect_list">
                {parts.map((m, i) => (
                  <Drawer key={i} className="completion_prompt_manager_prompt" header={<span>{`Name: ${m.name || (m.content.length > 32 ? m.content.slice(0, 32) + '...' : m.content)}, Role: ${m.role}, Tokens: ${counts[i] ?? '—'}`}</span>}>
                    <div style={{ whiteSpace: 'pre-wrap' }}>{m.content || 'No Content'}</div>
                  </Drawer>
                ))}
              </div>
            </div>
          </form>
        </div>
      </div>
    </PopupShell>
  );
}

/** ST #completion_prompt_manager_popup_edit. */
function PromptEditor({ prompt, onClose }: { prompt: PresetPrompt; onClose: () => void }) {
  const [draft, setDraft] = useState<PresetPrompt>({ ...migratePromptLifecycle(prompt) });
  const inChat = (draft.injection_position ?? 0) === 1;
  const source = SOURCES[prompt.identifier];
  const save = () => {
    editPreset(() => {
      // The draft may remove optional settings; keep the entry object itself.
      for (const k of Object.keys(prompt)) if (!(k in draft)) delete prompt[k];
      Object.assign(prompt, draft);
    });
    onClose();
  };
  const reset = () => {
    const id = prompt.identifier;
    if (id in DEFAULT_NAMES) setDraft({ ...draft, name: DEFAULT_NAMES[id], content: DEFAULTS[id] ?? '', ...(OVERRIDABLE.has(id) ? { forbid_overrides: false } : {}) });
    else setDraft({ ...prompt });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  const hidden = (show: boolean) => ({ visibility: show ? ('visible' as const) : ('hidden' as const) });
  return (
    <PopupShell>
      <div id="completion_prompt_manager_popup_edit">
        <h3>{t('prompt_manager_edit', 'Edit')}</h3>
        <div className="completion_prompt_manager_popup_entry">
          <form className="completion_prompt_manager_popup_entry_form" onSubmit={e => e.preventDefault()}>
            <div className="flex-container gap10px">
              <div className="completion_prompt_manager_popup_entry_form_control flex1">
                <label htmlFor="completion_prompt_manager_popup_entry_form_name">
                  <span>{t('prompt_manager_name', 'Name')}</span>
                </label>
                <input id="completion_prompt_manager_popup_entry_form_name" className="text_pole" type="text" value={draft.name ?? ''} onChange={e => setDraft({ ...draft, name: e.target.value })} />
                <div className="text_muted">{t('A name for this prompt.')}</div>
              </div>
              <div className="completion_prompt_manager_popup_entry_form_control flex1">
                <label htmlFor="completion_prompt_manager_popup_entry_form_role">
                  <span>{t('Role')}</span>
                </label>
                <select id="completion_prompt_manager_popup_entry_form_role" className="text_pole" value={draft.role ?? 'system'} onChange={e => setDraft({ ...draft, role: e.target.value as PresetPrompt['role'] })}>
                  <option value="system">{t('System')}</option>
                  <option value="user">{t('User')}</option>
                  <option value="assistant">{t('AI Assistant')}</option>
                </select>
                <div className="text_muted">{t('To whom this message will be attributed.')}</div>
              </div>
              <div className="completion_prompt_manager_popup_entry_form_control flex1">
                <label htmlFor="completion_prompt_manager_popup_entry_form_injection_trigger">
                  <span>{t('Triggers')}</span>
                </label>
                <Select2
                  id="completion_prompt_manager_popup_entry_form_injection_trigger"
                  className="text_pole"
                  placeholder={t('All types (default)')}
                  value={draft.injection_trigger ?? []}
                  options={TRIGGERS.map(([v, l]) => ({ value: v, label: t(l) }))}
                  onChange={v => setDraft(d => ({ ...d, injection_trigger: v }))}
                />
                <div className="text_muted">{t('Filter to specific generation types.')}</div>
              </div>
            </div>
            <div className="flex-container gap10px">
              <div className="completion_prompt_manager_popup_entry_form_control flex1">
                <label htmlFor="completion_prompt_manager_popup_entry_form_injection_position">
                  <span>{t('prompt_manager_position', 'Position')}</span>
                </label>
                <select id="completion_prompt_manager_popup_entry_form_injection_position" className="text_pole" value={draft.injection_position ?? 0} onChange={e => setDraft({ ...draft, injection_position: Number(e.target.value) })}>
                  <option value={0}>{t('prompt_manager_relative', 'Relative')}</option>
                  <option value={1}>{t('prompt_manager_in_chat', 'In-chat')}</option>
                </select>
                <div className="text_muted">{t('Relative (to other prompts in prompt manager) or In-chat @ Depth.')}</div>
              </div>
                  <div id="completion_prompt_manager_depth_block" className="completion_prompt_manager_popup_entry_form_control flex1" style={hidden(inChat)}>
                    <label htmlFor="completion_prompt_manager_popup_entry_form_injection_depth">
                      <span>{t('prompt_manager_depth', 'Depth')}</span>
                    </label>
                    <input id="completion_prompt_manager_popup_entry_form_injection_depth" className="text_pole" type="number" min={0} max={9999} value={draft.injection_depth ?? 4} onChange={e => setDraft({ ...draft, injection_depth: messageDepth(e.target.value) })} />
                    <div className="text_muted">按消息条数计：0 = 最后一条之后，1 = 最后一条之前；在本轮插入时确定。</div>
                  </div>
                  <div id="completion_prompt_manager_order_block" className="completion_prompt_manager_popup_entry_form_control flex1" style={hidden(inChat)}>
                    <label htmlFor="completion_prompt_manager_popup_entry_form_injection_order">
                      <span>{t('prompt_manager_order', 'Order')}</span> <i className="fas fa-info-circle" title={t('prompt_manager_order_note')}></i>
                    </label>
                    <input id="completion_prompt_manager_popup_entry_form_injection_order" className="text_pole" type="number" min={0} max={9999} value={draft.injection_order ?? 100} onChange={e => setDraft({ ...draft, injection_order: Number(e.target.value) })} />
                    <div className="text_muted">{t('Ordered from low/top to high/bottom, and at same order: Assistant, User, System.')}</div>
                  </div>
                  <div className="completion_prompt_manager_popup_entry_form_control flex1" style={hidden(inChat)}>
                    <label htmlFor="mt_prompt_lifecycle"><span>生命周期</span></label>
                    <select id="mt_prompt_lifecycle" className="text_pole" value={lifecycleOf(draft)} onChange={e => setDraft(d => {
                      const next = { ...d }; setLifecycle(next, e.target.value); return next;
                    })}>
                      <option value="turn">单轮</option>
                      <option value="persistent">持久</option>
                    </select>
                    <div className="text_muted">每轮加入一次。单轮保留至下一次用户输入；持久保留历轮内容。</div>
                  </div>
            </div>
            <div className="completion_prompt_manager_popup_entry_form_control">
              <div className="flex-container alignItemsCenter">
                <div className="flex1">
                  <label htmlFor="completion_prompt_manager_popup_entry_form_prompt">
                    <span>{t('Prompt')}</span>
                  </label>
                </div>
                <div id="completion_prompt_manager_forbid_overrides_block" style={hidden(OVERRIDABLE.has(prompt.identifier))}>
                  <label className="checkbox_label" title={t('This prompt cannot be overridden by character cards, even if overrides are preferred.')}>
                    <input type="checkbox" checked={!!draft.forbid_overrides} onChange={e => setDraft({ ...draft, forbid_overrides: e.target.checked })} />
                    <span>{t('prompt_manager_forbid_overrides', 'Forbid Overrides')}</span>
                  </label>
                </div>
              </div>
              {source ? (
                <div id="completion_prompt_manager_popup_entry_source_block">
                  <b>{t('Source:')}</b>
                  <span>&nbsp;</span>
                  <span id="completion_prompt_manager_popup_entry_source">{t(source[0], source[1])}</span>
                </div>
              ) : null}
              <textarea
                id="completion_prompt_manager_popup_entry_form_prompt"
                className="text_pole"
                placeholder={t('The prompt to be sent.')}
                disabled={!!prompt.marker}
                value={draft.content ?? ''}
                onChange={e => setDraft({ ...draft, content: e.target.value })}
              />
            </div>
            <div className="completion_prompt_manager_popup_entry_form_footer">
              <a title={t('close')} className="fa-solid fa-close menu_button" onClick={onClose}></a>
              {prompt.system_prompt ? <a title={t('reset')} className="fa-solid fa-undo menu_button" onClick={reset}></a> : null}
              <a title={t('save')} className="fa-solid fa-save menu_button" onClick={save}></a>
            </div>
          </form>
        </div>
      </div>
    </PopupShell>
  );
}

function PromptManager() {
  useVersion();
  const listRef = useRef<HTMLUListElement>(null);
  const [editing, setEditing] = useState<PresetPrompt | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [selected, setSelected] = useState('');
  const p = st.preset;
  const order = p ? getPromptOrder(p) : [];
  useEffect(() => {
    const $ = (window as any).jQuery;
    const ul = listRef.current;
    if (!$?.fn?.sortable || !ul) return;
    $(ul).sortable({
      handle: '.drag-handle',
      items: '.completion_prompt_manager_prompt_draggable',
      delay: 50,
      stop: () => {
        const ids = [...ul.querySelectorAll<HTMLElement>('li[data-pm-identifier]')].map(li => li.dataset.pmIdentifier!);
        $(ul).sortable('cancel');
        editPreset(pr => {
          const o = orderEntry(pr);
          o.order = ids.map(id => o.order.find(x => x.identifier === id)!).filter(Boolean);
        });
      },
    });
    return () => {
      try {
        $(ul).sortable('destroy');
      } catch {
        /* not initialised */
      }
    };
  }, [p]);
  const byId = new Map(p?.prompts.map(x => [x.identifier, x]));
  const orderedPrompts = order.map(o => byId.get(o.identifier)).filter((pr): pr is PresetPrompt => !!pr);
  const tokenInputs = orderedPrompts.map(pr => {
    const parts = lastPromptParts(pr.identifier);
    if (parts.length) return parts.map(message => ({ message, model: st.session?.lastPrompt?.plan.tokenizerModel }));
    return pr.marker || !pr.content ? [] : [{ message: { role: pr.role, content: pr.content }, model: undefined }];
  });
  const counts = useTokenCounts(tokenInputs.flat());
  let offset = 0;
  const promptCounts = new Map(orderedPrompts.map((pr, i) => {
    const values = counts.slice(offset, offset += tokenInputs[i].length);
    return [pr.identifier, values.some(n => n === undefined) ? undefined : values.reduce<number>((n, value) => n + value!, 0)] as const;
  }));
  const tokensOf = (pr: PresetPrompt) => promptCounts.get(pr.identifier);
  if (!p) return null;
  const enabledCounts = order.filter(o => o.enabled && byId.has(o.identifier)).map(o => tokensOf(byId.get(o.identifier)!));
  const total = enabledCounts.some(n => n === undefined) ? '—' : enabledCounts.reduce<number>((n, value) => n + value!, 0);
  const toggle = (id: string) =>
    editPreset(pr => {
      const e = orderEntry(pr).order.find(x => x.identifier === id);
      if (e) e.enabled = !e.enabled;
    });
  const detach = (id: string) => {
    setEditing(null);
    editPreset(pr => (orderEntry(pr).order = orderEntry(pr).order.filter(x => x.identifier !== id)));
  };
  const append = () => {
    if (!selected || order.some(o => o.identifier === selected)) return;
    editPreset(pr => orderEntry(pr).order.unshift({ identifier: selected, enabled: false }));
  };
  const remove = async () => {
    const pr = byId.get(selected);
    if (!pr || pr.system_prompt) return;
    if (!(await callGenericPopup(t('Are you sure you want to delete this prompt?'), POPUP_TYPE.CONFIRM))) return;
    editPreset(x => {
      x.prompts = x.prompts.filter(y => y.identifier !== pr.identifier);
      for (const o of x.prompt_order ?? []) o.order = o.order.filter(y => y.identifier !== pr.identifier);
    });
    setEditing(null);
    setSelected('');
  };
  const add = () => {
    const prompt: PresetPrompt = { identifier: uuidv4(), name: '', role: 'system', content: '', system_prompt: false, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100, forbid_overrides: false };
    editPreset(pr => {
      pr.prompts.push(prompt);
      orderEntry(pr).order.unshift({ identifier: prompt.identifier, enabled: false });
    });
    setEditing(prompt);
  };
  /** ST handleCharacterReset: the global order (dummy character 100001) back to the default; prompts are kept. */
  const resetOrder = async () => {
    if (!(await callGenericPopup(t('This will reset the prompt order for this character. You will not lose any prompts.'), POPUP_TYPE.CONFIRM))) return;
    editPreset(pr => {
      pr.prompt_order = (pr.prompt_order ?? []).filter(o => Number(o.character_id) !== 100001);
      pr.prompt_order.push({ character_id: 100001, order: structuredClone(DEFAULT_ORDER) });
    });
  };
  const exportList = () => {
    download(JSON.stringify({ version: 1, type: 'full', data: { prompts: p.prompts, prompt_order: orderEntry(p).order } }, null, 4), `${st.presetName}-prompts.json`, 'application/json');
  };
  const importList = async () => {
    const [f] = await pickFile('.json');
    if (!f) return;
    try {
      const raw = JSON.parse(await getFileText(f));
      const data = raw.data ?? raw;
      const prompts: PresetPrompt[] = data.prompts ?? [];
      if (!Array.isArray(prompts)) throw new Error('prompts');
      if (!(await callGenericPopup(t('Importing a prompt list will overwrite your current settings. Do you want to proceed?'), POPUP_TYPE.CONFIRM))) return;
      editPreset(pr => {
        for (const np of prompts) {
          const i = pr.prompts.findIndex(x => x.identifier === np.identifier);
          if (i === -1) pr.prompts.push(np);
          else pr.prompts[i] = np;
        }
        if (Array.isArray(data.prompt_order)) orderEntry(pr).order = data.prompt_order;
      });
      notify('success', t('Prompt import complete.'));
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const open = (pr: PresetPrompt) => {
    setInspecting(null);
    setEditing(pr);
  };
  const inspect = (pr: PresetPrompt) => {
    if (!lastPromptParts(pr.identifier).length) return;
    setEditing(null);
    setInspecting(pr.identifier);
  };
  return (
    <div className="range-block m-b-1">
      <div id="completion_prompt_manager">
        <div className="range-block">
          <div className="completion_prompt_manager_header">
            <div className="completion_prompt_manager_header_advanced">
              <span>{t('Prompts')}</span>
            </div>
            <div>
              <span>{t('Total Tokens:')}</span> {total}
            </div>
          </div>
          <div className="completion_prompt_manager_footer">
            <select id="completion_prompt_manager_footer_append_prompt" className="text_pole" name="append-prompt" value={selected} onChange={e => setSelected(e.target.value)}>
              <option value="" hidden></option>
              {p.prompts
                .filter(x => !x.marker)
                .map(x => (
                  <option key={x.identifier} value={x.identifier}>
                    {x.name || x.identifier}
                  </option>
                ))}
            </select>
            <a className="menu_button fa-chain fa-solid fa-fw" title={t('Insert prompt')} onClick={append}></a>
            <a className="caution menu_button fa-x fa-solid fa-fw" title={t('Delete prompt')} onClick={() => void remove()}></a>
            <a className="menu_button fa-file-import fa-solid fa-fw" id="prompt-manager-import" title={t('Import a prompt list')} onClick={() => void importList()}></a>
            <a className="menu_button fa-file-export fa-solid fa-fw" id="prompt-manager-export" title={t('Export this prompt list')} onClick={exportList}></a>
            <a className="menu_button fa-undo fa-solid fa-fw" id="prompt-manager-reset-character" title={t('Reset current character')} onClick={() => void resetOrder()}></a>
            <a className="menu_button fa-plus-square fa-solid fa-fw" title={t('New prompt')} onClick={add}></a>
          </div>
          <ul id="completion_prompt_manager_list" className="text_pole" ref={listRef}>
            <li className="completion_prompt_manager_list_head">
              <span>{t('Name')}</span>
              <span></span>
              <span className="prompt_manager_prompt_tokens">{t('prompt_manager_tokens', 'Tokens')}</span>
            </li>
            <li className="completion_prompt_manager_list_separator">
              <hr />
            </li>
            {order.map(o => {
              const raw = byId.get(o.identifier);
              if (!raw) return null;
              const pr = migratePromptLifecycle(raw);
              const marker = !!pr.marker || MARKERS.has(pr.identifier);
              const injection = pr.injection_position === 1;
              const isMarker = marker && !injection;
              const isSystem = !marker && !!pr.system_prompt && !injection && !pr.forbid_overrides;
              const isImportant = !marker && !!pr.system_prompt && !injection && !!pr.forbid_overrides;
              const isUser = !marker && !pr.system_prompt && !injection;
              const roleIcon = pr.role === 'system' && (marker || pr.system_prompt) ? '' : pr.role === 'assistant' ? 'fa-robot' : pr.role === 'user' ? 'fa-user' : '';
              const canEdit = FORCE_EDIT.has(pr.identifier) || !marker;
              const canToggle = !(marker && !FORCE_TOGGLE.has(pr.identifier));
              const tokens = tokensOf(pr);
              const name = pr.name ?? pr.identifier;
              return (
                <li
                  key={o.identifier}
                  className={`completion_prompt_manager_prompt completion_prompt_manager_prompt_draggable ${o.enabled ? '' : 'completion_prompt_manager_prompt_disabled'} ${pr.marker ? 'completion_prompt_manager_marker' : ''} ${isImportant ? 'completion_prompt_manager_important' : ''}`}
                  data-pm-identifier={o.identifier}
                >
                  <span className="drag-handle">☰</span>
                  <span className="completion_prompt_manager_prompt_name" data-pm-name={name}>
                    {isMarker ? <span className="fa-fw fa-solid fa-thumb-tack" title="Marker"></span> : null}
                    {isSystem ? <span className="fa-fw fa-solid fa-square-poll-horizontal" title="Global Prompt"></span> : null}
                    {isImportant ? <span className="fa-fw fa-solid fa-star" title="Important Prompt"></span> : null}
                    {isUser ? <span className="fa-fw fa-solid fa-asterisk" title="Preset Prompt"></span> : null}
                    {injection ? <span className="fa-fw fa-solid fa-syringe" title="In-Chat Injection"></span> : null}
                    <a title={name} className="prompt-manager-inspect-action" onClick={() => inspect(pr)}>
                      {name}
                    </a>
                    {roleIcon ? <span data-role={pr.role} className={`fa-xs fa-solid ${roleIcon}`} title={pr.role === 'user' ? 'Prompt will be sent as User' : 'Prompt will be sent as Assistant'}></span> : null}
                    {injection ? <small className="prompt-manager-injection-depth">@ {pr.injection_depth ?? 4}</small> : null}
                  </span>
                  <span>
                    <span className="prompt_manager_prompt_controls">
                      {pr.system_prompt === false || (!pr.system_prompt && !marker) ? <span title="Remove" className="prompt-manager-detach-action caution fa-solid fa-chain-broken fa-xs" onClick={() => detach(pr.identifier)}></span> : <span className="fa-solid"></span>}
                      {canEdit ? <span title="edit" className="prompt-manager-edit-action fa-solid fa-pencil fa-xs" onClick={() => open(raw)}></span> : <span className="fa-solid"></span>}
                      {canToggle ? <span className={`prompt-manager-toggle-action fa-solid ${o.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`} onClick={() => toggle(o.identifier)}></span> : <span className="fa-solid"></span>}
                    </span>
                  </span>
                  <span className="prompt_manager_prompt_tokens" data-pm-tokens={tokens || '-'}>
                    <span> </span>
                    {tokens || '-'}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      </div>
      {editing ? <PromptEditor key={editing.identifier} prompt={editing} onClose={() => setEditing(null)} /> : null}
      {inspecting ? <PromptInspector id={inspecting} onClose={() => setInspecting(null)} /> : null}
    </div>
  );
}

// ---- preset files ---------------------------------------------------------------------------------------

async function exportPreset() {
  if (!st.preset) return;
  download(JSON.stringify(st.preset, null, 4), `${st.presetName}.json`, 'application/json');
}

async function importPreset() {
  const [f] = await pickFile('.json,.settings');
  if (!f) return;
  try {
    const data = JSON.parse(await getFileText(f));
    const name = f.name.replace(/\.(json|settings)$/i, '');
    if (presetNames.includes(name) && !(await callGenericPopup(t('Preset name already exists. Overwrite?', `Preset "${name}" already exists. Overwrite?`), POPUP_TYPE.CONFIRM))) return;
    const saved = await savePresetData(name, data);
    await selectPreset(saved);
    notify('success', `${t('Preset imported')}: ${saved}`);
  } catch (err) {
    notify('error', (err as Error).message);
  }
}

async function saveNow() {
  persistPreset();
  persistPreset.flush();
  notify('success', t('Preset updated'));
}

async function saveAs() {
  if (!st.preset) return;
  const name = await callGenericPopup(t('Preset name:'), POPUP_TYPE.INPUT, st.presetName);
  if (!name || typeof name !== 'string') return;
  const saved = await savePresetData(name, structuredClone(st.preset));
  await selectPreset(saved);
}

async function renamePreset() {
  const from = st.presetName;
  const name = await callGenericPopup(t('Rename preset'), POPUP_TYPE.INPUT, from);
  if (!name || typeof name !== 'string' || name === from) return;
  const r = await api.renamePreset(from, name);
  invalidatePreset();
  const idx = presetNames.indexOf(from);
  if (idx !== -1) presetNames[idx] = r.name;
  await selectPreset(r.name);
}

async function deletePreset() {
  const name = st.presetName;
  if (!(await callGenericPopup(t('Delete the preset?'), POPUP_TYPE.CONFIRM))) return;
  await deletePresetData(name);
  await selectPreset(presetNames.find(n => n !== name) ?? 'Default');
}

async function reloadPreset() {
  invalidatePreset(st.presetName);
  await loadPresetData(st.presetName);
  await refreshSession({ reloadPreset: true });
}

function PresetHeader() {
  return (
    <div id="openai_api-presets">
      <div>
        <div className="margin0 title_restorable standoutHeader">
          <strong>
            <span>{t('openaipresets', 'Chat Completion Presets')}</span>
          </strong>
          <div className="flex-container gap3px">
            <div className="margin0 menu_button menu_button_icon" title={t('Import preset')} onClick={() => void importPreset()}>
              <i className="fa-fw fa-solid fa-file-import"></i>
            </div>
            <div className="margin0 menu_button menu_button_icon" title={t('Export preset')} onClick={() => void exportPreset()}>
              <i className="fa-fw fa-solid fa-file-export"></i>
            </div>
            <div className="margin0 menu_button menu_button_icon" title={t('Delete the preset')} onClick={() => void deletePreset()}>
              <i className="fa-fw fa-solid fa-trash-can"></i>
            </div>
          </div>
        </div>
        <div className="flex-container flexNoGap">
          <select id="settings_preset_openai" className="flex1 text_pole" value={st.presetName} onChange={e => void selectPreset(e.target.value)}>
            {presetNames.map(n => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <div className="flex-container marginLeft5 gap3px">
            <div className="menu_button menu_button_icon" title={t('Update current preset')} onClick={() => void saveNow()}>
              <i className="fa-fw fa-solid fa-save"></i>
            </div>
            <div className="menu_button menu_button_icon" title={t('Rename current preset')} onClick={() => void renamePreset()}>
              <i className="fa-fw fa-solid fa-pencil"></i>
            </div>
            <div className="menu_button menu_button_icon" title={t('Save preset as')} onClick={() => void saveAs()}>
              <i className="fa-fw fa-solid fa-file-circle-plus"></i>
            </div>
            <div className="menu_button menu_button_icon" title={t('Restore current preset')} onClick={() => void reloadPreset()}>
              <i className="fa-fw fa-solid fa-recycle"></i>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---- panel ----------------------------------------------------------------------------------------------

function UtilityPrompt({ k, label, restoreTitle = 'Restore default format', hint, p }: { k: string; label: string; restoreTitle?: string; hint: ReactNode; p: Preset }) {
  const def = DEFAULTS[k];
  return (
    <div className="range-block m-t-1">
      <div className={`range-block-title ${def !== undefined ? 'openai_restorable' : 'justifyLeft'}`}>
        <span>{t(label)}</span>
        {def !== undefined ? (
          <div title={t(restoreTitle)} className="right_menu_button" onClick={() => editPreset(pr => ((pr as any)[k] = def))}>
            <div className="fa-solid fa-clock-rotate-left"></div>
          </div>
        ) : null}
      </div>
      <Description>{hint}</Description>
      <div className="wide100p">
        <PromptArea value={String(p[k] ?? '')} onCommit={v => editPreset(pr => ((pr as any)[k] = v))} />
      </div>
    </div>
  );
}

function QuickEdit({ id, label, p }: { id: string; label: string; p: Preset }) {
  const prompt = p.prompts.find(x => x.identifier === id);
  return (
    <div className="range-block m-t-1">
      <div className="justifyLeft">{t(label)}</div>
      <div className="wide100p">
        <PromptArea rows={6} value={prompt?.content ?? ''} disabled={!prompt} onCommit={v => editPreset(() => prompt && (prompt.content = v))} />
      </div>
    </div>
  );
}

function FormatHint({ k, macro }: { k: string; macro: string }) {
  return (
    <>
      {k ? <span>{t(k)} </span> : null}
      <span>{t('scenario_format_template_part_1', 'Use')}</span> <code>{macro}</code> <span>{t('scenario_format_template_part_2', 'to mark a place where the content is inserted.')}</span>
    </>
  );
}

/** What a longer cache is on each kind of connection that can ask for one. */
const LONG_CACHE_LABELS: Record<LongCache, { label: string; hint: string }> = {
  anthropic: { label: '1 小时', hint: '默认 5 分钟；1 小时的缓存写入价为输入的 2 倍。' },
  'openrouter-anthropic': { label: '1 小时', hint: '默认 5 分钟；1 小时的缓存写入价为输入的 2 倍。' },
  openai: { label: '24 小时', hint: '最长保留 24 小时，不保证一直命中；以实际用量为准。' },
  moonshot: { label: '1 小时', hint: '默认 5 分钟；5 分钟与 1 小时档独立，写入分别计费。' },
};

/** The request's prompt cache lifetime, where the connection can set one. */
function CacheRetention({ value, profile, onChange }: { value: unknown; profile: Profile; onChange: (v: string) => void }) {
  const policy = resolveCachePolicy(profile);
  const kind = policy.settable ? policy.rule.long : null;
  const long = kind ? LONG_CACHE_LABELS[kind] : null;
  return (
    <div className="flex-container flexFlowColumn wide100p textAlignCenter marginTop10">
      <div className="flex-container oneline-dropdown">
        <label htmlFor="mt_cache_retention">
          <span>提示词缓存时长</span>
        </label>
        <select id="mt_cache_retention" value={long && value === 'long' ? 'long' : 'default'} disabled={!long} onChange={e => onChange(e.target.value)}>
          <option value="default">默认</option>
          {long ? <option value="long">{long.label}</option> : null}
        </select>
        <div className="toggle-description justifyLeft marginBot5">
          {long
            ? long.hint
            : `${policy.rule.service}：${policy.rule.note} 详情见扩展程序 → 上下文管理。`}
        </div>
      </div>
    </div>
  );
}

async function updateProfile(profile: Profile, patch: Partial<Profile>) {
  const s = st.settings!;
  await saveSettings({ profiles: s.profiles.map(x => (x.id === profile.id ? { ...x, ...patch } : x)) }, { reload: true });
}

export function AIConfigPanel() {
  useVersion();
  const p = st.preset;
  const s = st.settings!;
  const profile = activeProfile(s);
  const num = (k: keyof Preset, def: number) => Number((p?.[k] as number | undefined) ?? def);
  const set = (k: keyof Preset) => (v: unknown) => editPreset(pr => ((pr as any)[k] = v));
  const unlocked = !!p?.max_context_unlocked;
  const isClaude = profile.provider === 'anthropic';
  return (
    <div id="ai_response_configuration" className="flex-container flexNoGap">
      <div id="clickSlidersTips" className="toggle-description wide100p editable-slider-notification">
        {t('clickslidertips', 'Click slider numbers to input manually.')}
      </div>
      <div id="respective-presets-block" className="width100p">
        <PresetHeader />
      </div>
      {p ? (
        <>
          <div id="range_block_openai" className="width100p">
            <ToggleBlock label={t('Unlocked Context Size')} checked={unlocked} onChange={set('max_context_unlocked')}>
              <span>{t('Unrestricted maximum value for the context slider', "Unrestricted maximum value for the context size slider. Enable only if you know what you're doing.")}</span>
            </ToggleBlock>
            <Range label={t('Context Size (tokens)')} value={num('openai_max_context', 32000)} min={512} max={unlocked ? CONTEXT_UNLOCKED_MAX : Math.max(CONTEXT_LOCKED_MAX, num('openai_max_context', 0))} step={1} onChange={set('openai_max_context')} />
            <div className="range-block">
              <div className="range-block-title">{t('Max Response Length (tokens)')}</div>
              <div className="wide100p">
                <input type="number" className="text_pole" min={1} max={2000000} step={1} value={num('openai_max_tokens', 1024)} onChange={e => set('openai_max_tokens')(Number(e.target.value))} />
              </div>
            </div>
            <hr />
            <div className="range-block">
              <label className="checkbox_label widthFreeExpand" title={t('Enable OpenAI completion streaming')}>
                <input type="checkbox" checked={p.stream_openai !== false} onChange={e => set('stream_openai')(e.target.checked)} />
                <span>{t('Streaming')}</span>
              </label>
              <Description>
                <span>{t('Display the response bit by bit as it is generated.')}</span>
                <br />
                <span>{t('When this is off, responses will be displayed all at once when they are complete.')}</span>
              </Description>
            </div>
            <Range label={t('Temperature')} value={num('temperature', 1)} min={0} max={2} step={0.01} onChange={set('temperature')} />
            <Range label={t('Frequency Penalty')} value={num('frequency_penalty', 0)} min={-2} max={2} step={0.01} onChange={set('frequency_penalty')} />
            <Range label={t('Presence Penalty')} value={num('presence_penalty', 0)} min={-2} max={2} step={0.01} onChange={set('presence_penalty')} />
            <Range label={t('Top K')} value={num('top_k', 0)} min={0} max={500} step={1} onChange={set('top_k')} />
            <Range label={t('Top P')} value={num('top_p', 1)} min={0} max={1} step={0.01} onChange={set('top_p')} />
            <Drawer className="m-t-1" header={<b>{t('Quick Prompts Edit')}</b>}>
              <QuickEdit id="main" label="Main" p={p} />
              <QuickEdit id="nsfw" label="Auxiliary" p={p} />
              <QuickEdit id="jailbreak" label="Post-History Instructions" p={p} />
            </Drawer>
            <Drawer header={<b>{t('Utility Prompts')}</b>}>
              <UtilityPrompt k="impersonation_prompt" label="Impersonation prompt" restoreTitle="Restore default prompt" hint={t('Prompt that is used for Impersonation function')} p={p} />
              <UtilityPrompt k="wi_format" label="World Info Format Template" hint={<FormatHint k="Wraps activated World Info entries before inserting into the prompt." macro="{0}" />} p={p} />
              <UtilityPrompt k="scenario_format" label="Scenario Format Template" hint={<FormatHint k="" macro="{{scenario}}" />} p={p} />
              <UtilityPrompt k="personality_format" label="Personality Format Template" hint={<FormatHint k="" macro="{{personality}}" />} p={p} />
              <UtilityPrompt k="group_nudge_prompt" label="Group Nudge Prompt Template" hint={t('Sent at the end of the group chat history to force reply from a specific character.')} p={p} />
              <UtilityPrompt k="new_chat_prompt" label="New Chat" restoreTitle="Restore new chat prompt" hint={t('Set at the beginning of the chat history to indicate that a new chat is about to start.')} p={p} />
              <UtilityPrompt k="new_group_chat_prompt" label="New Group Chat" restoreTitle="Restore new group chat prompt" hint={t('Set at the beginning of the chat history to indicate that a new group chat is about to start.')} p={p} />
              <UtilityPrompt k="new_example_chat_prompt" label="New Example Chat" restoreTitle="Restore default prompt" hint={t('Set at the beginning of Dialogue examples to indicate that a new example chat is about to start.')} p={p} />
              <UtilityPrompt k="continue_nudge_prompt" label="Continue nudge" restoreTitle="Restore new chat prompt" hint={t('Set at the end of the chat history when the continue button is pressed.')} p={p} />
              <UtilityPrompt k="send_if_empty" label="Replace empty message" hint={t('Send this text instead of nothing when the text box is empty.')} p={p} />
            </Drawer>
            <div className="range-block">
              <div className="range-block-title justifyLeft">{t('Seed')}</div>
              <Description>{t('Set to get deterministic results. Use -1 for random seed.')}</Description>
              <div className="wide100p">
                <input type="number" className="text_pole" min={-1} max={2147483647} value={num('seed', -1)} onChange={e => set('seed')(Number(e.target.value))} />
              </div>
            </div>
          </div>
          <div id="openai_settings" className="width100p">
            <ChoiceDrawer
              title={t('Character Names Behavior')}
              info={t('Helps the model to associate messages with characters.')}
              value={Number(p.names_behavior ?? 0)}
              options={[
                { value: -1, label: t('None'), hint: t('character_names_none') },
                { value: 0, label: t('Default'), hint: t('character_names_default') },
                { value: 1, label: t('Completion Object'), hint: t('character_names_completion') },
                { value: 2, label: t('Message Content'), hint: t('Prepend character names to message contents.') },
              ]}
              onChange={set('names_behavior')}
            />
            <ChoiceDrawer
              title={t('Continue Postfix')}
              info={t('The next chunk of the continued message will be appended using this as a separator.')}
              value={typeof p.continue_postfix === 'string' ? p.continue_postfix : ' '}
              options={[
                { value: '', label: t('None') },
                { value: ' ', label: t('Space') },
                { value: '\n', label: t('Newline') },
                { value: '\n\n', label: t('Double Newline') },
              ]}
              onChange={set('continue_postfix')}
            />
            <ToggleBlock label={t('Continue prefill')} checked={!!p.continue_prefill} onChange={set('continue_prefill')}>
              {t('Continue sends the last message as assistant role instead of system message with instruction.')}
            </ToggleBlock>
            <ToggleBlock label={t('Squash system messages')} checked={!!p.squash_system_messages} onChange={set('squash_system_messages')}>
              {t('Combines consecutive system messages into one (excluding example dialogues). May improve coherence for some models.')}
            </ToggleBlock>
            <div className="range-block">
              <label className="checkbox_label flexWrap widthFreeExpand">
                <input type="checkbox" checked={(s.toolMode ?? 'native') !== 'off'} onChange={e => void saveSettings({ toolMode: e.target.checked ? 'native' : 'off' }, { reload: true })} />
                <span>{t('Enable function calling')}</span>
              </label>
              <div className="flexBasis100p toggle-description justifyLeft">
                <span>{t('enable_functions_desc_1', 'Allows using ')}</span>
                <a href="https://platform.openai.com/docs/guides/function-calling" target="_blank" rel="noreferrer">
                  {t('enable_functions_desc_2', 'function tools')}
                </a>
                . <span>{t('enable_functions_desc_3')}</span> <strong>{t('enable_functions_desc_4')}</strong>
              </div>
              <div id="tool_call_recurse_limit_block" className="range-block wide100p">
                <Range label={<small>{t('Tool Call Recurse Limit')}</small>} title={t('Maximum number of tool call recursion steps per generation.')} value={s.maxSteps} min={1} max={50} step={1} onChange={v => void saveSettings({ maxSteps: v }, { reload: true })} />
              </div>
            </div>
            <div className="range-block">
              <label className="checkbox_label widthFreeExpand" htmlFor="openai_media_inlining">
                <input id="openai_media_inlining" type="checkbox" checked={(p.media_inlining ?? p.image_inlining ?? true) !== false} onChange={e => set('media_inlining')(e.target.checked)} />
                <span>发送消息里的图片</span>
              </label>
              <div className="toggle-description justifyLeft marginBot5">
                <span>聊天消息附带的图片会一起发给模型（画廊只发当前显示的那张）。模型目录标明不能识图的模型只收到文字。</span>
              </div>
              <div className="flex-container oneline-dropdown">
                <label htmlFor="openai_inline_image_quality">图片清晰度</label>
                <select id="openai_inline_image_quality" value={String(p.inline_image_quality ?? 'auto')} onChange={e => set('inline_image_quality')(e.target.value)}>
                  <option value="auto">自动</option>
                  <option value="low">低（省 token）</option>
                  <option value="high">高</option>
                </select>
              </div>
            </div>
            <div className="range-block">
              <label className="checkbox_label widthFreeExpand">
                <input
                  type="checkbox"
                  checked={p.show_thoughts !== false && s.ui.showReasoning !== false}
                  onChange={e => {
                    set('show_thoughts')(e.target.checked);
                    void saveSettings({ ui: { ...s.ui, showReasoning: e.target.checked } });
                  }}
                />
                <span>{t('Request model reasoning')}</span>
              </label>
              <div className="toggle-description justifyLeft marginBot5">
                <span>{t('Allows the model to return its thinking process.')}</span> <strong>{t('This setting affects visibility only.')}</strong>
              </div>
            </div>
            <div className="flex-container flexFlowColumn wide100p textAlignCenter marginTop10">
              <div className="flex-container oneline-dropdown" title={t('Constrains effort on reasoning for reasoning models.')}>
                <label htmlFor="openai_reasoning_effort">
                  <span>{t('Reasoning Effort')}</span>
                </label>
                <select id="openai_reasoning_effort" value={String(p.reasoning_effort ?? 'auto')} onChange={e => set('reasoning_effort')(e.target.value)}>
                  <option value="auto">{t('openai_reasoning_effort_auto', 'Auto')}</option>
                  <option value="min">{t('openai_reasoning_effort_minimum', 'Minimum')}</option>
                  <option value="low">{t('openai_reasoning_effort_low', 'Low')}</option>
                  <option value="medium">{t('openai_reasoning_effort_medium', 'Medium')}</option>
                  <option value="high">{t('openai_reasoning_effort_high', 'High')}</option>
                  <option value="max">{t('openai_reasoning_effort_maximum', 'Maximum')}</option>
                </select>
                <div className="toggle-description justifyLeft marginBot5">
                  {isClaude
                    ? t('Allocates a portion of the response length for thinking (min: 1024 tokens, low: 10%, medium: 25%, high: 50%, max: 95%), but minimum 1024 tokens. Auto does not request thinking.')
                    : t('OpenAI-style options: low, medium, high. Minimum and maximum are aliased to low and high. Auto does not send an effort level.')}
                </div>
              </div>
            </div>
            <div className="flex-container flexFlowColumn wide100p textAlignCenter marginTop10">
              <div className="flex-container oneline-dropdown">
                <label htmlFor="openai_verbosity">
                  <span>{t('Verbosity')}</span>
                </label>
                <select id="openai_verbosity" value={String(p.verbosity ?? 'auto')} onChange={e => set('verbosity')(e.target.value)}>
                  <option value="auto">{t('openai_verbosity_auto', 'Auto')}</option>
                  <option value="low">{t('openai_verbosity_low', 'Low')}</option>
                  <option value="medium">{t('openai_verbosity_medium', 'Medium')}</option>
                  <option value="high">{t('openai_verbosity_high', 'High')}</option>
                </select>
                <div className="toggle-description justifyLeft marginBot5">{t("Constrains the verbosity of the model's response.")}</div>
              </div>
            </div>
            <CacheRetention value={p.cache_retention} profile={profile} onChange={set('cache_retention')} />
            <div className="range-block">
              <div className="wide100p">
                <div className="flex-container alignItemsCenter">
                  <span>{t('Assistant Prefill')}</span>
                </div>
                <PromptArea rows={2} placeholder={t("Start Claude's answer with...")} value={String(p.assistant_prefill ?? '')} onCommit={set('assistant_prefill')} />
              </div>
            </div>
            <PromptManager />
          </div>
        </>
      ) : null}
    </div>
  );
}
