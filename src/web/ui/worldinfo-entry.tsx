/**
 * A world info entry's settings, laid out like ST's entry editor: the strategy, position and order
 * fields, keys, content, groups, timed effects and filters. The world info explorer
 * (worldinfo-explorer.tsx) shows it in place of the list when an entry is opened.
 */
import { lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import type { WorldEntry } from '@core/st/types';
import { lifecycleOf, setLifecycle, messageDepth } from '@core/prompt/lifecycle';
import { folderOf, normalizeFolder } from '@core/worldinfo/folders';
import { entryImage, entryType, isImageType, setEntryImage } from '@core/worldinfo/file-types';
import { download, pickFile } from '../st/util';
import { TokenCount } from './token-count';
import { t } from '../i18n';
import { useApp } from '../store';
import { Select2 } from './kit';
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

const tri = (v: boolean | null | undefined) => (v == null ? 'null' : String(v));
const triVal = (v: string) => (v === 'null' ? null : v === 'true');
const optNum = (v: string) => (v === '' ? null : Number(v));

// ---- small inputs ------------------------------------------------------------------------------------------

/** Local draft committed on blur, so typing doesn't re-sort or save on every keystroke. */
function Draft({ value, onCommit, area, codeEditor, uid, ...rest }: { value: string; onCommit: (v: string) => void; area?: boolean; codeEditor?: boolean; uid?: number; id?: string; className?: string; placeholder?: string; rows?: number; name?: string; list?: string }) {
  const [v, setV] = useState(value);
  const [editing, setEditing] = useState(false);
  useEffect(() => setV(value), [value]);
  // a row scrolled out of the list unmounts without a blur: keep what was typed
  const pending = useRef({ v, value, onCommit });
  pending.current = { v, value, onCommit };
  useEffect(() => () => {
    const p = pending.current;
    if (p.v !== p.value) p.onCommit(p.v);
  }, []);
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

// ---- the settings form ---------------------------------------------------------------------------------

function EntryEdit({ entry, onChange, folders, onFolder }: EntryPageProps) {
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
          <Control label={t('Folder')} className="flex1 mt-wi-folder-field" title={t('Folders only organize the book; activation and insertion order ignore them. Nested folders are separated by /')}>
            <Draft className="text_pole margin0" list="mt_wi_folders" placeholder={t('( Top level )')} value={folderOf(entry)} onCommit={v => onFolder(normalizeFolder(v))} />
            <datalist id="mt_wi_folders">{folders.map(f => <option key={f} value={f} />)}</datalist>
          </Control>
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
            <Draft area codeEditor={templateSettings().enabled && templateSettings().code_editor} uid={entry.uid} id={`world_entry_content_${entry.uid}`} className="text_pole mdHotkeys" rows={8} placeholder={isImageType(entryType(entry.comment ?? '')) ? t('A caption of the picture: sent as the text of its message') : t('What this keyword should mean to the AI, sent verbatim')} value={entry.content ?? ''} onCommit={v => onChange({ content: v })} />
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


// ---- the entry page -----------------------------------------------------------------------------------------

export interface EntryPageProps {
  entry: WorldEntry;
  onChange: (patch: Partial<WorldEntry>) => void;
  /** the book's folders, offered by the folder field */
  folders: string[];
  onFolder: (folder: string) => void;
}

/**
 * myTavern places triggered (green) entries itself; position applies to constant (blue) entries only.
 * An image entry with a picture always goes in the chat, with a user message (core/worldinfo/file-types.ts).
 */
const pictured = (e: WorldEntry): boolean => !!entryImage(e);
export const inChatOf = (e: WorldEntry): boolean => !!e.constant && (e.position === 4 || pictured(e));
export const inHistoryOf = (e: WorldEntry): boolean => !e.constant || inChatOf(e);
/** ST's marks for an entry's strategy */
export const statusIcon = (e: WorldEntry): string => (e.constant ? '🔵' : e.vectorized ? '🔗' : '🟢');
export const strategyLabel = (e: WorldEntry): string => (e.constant ? t('WI_Entry_Status_Constant', 'Constant') : e.vectorized ? t('WI_Entry_Status_Vectorized', 'Vectorized') : t('WI_Entry_Status_Normal', 'Normal'));
export function positionLabel(e: WorldEntry): string {
  const p = POSITIONS.find(x => x.value === (pictured(e) ? '4' : String(e.position)));
  return p ? t(p.key, p.label) : String(e.position);
}
export const roleLabel = (e: WorldEntry): string => (pictured(e) ? t('User') : [t('System'), t('User'), 'AI'][Number(e.role ?? 0)] ?? '');
export const lifecycleLabel = (e: WorldEntry): string => (lifecycleOf(e) === 'persistent' ? t('Persistent') : t('Single turn'));

/** The whole entry: title and switch, the fields ST shows in an entry's header, then its settings. */
export function EntryPage({ entry, onChange, folders, onFolder }: EntryPageProps) {
  const status = entry.constant ? 'constant' : entry.vectorized ? 'vectorized' : 'normal';
  const inChat = inChatOf(entry);
  const inHistory = inHistoryOf(entry);
  const imageType = entryType(entry.comment ?? '');
  const picture = pictured(entry);
  return (
    <div className={`world_entry mt-wi-page ${entry.disable ? 'disabledWIEntry' : ''}`} data-uid={entry.uid}>
      <form className="world_entry_form wi-card-entry" onSubmit={e => e.preventDefault()}>
        <div className="mt-wi-page-head">
          <div className={`fa-solid ${entry.disable ? 'fa-toggle-off' : 'fa-toggle-on'} killSwitch mt-click`} title={t("Toggle entry's active state.")} onClick={() => onChange({ disable: !entry.disable })}></div>
          <Draft className="text_pole mt-wi-page-title" name="comment" placeholder={t('Entry Title/Memo')} value={entry.comment ?? ''} onCommit={v => onChange({ comment: v })} />
        </div>
        {isImageType(imageType) ? <ImagePreview entry={entry} onImage={url => {
          const copy = { ...entry };
          setEntryImage(copy, url);
          onChange({ mytavern: copy.mytavern });
        }} /> : null}
        <div className="flex-container wide100p alignitemscenter mt-wi-page-fields">
          <Control label={t('Strategy')} className="">
            <select
              aria-label={t('Strategy')}
              title={t('WI Entry Status:🔵 Constant🟢 Normal🔗 Vectorized', 'WI Entry Status:\n🔵 Constant\n🟢 Normal\n🔗 Vectorized')}
              className="text_pole margin0"
              value={status}
              onChange={e => onChange({ constant: e.target.value === 'constant', vectorized: e.target.value === 'vectorized' })}
            >
              <option value="constant">🔵 {t('WI_Entry_Status_Constant', 'Constant')}</option>
              <option value="normal">🟢 {t('WI_Entry_Status_Normal', 'Normal')}</option>
              <option value="vectorized">🔗 {t('WI_Entry_Status_Vectorized', 'Vectorized')}</option>
            </select>
          </Control>
          {entry.constant && !picture ? (
            <Control label={t('Position')} className="">
              <select name="position" className="text_pole margin0" aria-label={t('Position')} title={t(POSITION_TITLE)} value={String(entry.position)} onChange={e => onChange({ position: Number(e.target.value) })}>
                {POSITIONS.map(p => (
                  <option key={p.value} value={p.value}>
                    {p.key ? t(p.key, p.label) : p.label}
                  </option>
                ))}
              </select>
            </Control>
          ) : null}
          {inChat ? (
            <Control label={t('Depth')} className="">
              <input aria-label={t('Insertion depth')} title={t(DEPTH_TITLE)} className="text_pole margin0 mt-wi-page-num" type="number" min={0} max={9999} value={entry.depth ?? 4} onChange={e => onChange({ depth: messageDepth(e.target.value) })} />
            </Control>
          ) : null}
          {inHistory && !picture ? (
            <Control label={t('Role')} className="">
              <select aria-label={t('Insertion role')} title={t('Insertion role:\nSystem ⚙️\nUser 👤\nAI 🤖')} className="text_pole margin0" value={entry.role ?? 0} onChange={e => onChange({ role: Number(e.target.value) })}>
                <option value={0} title={t('System')}>{t('System')} ⚙️</option>
                <option value={1} title={t('User')}>{t('User')} 👤</option>
                <option value={2} title="AI">AI 🤖</option>
              </select>
            </Control>
          ) : null}
          {inHistory ? (
            <Control label={t('Lifespan')} className="">
              <select aria-label={t('Lifespan')} title={t(LIFETIME_TITLE)} className="text_pole margin0" value={lifecycleOf(entry)} onChange={e => onChange(lifecyclePatch(entry, e.target.value))}>
                <option value="turn">{t('Single turn')}</option>
                <option value="persistent">{t('Persistent')}</option>
              </select>
            </Control>
          ) : null}
          <Control label={t('Order')} className="">
            <input aria-label={t('Order')} title={t('Order')} className="text_pole margin0 mt-wi-page-num" type="number" min={0} max={9999} value={entry.order} onChange={e => onChange({ order: Number(e.target.value) })} />
          </Control>
          <Control label={t('Trigger %')} className="">
            <input aria-label={t('Probability')} title={t('Probability')} className="text_pole margin0 mt-wi-page-num" type="number" min={0} max={100} disabled={!entry.useProbability} value={entry.probability} onChange={e => onChange({ probability: Number(e.target.value) })} />
          </Control>
        </div>
        <EntryEdit entry={entry} onChange={onChange} folders={folders} onFolder={onFolder} />
      </form>
    </div>
  );
}

/** An image entry's picture: shown with its size, replaced from a file or saved as one. */
function ImagePreview({ entry, onImage }: { entry: WorldEntry; onImage: (url: string | null) => void }) {
  const url = entryImage(entry);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => setSize(null), [url]);
  const replace = async () => {
    const [file] = await pickFile('image/png,image/jpeg,image/webp,image/gif');
    if (file) onImage(await readDataUrl(file));
  };
  const save = async () => {
    if (url) download(await (await fetch(url)).blob(), entry.comment || 'image', url.slice(5, url.indexOf(';')));
  };
  return (
    <div className="mt-wi-image">
      {url ? <img src={url} alt={entry.comment} onLoad={e => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} /> : <div className="mt-wi-image-none">{t('No picture yet')}</div>}
      <div className="mt-wi-image-info">
        {url ? <span>{size ? `${size.w} × ${size.h}` : ''}{' · '}{Math.round((url.length * 0.75) / 1024).toLocaleString()} KB</span> : null}
        <small>{t('The picture goes with a user message where the entry is placed; the content below is its caption, sent as its text (alone when pictures are not sent).')}</small>
        <div className="flex-container">
          <button type="button" className="menu_button" onClick={() => void replace()}>{url ? t('Replace') : t('Choose a picture')}</button>
          {url ? <button type="button" className="menu_button" onClick={() => void save()}>{t('Download')}</button> : null}
        </div>
      </div>
    </div>
  );
}

/** A file as a data URL. */
export function readDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
