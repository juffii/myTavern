/**
 * World Info drawer (#WorldInfo), laid out like ST: active global books (select2), the collapsible
 * activation settings, the book toolbar, the entry toolbar (new / open all / close all / backfill
 * memos / apply sorting / search / sort / pagination) and ST's entry cards. Entries keep every ST
 * field, so the files stay correct for ST; myTavern itself attaches triggered (green) entries at
 * message depth 0 (after the latest user message) with their identity and lifecycle, and places
 * blue in-chat entries at their configured message depth.
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { debounce } from 'lodash-es';
import { TokenCount, useTokenCounts } from './token-count';
import type { WorldBook, WorldEntry } from '@core/st/types';
import { st } from '../st/state';
import { worldNames, loadWorldInfo, saveWorldInfo, createNewWorldInfo, deleteWorldInfo, renameWorldInfo, newWorldEntry, freeUid } from '../st/data';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { download, escapeHtml, getFileText, pickFile } from '../st/util';
import { normalizeWorldBook } from '@core/st/card';
import { lifecycleOf, setLifecycle, messageDepth } from '@core/prompt/lifecycle';
import { t } from '../i18n';
import { notify, saveSettings, refreshSession, useApp } from '../store';
import { Select2, useLocalStorage, useVersion } from './kit';
import { settings as templateSettings } from '../st/ejs';

const WorldInfoCodeEditor = lazy(() => import('./worldinfo-code-editor'));

// ---- positions ------------------------------------------------------------------------------------------

const POSITIONS: Array<{ value: string; key: string; label: string }> = [
  { value: '0', key: 'Before Char Defs', label: '↑Char' },
  { value: '1', key: 'After Char Defs', label: '↓Char' },
  { value: '5', key: 'Before EM', label: '↑EM' },
  { value: '6', key: 'After EM', label: '↓EM' },
  { value: '2', key: 'Before AN', label: '↑AN' },
  { value: '3', key: 'After AN', label: '↓AN' },
  { value: '4', key: 'Chat history @D', label: 'Chat history @D' },
  { value: '7', key: 'Outlet', label: '➡️ Outlet' },
];
const POSITION_TITLE = '↑Char/↓Char: before/after character definitions\n↑EM/↓EM: before/after example messages\n↑AN/↓AN: before/after the author\'s note\nChat history @D: inserted at a message depth, with a choice of role and lifetime\n➡️ Outlet: only output through the {{outlet::name}} macro';
const LIFETIME_TITLE = 'Lifetime\nSingle turn (default): added once per turn, kept only until the next user input.\nPersistent: a new copy is added each turn, and every turn\'s copy stays in the chat history.\nTool calls, continues and regenerations in the same turn reuse what was added.\nEntries fetched by tool calls don\'t use the lifetime setting.';
const DEPTH_TITLE = 'The insertion depth counts messages, not turns. 0 = after the last message, 1 = before the last one. The position is fixed when first inserted in a turn, and doesn\'t move with new messages.';

function lifecyclePatch(entry: WorldEntry, value: string): Pick<WorldEntry, 'mytavern'> {
  const copy = { ...entry };
  setLifecycle(copy, value);
  return { mytavern: copy.mytavern };
}

const LOGIC: Array<[number, string]> = [
  [0, 'AND ANY'],
  [3, 'AND ALL'],
  [1, 'NOT ALL'],
  [2, 'NOT ANY'],
];

const TRIGGERS: Array<[string, string]> = [
  ['normal', 'Normal'],
  ['continue', 'Continue'],
  ['impersonate', 'Impersonate'],
  ['swipe', 'Swipe'],
  ['regenerate', 'Regenerate'],
  ['quiet', 'Quiet'],
];

const SORTS: Array<{ value: string; label: string; sort: (a: WorldEntry, b: WorldEntry) => number }> = [
  { value: 'priority', label: 'Priority', sort: (a, b) => (a.disable ? 2 : a.constant ? 0 : 1) - (b.disable ? 2 : b.constant ? 0 : 1) },
  { value: 'custom', label: 'Custom', sort: (a, b) => (a.displayIndex ?? a.uid) - (b.displayIndex ?? b.uid) },
  { value: 'title-asc', label: 'Title A-Z', sort: (a, b) => (a.comment ?? '').localeCompare(b.comment ?? '') },
  { value: 'title-desc', label: 'Title Z-A', sort: (a, b) => (b.comment ?? '').localeCompare(a.comment ?? '') },
  { value: 'tokens-asc', label: 'Tokens ↗', sort: () => 0 },
  { value: 'tokens-desc', label: 'Tokens ↘', sort: () => 0 },
  { value: 'order-asc', label: 'Order ↗', sort: (a, b) => a.order - b.order },
  { value: 'order-desc', label: 'Order ↘', sort: (a, b) => b.order - a.order },
  { value: 'uid-asc', label: 'UID ↗', sort: (a, b) => a.uid - b.uid },
  { value: 'uid-desc', label: 'UID ↘', sort: (a, b) => b.uid - a.uid },
  { value: 'prob-asc', label: 'Trigger% ↗', sort: (a, b) => a.probability - b.probability },
  { value: 'prob-desc', label: 'Trigger% ↘', sort: (a, b) => b.probability - a.probability },
];

/** ST sortWorldInfoEntries: primary rule, then order descending, then UID ascending. */
function sortEntries(entries: WorldEntry[], rule: string, counts: Map<number, number> = new Map()): WorldEntry[] {
  const primary = rule.startsWith('tokens-')
    ? (a: WorldEntry, b: WorldEntry) => ((counts.get(a.uid) ?? 0) - (counts.get(b.uid) ?? 0)) * (rule === 'tokens-desc' ? -1 : 1)
    : (SORTS.find(s => s.value === rule) ?? SORTS[0]).sort;
  return entries.sort((a, b) => primary(a, b) || b.order - a.order || a.uid - b.uid);
}

const tri = (v: boolean | null | undefined) => (v == null ? 'null' : String(v));
const triVal = (v: string) => (v === 'null' ? null : v === 'true');
const optNum = (v: string) => (v === '' ? null : Number(v));

// ---- small inputs ------------------------------------------------------------------------------------------

/** Local draft committed on blur, so typing doesn't re-sort or save on every keystroke. */
function Draft({ value, onCommit, area, codeEditor, uid, ...rest }: { value: string; onCommit: (v: string) => void; area?: boolean; codeEditor?: boolean; uid?: number; id?: string; className?: string; placeholder?: string; rows?: number; name?: string }) {
  const [v, setV] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => setV(value), [value]);
  const props = { ...rest, value: v, onChange: (e: { target: { value: string } }) => setV(e.target.value), onBlur: () => v !== value && onCommit(v) };
  return area ? <>
    {codeEditor ? <button type="button" className="menu_button editor_maximize" title={t('Code editor')} aria-label={t('Code editor')} onClick={() => setEditing(true)}><i className="fa-solid fa-code" /></button> : null}
    <textarea {...props} />
    {editing ? <Suspense fallback={<span>{t('Loading the code editor…')}</span>}><WorldInfoCodeEditor value={v} uid={uid} onClose={() => setEditing(false)} onSave={next => { setV(next); onCommit(next); setEditing(false); }} /></Suspense> : null}
  </> : <input type="text" {...props} />;
}

function Control({ label, children, className = 'flex1', title }: { label: ReactNode; children: ReactNode; className?: string; title?: string }) {
  return (
    <div className={`world_entry_form_control ${className}`} title={title}>
      <small className="textAlignCenter">{label}</small>
      {children}
    </div>
  );
}

function TriSelect({ value, onChange }: { value: boolean | null | undefined; onChange: (v: boolean | null) => void }) {
  return (
    <select className="text_pole widthNatural margin0" value={tri(value)} onChange={e => onChange(triVal(e.target.value))}>
      <option value="null">{t('Use global')}</option>
      <option value="true">{t('Yes')}</option>
      <option value="false">{t('No')}</option>
    </select>
  );
}

function NumberCell({ label, icon, value, placeholder, zeroEmpty, onChange }: { label: string; icon?: boolean; value: number | null | undefined; placeholder: string; zeroEmpty?: boolean; onChange: (v: number | null) => void }) {
  const shown = value == null || (zeroEmpty && value === 0) ? '' : value;
  return (
    <div className="flex2 flex-container flexFlowColumn flexNoGap">
      <div className="flex-container justifySpaceBetween marginBot5">
        <small className="flex-container alignItemsBaseline">
          <span>{label}</span> {icon ? <i className="fa-solid fa-comments fa-xs"></i> : null}
        </small>
      </div>
      <div className="range-block-range">
        <input className="text_pole margin0" type="number" min={0} max={999999} placeholder={placeholder} value={shown} onChange={e => onChange(optNum(e.target.value))} />
      </div>
    </div>
  );
}

// ---- entry ---------------------------------------------------------------------------------------------

interface EntryProps {
  entry: WorldEntry;
  open: boolean;
  setOpen: (v: boolean) => void;
  onChange: (patch: Partial<WorldEntry>) => void;
  onDelete: () => void;
  onDuplicate: () => void;
  onMove: () => void;
}

function EntryEdit({ entry, onChange }: { entry: WorldEntry; onChange: EntryProps['onChange'] }) {
  const characters = useApp(s => s.characters);
  const cf = entry.characterFilter ?? { isExclude: false, names: [], tags: [] };
  const sources: Array<[keyof WorldEntry, string]> = [
    ['matchCharacterDescription', 'Character Description'],
    ['matchCharacterPersonality', 'Character Personality'],
    ['matchScenario', 'Scenario'],
    ['matchPersonaDescription', 'Persona Description'],
    ['matchCharacterDepthPrompt', "Character's Note"],
    ['matchCreatorNotes', "Creator's Notes"],
  ];
  const [moreOpen, setMoreOpen] = useState(false);
  const check = (k: keyof WorldEntry, label: string) => (
    <label className="checkbox flex-container alignItemsCenter flexNoGap">
      <input type="checkbox" checked={!!entry[k]} onChange={e => onChange({ [k]: e.target.checked })} />
      <span>{t(label)}</span>
    </label>
  );
  return (
    <div className="world_entry_edit">
      <div className="flex-container wide100p alignitemscenter">
        <div className="flex-container wide100p alignitemscenter">
          <Control label={t('Primary Keywords')} className="keyprimary flex1">
            <Select2 tags className="keyprimaryselect keyselect" placeholder={t('Keywords or Regexes')} value={entry.key} options={[]} onChange={v => onChange({ key: v })} />
          </Control>
          <Control label={t('Logic')} className="">
            <select className="text_pole widthFitContent margin0" value={entry.selectiveLogic ?? 0} onChange={e => onChange({ selectiveLogic: Number(e.target.value) })}>
              {LOGIC.map(([v, l]) => (
                <option key={v} value={v}>
                  {t(l)}
                </option>
              ))}
            </select>
          </Control>
          <Control label={t('Optional Filter')} className="keysecondary flex1">
            <Select2 tags className="keysecondaryselect keyselect" placeholder={t('Keywords or Regexes (ignored if empty)')} value={entry.keysecondary} options={[]} onChange={v => onChange({ keysecondary: v })} />
          </Control>
        </div>
        <div className="flex-container wide100p alignitemscenter">
          {entry.position === 7 ? (
            <Control label={t('Outlet Name')}>
              <Draft className="text_pole margin0" placeholder={t('Outlet Name')} value={entry.outletName ?? ''} onCommit={v => onChange({ outletName: v })} />
            </Control>
          ) : null}
          <Control label={t('Scan Depth')}>
            <input className="text_pole margin0" type="number" max={1000} placeholder={t('Use global setting')} value={entry.scanDepth ?? ''} onChange={e => onChange({ scanDepth: optNum(e.target.value) })} />
          </Control>
          <Control label={t('Case-Sensitive')}>
            <TriSelect value={entry.caseSensitive} onChange={v => onChange({ caseSensitive: v })} />
          </Control>
          <Control label={t('Whole Words')}>
            <TriSelect value={entry.matchWholeWords} onChange={v => onChange({ matchWholeWords: v })} />
          </Control>
          <Control label={t('Group Scoring')}>
            <TriSelect value={entry.useGroupScoring} onChange={v => onChange({ useGroupScoring: v })} />
          </Control>
          <Control label={t('Automation ID')}>
            <Draft className="text_pole margin0" placeholder={t('( None )')} value={entry.automationId ?? ''} onCommit={v => onChange({ automationId: v })} />
          </Control>
        </div>
        <div className="world_entry_thin_controls flex2">
          <div className="world_entry_form_control flex1">
            <label>
              <small>
                <span className="alignitemscenter flex-container flexnowrap wide100p justifySpaceBetween">
                  <span className="alignitemscenter flex-container">
                    <span className="mdhotkey_location">{t('Content')}</span>
                  </span>
                  <span>
                    (<span>{t('extension_token_counter', 'Tokens:')}</span>
                    &nbsp;
                    <span className="world_entry_form_token_counter"><TokenCount text={entry.content ?? ''} /></span>
                    )&nbsp;
                    <span className="world_entry_form_uid_value">(UID: {entry.uid})</span>
                  </span>
                  <div className="flex-container">
                    <div className="flex-container flexFlowColumn">
                      {check('excludeRecursion', 'Non-recursable')}
                      {check('preventRecursion', 'Prevent further recursion')}
                    </div>
                    <div className="flex-container flexFlowColumn">
                      {check('delayUntilRecursion', 'Delay until recursion')}
                      {check('ignoreBudget', 'Ignore budget')}
                    </div>
                  </div>
                </span>
              </small>
            </label>
            <Draft area codeEditor={templateSettings().enabled && templateSettings().code_editor} uid={entry.uid} id={`world_entry_content_${entry.uid}`} className="text_pole mdHotkeys" rows={8} placeholder={t('What this keyword should mean to the AI, sent verbatim')} value={entry.content ?? ''} onCommit={v => onChange({ content: v })} />
          </div>
        </div>
      </div>
      <div className="flex-container wide100p flexGap10">
        <div className="flex4 flex-container flexFlowColumn flexNoGap">
          <div className="flex-container justifySpaceBetween">
            <small>
              <span>{t('Inclusion Group')}</span>
            </small>
            <label className="checkbox_label flexNoGap margin-r5">
              <input type="checkbox" checked={!!entry.groupOverride} onChange={e => onChange({ groupOverride: e.target.checked })} />
              <span>
                <small>
                  <span>{t('Prioritize')}</span>
                </small>
              </span>
            </label>
          </div>
          <div className="range-block-range">
            <Draft className="text_pole margin0" placeholder={t('Only one entry with the same label will be activated')} value={entry.group ?? ''} onCommit={v => onChange({ group: v })} />
          </div>
        </div>
        <NumberCell label={t('Group Weight')} placeholder="100" value={entry.groupWeight ?? 100} onChange={v => onChange({ groupWeight: v ?? 100 })} />
        <NumberCell label={t('Sticky')} zeroEmpty icon placeholder={t('Non-sticky')} value={entry.sticky} onChange={v => onChange({ sticky: v ?? 0 })} />
        <NumberCell label={t('Cooldown')} zeroEmpty icon placeholder={t('No cooldown')} value={entry.cooldown} onChange={v => onChange({ cooldown: v ?? 0 })} />
        <NumberCell label={t('Delay')} zeroEmpty icon placeholder={t('No delay')} value={entry.delay} onChange={v => onChange({ delay: v ?? 0 })} />
      </div>
      <div className="flex-container wide100p flexGap10">
        <div className="flex4 flex-container flexFlowColumn flexNoGap">
          <div className="flex-container justifySpaceBetween">
            <small>{t('Filter to Characters or Tags')}</small>
            <label className="checkbox_label flexNoGap margin-r5">
              <input type="checkbox" checked={!!cf.isExclude} onChange={e => onChange({ characterFilter: { ...cf, isExclude: e.target.checked } })} />
              <span>
                <small>
                  <span>{t('Exclude')}</span>
                </small>
              </span>
            </label>
          </div>
          <div className="range-block-range">
            <Select2 value={cf.names} options={characters.map(c => ({ value: c.avatar.replace(/\.[^.]+$/, ''), label: c.name }))} onChange={v => onChange({ characterFilter: { ...cf, names: v } })} />
          </div>
        </div>
        <div className="flex4">
          <div className="flex-container justifySpaceBetween">
            <small>
              <span>{t('Filter to Generation Triggers')}</span>
            </small>
          </div>
          <div className="range-block-range">
            <Select2 value={(entry.triggers as string[] | undefined) ?? []} options={TRIGGERS.map(([v, l]) => ({ value: v, label: t(l) }))} onChange={v => onChange({ triggers: v })} />
          </div>
        </div>
      </div>
      <div className="flex-container flex1 justifySpaceBetween world_entry_form_horizontal">
        <div className="flex-container flexFlowColumn flexNoGap wi-enter-footer-text">
          <label className="checkbox flex-container">
            <input type="checkbox" checked={!!entry.selective} onChange={e => onChange({ selective: e.target.checked })} />
            <span>{t('Selective')}</span>
          </label>
          <label className="checkbox flex-container">
            <input type="checkbox" checked={!!entry.useProbability} onChange={e => onChange({ useProbability: e.target.checked })} />
            <span>{t('Use Probability')}</span>
          </label>
          <label className="checkbox flex-container">
            <input type="checkbox" checked={!!entry.addMemo} onChange={e => onChange({ addMemo: e.target.checked })} />
            <span>{t('Add Memo')}</span>
          </label>
        </div>
      </div>
      <div className="inline-drawer wide100p flexFlowColumn">
        <div className="inline-drawer-header inline-drawer-header-pointer userSettingsInnerExpandable mt-click-header" onClick={() => setMoreOpen(!moreOpen)}>
          <strong>{t('Additional Matching Sources')}</strong>
          <div className={`fa-solid inline-drawer-icon ${moreOpen ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
        </div>
        {moreOpen ? (
          <div className="inline-drawer-content flex-container flexFlowRow flexGap10 paddingBottom5px" style={{ display: 'flex' }}>
            <small className="flex-container flex1 flexFlowColumn">
              {sources.slice(0, 3).map(([k, l]) => (
                <span key={k}>{check(k, l)}</span>
              ))}
            </small>
            <small className="flex-container flex1 flexFlowColumn">
              {sources.slice(3).map(([k, l]) => (
                <span key={k}>{check(k, l)}</span>
              ))}
            </small>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** ST's #WIEntryHeaderTitlesPC, laid out with the entry header's own structure so the columns line up. */
function EntryColumnTitles() {
  const num = (label: string) => (
    <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap">
      <div className="mt-wi-col-num">
        <small>{label}</small>
      </div>
    </div>
  );
  return (
    <div id="WIEntryHeaderTitlesPC" className="world_entry textAlignCenter">
      <div className="world_entry_form wi-card-entry">
        <div className="inline-drawer wide100p">
          <div className="inline-drawer-header gap5px padding0">
            <span className="drag-handle">&#9776;</span>
            <div className="gap5px world_entry_thin_controls wide100p alignitemscenter">
              <div className="fa-fw fa-solid fa-circle-chevron-down inline-drawer-icon"></div>
              <div className="fa-solid fa-toggle-on killSwitch"></div>
              <div className="flex-container alignitemscenter wide100p">
                <div className="WIEntryTitleAndStatus flex-container flex1 alignitemscenter">
                  <small className="flex1 mt-wi-col-title">{t('Title/Memo')}</small>
                  <div className="mt-wi-col-status">
                    <small>{t('Strategy')}</small>
                  </div>
                </div>
                <div className="WIEnteryHeaderControls flex-container">
                  <div className="world_entry_form_control world_entry_form_radios wi-enter-footer-text">
                    <div className="mt-wi-col-position">
                      <small>{t('Position')}</small>
                    </div>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap">
                    <div className="mt-wi-col-depth"><small>{t('Depth')}</small></div>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap">
                    <div className="mt-wi-col-role">
                      <small>{t('Role')}</small>
                    </div>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap">
                    <div className="mt-wi-col-lifetime">
                      <small>{t('Lifespan')}</small>
                    </div>
                  </div>
                  {num(t('Order'))}
                  {num(t('Trigger %'))}
                </div>
              </div>
            </div>
            <i className="menu_button move_entry_button fa-solid fa-right-left"></i>
            <i className="menu_button duplicate_entry_button fa-solid fa-paste"></i>
            <i className="menu_button delete_entry_button fa-solid fa-trash-can"></i>
          </div>
        </div>
      </div>
    </div>
  );
}

function Entry({ entry, open, setOpen, onChange, onDelete, onDuplicate, onMove }: EntryProps) {
  const status = entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'normal';
  const inChat = entry.constant && entry.position === 4;
  const inHistory = !entry.constant || inChat;
  return (
    <div className={`world_entry ${entry.disable ? 'disabledWIEntry' : ''}`} data-uid={entry.uid}>
      <form className="world_entry_form wi-card-entry" onSubmit={e => e.preventDefault()}>
        <div className="inline-drawer wide100p">
          <div className="inline-drawer-header gap5px padding0">
            <span className="drag-handle">&#9776;</span>
            <div className="gap5px world_entry_thin_controls wide100p alignitemscenter">
              <div className={`fa-fw fa-solid inline-drawer-icon mt-click ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`} onClick={() => setOpen(!open)}></div>
              <div className={`fa-solid ${entry.disable ? 'fa-toggle-off' : 'fa-toggle-on'} killSwitch`} title={t("Toggle entry's active state.")} onClick={() => onChange({ disable: !entry.disable })}></div>
              <div className="flex-container alignitemscenter wide100p">
                <div className="WIEntryTitleAndStatus flex-container flex1 alignitemscenter">
                  <div className="flex-container flex1 mt-wi-col-title">
                    <Draft area className="text_pole" rows={1} name="comment" placeholder={t('Entry Title/Memo')} value={entry.comment ?? ''} onCommit={v => onChange({ comment: v })} />
                  </div>
                  <select
                    title={t('WI Entry Status:🔵 Constant🟢 Normal🔗 Vectorized', 'WI Entry Status:\n🔵 Constant\n🟢 Normal\n🔗 Vectorized')}
                    className="text_pole margin0 mt-wi-col-status"
                    value={status}
                    onChange={e => onChange({ constant: e.target.value === 'constant', vectorized: e.target.value === 'vectorized' })}
                  >
                    <option value="constant" title={t('WI_Entry_Status_Constant')}>
                      🔵
                    </option>
                    <option value="normal" title={t('WI_Entry_Status_Normal')}>
                      🟢
                    </option>
                    <option value="vectorized" title={t('WI_Entry_Status_Vectorized')}>
                      🔗
                    </option>
                  </select>
                </div>
                <div className="WIEnteryHeaderControls flex-container">
                  <div className="world_entry_form_control world_entry_form_radios wi-enter-footer-text" style={{ visibility: entry.constant ? 'visible' : 'hidden' }}>
                    <label className="WIEntryHeaderTitleMobile">{t('Position:')}</label>
                    <select name="position" className="text_pole margin0 mt-wi-col-position" aria-label={t('Position')} title={t(POSITION_TITLE)} disabled={!entry.constant} value={String(entry.position)} onChange={e => onChange({ position: Number(e.target.value) })}>
                      {POSITIONS.map(p => (
                        <option key={p.value} value={p.value}>
                          {p.key ? t(p.key, p.label) : p.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap" style={{ visibility: inChat ? 'visible' : 'hidden' }}>
                    <label className="WIEntryHeaderTitleMobile">{t('Depth')}</label>
                    <input aria-label={t('Insertion depth')} title={t(DEPTH_TITLE)} className="text_pole margin0 mt-wi-col-depth" type="number" min={0} max={9999} disabled={!inChat} value={entry.depth ?? 4} onChange={e => onChange({ depth: messageDepth(e.target.value) })} />
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap" style={{ visibility: inHistory ? 'visible' : 'hidden' }}>
                    <label className="WIEntryHeaderTitleMobile">{t('Role')}</label>
                    <select aria-label={t('Insertion role')} title={t('Insertion role:\nSystem ⚙️\nUser 👤\nAI 🤖')} className="text_pole margin0 mt-wi-col-role" disabled={!inHistory} value={entry.role ?? 0} onChange={e => onChange({ role: Number(e.target.value) })}>
                      <option value={0} title={t('System')}>{t('System')} ⚙️</option>
                      <option value={1} title={t('User')}>{t('User')} 👤</option>
                      <option value={2} title="AI">AI 🤖</option>
                    </select>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap" style={{ visibility: inHistory ? 'visible' : 'hidden' }}>
                    <label className="WIEntryHeaderTitleMobile">{t('Lifespan')}</label>
                    <select aria-label={t('Lifespan')} title={t(LIFETIME_TITLE)} className="text_pole margin0 mt-wi-col-lifetime" disabled={!inHistory} value={lifecycleOf(entry)} onChange={e => onChange(lifecyclePatch(entry, e.target.value))}>
                      <option value="turn">{t('Single turn')}</option>
                      <option value="persistent">{t('Persistent')}</option>
                    </select>
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap">
                    <label className="WIEntryHeaderTitleMobile">{t('Order:')}</label>
                    <input title={t('Order')} className="text_pole wideMax100px margin0 mt-wi-col-num" type="number" min={0} max={9999} value={entry.order} onChange={e => onChange({ order: Number(e.target.value) })} />
                  </div>
                  <div className="world_entry_form_control wi-enter-footer-text flex-container flexNoGap probabilityContainer">
                    <label className="WIEntryHeaderTitleMobile">{t('Trigger %:')}</label>
                    <input
                      title={t('Probability')}
                      className="text_pole wideMax100px margin0 mt-wi-col-num"
                      type="number"
                      min={0}
                      max={100}
                      disabled={!entry.useProbability}
                      value={entry.probability}
                      onChange={e => onChange({ probability: Number(e.target.value) })}
                    />
                  </div>
                </div>
              </div>
            </div>
            <i className="menu_button move_entry_button fa-solid fa-right-left" title={t('Move/Copy Entry to Another Lorebook')} onClick={onMove}></i>
            <i className="menu_button duplicate_entry_button fa-solid fa-paste" title={t('Duplicate world info entry')} onClick={onDuplicate}></i>
            <i className="menu_button delete_entry_button fa-solid fa-trash-can" title={t('Delete world info entry')} onClick={onDelete}></i>
          </div>
          {open ? (
            <div className="inline-drawer-content inline-drawer-outlet flex-container paddingBottom5px wide100p" style={{ display: 'flex' }}>
              <EntryEdit entry={entry} onChange={onChange} />
            </div>
          ) : null}
        </div>
      </form>
    </div>
  );
}

// ---- book editor -----------------------------------------------------------------------------------------

const PAGE_SIZES = [10, 25, 50, 100, 500, 1000];

function BookEditor({ name }: { name: string }) {
  const [book, setBook] = useState<WorldBook | null>(null);
  const [query, setQuery] = useState('');
  const [savedSort, setSort] = useLocalStorage('mytavern:wiSortRule', 'priority');
  const sort = SORTS.some(s => s.value === savedSort) ? savedSort : 'priority';
  const [pageSize, setPageSize] = useLocalStorage('mytavern:wiPageSize', 25);
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<Set<number>>(new Set());
  const [reloadTick, setReloadTick] = useState(0);
  useEffect(() => {
    let alive = true;
    setBook(null);
    void loadWorldInfo(name).then(b => alive && setBook(b ? structuredClone(b) : { entries: {} }));
    return () => {
      alive = false;
    };
  }, [name, reloadTick]);
  const persist = useMemo(
    () =>
      debounce((b: WorldBook) => {
        void saveWorldInfo(name, b).catch(err => notify('error', (err as Error).message));
      }, 800),
    [name],
  );
  useEffect(() => () => persist.flush(), [persist]);
  useEffect(() => setPage(0), [query, sort, pageSize]);
  const tokenEntries = sort.startsWith('tokens-') ? Object.values(book?.entries ?? {}) : [];
  const tokenCounts = useTokenCounts(tokenEntries.map(e => ({ text: e.content ?? '' })));
  const tokenKey = JSON.stringify(tokenCounts);
  const filtered = useMemo(() => {
    if (!book) return [];
    const q = query.trim().toLowerCase();
    let list = Object.values(book.entries);
    if (q) list = list.filter(e => (e.comment ?? '').toLowerCase().includes(q) || e.key.some(k => k.toLowerCase().includes(q)) || (e.content ?? '').toLowerCase().includes(q) || String(e.uid) === q);
    return sortEntries(list, sort, new Map(tokenEntries.map((e, i) => [e.uid, tokenCounts[i] ?? 0])));
  }, [book, query, sort, tokenKey]);
  if (!book) return null;

  const update = (next: WorldBook) => {
    setBook(next);
    persist(next);
  };
  const patchEntry = (uid: number, patch: Partial<WorldEntry>) => update({ ...book, entries: { ...book.entries, [uid]: { ...book.entries[uid], ...patch } } });
  const addEntry = () => {
    const uid = freeUid(book.entries);
    const e = newWorldEntry(uid, { displayIndex: Object.keys(book.entries).length } as Partial<WorldEntry>);
    update({ ...book, entries: { [uid]: e, ...book.entries } });
    setOpen(new Set([...open, uid]));
    setQuery('');
    setPage(0);
  };
  const removeEntry = async (uid: number) => {
    if (!(await callGenericPopup(`<h3>${escapeHtml(t('Delete world info entry with UID: ${0}?').replace('${0}', String(uid)))}</h3>${escapeHtml(t('This action is irreversible!'))}`, POPUP_TYPE.CONFIRM))) return;
    const entries = { ...book.entries };
    delete entries[uid];
    update({ ...book, entries });
  };
  const duplicateEntry = (uid: number) => {
    const n = freeUid(book.entries);
    update({ ...book, entries: { ...book.entries, [n]: { ...structuredClone(book.entries[uid]), uid: n, displayIndex: Object.keys(book.entries).length } } });
  };
  const moveEntry = async (uid: number) => {
    const others = worldNames.filter(n => n !== name);
    if (!others.length) return;
    const html = `<h3>${escapeHtml(t('Move/Copy Entry to Another Lorebook'))}</h3>
      <select id="mt_wi_move_target" class="text_pole">${others.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('')}</select>
      <label class="checkbox_label"><input id="mt_wi_move_copy" type="checkbox"><span>${escapeHtml(t('Copy'))}</span></label>`;
    let target = '';
    let copy = false;
    const r = await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', {
      onClosing: () => {
        target = (document.getElementById('mt_wi_move_target') as HTMLSelectElement | null)?.value ?? '';
        copy = !!(document.getElementById('mt_wi_move_copy') as HTMLInputElement | null)?.checked;
        return true;
      },
    });
    if (!r || !target) return;
    const dest = (await loadWorldInfo(target)) ?? { entries: {} };
    const next = structuredClone(dest);
    const n = freeUid(next.entries);
    next.entries[n] = { ...structuredClone(book.entries[uid]), uid: n, displayIndex: Object.keys(next.entries).length };
    await saveWorldInfo(target, next);
    if (!copy) {
      const entries = { ...book.entries };
      delete entries[uid];
      update({ ...book, entries });
    }
    await refreshSession();
  };
  const backfill = () => {
    const entries = { ...book.entries };
    for (const e of Object.values(entries)) if (!e.comment?.trim() && e.key.length) entries[e.uid] = { ...e, comment: e.key.join(', ') };
    update({ ...book, entries });
  };
  const applySorting = async () => {
    if (sort.startsWith('tokens-') && tokenCounts.some(n => n === undefined)) {
      notify('info', t('Token counts aren\'t done yet; apply the sort a bit later.'));
      return;
    }
    const count = Object.keys(book.entries).length;
    const result = await callGenericPopup(
      `<h3>${escapeHtml(t('Apply Current Sorting'))}</h3><span>${escapeHtml(t('Apply your current sorting to the "Order" field. The Order values will go down from the chosen number.'))}</span>`,
      POPUP_TYPE.INPUT,
      '100',
    );
    if (!result || typeof result !== 'string') return;
    const start = Number(result);
    if (!Number.isFinite(start) || start < 0) return;
    if (start < count) notify('warning', t('A number lower than the entry count has been chosen. All entries below that will default to 0.'));
    const entries = { ...book.entries };
    let current = start;
    for (const e of sortEntries(Object.values(entries), sort, new Map(tokenEntries.map((e, i) => [e.uid, tokenCounts[i] ?? 0])))) entries[e.uid] = { ...e, order: Math.max(current--, 0) };
    update({ ...book, entries });
  };

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages - 1);
  const shown = filtered.slice(current * pageSize, (current + 1) * pageSize);
  const setOpenOne = (uid: number, v: boolean) => {
    const next = new Set(open);
    if (v) next.add(uid);
    else next.delete(uid);
    setOpen(next);
  };
  return (
    <>
      <div className="flex-container alignitemscenter">
        <div id="world_popup_new" className="menu_button fa-solid fa-plus" title={t('New Entry')} onClick={addEntry}></div>
        <div id="OpenAllWIEntries" className="menu_button fa-solid fa-expand" title={t('Open all Entries')} onClick={() => setOpen(new Set(shown.map(e => e.uid)))}></div>
        <div id="CloseAllWIEntries" className="menu_button fa-solid fa-compress" title={t('Close all Entries')} onClick={() => setOpen(new Set())}></div>
        <div id="world_backfill_memos" className="menu_button fa-solid fa-notes-medical" title={t('Fill empty Memo/Titles with Keywords')} onClick={backfill}></div>
        <div id="world_apply_current_sorting" className="menu_button fa-solid fa-arrow-down-9-1" title={t('Apply current sorting as Order')} onClick={() => void applySorting()}></div>
        <input type="search" className="text_pole textarea_compact" id="world_info_search" placeholder={t('Search...')} value={query} onChange={e => setQuery(e.target.value)} />
        <select id="world_info_sort_order" className="text_pole textarea_compact" value={sort} onChange={e => setSort(e.target.value)}>
          {SORTS.map(s => (
            <option key={s.value} value={s.value}>
              {t(s.label)}
            </option>
          ))}
        </select>
        <div id="world_refresh" className="menu_button fa-solid fa-arrows-rotate" title={t('Refresh')} onClick={() => (persist.flush(), setReloadTick(x => x + 1))}></div>
        <div id="world_info_pagination">
          <div className="paginationjs">
            <div className="paginationjs-pages">
              <ul>
                <li className={`paginationjs-prev ${current === 0 ? 'disabled' : ''}`} onClick={() => current > 0 && setPage(current - 1)}>
                  <a>&lt;</a>
                </li>
                <li className="paginationjs-nav J-paginationjs-nav">{filtered.length ? `${current * pageSize + 1}-${Math.min(filtered.length, (current + 1) * pageSize)} .. ${filtered.length}` : '0'}</li>
                <li className={`paginationjs-next ${current >= pages - 1 ? 'disabled' : ''}`} onClick={() => current < pages - 1 && setPage(current + 1)}>
                  <a>&gt;</a>
                </li>
              </ul>
            </div>
            <div className="paginationjs-size-changer">
              <select value={pageSize} onChange={e => setPageSize(Number(e.target.value))}>
                {PAGE_SIZES.map(n => (
                  <option key={n} value={n}>
                    {n} {t('/ page')}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </div>
      <div id="world_popup_entries_list">
        {shown.length ? <EntryColumnTitles /> : null}
        {shown.map(e => (
          <Entry
            key={e.uid}
            entry={e}
            open={open.has(e.uid)}
            setOpen={v => setOpenOne(e.uid, v)}
            onChange={p => patchEntry(e.uid, p)}
            onDelete={() => void removeEntry(e.uid)}
            onDuplicate={() => duplicateEntry(e.uid)}
            onMove={() => void moveEntry(e.uid)}
          />
        ))}
      </div>
    </>
  );
}

// ---- global settings ----------------------------------------------------------------------------------------

function Slider({ label, info, warn, value, min, max, onChange }: { label: string; info?: string; warn?: string; value: number; min: number; max: number; onChange: (v: number) => void }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = (n: number) => Number.isFinite(n) && n !== value && onChange(Math.min(max, Math.max(min, n)));
  return (
    <div className="alignitemscenter flex-container flexFlowColumn flexGrow flexShrink gap0 flexBasis48p">
      <small>
        <span>{label}</span> {info ? <div className="fa-solid fa-circle-info opacity50p" title={info}></div> : null}
        {warn ? <div className="fa-solid fa-triangle-exclamation opacity50p" title={warn}></div> : null}
      </small>
      <input className="neo-range-slider" type="range" min={min} max={max} step={1} value={v} onChange={e => setV(Number(e.target.value))} onMouseUp={() => commit(v)} onTouchEnd={() => commit(v)} onKeyUp={() => commit(v)} />
      <input className="neo-range-input" type="number" min={min} max={max} step={1} value={v} onChange={e => setV(Number(e.target.value))} onBlur={() => commit(v)} />
    </div>
  );
}

function GlobalSettings() {
  useVersion();
  const [open, setOpen] = useState(false);
  const s = st.settings;
  if (!s) return null;
  const wi = s.worldInfo;
  const set = (patch: Partial<typeof wi>) => void saveSettings({ worldInfo: { ...wi, ...patch } }, { reload: true });
  const checks: Array<[keyof typeof wi, string, string]> = [
    ['includeNames', 'Include Names', 'Include names with each message into the context for scanning'],
    ['recursive', 'Recursive Scan', 'Entries can activate other entries by mentioning their keywords'],
    ['caseSensitive', 'Case Sensitive', 'Lookup for the entry keys in the context will respect the case'],
    ['matchWholeWords', 'Match Whole Words', 'If the entry key consists of only one word, it would not be matched as part of other words'],
    ['useGroupScoring', 'Use Group Scoring', 'Only the entries with the most number of key matches will be selected for Inclusion Group filtering'],
    ['overflowAlert', 'Alert On Overflow', 'Alert if your world info is greater than the allocated budget.'],
  ];
  return (
    <div className="flex1 flex alignSelfStart range-block">
      <div className="range-block-title justifyLeft">
        <small>{t('Global World Info/Lorebook activation settings')}</small>
      </div>
      <div className="inline-drawer wide100p flexFlowColumn">
        <div className="standoutHeader inline-drawer-header mt-click-header" onClick={() => setOpen(!open)}>
          <b>
            <span>{t('Click to expand')}</span>
          </b>
          <div className={`fa-solid inline-drawer-icon ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
        </div>
        {open ? (
          <div className="inline-drawer-content" style={{ display: 'block' }}>
            <div id="wiActivationSettings" className="flex-container">
              <div id="wiSliders" className="flex2 flex-container">
                <Slider label={t('Scan Depth')} value={wi.depth} min={0} max={1000} onChange={v => set({ depth: v })} />
                <Slider label={t('Context %')} value={wi.budgetPercent} min={1} max={100} onChange={v => set({ budgetPercent: v })} />
                <Slider label={t('Budget Cap')} info={t('(0 = disabled)')} value={wi.budgetCap} min={0} max={65536} onChange={v => set({ budgetCap: v })} />
                <Slider label={t('Min Activations')} warn={t('(disabled when max recursion steps are used)')} value={wi.minActivations} min={0} max={100} onChange={v => set({ minActivations: v })} />
                <Slider label={t('Max Depth')} info={t('(0 = unlimited, use budget)')} value={wi.minActivationsDepthMax} min={0} max={100} onChange={v => set({ minActivationsDepthMax: v })} />
                <Slider
                  label={t('Max Recursion Steps')}
                  warn={t("0 = unlimited, 1 = scans once and doesn't recurse, 2 = scans once and recurses once, etc")}
                  value={wi.maxRecursionSteps}
                  min={0}
                  max={10}
                  onChange={v => set({ maxRecursionSteps: v })}
                />
                <div className="alignitemscenter flex-container flexFlowColumn flexGrow flexShrink flexBasis48p">
                  <small>{t('Insertion Strategy')}</small>
                  <select id="world_info_character_strategy" className="flexGrow margin0" value={wi.characterStrategy} onChange={e => set({ characterStrategy: Number(e.target.value) })}>
                    <option value={0}>{t('Sorted Evenly')}</option>
                    <option value={1}>{t('Character Lore First')}</option>
                    <option value={2}>{t('Global Lore First')}</option>
                  </select>
                </div>
              </div>
              <div id="wiCheckboxes" className="flex1 flex-container flexFlowColumn">
                {checks.map(([k, label, title]) => (
                  <label key={k} title={t(title)} className="checkbox_label flex1">
                    <input type="checkbox" checked={!!wi[k]} onChange={e => set({ [k]: e.target.checked })} />
                    <small className="whitespacenowrap flex1">{t(label)}</small>
                  </label>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ActiveBooks() {
  useVersion();
  const s = st.settings;
  if (!s) return null;
  return (
    <div id="WIMultiSelector" className="flex1 flex alignSelfStart range-block">
      <div className="range-block-title justifyLeft">
        <span>
          <small>{t('Active World(s) for all chats')}</small>
        </span>
      </div>
      <div className="range-block-range">
        <Select2
          id="world_info"
          placeholder={t('No Worlds active. Click here to select.')}
          value={s.globalLorebooks ?? []}
          options={worldNames.map(n => ({ value: n, label: n }))}
          onChange={v => void saveSettings({ globalLorebooks: v }, { reload: true })}
          onChoiceClick={name => worldNames.includes(name) && window.dispatchEvent(new CustomEvent('mt-world-select', { detail: name }))}
        />
      </div>
    </div>
  );
}

// ---- panel --------------------------------------------------------------------------------------------------

export function WorldInfoPanel() {
  useVersion();
  const [selected, setSelected] = useLocalStorage<string>('mytavern:wiSelected', '');
  const [, force] = useState(0);
  // ST openWorldInfoEditor(name) (st-compat.ts)
  useEffect(() => {
    const onSelect = (e: Event) => setSelected(String((e as CustomEvent).detail ?? ''));
    window.addEventListener('mt-world-select', onSelect);
    return () => window.removeEventListener('mt-world-select', onSelect);
  });
  const current = worldNames.includes(selected) ? selected : '';
  const refresh = () => force(x => x + 1);
  const create = async () => {
    const name = await callGenericPopup(`<h3>${escapeHtml(t('Create a new World Info'))}</h3>${escapeHtml(t('Enter a name for the new file:'))}`, POPUP_TYPE.INPUT, 'New World');
    if (!name || typeof name !== 'string') return;
    if (!(await createNewWorldInfo(name))) return;
    setSelected(name);
    refresh();
  };
  const importBook = async () => {
    const files = await pickFile('.json,.lorebook', true);
    for (const f of files) {
      try {
        const data = JSON.parse(await getFileText(f));
        const name = f.name.replace(/\.(json|lorebook)$/i, '');
        if (worldNames.includes(name) && !(await callGenericPopup(t('Overwrite existing World Info?', `World Info "${name}" already exists. Overwrite?`), POPUP_TYPE.CONFIRM))) continue;
        const book = normalizeWorldBook(data.entries ? data : { entries: data }, name);
        await saveWorldInfo(name, book);
        setSelected(name);
        notify('success', t('World Info "${0}" imported successfully!').replace('${0}', name));
      } catch (err) {
        notify('error', `${f.name}: ${(err as Error).message}`);
      }
    }
    refresh();
  };
  const exportBook = async () => {
    const b = await loadWorldInfo(current);
    if (b) download(JSON.stringify({ entries: b.entries }, null, 4), `${current}.json`, 'application/json');
  };
  const rename = async () => {
    const name = await callGenericPopup(t('Rename World Info'), POPUP_TYPE.INPUT, current);
    if (!name || typeof name !== 'string' || name === current) return;
    const r = await renameWorldInfo(current, name);
    setSelected(r);
    await refreshSession();
  };
  const duplicate = async () => {
    const b = await loadWorldInfo(current);
    if (!b) return;
    const name = await callGenericPopup(t('Duplicate World Info'), POPUP_TYPE.INPUT, `${current}`);
    if (!name || typeof name !== 'string' || worldNames.includes(name)) return;
    await saveWorldInfo(name, structuredClone(b));
    setSelected(name);
  };
  const remove = async () => {
    if (!(await callGenericPopup(`<h3>${escapeHtml(`Delete the World/Lorebook: "${current}"?`)}</h3>${escapeHtml(t('This action is irreversible!'))}`, POPUP_TYPE.CONFIRM))) return;
    await deleteWorldInfo(current);
    setSelected('');
    await refreshSession();
  };
  const needBook = (fn: () => void) => () => (current ? fn() : undefined);
  return (
    <div className="flex-container flexFlowColumn mt-wi-panel">
      <div className="flex-container alignitemscenter gap10px">
        <div id="WI_panel_pin_div" title={t('Locked = World Editor will stay open')}>
          <input type="checkbox" id="WI_panel_pin" />
          <label htmlFor="WI_panel_pin">
            <div className="unchecked fa-solid fa-unlock"></div>
            <div className="checked fa-solid fa-lock"></div>
          </label>
        </div>
        <h3 className="margin0">
          <span>{t('Worlds/Lorebooks')}</span>
          <a href="https://docs.sillytavern.app/usage/core-concepts/worldinfo/" className="notes-link" target="_blank" rel="noreferrer">
            <span className="fa-solid fa-circle-question note-link-span"></span>
          </a>
        </h3>
      </div>
      <div id="wi-holder" className="margin5">
        <div id="wiTopBlock" className="flex-container">
          <ActiveBooks />
          <GlobalSettings />
        </div>
        <div id="world_popup">
          <hr />
          <div className="flex-container alignitemscenter">
            <div id="world_create_button" className="menu_button menu_button_icon" onClick={() => void create()}>
              <i className="fa-solid fa-globe"></i>
              <span>{t('Create')}</span>
            </div>
            <small>{t('or')}</small>
            <select id="world_editor_select" className="flex1" value={current} onChange={e => setSelected(e.target.value)}>
              <option value="">{t('--- Pick to Edit ---')}</option>
              {worldNames.map(n => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
            <div id="world_import_button" className="menu_button fa-solid fa-file-import" title={t('Import World Info')} onClick={() => void importBook()}></div>
            <div id="world_popup_export" className="menu_button fa-solid fa-file-export" title={t('Export World Info')} onClick={needBook(() => void exportBook())}></div>
            <div id="world_popup_name_button" className="menu_button fa-pencil fa-solid" title={t('Rename World Info')} onClick={needBook(() => void rename())}></div>
            <div id="world_duplicate" className="menu_button fa-solid fa-paste" title={t('Duplicate World Info')} onClick={needBook(() => void duplicate())}></div>
            <div id="world_popup_delete" className="menu_button fa-solid fa-trash-can redWarningBG" title={t('Delete World Info')} onClick={needBook(() => void remove())}></div>
          </div>
          {current ? <BookEditor key={current} name={current} /> : null}
        </div>
      </div>
    </div>
  );
}
