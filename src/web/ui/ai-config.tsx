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
import { presetNames, savePresetData, deletePresetData, loadPresetData, invalidatePreset, movePresetObject } from '../st/data';
import { eventSource, event_types } from '../st/bus';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { download, getFileText, pickFile, uuidv4 } from '../st/util';
import { api, type OpenRouterModel, type Profile } from '../api';
import { DEFAULT_BIAS_PRESET, DEFAULT_BIAS_PRESETS, TOOL_REASONING_MODES, sourceOf, type BiasEntry } from '@core/llm/connections';
import { t } from '../i18n';
import { activeProfile, applyLiveEdits, notify, saveSettings, selectPreset, refreshSession } from '../store';
import { Range, Select2, useVersion } from './kit';
import { StepLimit } from './agent';
import { NO_PICK, pickRow, placeEntries, placeEntry, sameOrder, slotBelow, stepEntries, unpick, type RowPick } from './prompt-order';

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
                    <div className="text_muted">{t('Counted in messages: 0 = after the last one, 1 = before the last one; fixed when inserted in a turn.')}</div>
                  </div>
                  <div id="completion_prompt_manager_order_block" className="completion_prompt_manager_popup_entry_form_control flex1" style={hidden(inChat)}>
                    <label htmlFor="completion_prompt_manager_popup_entry_form_injection_order">
                      <span>{t('Order')}</span> <i className="fas fa-info-circle" title={t('prompt_manager_order_note')}></i>
                    </label>
                    <input id="completion_prompt_manager_popup_entry_form_injection_order" className="text_pole" type="number" min={0} max={9999} value={draft.injection_order ?? 100} onChange={e => setDraft({ ...draft, injection_order: Number(e.target.value) })} />
                    <div className="text_muted">{t('Ordered from low/top to high/bottom, and at same order: Assistant, User, System.')}</div>
                  </div>
                  <div className="completion_prompt_manager_popup_entry_form_control flex1" style={hidden(inChat)}>
                    <label htmlFor="mt_prompt_lifecycle"><span>{t('Lifespan')}</span></label>
                    <select id="mt_prompt_lifecycle" className="text_pole" value={lifecycleOf(draft)} onChange={e => setDraft(d => {
                      const next = { ...d }; setLifecycle(next, e.target.value); return next;
                    })}>
                      <option value="turn">{t('Single turn')}</option>
                      <option value="persistent">{t('Persistent')}</option>
                    </select>
                    <div className="text_muted">{t('Added once per turn. Single turn keeps it until the next user input; persistent keeps every turn\'s copy.')}</div>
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
              <span className="flex1"></span>
              {prompt.system_prompt ? <a title={t('reset')} className="fa-solid fa-undo menu_button" onClick={reset}></a> : null}
              <a title={t('save')} className="fa-solid fa-save menu_button" onClick={save}></a>
            </div>
          </form>
        </div>
      </div>
    </PopupShell>
  );
}

/** The nearest scrolling ancestor, scrolled while a row is dragged near its edge. */
function scrollParent(el: HTMLElement | null): HTMLElement | null {
  for (let n = el?.parentElement; n; n = n.parentElement) {
    const overflow = getComputedStyle(n).overflowY;
    if ((overflow === 'auto' || overflow === 'scroll') && n.scrollHeight > n.clientHeight) return n;
  }
  return null;
}

const within = (el: HTMLElement | null, x: number, y: number) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
};

/** The row of `ul` dragged rows land before (null: the end), skipping the dragged rows themselves. */
function slotAt(ul: HTMLElement | null, y: number, dragged: string[]): string | null {
  for (const li of ul?.querySelectorAll<HTMLElement>(':scope > li[data-pm-row]') ?? []) {
    if (dragged.includes(li.dataset.pmRow!)) continue;
    const r = li.getBoundingClientRect();
    if (y < r.top + r.height / 2) return li.dataset.pmRow!;
  }
  return null;
}

/** ST PromptManager's per-entry flags: icon, edit / toggle permission, and whether it can be deleted. */
function promptKind(pr: PresetPrompt) {
  const marker = !!pr.marker || MARKERS.has(pr.identifier);
  const injection = pr.injection_position === 1;
  return {
    marker,
    injection,
    isMarker: marker && !injection,
    isSystem: !marker && !!pr.system_prompt && !injection && !pr.forbid_overrides,
    isImportant: !marker && !!pr.system_prompt && !injection && !!pr.forbid_overrides,
    isUser: !marker && !pr.system_prompt && !injection,
    canEdit: FORCE_EDIT.has(pr.identifier) || !marker,
    canToggle: !(marker && !FORCE_TOGGLE.has(pr.identifier)),
    /** ST isPromptDeletionAllowed: system prompts and markers stay in the preset. */
    deletable: !marker && !pr.system_prompt,
  };
}

/** ST's prompt name cell; clicking the name inspects what the prompt produced last time. */
function PromptName({ pr, onInspect }: { pr: PresetPrompt; onInspect?: () => void }) {
  const kind = promptKind(pr);
  const roleIcon = pr.role === 'system' && (kind.marker || pr.system_prompt) ? '' : pr.role === 'assistant' ? 'fa-robot' : pr.role === 'user' ? 'fa-user' : '';
  const name = pr.name || pr.identifier;
  return (
    <span className="completion_prompt_manager_prompt_name" data-pm-name={name}>
      {kind.isMarker ? <span className="fa-fw fa-solid fa-thumb-tack" title="Marker"></span> : null}
      {kind.isSystem ? <span className="fa-fw fa-solid fa-square-poll-horizontal" title="Global Prompt"></span> : null}
      {kind.isImportant ? <span className="fa-fw fa-solid fa-star" title="Important Prompt"></span> : null}
      {kind.isUser ? <span className="fa-fw fa-solid fa-asterisk" title="Preset Prompt"></span> : null}
      {kind.injection ? <span className="fa-fw fa-solid fa-syringe" title="In-Chat Injection"></span> : null}
      <a title={name} className="prompt-manager-inspect-action" onClick={onInspect}>
        {name}
      </a>
      {roleIcon ? <span data-role={pr.role} className={`fa-xs fa-solid ${roleIcon}`} title={pr.role === 'user' ? 'Prompt will be sent as User' : 'Prompt will be sent as Assistant'}></span> : null}
      {kind.injection ? <small className="prompt-manager-injection-depth">@ {pr.injection_depth ?? 4}</small> : null}
    </span>
  );
}

/** `order`: the prompt order (ST's list); `pool`: the preset's prompts that are not in it. */
type PromptList = 'order' | 'pool';
/**
 * A row being dragged with the rows it carries (`ids`, in list order: the selection when the row is in it). It follows
 * the pointer and a gap opens where they land (`before`; undefined: the collapsed pool).
 */
type PromptDrag = { id: string; ids: string[]; from: PromptList; to: PromptList; before?: string | null; height: number };
/** A pressed handle; once it moves, a copy of the row (`ghost`, on <body> so no scroll box clips it) follows the pointer. */
type PromptPress = { id: string; ids: string[]; from: PromptList; x: number; y: number; dx: number; dy: number; ghost: HTMLElement | null };
/** How a click picks rows: Shift picks a range, Ctrl / ⌘ adds or drops one. */
const pickMode = (e: React.MouseEvent) => (e.shiftKey ? 'range' : e.ctrlKey || e.metaKey ? 'toggle' : 'only');

/**
 * ST's prompt manager: the prompt order of the active (global, 100001) character. The header, toolbar and the
 * preset's unused prompts stay pinned at the top while the order scrolls. Rows drag by the handle like ST's sortable
 * list, also between the two lists (into the order = insert, out of it = remove). Ctrl / Shift + click select several
 * rows of a list, which then drag and step together. The row selected last is where New / Duplicate / Insert land
 * (right below).
 */
function PromptManager() {
  useVersion();
  const listRef = useRef<HTMLUListElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const poolRef = useRef<HTMLDivElement>(null);
  const poolToggleRef = useRef<HTMLDivElement>(null);
  const poolListRef = useRef<HTMLUListElement>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const press = useRef<PromptPress | null>(null);
  const dragRef = useRef<PromptDrag | null>(null);
  const refocus = useRef<string | null>(null);
  const [editing, setEditing] = useState<PresetPrompt | null>(null);
  const [inspecting, setInspecting] = useState<string | null>(null);
  const [pick, setPick] = useState<RowPick>(NO_PICK);
  /** Selected unused prompts; kept apart so picking them does not move where New / Insert land in the order. */
  const [poolPick, setPoolPick] = useState<RowPick>(NO_PICK);
  const [drag, setDragState] = useState<PromptDrag | null>(null);
  const [showPool, setShowPool] = useState(false);
  const setDrag = (next: PromptDrag | null) => {
    dragRef.current = next;
    setDragState(next);
  };
  /** Keeps the dragged row's copy under the pointer. */
  const placeHelper = () => {
    const pr = press.current;
    if (!pr?.ghost) return;
    pr.ghost.style.left = `${pointer.current.x - pr.dx}px`;
    pr.ghost.style.top = `${pointer.current.y - pr.dy}px`;
  };
  /** Moves the gap to the list and slot under the pointer; off both lists it stays where it was. */
  const retarget = () => {
    const d = dragRef.current;
    if (!d) return;
    const { x, y } = pointer.current;
    const overPool = within(poolRef.current, x, y) || within(poolToggleRef.current, x, y);
    const to: PromptList = overPool ? 'pool' : 'order';
    const ul = to === 'order' ? listRef.current : poolListRef.current;
    const before = ul ? slotAt(ul, y, d.ids) : undefined;
    if (to !== d.to || before !== d.before) setDrag({ ...d, to, before });
  };
  const dragging = !!drag;
  useEffect(() => {
    if (!dragging) return;
    const scroller = scrollParent(listRef.current);
    let frame = 0;
    const tick = () => {
      if (scroller) {
        const box = scroller.getBoundingClientRect();
        // Scrolls up just below the pinned top bar; over it the pointer is aiming at the unused prompts
        const top = Math.max(box.top, topRef.current?.getBoundingClientRect().bottom ?? box.top);
        const { y } = pointer.current;
        const dy = y >= top && y < top + 40 ? y - top - 40 : y > box.bottom - 40 ? y - box.bottom + 40 : 0;
        if (dy) {
          scroller.scrollTop += Math.max(-16, Math.min(16, dy / 2));
          placeHelper();
          retarget();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [dragging]);
  useEffect(() => {
    const id = refocus.current;
    refocus.current = null;
    if (id) listRef.current?.querySelector<HTMLElement>(`li[data-pm-identifier="${CSS.escape(id)}"]`)?.focus();
  });
  const p = st.preset;
  const order = p ? getPromptOrder(p) : [];
  // a preset file that is not quite one (no prompt list) still opens: it just has no prompts yet
  const prompts = p?.prompts ?? [];
  const byId = new Map(prompts.map(x => [x.identifier, x]));
  const rows = order.filter(o => byId.has(o.identifier));
  const visible = rows.map(o => o.identifier);
  const orderedPrompts = rows.map(o => byId.get(o.identifier)!);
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
  if (!p) return null;
  const enabledCounts = rows.filter(o => o.enabled).map(o => promptCounts.get(o.identifier));
  const total = enabledCounts.some(n => n === undefined) ? '—' : enabledCounts.reduce<number>((n, value) => n + value!, 0);
  const listed = new Set(order.map(o => o.identifier));
  const pool = prompts.filter(x => !listed.has(x.identifier));
  const poolList = pool.map(x => x.identifier);
  const picked = visible.filter(x => pick.ids.includes(x));
  const poolPicked = poolList.filter(x => poolPick.ids.includes(x));
  const current = pick.anchor !== null && visible.includes(pick.anchor) ? pick.anchor : null;
  const currentPrompt = current === null ? null : byId.get(current)!;
  const select = (id: string) => setPick({ ids: [id], anchor: id });

  /** Put `ids` together before `before` (null: the end) in the order, adding those that are not there yet. */
  const move = (ids: string[], before: string | null) => {
    const next = placeEntries(order, ids.map(id => order.find(x => x.identifier === id) ?? { identifier: id, enabled: true }), before);
    if (!sameOrder(next, order)) editPreset(pr => (orderEntry(pr).order = next));
  };
  const addPrompt = (prompt: PresetPrompt, enabled: boolean) => {
    const before = slotBelow(visible, current);
    editPreset(pr => {
      (pr.prompts ??= []).push(prompt);
      const o = orderEntry(pr);
      o.order = placeEntry(o.order, { identifier: prompt.identifier, enabled }, before);
    });
    select(prompt.identifier);
  };
  const toggle = (id: string) =>
    editPreset(pr => {
      const e = orderEntry(pr).order.find(x => x.identifier === id);
      if (e) e.enabled = !e.enabled;
    });
  const create = () => {
    const prompt: PresetPrompt = { identifier: uuidv4(), name: t('New prompt'), role: 'system', content: '', system_prompt: false, marker: false, injection_position: 0, injection_depth: 4, injection_order: 100, forbid_overrides: false };
    addPrompt(prompt, true);
    setInspecting(null);
    setEditing(prompt);
  };
  const duplicate = () => {
    if (!currentPrompt || promptKind(currentPrompt).marker) return;
    const copy: PresetPrompt = { ...(JSON.parse(JSON.stringify(currentPrompt)) as PresetPrompt), identifier: uuidv4(), name: `${currentPrompt.name || currentPrompt.identifier} (2)`, system_prompt: false, forbid_overrides: false };
    addPrompt(copy, rows.find(o => o.identifier === current)?.enabled ?? true);
  };
  const insert = (id: string) => {
    move([id], slotBelow(visible, current));
    select(id);
    setPoolPick(pk => unpick(pk, [id]));
  };
  /** The order with `ids` stepped one row up or down together. */
  const stepped = (ids: string[], dir: -1 | 1) => stepEntries(order, visible, new Set(ids), dir);
  const step = (ids: string[], dir: -1 | 1) => {
    const next = stepped(ids, dir);
    if (!sameOrder(next, order)) editPreset(pr => (orderEntry(pr).order = next));
  };
  const canStep = (dir: -1 | 1) => picked.length > 0 && !sameOrder(stepped(picked, dir), order);
  /** Drops `ids`, which leave the order, from the selection; when the last selected row goes, the row after them (or before) takes over. */
  const reselect = (ids: string[]) => {
    const rest = unpick(pick, ids);
    if (current === null || !ids.includes(current)) return setPick(rest);
    if (rest.ids.length) return setPick({ ...rest, anchor: rest.ids[rest.ids.length - 1] });
    const i = visible.indexOf(current);
    const next = visible.slice(i + 1).find(x => !ids.includes(x)) ?? visible.slice(0, i).reverse().find(x => !ids.includes(x));
    setPick(next === undefined ? NO_PICK : { ids: [next], anchor: next });
  };
  /** ST detachPrompt: out of the order, still in the preset (listed with the remaining prompts). */
  const detach = (id: string) => {
    editPreset(pr => (orderEntry(pr).order = orderEntry(pr).order.filter(x => x.identifier !== id)));
    reselect([id]);
  };
  /** ST handleDeletePrompt: gone from the preset; the other characters' orders drop it too. */
  const remove = async (id: string) => {
    if (!(await callGenericPopup(t('Are you sure you want to delete this prompt?'), POPUP_TYPE.CONFIRM))) return;
    editPreset(pr => {
      pr.prompts = (pr.prompts ?? []).filter(x => x.identifier !== id);
      for (const o of pr.prompt_order ?? []) o.order = o.order.filter(x => x.identifier !== id);
    });
    if (editing?.identifier === id) setEditing(null);
    reselect([id]);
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
    download(JSON.stringify({ version: 1, type: 'full', data: { prompts: p.prompts ?? [], prompt_order: orderEntry(p).order } }, null, 4), `${st.presetName}-prompts.json`, 'application/json');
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
        pr.prompts ??= [];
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
    setEditing(null);
    setInspecting(pr.identifier);
  };
  /**
   * Applies a finished drag to all the carried rows: order ↔ order moves, pool → order inserts, order → pool removes;
   * the pool keeps its own order.
   */
  const drop = (d: PromptDrag) => {
    if (d.to === 'order') {
      if (d.before !== undefined) move(d.ids, d.before);
      setPick({ ids: d.ids, anchor: d.id });
      if (d.from === 'pool') setPoolPick(pk => unpick(pk, d.ids));
      return;
    }
    const carried = d.ids.flatMap(id => byId.get(id) ?? []);
    if (!carried.length) return;
    const prompts = d.before === undefined ? p.prompts : placeEntries(p.prompts, carried, d.before);
    if (d.from === 'pool' && sameOrder(prompts, p.prompts)) return;
    editPreset(pr => {
      pr.prompts = prompts;
      if (d.from === 'order') orderEntry(pr).order = orderEntry(pr).order.filter(x => !d.ids.includes(x.identifier));
    });
    if (d.from === 'order') reselect(d.ids);
  };
  const endDrag = (commit: boolean) => {
    press.current?.ghost?.remove();
    press.current = null;
    const d = dragRef.current;
    setDrag(null);
    if (commit && d) drop(d);
  };
  const handle = (id: string, from: PromptList) => ({
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture(e.pointerId);
      // A selected row carries the rest of its list's selection; any other row goes alone and becomes the selection
      const [list, pk, setList] = from === 'order' ? [visible, pick, setPick] : [poolList, poolPick, setPoolPick];
      const ids = pk.ids.includes(id) ? list.filter(x => pk.ids.includes(x)) : [id];
      press.current = { id, ids, from, x: e.clientX, y: e.clientY, dx: 0, dy: 0, ghost: null };
      if (ids.length === 1) setList({ ids: [id], anchor: id });
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      const pr = press.current;
      if (!pr || pr.id !== id || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
      pointer.current = { x: e.clientX, y: e.clientY };
      if (!pr.ghost) {
        if (Math.hypot(e.clientX - pr.x, e.clientY - pr.y) < 4) return;
        const li = e.currentTarget.closest('li')!;
        const box = li.getBoundingClientRect();
        const ghost = document.createElement('ul');
        ghost.className = 'mt-pm-list mt-pm-ghost';
        ghost.style.width = `${box.width}px`;
        const copy = li.cloneNode(true) as HTMLElement;
        copy.classList.remove('mt-pm-selected', 'mt-pm-current');
        for (const a of ['data-pm-row', 'data-pm-identifier', 'data-pm-unused', 'tabindex']) copy.removeAttribute(a);
        if (pr.ids.length > 1) {
          const count = document.createElement('span');
          count.className = 'mt-pm-ghost-count';
          count.textContent = `+${pr.ids.length - 1}`;
          copy.append(count);
        }
        ghost.append(copy);
        document.body.append(ghost);
        Object.assign(pr, { ghost, dx: pr.x - box.left, dy: pr.y - box.top });
        placeHelper();
        const list = from === 'order' ? visible : poolList;
        const before = list.slice(list.indexOf(id) + 1).find(x => !pr.ids.includes(x)) ?? null;
        setDrag({ id, ids: pr.ids, from, to: from, before, height: box.height + parseFloat(getComputedStyle(li).marginBottom) });
        return;
      }
      placeHelper();
      retarget();
    },
    onPointerUp: () => endDrag(true),
    onPointerCancel: () => endDrag(false),
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  });
  const onRowKey = (e: React.KeyboardEvent<HTMLLIElement>, pr: PresetPrompt) => {
    if (e.target !== e.currentTarget) return;
    const id = pr.identifier;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const dir = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey) {
        // Alt moves the selection when the row is in it, otherwise the row alone
        if (picked.includes(id)) step(picked, dir);
        else {
          step([id], dir);
          select(id);
        }
        refocus.current = id;
        return;
      }
      const target = visible[visible.indexOf(id) + dir];
      if (!target) return;
      if (e.shiftKey) setPick(pickRow(current === null ? { ids: [id], anchor: id } : pick, visible, target, 'range'));
      else select(target);
      refocus.current = target;
    } else if (e.key === 'Escape') {
      setPick(NO_PICK);
    } else if (e.key === 'Enter' && promptKind(pr).canEdit) {
      e.preventDefault();
      open(pr);
    }
  };
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  /**
   * The gap a dragged row would drop into, before `id` (null: the end spacer) of `list`. It is a margin, not an
   * element: moving an element among the rows makes React move the dragged row, which drops its pointer capture.
   */
  const slot = (list: PromptList, id: string | null) => (drag && drag.to === list && drag.before === id ? drag.height : 0);
  const endSlot = (list: PromptList) => <li className="mt-pm-end" style={{ height: slot(list, null) }} aria-hidden="true"></li>;
  const rowClass = (id: string, enabled: boolean, ...extra: Array<string | false>) =>
    ['completion_prompt_manager_prompt', !enabled && 'completion_prompt_manager_prompt_disabled', drag?.id === id && 'mt-pm-helper', drag && drag.id !== id && drag.ids.includes(id) && 'mt-pm-carried', ...extra].filter(Boolean).join(' ');
  /** Shift + click picks a range; keep it from selecting the text in between. */
  const noTextRange = (e: React.MouseEvent) => e.shiftKey && e.preventDefault();
  const grip = (id: string, from: PromptList) => (
    <span className="drag-handle" title={t('Drag to reorder tag')} {...handle(id, from)}>
      ☰
    </span>
  );
  /** An empty control slot, so the icons line up in ST's columns. */
  const blank = <span className="fa-solid"></span>;
  return (
    <div className="range-block m-b-1">
      <div className={`mt-pm ${drag ? 'mt-pm-dragging' : ''}`}>
        <div className="mt-pm-top" ref={topRef}>
          <div className="mt-pm-header">
            <span>{t('Prompts')}</span>
            <span>
              {t('Total Tokens:')} {total}
            </span>
          </div>
          <div className="mt-pm-toolbar">
            <button type="button" className="menu_button fa-solid fa-fw fa-plus" title={t('New prompt')} onClick={create}></button>
            <button type="button" className="menu_button fa-solid fa-fw fa-clone" title={t('Duplicate')} disabled={!currentPrompt || promptKind(currentPrompt).marker || picked.length > 1} onClick={duplicate}></button>
            <button type="button" className="menu_button fa-solid fa-fw fa-arrow-up" title={t('Move up')} disabled={!canStep(-1)} onClick={() => step(picked, -1)}></button>
            <button type="button" className="menu_button fa-solid fa-fw fa-arrow-down" title={t('Move down')} disabled={!canStep(1)} onClick={() => step(picked, 1)}></button>
            {picked.length > 1 ? <span className="mt-pm-count">{t`${picked.length} selected`}</span> : null}
            <span className="flex1"></span>
            <button type="button" className="menu_button fa-solid fa-fw fa-file-import" id="prompt-manager-import" title={t('Import a prompt list')} onClick={() => void importList()}></button>
            <button type="button" className="menu_button fa-solid fa-fw fa-file-export" id="prompt-manager-export" title={t('Export this prompt list')} onClick={exportList}></button>
            <button type="button" className="menu_button fa-solid fa-fw fa-undo" id="prompt-manager-reset-character" title={t('Reset current character')} onClick={() => void resetOrder()}></button>
          </div>
          {/* ST's .inline-drawer, like the other collapsible blocks of the panel; the header also takes rows dropped out of the order */}
          <div className="inline-drawer wide100p mt-pm-pool-drawer">
            <div
              ref={poolToggleRef}
              className={`inline-drawer-header mt-click-header mt-pm-pool-toggle ${drag?.to === 'pool' && !showPool ? 'mt-pm-pool-target' : ''}`}
              role="button"
              aria-expanded={showPool}
              onClick={() => setShowPool(!showPool)}
            >
              <b>
                {t('Unused prompts', 'Unused prompts')} <small>({pool.length})</small>
              </b>
              <div className={`fa-solid inline-drawer-icon ${showPool ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
            </div>
            {showPool ? (
              <div className="mt-pm-pool" ref={poolRef}>
                <ul className="mt-pm-list text_pole" ref={poolListRef}>
                  {pool.map(raw => {
                    const pr = migratePromptLifecycle(raw);
                    return (
                      <li
                        key={pr.identifier}
                        className={rowClass(pr.identifier, false, poolPicked.includes(pr.identifier) && 'mt-pm-selected', poolPick.anchor === pr.identifier && 'mt-pm-current')}
                        style={{ marginTop: slot('pool', pr.identifier) || undefined }}
                        data-pm-unused={pr.identifier}
                        data-pm-row={pr.identifier}
                        tabIndex={0}
                        aria-selected={poolPicked.includes(pr.identifier)}
                        onMouseDown={noTextRange}
                        onClick={e => setPoolPick(pickRow(poolPick, poolList, pr.identifier, pickMode(e)))}
                        onDoubleClick={() => promptKind(pr).canEdit && open(raw)}
                        onKeyDown={e => e.target === e.currentTarget && e.key === 'Enter' && promptKind(pr).canEdit && open(raw)}
                      >
                        {grip(pr.identifier, 'pool')}
                        <PromptName pr={pr} />
                        <span>
                          <span className="prompt_manager_prompt_controls" onClick={stop} onDoubleClick={stop}>
                            {blank}
                            <span title={t('Insert prompt')} className="mt-pm-insert mt-pm-hover fa-solid fa-chain fa-xs" onClick={() => insert(pr.identifier)}></span>
                            {promptKind(pr).canEdit ? <span title={t('Edit')} className="fa-solid fa-pencil fa-xs" onClick={() => open(raw)}></span> : blank}
                            {blank}
                          </span>
                        </span>
                        <span className="prompt_manager_prompt_tokens"></span>
                      </li>
                    );
                  })}
                  {endSlot('pool')}
                </ul>
              </div>
            ) : null}
          </div>
        </div>
        <ul id="completion_prompt_manager_list" className="mt-pm-list text_pole" ref={listRef}>
          <li className="completion_prompt_manager_list_head">
            <span>{t('Name')}</span>
            <span></span>
            <span className="prompt_manager_prompt_tokens">{t('prompt_manager_tokens', 'Tokens')}</span>
          </li>
          <li className="completion_prompt_manager_list_separator">
            <hr />
          </li>
          {rows.map(o => {
            const raw = byId.get(o.identifier)!;
            const pr = migratePromptLifecycle(raw);
            const kind = promptKind(pr);
            const tokens = promptCounts.get(pr.identifier);
            const inspectable = lastPromptParts(pr.identifier).length > 0;
            return (
              <li
                key={o.identifier}
                className={rowClass(o.identifier, o.enabled, !!pr.marker && 'completion_prompt_manager_marker', kind.isImportant && 'completion_prompt_manager_important', picked.includes(o.identifier) && 'mt-pm-selected', current === o.identifier && 'mt-pm-current')}
                style={{ marginTop: slot('order', o.identifier) || undefined }}
                data-pm-identifier={o.identifier}
                data-pm-row={o.identifier}
                tabIndex={0}
                aria-selected={picked.includes(o.identifier)}
                onMouseDown={noTextRange}
                onClick={e => setPick(pickRow(pick, visible, o.identifier, pickMode(e)))}
                onDoubleClick={() => kind.canEdit && open(raw)}
                onKeyDown={e => onRowKey(e, raw)}
              >
                {grip(o.identifier, 'order')}
                <PromptName pr={pr} onInspect={inspectable ? () => inspect(pr) : undefined} />
                <span>
                  <span className="prompt_manager_prompt_controls" onClick={stop} onDoubleClick={stop}>
                    {kind.deletable ? <span title={t('Delete prompt')} className="prompt-manager-delete-action mt-pm-hover caution fa-solid fa-trash-can fa-xs" onClick={() => void remove(o.identifier)}></span> : blank}
                    <span title={t('Remove')} className="prompt-manager-detach-action mt-pm-hover caution fa-solid fa-chain-broken fa-xs" onClick={() => detach(o.identifier)}></span>
                    {kind.canEdit ? <span title={t('Edit')} className="prompt-manager-edit-action fa-solid fa-pencil fa-xs" onClick={() => open(raw)}></span> : blank}
                    {kind.canToggle ? <span title={o.enabled ? t('Enabled') : t('Disabled')} className={`prompt-manager-toggle-action fa-solid ${o.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`} onClick={() => toggle(o.identifier)}></span> : blank}
                  </span>
                </span>
                <span className="prompt_manager_prompt_tokens" data-pm-tokens={tokens || '-'}>
                  <span> </span>
                  {tokens || '-'}
                </span>
              </li>
            );
          })}
          {endSlot('order')}
        </ul>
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
  await eventSource.emit(event_types.OAI_PRESET_EXPORT_READY, st.preset);
}

/** ST onPresetImportFileChange: only the JSON is checked here; the preset is repaired when it is loaded. */
async function importPreset() {
  const [f] = await pickFile('.json,.settings');
  if (!f) return;
  const text = await getFileText(f);
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    notify('error', t('Invalid file'));
    return;
  }
  try {
    const name = f.name.replace(/\.(json|settings)$/i, '');
    await eventSource.emit(event_types.OAI_PRESET_IMPORT_READY, { data, presetName: name });
    if (presetNames.includes(name) && !(await callGenericPopup(t('Preset name already exists. Overwrite?', `Preset "${name}" already exists. Overwrite?`), POPUP_TYPE.CONFIRM))) return;
    // as ST does, the file is saved as it came; opening it is what repairs the shape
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
  // ST preset-manager.js: the events around a rename
  await eventSource.emit(event_types.PRESET_RENAMED_BEFORE, { apiId: 'openai', oldName: from, newName: name });
  const r = await api.renamePreset(from, name);
  invalidatePreset();
  movePresetObject(from, r.name);
  const idx = presetNames.indexOf(from);
  if (idx !== -1) presetNames[idx] = r.name;
  await selectPreset(r.name);
  await eventSource.emit(event_types.PRESET_RENAMED, { apiId: 'openai', oldName: from, newName: r.name });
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
  anthropic: { label: '1 hour', hint: '5 minutes by default; 1-hour cache writes cost 2× the input price.' },
  'openrouter-anthropic': { label: '1 hour', hint: '5 minutes by default; 1-hour cache writes cost 2× the input price.' },
  openai: { label: '24 hours', hint: 'Kept for up to 24 hours, hits not guaranteed throughout; actual usage is what counts.' },
  moonshot: { label: '1 hour', hint: '5 minutes by default; the 5-minute and 1-hour tiers are separate and their writes are billed separately.' },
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
          <span>{t('Prompt cache lifetime')}</span>
        </label>
        <select id="mt_cache_retention" value={long && value === 'long' ? 'long' : 'default'} disabled={!long} onChange={e => onChange(e.target.value)}>
          <option value="default">{t('Default')}</option>
          {long ? <option value="long">{t(long.label)}</option> : null}
        </select>
        <div className="toggle-description justifyLeft marginBot5">
          {long
            ? t(long.hint)
            : `${t`${policy.rule.service}: ${t(policy.rule.note)}`} ${t('Details under Extensions → Context Manager.')}`}
        </div>
      </div>
    </div>
  );
}

/** ST's Logit Bias: presets of text (or [token ids]) and a bias, kept in the app settings; the preset picks one. */
function LogitBias({ selected, onSelect }: { selected: string; onSelect: (name: string) => void }) {
  const presets = st.settings!.biasPresets ?? DEFAULT_BIAS_PRESETS;
  const names = Object.keys(presets);
  const current = names.includes(selected) ? selected : '';
  const entries = presets[current] ?? [];
  const save = (next: Record<string, BiasEntry[]>) => void saveSettings({ biasPresets: next });
  const setEntries = (list: BiasEntry[]) => save({ ...presets, [current]: list });
  const create = async () => {
    const name = await callGenericPopup(t('Preset name?'), POPUP_TYPE.INPUT, '');
    if (typeof name !== 'string' || !name.trim()) return;
    if (name.trim() in presets) return notify('error', t('Preset name should be unique.'));
    save({ ...presets, [name.trim()]: [] });
    onSelect(name.trim());
  };
  const importPreset = async () => {
    const [file] = await pickFile('.json');
    if (!file) return;
    const name = file.name.replace(/\.[^/.]+$/, '');
    if (name in presets) return notify('error', t('Preset name should be unique.'));
    let list: unknown;
    try { list = JSON.parse(await getFileText(file)); } catch { list = null; }
    if (!Array.isArray(list)) return notify('error', t('Invalid logit bias preset file.'));
    const valid = list.filter(e => e && typeof e.text === 'string' && typeof e.value === 'number').map(e => ({ id: uuidv4(), text: e.text, value: e.value }));
    save({ ...presets, [name]: valid });
    onSelect(name);
  };
  const remove = async () => {
    if (!current || await callGenericPopup(t('Delete the preset?'), POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return;
    const { [current]: _gone, ...rest } = presets;
    save(rest);
    onSelect(Object.keys(rest)[0] ?? '');
  };
  return (
    <div className="range-block m-t-1">
      <div id="logit_bias_openai" className="range-block-title openai_restorable">{t('Logit Bias')}</div>
      <div className="toggle-description justifyLeft">
        <span>{t('Helps to ban or reenforce the usage of certain words', 'Helps to ban or reinforce the usage of certain tokens.')}</span> <span>{t('Confirm token parsing with')}</span>{' '}
        <a target="_blank" rel="noreferrer" href="https://platform.openai.com/tokenizer/">{t('Tokenizer')}</a>.
      </div>
      <div className="openai_logit_bias_preset_form flex-container">
        <select id="openai_logit_bias_preset" className="flex1" value={current} onChange={e => onSelect(e.target.value)}>
          {names.map(n => <option key={n} value={n}>{n}</option>)}
        </select>
        <i title={t('New preset')} className="menu_button fa-solid fa-plus" onClick={() => void create()} />
        <i title={t('Import preset')} className="menu_button fa-solid fa-file-import" onClick={() => void importPreset()} />
        <i title={t('Export preset')} className="menu_button fa-solid fa-file-export" onClick={() => current && download(JSON.stringify(entries, null, 4), `${current}.json`, 'application/json')} />
        <i title={t('Delete preset')} className="menu_button fa-solid fa-trash-can" onClick={() => void remove()} />
      </div>
      {current ? (
        <Drawer header={<b>{t('View / Edit bias preset')}</b>}>
          <div className="menu_button wide100p flex-container justifyCenter" onClick={() => setEntries([...entries, { id: uuidv4(), text: '', value: 0 }])}>{t('Add bias entry')}</div>
          <div className="openai_logit_bias_list">
            {entries.length ? entries.map((entry, i) => (
              <div key={entry.id ?? i} className="openai_logit_bias_form flex-container alignItemsCenter">
                <input className="openai_logit_bias_text text_pole flex1" placeholder={t('Text or token ids', 'Text or [token ids]')} defaultValue={entry.text}
                  onBlur={e => e.target.value !== entry.text && setEntries(entries.map((x, k) => (k === i ? { ...x, text: e.target.value } : x)))} />
                <input className="openai_logit_bias_value text_pole" type="number" min={-100} max={100} defaultValue={entry.value}
                  onBlur={e => Number(e.target.value) !== entry.value && setEntries(entries.map((x, k) => (k === i ? { ...x, value: Math.max(-100, Math.min(100, Number(e.target.value) || 0)) } : x)))} />
                <i className="menu_button fa-solid fa-xmark openai_logit_bias_remove" onClick={() => setEntries(entries.filter((_, k) => k !== i))} />
              </div>
            )) : <div className="toggle-description">{t('openai_logit_bias_no_items', 'No items')}</div>}
          </div>
          <div className="m-t-1">
            <small><i className="fa-solid fa-lightbulb" />&nbsp;<span>{t('Most tokens have a leading space.')}</span></small>
          </div>
        </Drawer>
      ) : null}
    </div>
  );
}

/** ST calculateOpenRouterCost: a full context of prompt plus a full response at the model's prices. */
function maxPromptCost(model: OpenRouterModel | undefined, maxContext: number, maxTokens: number, webSearch: boolean): string {
  const total = Number(model?.pricing?.completion) * maxTokens + Number(model?.pricing?.prompt) * (maxContext - maxTokens);
  const cost = model?.pricing && !Number.isNaN(total) ? `$${total.toFixed(3)}` : t('Unknown');
  // OpenRouter's web plugin costs $0.02 a request
  return webSearch ? t`${cost} + $${(0.02).toFixed(2)}` : cost;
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
  const source = sourceOf(profile).id;
  const openrouter = source === 'openrouter';
  // ST's data-source: a setting shows for the sources that use it (the offline mock shows all)
  const shownFor = (sources: string) => source === 'mock' || sources.split(',').includes(source);
  const hiddenFor = (sources: string) => source !== 'mock' && sources.split(',').includes(source);
  const [openRouterModels, setOpenRouterModels] = useState<OpenRouterModel[]>([]);
  useEffect(() => {
    if (openrouter && !openRouterModels.length) void api.openRouterModels().then(setOpenRouterModels).catch(() => {});
  }, [openrouter]);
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
                <input id="stream_toggle" type="checkbox" checked={p.stream_openai !== false} onChange={e => set('stream_openai')(e.target.checked)} />
                <span>{t('Streaming')}</span>
              </label>
              <Description>
                <span>{t('Display the response bit by bit as it is generated.')}</span>
                <br />
                <span>{t('When this is off, responses will be displayed all at once when they are complete.')}</span>
              </Description>
            </div>
            {openrouter ? (
              <>
                <div className="range-block">
                  <div className="range-block-title" title={t('Allow compressing requests by removing messages from the middle of the prompt.')}>
                    <span>{t('Middle-out Transform')}</span>
                    <a href="https://openrouter.ai/docs/transforms" target="_blank" rel="noreferrer noopener" className="note-link-span fa-solid fa-circle-question" />
                  </div>
                  <div className="wide100p">
                    <select id="openrouter_middleout" className="text_pole" value={['auto', 'off'].includes(String(p.openrouter_middleout)) ? String(p.openrouter_middleout) : 'on'} onChange={e => set('openrouter_middleout')(e.target.value)}>
                      <option value="auto">{t('Auto')}</option>
                      <option value="on">{t('Allow')}</option>
                      <option value="off">{t('Forbid')}</option>
                    </select>
                  </div>
                </div>
                <div>
                  <span>{t('Max prompt cost:')}</span> <span id="openrouter_max_prompt_cost">{maxPromptCost(openRouterModels.find(m => m.id === profile.model), num('openai_max_context', 32000), num('openai_max_tokens', 1024), !!p.enable_web_search)}</span>
                </div>
                <hr />
              </>
            ) : null}
            <Range label={t('Temperature')} value={num('temperature', 1)} min={0} max={2} step={0.01} onChange={set('temperature')} />
            {!hiddenFor('claude,makersuite,zai') ? (
              <>
                <Range label={t('Frequency Penalty')} value={num('frequency_penalty', 0)} min={-2} max={2} step={0.01} onChange={set('frequency_penalty')} />
                <Range label={t('Presence Penalty')} value={num('presence_penalty', 0)} min={-2} max={2} step={0.01} onChange={set('presence_penalty')} />
              </>
            ) : null}
            {shownFor('claude,openrouter,makersuite') ?<Range label={t('Top K')} value={num('top_k', 0)} min={0} max={500} step={1} onChange={set('top_k')} /> : null}
            <Range label={t('Top P')} value={num('top_p', 1)} min={0} max={1} step={0.01} onChange={set('top_p')} />
            {openrouter ? (
              <>
                <Range label={t('Repetition Penalty')} value={num('repetition_penalty', 1)} min={1} max={2} step={0.01} onChange={set('repetition_penalty')} />
                <Range label={t('Min P')} value={num('min_p', 0)} min={0} max={1} step={0.001} onChange={set('min_p')} />
                <Range label={t('Top A')} value={num('top_a', 0)} min={0} max={1} step={0.001} onChange={set('top_a')} />
              </>
            ) : null}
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
            {shownFor('openai,custom,openrouter,makersuite,xai') ? (
              <div className="range-block">
                <div className="range-block-title justifyLeft">{t('Seed')}</div>
                <Description>{t('Set to get deterministic results. Use -1 for random seed.')}</Description>
                <div className="wide100p">
                  <input type="number" className="text_pole" min={-1} max={2147483647} value={num('seed', -1)} onChange={e => set('seed')(Number(e.target.value))} />
                </div>
              </div>
            ) : null}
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
            {shownFor('claude,makersuite') ? (
              <ToggleBlock label={t('Use system prompt')} checked={p.use_sysprompt !== false} onChange={set('use_sysprompt')}>
                {t('Send the system prompt for supported models. If disabled, the user message is added to the beginning of the prompt.')}
              </ToggleBlock>
            ) : null}
            {shownFor('claude,makersuite,openrouter') ? (
              <ToggleBlock label={t('Enable web search')} checked={!!p.enable_web_search} onChange={set('enable_web_search')}>
                <span>{t('Use search capabilities provided by the backend.')}</span>
                {openrouter ? <> <b>{t('openrouter_web_search_fee', 'Not free, adds $0.02 to each prompt.')}</b></> : null}
              </ToggleBlock>
            ) : null}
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
                <StepLimit label={<small>{t('Tool Call Recurse Limit')}</small>} title={t('Maximum number of tool call recursion steps per generation.')} />
              </div>
            </div>
            {shownFor('openrouter,custom,claude') ? (
              <div className="range-block">
                <div className="flex-container oneline-dropdown">
                  <label htmlFor="tool_reasoning_mode">{t('Interleaved Thinking')}</label>
                  <select id="tool_reasoning_mode" value={TOOL_REASONING_MODES.includes(p.tool_reasoning_mode as any) ? String(p.tool_reasoning_mode) : 'since_last_user'} onChange={e => set('tool_reasoning_mode')(e.target.value)}>
                    <option value="since_last_user">{t('Since Last User Message')}</option>
                    <option value="active_chain">{t('Active Tool Chain')}</option>
                    <option value="disabled">{t('Disabled')}</option>
                    <option value="all">{t('All Messages')}</option>
                  </select>
                </div>
                <div className="toggle-description justifyLeft">
                  <span>{t('openrouter_interleaved_thinking_hint', 'Send previous assistant-turn reasoning with tool call requests to preserve interleaved thinking context.')}</span>
                </div>
                {p.tool_reasoning_mode === 'all' ? (
                  <div className="toggle-description justifyLeft">
                    <span>{t('All Messages: every earlier reply sends its own reasoning back too. Newer Claude models (Fable 5.1, Opus, Sonnet and Haiku 5.5) take a thinking block only while everything before it is unchanged; world info, notes and prompts inserted at a depth change that every turn, which can get the request rejected.')}</span>
                  </div>
                ) : null}
              </div>
            ) : null}
            {!hiddenFor('deepseek') ? <div className="range-block">
              <label className="checkbox_label widthFreeExpand" htmlFor="openai_media_inlining">
                <input id="openai_media_inlining" type="checkbox" checked={(p.media_inlining ?? p.image_inlining ?? true) !== false} onChange={e => set('media_inlining')(e.target.checked)} />
                <span>{t('Send inline media')}</span>
              </label>
              <div className="toggle-description justifyLeft marginBot5">
                <span>{t('Images attached to chat messages are sent to the model too (for a gallery, only the one shown). Models the catalog marks as unable to see images only get the text.')}</span>{' '}
                <span>{t('Video goes to Google, OpenRouter and Z.AI; audio to Google, OpenRouter, OpenAI and Custom.')}</span>
              </div>
              {!hiddenFor('claude') ? <div className="flex-container oneline-dropdown">
                <label htmlFor="openai_inline_image_quality">{t('Image quality')}</label>
                <select id="openai_inline_image_quality" value={String(p.inline_image_quality ?? 'auto')} onChange={e => set('inline_image_quality')(e.target.value)}>
                  <option value="auto">{t('Auto')}</option>
                  <option value="low">{t('Low (fewer tokens)')}</option>
                  <option value="high">{t('High')}</option>
                </select>
              </div> : null}
            </div> : null}
            {shownFor('makersuite') ? (
              <div id="request_images_block" className="range-block">
                <label className="checkbox_label widthFreeExpand" htmlFor="openai_request_images">
                  <input id="openai_request_images" type="checkbox" checked={!!p.request_images} onChange={e => set('request_images')(e.target.checked)} />
                  <span>{t('Request inline images')}</span>
                </label>
                <div className="toggle-description justifyLeft marginBot5">
                  <span>{t('Allows the model to return image attachments.')}</span> <em>{t('Request inline images_desc_2', 'Incompatible with the following features: function calling, web search, system prompt.')}</em>
                </div>
                {p.request_images ? (
                  <div id="request_images_settings" className="flex-container wide100p textAlignCenter">
                    <div className="flex1">
                      <small>{t('Resolution')}</small>
                      <select id="request_image_resolution" className="text_pole" value={String(p.request_image_resolution ?? '')} onChange={e => set('request_image_resolution')(e.target.value)}>
                        {['', '1K', '2K', '4K'].map(v => <option key={v} value={v}>{v || t('Auto')}</option>)}
                      </select>
                    </div>
                    <div className="flex1">
                      <small>{t('Aspect Ratio')}</small>
                      <select id="request_image_aspect_ratio" className="text_pole" value={String(p.request_image_aspect_ratio ?? '')} onChange={e => set('request_image_aspect_ratio')(e.target.value)}>
                        {['', '1:1', '9:16', '16:9', '3:4', '4:3', '3:2', '2:3', '5:4', '4:5', '21:9'].map(v => <option key={v} value={v}>{v || t('Auto')}</option>)}
                      </select>
                    </div>
                  </div>
                ) : null}
              </div>
            ) : null}
            {!hiddenFor('openai,siliconflow') ? <div className="range-block">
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
            </div> : null}
            {!hiddenFor('moonshot,siliconflow,zai') ? <div className="flex-container flexFlowColumn wide100p textAlignCenter marginTop10">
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
                  {source === 'makersuite'
                    ? t('Sets a dynamic reasoning depth level for thinking (Flash 3/Pro 3). High and low are supported by both, minimal and medium are Flash 3 only. Auto lets the model decide.')
                    : isClaude
                    ? t('Allocates a portion of the response length for thinking (min: 1024 tokens, low: 10%, medium: 25%, high: 50%, max: 95%), but minimum 1024 tokens. Auto does not request thinking.')
                    : t('OpenAI-style options: low, medium, high. Minimum and maximum are aliased to low and high. Auto does not send an effort level.')}
                </div>
              </div>
            </div> : null}
            {shownFor('openai,custom,openrouter,claude') ? <div className="flex-container flexFlowColumn wide100p textAlignCenter marginTop10">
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
            </div> : null}
            <CacheRetention value={p.cache_retention} profile={profile} onChange={set('cache_retention')} />
            <div className="range-block">
              <div className="wide100p">
                <div className="flex-container alignItemsCenter">
                  <span>{t('Assistant Prefill')}</span>
                </div>
                <PromptArea rows={2} placeholder={t("Start Claude's answer with...")} value={String(p.assistant_prefill ?? '')} onCommit={set('assistant_prefill')} />
                <div className="flex-container alignItemsCenter">
                  <span>{t('Assistant Impersonation Prefill')}</span>
                </div>
                <PromptArea rows={2} placeholder={t("Start Claude's answer with...")} value={String(p.assistant_impersonation ?? '')} onCommit={set('assistant_impersonation')} />
              </div>
            </div>
            {shownFor('openai,openrouter,custom') ? <LogitBias selected={String(p.bias_preset_selected ?? DEFAULT_BIAS_PRESET)} onSelect={set('bias_preset_selected')} /> : null}
            <PromptManager />
          </div>
        </>
      ) : null}
    </div>
  );
}
