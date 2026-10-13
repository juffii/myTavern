/**
 * Tavern Helper (JS-Slash-Runner) panel, laid out like TH 4.x's Vue panel (src/Panel.vue): version
 * line, the 渲染 / 脚本 / 工具 / 优化 / 开发 tabs, and the script library with toolbar, search, the
 * global / character / preset containers, folders and drag sorting.
 */
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cloneDeep, debounce, escapeRegExp, isEmpty, isEqual, pick } from 'lodash-es';
import DOMPurify from 'dompurify';
import { st, chat, extensionSettings } from '../st/state';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { download, getFileText, pickFile, uuidv4 } from '../st/util';
import {
  runtime,
  getTrees,
  setTrees,
  normalizeScript,
  normalizeTree,
  thSettings,
  isSourceEnabled,
  setSourceEnabled,
  type Script,
  type ScriptFolder,
  type ScriptSource,
  type ScriptTree,
} from '../st/th/scripts';
import { TH_VERSION } from '../st/th/index';
import { getVariables, replaceVariables, type VariableOption } from '../st/th/variables';
import {
  audioMasterEnabled,
  audioState,
  getAudioList,
  getAudioSettings,
  pauseAudio,
  playAudio,
  replaceAudioList,
  seekAudio,
  setAudioMasterEnabled,
  setAudioSettings,
  subscribeAudio,
} from '../st/th/audio';
import { iframeLogs, type LogLevel } from '../st/th/logs';
import { liveListener } from '../st/th/listener';
import { applyOptimizations } from '../st/th/optimize';
import { renderAllFrontends } from '../st/frames';
import { getConverter } from '../st/format';
import { chatRenderer } from '../st/chat-dom';
import { eventSource, event_types } from '../st/bus';
import { SlashCommandParser } from '../st/slash';
import { KNOWN_MACROS } from '@core/macros/engine';
import { notify, saveSettings, useApp } from '../store';
import { Modal, useLocalStorage, useVersion } from './kit';
import { t } from '../i18n';
import './tavern-helper.css';
import { SearchBar, quoteColor, quoteTextColor, regexFromString, thTools, type ThTool } from './th-tools';

const saveExt = () => void saveSettings({ extensionSettings: extensionSettings() });

const SOURCE_LABEL: Record<ScriptSource, string> = { global: 'Global script library', character: 'Character script library', preset: 'Preset script library' };

function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(getConverter().makeHtml(text));
}

function showHtml(html: string): void {
  void callGenericPopup(`<div class="th-markdown">${html}</div>`, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, okButton: t('Close'), allowVerticalScrolling: true });
}

async function confirmHtml(html: string): Promise<boolean> {
  return (await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', { okButton: t('OK'), cancelButton: t('Cancel') })) === POPUP_RESULT.AFFIRMATIVE;
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

const matches = (query: RegExp | null, text: string) => query === null || query.test(text);

function useSubscribe(subscribe: (fn: () => void) => () => void): void {
  const counter = useRef(0);
  useSyncExternalStore(
    fn =>
      subscribe(() => {
        counter.current++;
        fn();
      }),
    () => counter.current,
  );
}

// ---- small TH components (panel/component) ---------------------------------------------------------------

function Toggle({ checked, onChange, disabled, title }: { checked: boolean; onChange: (v: boolean) => void; disabled?: boolean; title?: string }) {
  return (
    <div
      role="switch"
      aria-checked={checked}
      tabIndex={0}
      title={title}
      className={`th-toggle${checked ? ' on' : ''}${disabled ? ' disabled' : ''}`}
      aria-disabled={disabled || undefined}
      onKeyDown={e => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (!disabled) onChange(!checked);
        }
      }}
      onClick={e => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span />
    </div>
  );
}

function Box({ legend, children, className = '' }: { legend?: ReactNode; children: ReactNode; className?: string }) {
  return legend ? (
    <fieldset className={`th-box th-fieldset ${className}`}>
      <legend>{legend}</legend>
      {children}
    </fieldset>
  ) : (
    <div className={`th-box ${className}`}>{children}</div>
  );
}

function Row({ title, description, children, className = '' }: { title: ReactNode; description?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`th-row ${className}`}>
      <div className="th-row-text">
        <div className="th-row-title">{title}</div>
        {description ? <div className="th-row-desc">{description}</div> : null}
      </div>
      {children !== undefined ? <div className="th-row-content">{children}</div> : null}
    </div>
  );
}

function Divider() {
  return <div className="th-divider" />;
}

/** TH Item with a #detail slot: the header toggles the detail part. */
function Collapsible({ title, description, content, children, storageKey }: { title: ReactNode; description?: ReactNode; content?: ReactNode; children: ReactNode; storageKey: string }) {
  const [open, setOpen] = useLocalStorage(storageKey, false);
  return (
    <div className={`th-box th-collapsible${open ? ' expanded' : ''}`}>
      <div className="th-row th-collapsible-head" onClick={() => setOpen(!open)}>
        <div className="th-row-text">
          <div className="th-row-title">{title}</div>
          {description ? <div className="th-row-desc">{description}</div> : null}
        </div>
        {content !== undefined ? <div className="th-row-content">{content}</div> : null}
      </div>
      {open ? (
        <div className="th-collapsible-content">
          <div className="th-divider th-divider-major" />
          {children}
        </div>
      ) : null}
    </div>
  );
}

function RadioGroup<T extends string>({ value, options, onChange }: { value: T; options: Array<{ value: T; label: string }>; onChange: (v: T) => void }) {
  return (
    <div className="th-radio-group">
      {options.map(o => (
        <div key={o.value} className={`th-radio-button${o.value === value ? ' selected' : ''}`} onClick={() => o.value !== value && onChange(o.value)}>
          {o.label}
        </div>
      ))}
    </div>
  );
}

function ThButton({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <div className="th-button" onClick={onClick}>
      {children}
    </div>
  );
}

/** TH TargetSelector: choose a script library. */
function useTargetPicker(): [ReactNode, (title: string, initial?: ScriptSource) => Promise<ScriptSource | null>] {
  const [req, setReq] = useState<{ title: string; value: ScriptSource; resolve: (v: ScriptSource | null) => void } | null>(null);
  const pickTarget = (title: string, initial: ScriptSource = 'global') =>
    new Promise<ScriptSource | null>(resolve => setReq({ title, value: initial === 'character' && !st.character ? 'global' : initial, resolve }));
  const close = (v: ScriptSource | null) => {
    req?.resolve(v);
    setReq(null);
  };
  const options = (['global', 'character', 'preset'] as ScriptSource[]).filter(s => s !== 'character' || !!st.character);
  const node = req ? (
    <Modal
      title={req.title}
      onClose={() => close(null)}
      footer={
        <>
          <div className="menu_button" onClick={() => close(req.value)}>
            {t('Confirm')}
          </div>
          <div className="menu_button" onClick={() => close(null)}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <select className="text_pole" value={req.value} onChange={e => setReq({ ...req, value: e.target.value as ScriptSource })}>
        {options.map(s => (
          <option key={s} value={s}>
            {t(SOURCE_LABEL[s])}
          </option>
        ))}
      </select>
    </Modal>
  ) : null;
  return [node, pickTarget];
}

// ---- script library operations --------------------------------------------------------------------------

function commit(source: ScriptSource): void {
  setTrees(source, getTrees(source));
}

function removeFrom(trees: ScriptTree[], id: string): ScriptTree | undefined {
  const i = trees.findIndex(t => t.id === id);
  if (i !== -1) return trees.splice(i, 1)[0];
  for (const t of trees) {
    if (t.type !== 'folder') continue;
    const j = t.scripts.findIndex(s => s.id === id);
    if (j !== -1) return t.scripts.splice(j, 1)[0];
  }
  return undefined;
}

function findIn(trees: ScriptTree[], id: string): ScriptTree | undefined {
  for (const t of trees) {
    if (t.id === id) return t;
    if (t.type === 'folder') {
      const s = t.scripts.find(x => x.id === id);
      if (s) return s;
    }
  }
  return undefined;
}

function pushTo(target: ScriptSource, item: ScriptTree): void {
  const trees = getTrees(target);
  trees.push(item);
  setTrees(target, trees);
}

function moveItem(from: ScriptSource, id: string, to: ScriptSource): void {
  if (from === to) return;
  const trees = getTrees(from);
  const item = removeFrom(trees, id);
  if (!item) return;
  setTrees(from, trees);
  pushTo(to, item);
}

function copyItem(from: ScriptSource, id: string, to: ScriptSource): void {
  const item = findIn(getTrees(from), id);
  if (!item) return;
  const copied = cloneDeep(item);
  copied.id = uuidv4();
  copied.enabled = false;
  if (copied.type === 'folder') for (const s of copied.scripts) s.id = uuidv4();
  pushTo(to, copied);
}

function deleteItem(source: ScriptSource, id: string): void {
  const trees = getTrees(source);
  removeFrom(trees, id);
  setTrees(source, trees);
}

/** Drop `id` (from `from`) next to `refId` / at the end of `folderId` or of the library `to`. */
function relocate(from: ScriptSource, id: string, to: ScriptSource, folderId: string | null, refId: string | null, after: boolean): void {
  if (refId === id || folderId === id) return;
  const fromTrees = getTrees(from);
  const item = removeFrom(fromTrees, id);
  if (!item) return;
  const toTrees = from === to ? fromTrees : getTrees(to);
  const folder = folderId ? (toTrees.find(t => t.id === folderId && t.type === 'folder') as ScriptFolder | undefined) : undefined;
  if (folderId && (!folder || item.type === 'folder')) {
    setTrees(from, getTrees(from));
    return;
  }
  const list: ScriptTree[] = folder ? folder.scripts : toTrees;
  let index = refId ? list.findIndex(t => t.id === refId) : -1;
  if (index === -1) index = list.length;
  else if (after) index++;
  list.splice(index, 0, item as any);
  setTrees(to, toTrees);
  if (from !== to) setTrees(from, fromTrees);
}

/** TH's backward (3.x) script export `{ name, content, buttons, … }` → a script tree. */
function parseImported(raw: any): ScriptTree {
  if (raw && typeof raw === 'object' && Array.isArray(raw.buttons) && !raw.button) {
    raw = { type: 'script', enabled: raw.enabled, name: raw.name, id: raw.id, content: raw.content, info: raw.info, button: { enabled: true, buttons: raw.buttons }, data: raw.data ?? {} };
  }
  const tree = normalizeTree(cloneDeep(raw));
  tree.enabled = false;
  tree.id = uuidv4();
  if (tree.type === 'folder') for (const s of tree.scripts) s.id = uuidv4();
  return tree;
}

async function importFiles(target: ScriptSource): Promise<void> {
  const files = await pickFile('.json', true);
  for (const f of files) {
    try {
      const tree = parseImported(JSON.parse(await getFileText(f)));
      pushTo(target, tree);
      notify('success', tree.type === 'folder' ? t`Imported script folder '${tree.name}'` : t`Imported script '${tree.name}'`);
    } catch (err) {
      notify('error', (err as Error).message, t`Could not import script file '${f.name}'`);
    }
  }
}

// ---- drag sorting (vue-draggable-plus in TH) --------------------------------------------------------------

let dragging: { source: ScriptSource; id: string; folder: boolean } | null = null;
let handleArmed = false;
window.addEventListener('pointerup', () => (handleArmed = false));

type DropPos = 'before' | 'after' | 'into' | null;

function useDropTarget(opts: { accept: (d: NonNullable<typeof dragging>) => boolean; position: (e: React.DragEvent, el: HTMLElement) => DropPos; onDrop: (d: NonNullable<typeof dragging>, pos: DropPos) => void }) {
  const [pos, setPos] = useState<DropPos>(null);
  return {
    pos,
    handlers: {
      onDragOver: (e: React.DragEvent<HTMLElement>) => {
        if (!dragging || !opts.accept(dragging)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const p = opts.position(e, e.currentTarget);
        if (p !== pos) setPos(p);
      },
      onDragLeave: (e: React.DragEvent<HTMLElement>) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setPos(null);
      },
      onDrop: (e: React.DragEvent<HTMLElement>) => {
        const d = dragging;
        const p = pos;
        setPos(null);
        if (!d || !opts.accept(d)) return;
        e.preventDefault();
        e.stopPropagation();
        dragging = null;
        opts.onDrop(d, p);
      },
    },
  };
}

const halfPosition = (e: React.DragEvent, el: HTMLElement): DropPos => {
  const r = el.getBoundingClientRect();
  return e.clientY < r.top + r.height / 2 ? 'before' : 'after';
};

function dragStartHandler(source: ScriptSource, tree: ScriptTree, disabled: boolean) {
  return (e: React.DragEvent) => {
    e.stopPropagation();
    if (disabled || !handleArmed) {
      e.preventDefault();
      return;
    }
    dragging = { source, id: tree.id, folder: tree.type === 'folder' };
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', tree.id);
  };
}

function Handle() {
  return (
    <span className="th-handle" aria-hidden="true" onPointerDown={() => (handleArmed = true)} onClick={e => e.stopPropagation()}>
      ☰
    </span>
  );
}

// ---- script editor / folder editor (panel/script/ScriptEditor.vue, FolderEditor.vue) ----------------------

type ScriptForm = Pick<Script, 'name' | 'content' | 'info' | 'button' | 'data'> & { export_with: { data: boolean; button: boolean } };

const CHAR_THRESHOLD = 3000;

function MaximizeEditor({ title, value, json, onConfirm, onClose }: { title: string; value: string; json?: boolean; onConfirm: (v: string) => void; onClose: () => void }) {
  const [text, setText] = useState(value);
  const confirm = () => {
    if (json) {
      try {
        JSON.parse(text || '{}');
      } catch (err) {
        return notify('error', (err as Error).message, t('Variables are not valid JSON'));
      }
    }
    onConfirm(text);
    onClose();
  };
  return (
    <Modal
      title={title}
      wide
      onClose={onClose}
      footer={
        <>
          <div className="menu_button" onClick={confirm}>
            {t('Confirm')}
          </div>
          <div className="menu_button" onClick={onClose}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <textarea className="text_pole mt-code th-maximize-textarea" value={text} onChange={e => setText(e.target.value)} />
    </Modal>
  );
}

function ScriptEditor({ script, target, onSubmit, onClose }: { script?: Script; target: ScriptSource; onSubmit: (f: ScriptForm) => void; onClose: () => void }) {
  const [form, setForm] = useState<ScriptForm>(() =>
    cloneDeep(
      script
        ? { name: script.name, content: script.content, info: script.info, button: script.button, data: script.data, export_with: script.export_with ?? { data: true, button: true } }
        : { name: '', content: '', info: '', button: { enabled: true, buttons: [] }, data: {}, export_with: { data: true, button: true } },
    ),
  );
  const [dataText, setDataText] = useState(() => JSON.stringify(form.data ?? {}, null, 2));
  const [expanded, setExpanded] = useState(false);
  const [maximize, setMaximize] = useState<'content' | 'info' | 'data' | null>(null);
  const [dragButton, setDragButton] = useState<number | null>(null);
  const set = (patch: Partial<ScriptForm>) => setForm(f => ({ ...f, ...patch }));
  const setButtons = (buttons: ScriptForm['button']['buttons']) => set({ button: { ...form.button, buttons } });
  const submit = () => {
    if (!form.name.trim()) return notify('error', t('The script name cannot be empty'), 'name');
    let data: Record<string, any>;
    try {
      data = JSON.parse(dataText || '{}');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error(t('The variable list must be a JSON object'));
    } catch (err) {
      return notify('error', (err as Error).message, 'data');
    }
    onSubmit({ ...form, data });
    onClose();
  };
  const truncated = form.content.length > CHAR_THRESHOLD && !expanded;
  const Max = ({ which }: { which: 'content' | 'info' | 'data' }) => <i className="fa-solid fa-maximize interactable mt-click" title={t('Edit in a larger window')} onClick={() => setMaximize(which)}></i>;
  return (
    <Modal
      title={script ? t('Edit script') : t('Create new script')}
      wide
      onClose={onClose}
      footer={
        <>
          <div className="menu_button" onClick={submit}>
            {t('Confirm')}
          </div>
          <div className="menu_button" onClick={onClose}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <div className="th-editor">
        <div className="th-editor-field">
          <strong>{t('Script Name')}</strong>
          <input className="text_pole" type="text" value={form.name} onChange={e => set({ name: e.target.value })} />
        </div>
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>{t('Script content')}</strong>
            <Max which="content" />
          </div>
          {truncated ? (
            <div className="text_pole th-truncated">
              <pre>{form.content.slice(0, CHAR_THRESHOLD) + '\n...'}</pre>
              <div className="th-truncated-mask">
                <button className="menu_button interactable" onClick={() => setExpanded(true)}>
                  <i className="fa-solid fa-angles-down"></i> {t('Expand to edit')}
                </button>
              </div>
            </div>
          ) : (
            <textarea className="text_pole mt-code" rows={8} placeholder={t('The script\'s JavaScript code')} value={form.content} onChange={e => set({ content: e.target.value })} />
          )}
        </div>
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>{t('Author\'s notes')}</strong>
            <Max which="info" />
          </div>
          <textarea className="text_pole mt-code" rows={3} placeholder={t('Notes on the script, e.g. author, version and caveats; simple markdown and html are supported')} value={form.info} onChange={e => set({ info: e.target.value })} />
        </div>
        {target !== 'global' ? (
          <div className="th-editor-field">
            <strong>{t('Export options')}</strong>
            <small>{t('Whether the following are included when this script is exported with a character card / preset')}</small>
            <div className="flex-container alignItemsCenter">
              <label className="checkbox_label">
                <input type="checkbox" checked={form.export_with.data} onChange={e => set({ export_with: { ...form.export_with, data: e.target.checked } })} />
                <span>{t('Variables')}</span>
              </label>
              <label className="checkbox_label">
                <input type="checkbox" checked={form.export_with.button} onChange={e => set({ export_with: { ...form.export_with, button: e.target.checked } })} />
                <span>{t('Buttons')}</span>
              </label>
            </div>
          </div>
        ) : null}
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>{t('Variable list')}</strong>
            <Max which="data" />
          </div>
          <small>{t('Variables bound to the script, exported with it')}</small>
          <textarea className="text_pole mt-code th-json" rows={7} value={dataText} onChange={e => setDataText(e.target.value)} spellCheck={false} />
        </div>
        <div className="th-editor-field">
          <div className="th-editor-buttons-head">
            <div className="flex-container flexFlowColumn flexNoGap">
              <div className="th-editor-label">
                <strong>{t('Buttons')}</strong>
                <div className="menu_button interactable" title={t('Add button')} onClick={() => setButtons([...form.button.buttons, { name: '', visible: true }])}>
                  <i className="fa-solid fa-plus"></i>
                </div>
              </div>
              <small>{t('Use with getButtonEvent in the code')}</small>
            </div>
            <Toggle checked={form.button.enabled} onChange={v => set({ button: { ...form.button, enabled: v } })} />
          </div>
          <div className="th-button-list">
            {form.button.buttons.map((b, i) => (
              <div
                key={i}
                className={`th-button-item${dragButton === i ? ' dragging' : ''}`}
                draggable
                onDragStart={e => {
                  if (!handleArmed) return e.preventDefault();
                  setDragButton(i);
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={e => {
                  if (dragButton === null || dragButton === i) return;
                  e.preventDefault();
                  const list = [...form.button.buttons];
                  const [moved] = list.splice(dragButton, 1);
                  list.splice(i, 0, moved);
                  setButtons(list);
                  setDragButton(i);
                }}
                onDragEnd={() => setDragButton(null)}
              >
                <Handle />
                <input type="checkbox" title={t('Show')} checked={b.visible} onChange={e => setButtons(form.button.buttons.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))} />
                <input className="text_pole" type="text" placeholder={t('Button name')} value={b.name} onChange={e => setButtons(form.button.buttons.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <div className="menu_button interactable" title={t('Delete')} onClick={() => setButtons(form.button.buttons.filter((_, j) => j !== i))}>
                  <i className="fa-solid fa-trash"></i>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {maximize ? (
        <MaximizeEditor
          title={maximize === 'content' ? t('Script content') : maximize === 'info' ? t('Author\'s notes') : t('Variable list')}
          value={maximize === 'data' ? dataText : form[maximize]}
          json={maximize === 'data'}
          onConfirm={v => (maximize === 'data' ? setDataText(v) : set({ [maximize]: v } as Partial<ScriptForm>))}
          onClose={() => setMaximize(null)}
        />
      ) : null}
    </Modal>
  );
}

const FOLDER_ICONS = [
  'fa-folder',
  'fa-folder-open',
  'fa-star',
  'fa-heart',
  'fa-bookmark',
  'fa-gear',
  'fa-wrench',
  'fa-code',
  'fa-cube',
  'fa-cubes',
  'fa-puzzle-piece',
  'fa-wand-magic-sparkles',
  'fa-book',
  'fa-music',
  'fa-image',
  'fa-gamepad',
  'fa-user',
  'fa-users',
  'fa-comments',
  'fa-bolt',
  'fa-fire',
  'fa-leaf',
  'fa-flask',
  'fa-shield-halved',
  'fa-palette',
  'fa-globe',
  'fa-layer-group',
  'fa-database',
  'fa-tags',
  'fa-box-archive',
];

/** CSS color → #rrggbb for <input type=color>. */
function toHex(color: string): string {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return '#e18a24';
  ctx.fillStyle = '#000';
  ctx.fillStyle = color;
  const v = ctx.fillStyle;
  return /^#[0-9a-f]{6}$/i.test(v) ? v : '#e18a24';
}

function FolderEditor({ folder, onSubmit, onClose }: { folder?: ScriptFolder; onSubmit: (f: { name: string; icon: string; color: string }) => void; onClose: () => void }) {
  const [form, setForm] = useState(() => ({ name: folder?.name ?? '', icon: folder?.icon ?? '', color: folder?.color || quoteColor() }));
  const [picking, setPicking] = useState(false);
  const iconClass = (icon: string) => (icon ? (icon.includes('fa-solid') || icon.includes('fa-regular') || icon.includes('fa-brands') ? icon : `fa-solid ${icon}`) : 'fa-solid fa-folder');
  const submit = () => {
    if (!form.name.trim()) return notify('error', t('The folder name cannot be empty'), 'name');
    onSubmit(form);
    onClose();
  };
  return (
    <Modal
      title={folder ? t('Edit folder') : t('Create new folder')}
      onClose={onClose}
      footer={
        <>
          <div className="menu_button" onClick={submit}>
            {t('Confirm')}
          </div>
          <div className="menu_button" onClick={onClose}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <div className="th-editor">
        <div className="th-editor-field">
          <strong>{t('Folder name:')}</strong>
          <input className="text_pole" type="text" placeholder={t('Enter a folder name')} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="th-editor-field">
          <strong>{t('Folder icon:')}</strong>
          <div className="flex-container alignItemsCenter th-folder-style">
            <label className="flex-container alignItemsCenter">
              <span>{t('Pick a color')}</span>
              <input type="color" value={toHex(form.color)} onChange={e => setForm({ ...form, color: e.target.value })} />
            </label>
            <span className="flex-container alignItemsCenter">
              <span>{t('Pick an icon')}</span>
              <i className={`${iconClass(form.icon)} th-icon-preview`} style={{ color: form.color }} onClick={() => setPicking(!picking)}></i>
            </span>
          </div>
          {picking ? (
            <div className="th-icon-grid">
              {FOLDER_ICONS.map(icon => (
                <i
                  key={icon}
                  className={`fa-solid ${icon}${form.icon === icon ? ' selected' : ''}`}
                  title={icon}
                  onClick={() => {
                    setForm({ ...form, icon });
                    setPicking(false);
                  }}
                ></i>
              ))}
              <input className="text_pole" placeholder={t('Or enter a Font Awesome class, e.g. fa-dragon')} value={form.icon} onChange={e => setForm({ ...form, icon: e.target.value.trim() })} />
            </div>
          ) : null}
        </div>
      </div>
    </Modal>
  );
}

// ---- export dialogs (ScriptExport.vue, FolderExport.vue) ---------------------------------------------------

function exportScriptTree(tree: ScriptTree, options: Record<string, { include_data: boolean; include_button: boolean }>): void {
  const out = cloneDeep(tree);
  for (const s of out.type === 'folder' ? out.scripts : [out]) {
    const o = options[s.id];
    if (!o) continue;
    s.export_with = { data: o.include_data, button: o.include_button };
    if (!o.include_data) s.data = {};
    if (!o.include_button) s.button.buttons = [];
  }
  const name = out.type === 'folder' ? t`Tavern Helper script folder-${out.name}.json` : t`Tavern Helper script-${out.name}.json`;
  download(JSON.stringify(out, null, 2), sanitizeFilename(name), 'application/json');
}

function ExportDialog({ tree, onClose }: { tree: ScriptTree; onClose: () => void }) {
  const scripts = (tree.type === 'folder' ? tree.scripts : [tree]).filter(s => !isEmpty(s.data) || s.button.buttons.length > 0);
  const [options, setOptions] = useState(() =>
    Object.fromEntries(scripts.map(s => [s.id, { include_data: !isEmpty(s.data) && (s.export_with?.data ?? true), include_button: s.button.buttons.length > 0 && (s.export_with?.button ?? true) }])),
  );
  const set = (id: string, key: 'include_data' | 'include_button', v: boolean) => setOptions(o => ({ ...o, [id]: { ...o[id], [key]: v } }));
  return (
    <Modal
      title={tree.type === 'folder' ? t`Export folder '${tree.name}'` : t`Export script '${tree.name}'`}
      onClose={onClose}
      footer={
        <>
          <div
            className="menu_button"
            onClick={() => {
              exportScriptTree(tree, options);
              onClose();
            }}
          >
            {t('Export')}
          </div>
          <div className="menu_button" onClick={onClose}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <div className="flex-container flexFlowColumn">
        <small>{t('Choose what to include in the export')}</small>
        {scripts.map(s => (
          <div key={s.id} className="flex-container alignItemsCenter">
            {tree.type === 'folder' ? <b className="flex1 mt-ellipsis">{s.name}</b> : null}
            {!isEmpty(s.data) ? (
              <label className="checkbox_label">
                <input type="checkbox" checked={options[s.id].include_data} onChange={e => set(s.id, 'include_data', e.target.checked)} />
                <span>{t('Variables')}</span>
              </label>
            ) : null}
            {s.button.buttons.length ? (
              <label className="checkbox_label">
                <input type="checkbox" checked={options[s.id].include_button} onChange={e => set(s.id, 'include_button', e.target.checked)} />
                <span>{t('Buttons')}</span>
              </label>
            ) : null}
          </div>
        ))}
      </div>
    </Modal>
  );
}

function startExport(tree: ScriptTree, open: (t: ScriptTree) => void): void {
  const scripts = tree.type === 'folder' ? tree.scripts : [tree];
  if (scripts.some(s => !isEmpty(s.data) || s.button.buttons.length > 0)) open(tree);
  else exportScriptTree(tree, {});
}

// ---- script items (ScriptItem.vue, FolderItem.vue, Container.vue) -----------------------------------------

interface ItemContext {
  source: ScriptSource;
  query: RegExp | null;
  containerEnabled: boolean;
  pickTarget: (title: string, initial?: ScriptSource) => Promise<ScriptSource | null>;
  openExport: (t: ScriptTree) => void;
}

function ToolButton({ name, icon, onClick, hidden }: { name: string; icon: string; onClick: () => void; hidden?: boolean }) {
  if (hidden) return null;
  return (
    <div
      className="menu_button interactable th-tool-button"
      title={name}
      onClick={e => {
        e.stopPropagation();
        onClick();
      }}
    >
      <i className={`fa-solid ${icon}`}></i>
    </div>
  );
}

function ScriptItem({ script, ctx, folderId, folderEnabled = true }: { script: Script; ctx: ItemContext; folderId?: string; folderEnabled?: boolean }) {
  const [editing, setEditing] = useState(false);
  const [more, setMore] = useState(false);
  const actionsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!more) return;
    const onDown = (e: MouseEvent) => !actionsRef.current?.contains(e.target as Node) && setMore(false);
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [more]);
  const drop = useDropTarget({
    accept: d => !(d.folder && folderId),
    position: halfPosition,
    onDrop: (d, pos) => relocate(d.source, d.id, ctx.source, folderId ?? null, script.id, pos === 'after'),
  });
  if (!matches(ctx.query, script.name)) return null;
  const actuallyEnabled = ctx.containerEnabled && folderEnabled && script.enabled;
  const onSubmit = (result: ScriptForm) => {
    const shouldReload =
      script.enabled &&
      (!isEqual(pick(script, 'content', 'data'), pick(result, 'content', 'data')) ||
        !isEqual(script.button.buttons.map(b => b.name).sort(), result.button.buttons.map(b => b.name).sort()));
    Object.assign(script, result);
    commit(ctx.source);
    if (shouldReload) void runtime.restart(script.id);
  };
  return (
    <div
      className={`th-script-item${drop.pos ? ` th-drop-${drop.pos}` : ''}`}
      data-type="script"
      data-script-id={script.id}
      draggable
      onDragStart={dragStartHandler(ctx.source, script, ctx.query !== null)}
      {...drop.handlers}
    >
      <Handle />
      <div className={`th-item-name${actuallyEnabled ? '' : ' th-disabled'}`} title={script.name}>
        {script.name}
      </div>
      <div className="th-item-actions" ref={actionsRef}>
        <div
          className={`th-item-switch${script.enabled ? ' enabled' : ''}`}
          title={t('Enable/disable')}
          onClick={() => {
            script.enabled = !script.enabled;
            commit(ctx.source);
          }}
        >
          <i className={`fa-solid ${script.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`}></i>
        </div>
        <ToolButton name={t('View author\'s notes')} icon="fa-info-circle" onClick={() => showHtml(script.info ? renderMarkdown(script.info) : t('No author\'s notes'))} />
        <ToolButton name={t('Edit script')} icon="fa-pencil" onClick={() => setEditing(true)} />
        <ToolButton name={t('More actions')} icon="fa-ellipsis-h" hidden={more} onClick={() => setMore(true)} />
        <ToolButton
          name={t('Copy script')}
          icon="fa-copy"
          hidden={!more}
          onClick={() => void ctx.pickTarget(t('Choose where to copy to')).then(to => to && copyItem(ctx.source, script.id, to))}
        />
        <ToolButton
          name={t('Move script')}
          icon="fa-arrow-right-arrow-left"
          hidden={!more}
          onClick={() => void ctx.pickTarget(t('Choose where to move to'), ctx.source).then(to => to && moveItem(ctx.source, script.id, to))}
        />
        <ToolButton name={t('Export script')} icon="fa-file-export" hidden={!more} onClick={() => startExport(script, ctx.openExport)} />
        <ToolButton name={t('Delete script')} icon="fa-trash" onClick={() => void confirmHtml(`<div>${t('Delete this script? This cannot be undone')}</div>`).then(ok => ok && deleteItem(ctx.source, script.id))} />
      </div>
      {editing ? <ScriptEditor script={script} target={ctx.source} onSubmit={onSubmit} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

function FolderItem({ folder, ctx }: { folder: ScriptFolder; ctx: ItemContext }) {
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const drop = useDropTarget({
    accept: () => true,
    position: (e, el) => {
      if (!dragging?.folder) return 'into';
      return halfPosition(e, el);
    },
    onDrop: (d, pos) => (d.folder ? relocate(d.source, d.id, ctx.source, null, folder.id, pos === 'after') : relocate(d.source, d.id, ctx.source, folder.id, null, false)),
  });
  // TH expands a folder while a script is held over it
  useEffect(() => {
    if (drop.pos === 'into' && !expanded) hoverTimer.current = setTimeout(() => setExpanded(true), 500);
    return () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    };
  }, [drop.pos]);
  const visible = ctx.query === null || matches(ctx.query, folder.name) || folder.scripts.some(s => matches(ctx.query, s.name));
  if (!visible) return null;
  const actuallyEnabled = ctx.containerEnabled && folder.enabled;
  const icon = folder.icon || 'fa-folder';
  const childCtx = ctx.query !== null && matches(ctx.query, folder.name) ? { ...ctx, query: null } : ctx;
  return (
    <div
      className={`th-folder-item${drop.pos === 'into' ? ' th-drop-into' : drop.pos ? ` th-drop-${drop.pos}` : ''}`}
      data-type="folder"
      data-folder-id={folder.id}
      draggable
      onDragStart={dragStartHandler(ctx.source, folder, ctx.query !== null)}
      {...drop.handlers}
    >
      <div className="th-folder-head" onClick={() => setExpanded(!expanded)}>
        <Handle />
        <i
          className={`${icon.includes('fa-solid') || icon.includes('fa-regular') || icon.includes('fa-brands') ? icon : `fa-solid ${icon}`} th-folder-icon${actuallyEnabled ? '' : ' th-disabled'}`}
          style={{ color: folder.color || 'var(--SmartThemeQuoteColor)' }}
        ></i>
        <span className={`th-item-name${actuallyEnabled ? '' : ' th-disabled'}`} title={folder.name}>
          {folder.name}
        </span>
        <div className="th-folder-actions">
          <div
            className={`th-item-switch${folder.enabled ? ' enabled' : ''}`}
            title={t('Toggle all scripts in the folder')}
            onClick={e => {
              e.stopPropagation();
              folder.enabled = !folder.enabled;
              commit(ctx.source);
            }}
          >
            <i className={`fa-solid ${folder.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`}></i>
          </div>
          <FolderButton name={t('Edit folder')} icon="fa-pencil" onClick={() => setEditing(true)} />
          <FolderButton name={t('Move folder')} icon="fa-arrow-right-arrow-left" onClick={() => void ctx.pickTarget(t('Choose where to move to'), ctx.source).then(to => to && moveItem(ctx.source, folder.id, to))} />
          <FolderButton name={t('Export folder')} icon="fa-file-export" onClick={() => startExport(folder, ctx.openExport)} />
          <FolderButton
            name={t('Delete folder')}
            icon="fa-trash"
            onClick={() => void confirmHtml(`<div>${t('Delete this folder and all scripts in it? This cannot be undone')}</div>`).then(ok => ok && deleteItem(ctx.source, folder.id))}
          />
          <FolderButton name={t('Expand or collapse the folder')} icon={expanded ? 'fa-chevron-up' : 'fa-chevron-down'} onClick={() => setExpanded(!expanded)} />
        </div>
      </div>
      {expanded || (ctx.query !== null && childCtx.query !== null) ? (
        <div className="th-folder-children">
          {folder.scripts.map(s => (
            <ScriptItem key={s.id} script={s} ctx={childCtx} folderId={folder.id} folderEnabled={folder.enabled} />
          ))}
          {!folder.scripts.length ? <div className="th-empty">{t('No scripts')}</div> : null}
        </div>
      ) : null}
      {editing ? (
        <FolderEditor
          folder={folder}
          onSubmit={f => {
            Object.assign(folder, f);
            commit(ctx.source);
          }}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </div>
  );
}

function FolderButton({ name, icon, onClick }: { name: string; icon: string; onClick: () => void }) {
  return (
    <div
      className="th-folder-button"
      title={name}
      onClick={e => {
        e.stopPropagation();
        onClick();
      }}
    >
      <i className={`fa-solid ${icon}`}></i>
    </div>
  );
}

function Container({ title, description, source, query, pickTarget, openExport }: { title: string; description: string; source: ScriptSource; query: RegExp | null; pickTarget: ItemContext['pickTarget']; openExport: ItemContext['openExport'] }) {
  const trees = getTrees(source);
  const enabled = isSourceEnabled(source);
  const ctx: ItemContext = { source, query, containerEnabled: enabled, pickTarget, openExport };
  const drop = useDropTarget({
    accept: () => true,
    position: () => 'after',
    onDrop: d => relocate(d.source, d.id, source, null, null, false),
  });
  return (
    <>
      <div className="th-container-head">
        <div className="flex-container flexFlowColumn flexNoGap">
          <div className="th-container-title">{title}</div>
          <div className="th-container-desc">{description}</div>
        </div>
        <Toggle checked={enabled} onChange={v => void setSourceEnabled(source, v)} />
      </div>
      <div className={`th-container-list${drop.pos ? ' th-drop-target' : ''}`} data-container-type={source} {...drop.handlers}>
        {trees.map(t => (t.type === 'folder' ? <FolderItem key={t.id} folder={t} ctx={ctx} /> : <ScriptItem key={t.id} script={t} ctx={ctx} />))}
        {!trees.length ? <div className="th-empty">{t('No scripts')}</div> : null}
      </div>
    </>
  );
}

// ---- builtin library (Builtin.vue) ------------------------------------------------------------------------

const BUILTIN_BASE = 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource';
const builtin = (name: string, dir = name) => ({ name, content_url: `${BUILTIN_BASE}/dist/酒馆助手/${dir}/index.js`, info_url: `${BUILTIN_BASE}/src/酒馆助手/${dir}/README.md` });
const BUILTIN_CATEGORIES = [
  { key: 'experience', label: 'Experience', icon: 'fa-wand-magic-sparkles', scripts: [builtin('输入助手')] },
  { key: 'character card', label: 'Character card', icon: 'fa-address-card', scripts: [builtin('删除角色卡时删除绑定的主要世界书')] },
  {
    key: 'worldbook',
    label: 'Lorebook',
    icon: 'fa-book',
    scripts: [builtin('世界书强制自定义排序'), builtin('一键禁用条目递归'), builtin('世界书繁简互换: 一键将繁体/简体世界书翻译成简体/繁体', '世界书繁简互换')],
  },
  {
    key: 'preset',
    label: 'Preset',
    icon: 'fa-sliders',
    scripts: [builtin('预设防误触'), builtin('预设条目更多按钮: 一键新增预设条目', '预设条目更多按钮'), builtin('保存预设条目时直接保存预设', '保存提示词时保存预设'), builtin('切换预设时提醒还没有保存')],
  },
  {
    key: 'binding',
    label: 'Linking and binding',
    icon: 'fa-link',
    scripts: [builtin('标签化: 随世界书、预设或链接配置自动开关正则、提示词条目', '标签化'), builtin('角色卡绑定预设: 切换到某个角色卡时自动切换为对应预设', '角色卡绑定预设')],
  },
  {
    key: 'context',
    label: 'Model context handling',
    icon: 'fa-layer-group',
    scripts: [builtin('深度条目排斥器: 让深度条目只能在 D0 或 D9999', '深度条目排斥器'), builtin('压缩相邻消息: 让 AI 对内容理解更连贯', '压缩相邻消息'), builtin('token数过多提醒: 防止玩傻子AI', 'token数过多提醒')],
  },
  { key: 'miscellaneous', label: 'Miscellaneous', icon: 'fa-bucket', scripts: [builtin('取消代码块高亮')] },
];
type BuiltinScript = ReturnType<typeof builtin>;

async function fetchText(url: string, what: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) return t`${what} failed: (${response.status}) ${await response.text()}`;
  return response.text();
}

function Builtin({ onClose, pickTarget }: { onClose: () => void; pickTarget: ItemContext['pickTarget'] }) {
  const openInfo = async (b: BuiltinScript) => {
    notify('info', t('Loading author\'s notes...'));
    showHtml(renderMarkdown(await fetchText(b.info_url, t('Fetching script info'))));
  };
  const importScript = async (b: BuiltinScript) => {
    const target = await pickTarget(t('Choose where to create it'));
    if (!target) return;
    const script = normalizeScript({ type: 'script', enabled: false, name: b.name, id: uuidv4(), content: `import '${b.content_url}'`, info: await fetchText(b.info_url, t('Fetching script info')), button: { enabled: true, buttons: [] }, data: {} });
    pushTo(target, script);
    notify('success', t`Imported script: '${script.name}'`);
  };
  return (
    <Modal
      title={t('Built-in library')}
      onClose={onClose}
      footer={
        <div className="menu_button" onClick={onClose}>
          {t('Close')}
        </div>
      }
    >
      <div className="th-builtin">
        <span>{t('The built-in library mostly shows what scripts can do; for more useful scripts, visit the tools section of the community')}</span>
        <span>
          {t('For example, besides the built-in library I also have')}{' '}
          <a href="https://stagedog.github.io/青空莉/作品集/" target="_blank" rel="noreferrer">
            {t('these scripts')}
          </a>
        </span>
        <span>
          {t('To make scripts, see the')}{' '}
          <a href="https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/基本用法/如何正确使用酒馆助手.html" target="_blank" rel="noreferrer">
            {t('official tutorial on setting up the writing template')}
          </a>
        </span>
        {BUILTIN_CATEGORIES.map(c => (
          <div key={c.key} className="th-builtin-category">
            <div className="th-legend-divider">
              <i className={`fa-solid ${c.icon}`}></i> {t(c.label)}
              <span></span>
            </div>
            {c.scripts.map(s => (
              <div key={s.name} className="th-builtin-item">
                <div className="flex1">{s.name}</div>
                <ToolButton name={t('View author\'s notes')} icon="fa-info-circle" onClick={() => void openInfo(s)} />
                <ToolButton name={t('Import script')} icon="fa-plus" onClick={() => void importScript(s)} />
              </div>
            ))}
          </div>
        ))}
      </div>
    </Modal>
  );
}

// ---- tabs ---------------------------------------------------------------------------------------------------

function ScriptTab() {
  useVersion();
  useSubscribe(fn => runtime.subscribe(fn));
  const session = useApp(s => s.session);
  const [query, setQuery] = useState<RegExp | null>(null);
  const [picker, pickTarget] = useTargetPicker();
  const [creating, setCreating] = useState<{ type: 'script' | 'folder'; target: ScriptSource } | null>(null);
  const [exporting, setExporting] = useState<ScriptTree | null>(null);
  const [showBuiltin, setShowBuiltin] = useState(false);
  const create = async (type: 'script' | 'folder') => {
    const target = await pickTarget(t('Choose where to create it'));
    if (target) setCreating({ type, target });
  };
  const hasCharacter = !!session && !!st.character;
  return (
    <Box className="th-script-box">
      <div className="flex-container flexFlowColumn">
        <div className="th-toolbar">
          <div className="menu_button menu_button_icon interactable" onClick={() => void create('script')}>
            <i className="fa-solid fa-scroll"></i>
            <small>{t('+ Script')}</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => void create('folder')}>
            <i className="fa-solid fa-folder-plus"></i>
            <small>{t('+ Folder')}</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => void pickTarget(t('Choose where to import to')).then(target => target && importFiles(target))}>
            <i className="fa-solid fa-file-import"></i>
            <small>{t('Import')}</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => setShowBuiltin(true)}>
            <i className="fa-solid fa-archive"></i>
            <small>{t('Built-in library')}</small>
          </div>
        </div>
        <SearchBar placeholder={t('Search (plain text or /regex/)')} onChange={setQuery} />
      </div>
      <Divider />
      <Container title={t('Global scripts')} description={t('Available everywhere in the tavern')} source="global" query={query} pickTarget={pickTarget} openExport={setExporting} />
      {hasCharacter ? (
        <>
          <Divider />
          <Container title={t('Character scripts')} description={t('Bound to the current character card')} source="character" query={query} pickTarget={pickTarget} openExport={setExporting} />
        </>
      ) : null}
      <Divider />
      <Container title={t('Preset scripts')} description={t('Bound to the current preset')} source="preset" query={query} pickTarget={pickTarget} openExport={setExporting} />
      <small className="mt-hint">{t('Scripts run in a hidden iframe with the same permissions as the page. Only enable scripts you trust.')}</small>
      {creating?.type === 'script' ? (
        <ScriptEditor target={creating.target} onSubmit={f => pushTo(creating.target, normalizeScript({ type: 'script', enabled: false, id: uuidv4(), ...cloneDeep(f) }))} onClose={() => setCreating(null)} />
      ) : null}
      {creating?.type === 'folder' ? (
        <FolderEditor onSubmit={f => pushTo(creating.target, normalizeTree({ type: 'folder', enabled: false, id: uuidv4(), scripts: [], ...f }))} onClose={() => setCreating(null)} />
      ) : null}
      {exporting ? <ExportDialog tree={exporting} onClose={() => setExporting(null)} /> : null}
      {showBuiltin ? <Builtin onClose={() => setShowBuiltin(false)} pickTarget={pickTarget} /> : null}
      {picker}
    </Box>
  );
}

function RenderTab() {
  useVersion();
  const render = thSettings().render;
  const setRender = (patch: Record<string, unknown>) => {
    Object.assign(render, patch);
    saveExt();
    if ('optimize_hljs' in patch) chatRenderer.reloaded();
    renderAllFrontends();
    if ('use_blob_url' in patch) void runtime.reloadAll();
  };
  return (
    <div className="flex-container flexFlowColumn">
      <Box>
        <Row title={t('Enable renderer')} description={t('When enabled, matching code blocks are rendered')}>
          <Toggle checked={render.enabled !== false} onChange={v => setRender({ enabled: v })} />
        </Row>
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-bolt"></i>{t('Rendering optimization')}
          </>
        }
      >
        <Row title={t('Render depth')} description={t('How many messages to render, counting from the latest. 0 renders all messages')}>
          <input className="text_pole th-depth-input" type="number" min={0} value={Number(render.depth ?? 0)} onChange={e => setRender({ depth: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </Row>
        <Divider />
        <Row title={t('Ignore hidden messages')} description={t('Don\'t render messages hidden from the AI, and don\'t count them toward the render depth')}>
          <Toggle checked={!!render.depth_ignore_hidden} onChange={v => setRender({ depth_ignore_hidden: v })} />
        </Row>
        <Divider />
        <Row title={t('Enable code folding')} description={t('Fold code blocks of the chosen kind; "Frontend only" folds only code blocks that could render as a frontend UI but were not rendered')}>
          <RadioGroup
            value={String(render.collapse_code_block ?? 'frontend_only')}
            options={[
              { value: 'all', label: t('All') },
              { value: 'frontend_only', label: t('Frontend only') },
              { value: 'none', label: t('Disabled') },
            ]}
            onChange={v => setRender({ collapse_code_block: v })}
          />
        </Row>
        <Divider />
        <Row title={t('Enable Blob URL rendering')} description={t('Render frontend UIs from Blob URLs, easier to debug with the F12 developer tools; some browsers may not support it')}>
          <Toggle checked={!!render.use_blob_url} onChange={v => setRender({ use_blob_url: v })} />
        </Row>
        <Divider />
        <Row title={t('Disable frontend code highlighting')} description={t('Keep the tavern from syntax-highlighting code blocks that render as frontend UIs, for better rendering performance')}>
          <Toggle checked={render.optimize_hljs !== false} onChange={v => setRender({ optimize_hljs: v })} />
        </Row>
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-flask"></i>{t('Experimental')}
          </>
        }
      >
        <Row title={t('Enable fallback cleanup')} description={t('Clean up UI scripts attach, such as floating balls, so nothing is left behind after a script stops; when that happens it\'s better to ask the script\'s author to fix it (not supported in myTavern yet)')} className="th-unsupported">
          <Toggle checked={!!render.use_cleanup_protector} disabled onChange={() => {}} />
        </Row>
        <Divider />
        <Row title={t('Allow streaming rendering')} description={t('Render while the AI is still streaming; some frontend UIs cannot render this way, and it may not work with some scripts, plugins or tavern themes (not supported in myTavern yet)')} className="th-unsupported">
          <Toggle checked={!!render.allow_streaming} disabled onChange={() => {}} />
        </Row>
      </Box>
    </div>
  );
}

// ---- toolbox ------------------------------------------------------------------------------------------------

const AUDIO_MODES = ['repeat_one', 'repeat_all', 'shuffle', 'play_one_and_stop'] as const;
const AUDIO_MODE_TITLE: Record<string, string> = { repeat_all: 'Repeat all tracks', repeat_one: 'Repeat current track', shuffle: 'Shuffle', play_one_and_stop: 'Play current track and stop' };
const AUDIO_MODE_ICON: Record<string, string> = { repeat_all: 'fa-repeat', repeat_one: 'fa-redo-alt', shuffle: 'fa-random', play_one_and_stop: 'fa-cancel' };

function PlaylistEditor({ type, onClose }: { type: 'bgm' | 'ambient'; onClose: () => void }) {
  const [list, setList] = useState(() => getAudioList(type));
  const [urls, setUrls] = useState('');
  const add = () => {
    const items = urls
      .split(/[\n,]/)
      .map(u => u.trim())
      .filter(Boolean)
      .filter(url => !list.some(x => x.url === url))
      .map(url => ({ title: decodeURIComponent(url.split('/').pop() ?? url), url }));
    setList([...list, ...items]);
    setUrls('');
  };
  return (
    <Modal
      title={t('Playlist')}
      wide
      onClose={onClose}
      footer={
        <>
          <div
            className="menu_button"
            onClick={() => {
              replaceAudioList(type, list);
              onClose();
            }}
          >
            {t('Confirm')}
          </div>
          <div className="menu_button" onClick={onClose}>
            {t('Cancel')}
          </div>
        </>
      }
    >
      <div className="flex-container flexFlowColumn">
        {list.map((item, i) => (
          <div key={item.url} className="flex-container flexnowrap alignItemsCenter">
            <input className="text_pole th-playlist-title" value={item.title} placeholder={t('Title')} onChange={e => setList(list.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <input className="text_pole flex1" value={item.url} readOnly title={item.url} />
            <div className="menu_button fa-solid fa-trash" title={t('Delete')} onClick={() => setList(list.filter((_, j) => j !== i))}></div>
          </div>
        ))}
        {!list.length ? <div className="th-empty">{t('The playlist is empty')}</div> : null}
        <textarea className="text_pole" rows={3} placeholder={t('Enter audio links, one per line')} value={urls} onChange={e => setUrls(e.target.value)} />
        <div className="menu_button menu_button_icon" onClick={add}>
          <i className="fa-solid fa-plus"></i>
          <span>{t('Add')}</span>
        </div>
      </div>
    </Modal>
  );
}

function AudioController({ type, title, master }: { type: 'bgm' | 'ambient'; title: string; master: boolean }) {
  useSubscribe(subscribeAudio);
  const [editing, setEditing] = useState(false);
  const c = getAudioSettings(type);
  const state = audioState(type);
  const list = getAudioList(type);
  const disabled = !master || !c.enabled;
  return (
    <div className={`th-audio${c.enabled ? '' : ' th-disabled'}`}>
      <div className="th-audio-head">
        <div className="flex-container alignItemsCenter">
          <label>{title}</label>
          <i className={`fa-solid ${c.enabled ? 'fa-toggle-on' : 'fa-toggle-off'} mt-click`} onClick={() => setAudioSettings(type, { enabled: !c.enabled })}></i>
        </div>
        <div className="flex-container alignItemsCenter th-audio-volume">
          <i className={`fa-solid ${c.muted ? 'fa-volume-xmark' : 'fa-volume-low'} mt-click`} onClick={() => setAudioSettings(type, { muted: !c.muted })}></i>
          <input type="range" min={0} max={100} value={c.volume} disabled={disabled} onChange={e => setAudioSettings(type, { volume: Number(e.target.value) })} />
        </div>
      </div>
      <div className="th-audio-bar">
        <button className="menu_button" disabled={disabled} onClick={() => (state.playing ? pauseAudio(type) : playAudio(type))}>
          <i className={`fa-solid ${state.playing && !disabled ? 'fa-pause' : 'fa-play'}`}></i>
        </button>
        <input type="range" min={0} max={100} step={0.1} value={state.progress} disabled={disabled} onChange={e => seekAudio(type, Number(e.target.value))} />
      </div>
      <div className="flex-container flexnowrap alignItemsCenter">
        <select className="text_pole flex1 margin0" value={state.url} disabled={disabled} onChange={e => playAudio(type, list.find(x => x.url === e.target.value))}>
          {!state.url ? <option value="">—</option> : null}
          {list.map(item => (
            <option key={item.url} value={item.url}>
              {item.title}
            </option>
          ))}
        </select>
        <div className="menu_button interactable" title={t('Playlist')} onClick={() => setEditing(true)}>
          <i className="fa-solid fa-list-ol"></i>
        </div>
        <div className="menu_button interactable" title={AUDIO_MODE_TITLE[c.mode] ? t(AUDIO_MODE_TITLE[c.mode]) : ''} onClick={() => setAudioSettings(type, { mode: AUDIO_MODES[(AUDIO_MODES.indexOf(c.mode as any) + 1) % AUDIO_MODES.length] })}>
          <i className={`fa-solid ${AUDIO_MODE_ICON[c.mode] ?? 'fa-repeat'}`}></i>
        </div>
      </div>
      {editing ? <PlaylistEditor type={type} onClose={() => setEditing(false)} /> : null}
    </div>
  );
}

function AudioPlayer() {
  useSubscribe(subscribeAudio);
  const master = audioMasterEnabled();
  return (
    <Collapsible storageKey="TH-AudioPlayer:is_expanded" title={t('Player')} description={t('Global audio player')} content={<Toggle checked={master} onChange={setAudioMasterEnabled} />}>
      <div className={`flex-container flexFlowColumn${master ? '' : ' th-disabled'}`}>
        <AudioController type="bgm" title={t('Music')} master={master} />
        <AudioController type="ambient" title={t('Ambient')} master={master} />
      </div>
    </Collapsible>
  );
}

function ToolboxTab() {
  const wand = document.getElementById('extensionsMenu');
  const fromWand = (tool: ThTool) => () => {
    if (wand) wand.style.display = 'none';
    thTools.open(tool);
  };
  return (
    <div className="flex-container flexFlowColumn">
      <AudioPlayer />
      <Box>
        <Row title={t('Prompt viewer')} description={t('See the prompt being sent; while open, it updates with each new request')}>
          <ThButton onClick={() => thTools.open('prompt')}>{t('Open')}</ThButton>
        </Row>
      </Box>
      <Box>
        <Row title={t('Variable manager')} description={t('View and manage global, character, chat and message variables')}>
          <ThButton onClick={() => thTools.open('variables')}>{t('Open')}</ThButton>
        </Row>
      </Box>
      <Box>
        <Row title={t('Log viewer')} description={t('View the console logs of scripts and rendered UIs')}>
          <ThButton onClick={() => thTools.open('logger')}>{t('Open')}</ThButton>
        </Row>
      </Box>
      {wand
        ? createPortal(
            <div className="extension_container">
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('prompt')}>
                <div className="fa-fw fa-solid fa-magnifying-glass extensionsMenuExtensionButton" />
                <span>{t('Prompt viewer')}</span>
              </div>
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('variables')}>
                <div className="fa-fw fa-solid fa-square-root-variable extensionsMenuExtensionButton" />
                <span>{t('Variable manager')}</span>
              </div>
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('logger')}>
                <div className="fa-fw fa-solid fa-file-invoice extensionsMenuExtensionButton" />
                <span>{t('Log viewer')}</span>
              </div>
            </div>,
            wand,
          )
        : null}
    </div>
  );
}

// ---- optimize -------------------------------------------------------------------------------------------------

const OPTIMIZE_HELP: Record<string, string> = {
  better_message_to_load: `# \`# Msg. to Load\` → \`# messages to render\`

Changes what \`# Msg. to Load\` (under the user icon 👤 at the top of the tavern) does: it used to only limit how many messages are shown when a chat loads; now it also limits the most messages shown while you play.

> myTavern's chat renders on demand already, so this option has no effect in myTavern.`,
  better_character_update: `# Update the lorebook when using \`Replace / Update character\`

With this on, \`Replace / Update character\` also updates the lorebook bound to the character card.

> This option has no effect in myTavern.`,
  better_character_export: `# Always include the latest lorebook when exporting a character card

With this on, exporting a character card always includes the latest lorebook.

> This option has no effect in myTavern.`,
  force_recommended_worldbook_global_settings: `# Force the recommended global lorebook settings

The recommended global settings are:

- Scan Depth: 2
- Context %: 100
- Budget Cap: 0
- Min Activations: 0
- Max Depth: 0
- Max Recursion Steps: 0
- Insertion Strategy: Character Lore First
- Include Names: false
- Recursive Scan: true
- Case-sensitive: false
- Match Whole Words: false
- Use Group Scoring: false
- Alert On Overflow: false

Character card authors all assume these global settings now, so there is no need for you to change them.

Some old lorebooks need "Prevent further recursion", though. For those, use the "一键禁用条目递归" script from the built-in library.`,
  maximize_preset_context_length: `# Maximize the preset's context length

When enabled, the preset's \`Context (tokens)\` is treated as the maximum (2,000,000), so prompts that could be sent to the AI whole are not cut short by mistake.

\`Context\` only limits the prompt's maximum token count: before the prompt is sent to the AI, its length is checked against this limit, and if it is over, only part of the prompt is sent.

But prompt token counts cannot be calculated exactly in the first place, and some plugins process the prompt (Tavern Helper macros are replaced, and in prompt templates only the parts whose \`if\` holds are actually sent…), so the calculated count is often much higher than the real one.

So a low preset context length only cuts prompts that could have been sent whole; locking it at the maximum avoids that, without any downside for play.`,
  disable_incompatible_option: `# Disable incompatible options

Forces some tavern settings on or off; you never need to change these while playing normally:

- Auto-fix Markdown → off
- Trim Incomplete Sentences → off
- Forbid External Media → off
- Show tags in responses → off
- Allow {{char}}: in bot messages → on
- Allow {{user}}: in bot messages → on`,
};

/** Options that only change SillyTavern's own UI. */
const OPTIMIZE_NOT_APPLICABLE = new Set(['better_message_to_load', 'better_character_update', 'better_character_export']);

function OptimizeRow({ title, name }: { title: string; name: string }) {
  const o = thSettings().optimize;
  const na = OPTIMIZE_NOT_APPLICABLE.has(name);
  return (
    <Row
      className={na ? 'th-unsupported' : ''}
      title={
        <>
          {title} <i className="fa-solid fa-circle-question note-link-span mt-click" onClick={() => showHtml(renderMarkdown(t(OPTIMIZE_HELP[name] ?? '')))}></i>
        </>
      }
    >
      <Toggle
        checked={!!o[name]}
        title={na ? t('Has no effect in myTavern') : undefined}
        onChange={v => {
          o[name] = v;
          saveExt();
          if (v) void applyOptimizations();
          if (name === 'maximize_preset_context_length') void import('../store').then(m => m.refreshSession());
        }}
      />
    </Row>
  );
}

function OptimizeTab() {
  useVersion();
  return (
    <div className="flex-container flexFlowColumn">
      <Box
        legend={
          <>
            <i className="fa-solid fa-gamepad"></i>{t('Performance')}
          </>
        }
      >
        <OptimizeRow title={t('[# Msg. to Load] → [# messages to render]')} name="better_message_to_load" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-address-card"></i>{t('Character card')}
          </>
        }
      >
        <OptimizeRow title={t('Update the lorebook when using [Replace / Update character]')} name="better_character_update" />
        <Divider />
        <OptimizeRow title={t('Always include the latest lorebook when exporting a character card')} name="better_character_export" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-book"></i>{t('Lorebook')}
          </>
        }
      >
        <OptimizeRow title={t('Force the recommended global lorebook settings')} name="force_recommended_worldbook_global_settings" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-sliders"></i>{t('Preset')}
          </>
        }
      >
        <OptimizeRow title={t('Maximize the preset\'s context length')} name="maximize_preset_context_length" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-bucket"></i>{t('Miscellaneous')}
          </>
        }
      >
        <OptimizeRow title={t('Disable incompatible options')} name="disable_incompatible_option" />
      </Box>
    </div>
  );
}

// ---- developer ------------------------------------------------------------------------------------------------

/** Tavern Helper's type definitions for script authors, from its repository. */
const TH_DIST = 'https://raw.githubusercontent.com/N0VI028/JS-Slash-Runner/main/dist';
const DOC_URL = 'https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/基本用法/如何正确使用酒馆助手.html';

function ListenerBox() {
  useVersion();
  useSubscribe(liveListener.subscribe);
  const cfg = thSettings().listener;
  const set = (patch: Record<string, unknown>) => {
    Object.assign(cfg, patch);
    saveExt();
    if ('enabled' in patch || 'url' in patch || 'duration' in patch) void liveListener.sync();
  };
  return (
    <Box>
      <div className="th-row">
        <div className="th-row-text">
          <div className="th-row-title">{t('Live listener')}</div>
          <div className="th-row-desc">{t('Connect to the writing template and sync code changes to the tavern live')}</div>
        </div>
        <i className="fa-solid fa-wifi" style={{ color: liveListener.connected() ? 'green' : 'rgb(170, 0, 0)' }}></i>
      </div>
      <div className="th-divider th-divider-major" />
      <div className="flex-container alignItemsCenter spaceBetween">
        <div className="flex-container">
          <label className="checkbox_label">
            <input type="checkbox" checked={!!cfg.enabled} onChange={e => set({ enabled: e.target.checked })} />
            <span>{t('Allow listening')}</span>
          </label>
          <label className="checkbox_label">
            <input type="checkbox" checked={cfg.enable_echo !== false} onChange={e => set({ enable_echo: e.target.checked })} />
            <span>{t('Show errors in popups')}</span>
          </label>
        </div>
        <a className="menu_button menu_button_icon interactable" href={DOC_URL} target="_blank" rel="noreferrer">
          <i className="fa-solid fa-book"></i>
          <small>{t('How to use')}</small>
        </a>
      </div>
      <div className="flex-container flexFlowColumn flexNoGap">
        <b>{t('Listener address')}</b>
        <input className="text_pole" type="text" defaultValue={cfg.url} onBlur={e => e.target.value !== cfg.url && set({ url: e.target.value.trim() })} />
        <b>{t('Refresh interval (ms)')}</b>
        <input className="text_pole" type="number" min={1} defaultValue={cfg.duration} onBlur={e => Number(e.target.value) !== cfg.duration && set({ duration: Math.max(1, Number(e.target.value) || 1000) })} />
      </div>
    </Box>
  );
}

function ReferenceBox() {
  const [menu, setMenu] = useState(false);
  const downloadSlash = () => {
    const names = Object.keys(SlashCommandParser.commands).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    download(names.map(n => `/${n}`).join('\n'), 'slash_command.txt', 'text/plain');
  };
  const downloadMacros = () => download([...KNOWN_MACROS].sort().map(m => `{{${m}}}`).join('\n'), 'macro.txt', 'text/plain');
  return (
    <Collapsible storageKey="TH-Reference:is_expanded" title={t('Writing reference')} description={t('Reference documents for writing scripts')}>
      <div className="flex-container flexFlowColumn">
        <div>{t('Tavern Helper')}</div>
        <div className="flex-container alignItemsCenter">
          <div className="th-reference-button" onClick={() => window.open(DOC_URL, '_blank', 'noopener,noreferrer')}>
            {t('Tutorials and docs')}<i className="fa-solid fa-external-link"></i>
          </div>
          <div className="th-reference-button" onClick={() => setMenu(!menu)}>
            {t('Download reference files')}<i className="fa-solid fa-ellipsis-vertical"></i>
          </div>
        </div>
        {menu ? (
          <div className="list-group th-reference-menu">
            <a className="list-group-item" href={`${TH_DIST}/@types.zip`} download="@types.zip" target="_blank" rel="noopener noreferrer">
              {t('For the writing template on a computer')} <i className="fa-solid fa-download"></i>
            </a>
            <a className="list-group-item" href={`${TH_DIST}/@types.txt`} download="@types.txt" target="_blank" rel="noopener noreferrer">
              {t('For phones or AI websites')} <i className="fa-solid fa-download"></i>
            </a>
          </div>
        ) : null}
      </div>
      <div className="th-divider" />
      <div className="flex-container flexFlowColumn">
        <div>{t('SillyTavern STScript and macros')}</div>
        <div className="flex-container alignItemsCenter">
          <div className="th-reference-button" onClick={() => window.open('https://rentry.org/sillytavern-script-book', '_blank', 'noopener,noreferrer')}>
            {t('Manual')}<i className="fa-solid fa-external-link"></i>
          </div>
          <div className="th-reference-button" onClick={downloadSlash}>
            {t('Download STScript reference')}<i className="fa-solid fa-download"></i>
          </div>
          <div className="th-reference-button" onClick={downloadMacros}>
            {t('Download macro reference')}<i className="fa-solid fa-download"></i>
          </div>
        </div>
      </div>
    </Collapsible>
  );
}

function DeveloperTab() {
  useVersion();
  const th = thSettings();
  return (
    <div className="flex-container flexFlowColumn">
      <Box>
        <Row title={t('Disable Tavern Helper macros')} description={t('Turn this on while writing a variable character card (rather than testing or playing one), so macros like {{get_message_variable::variable}} are not replaced')}>
          <Toggle
            checked={th.macro.enabled === false}
            onChange={v => {
              th.macro.enabled = !v;
              saveExt();
              chatRenderer.reloaded();
            }}
          />
        </Row>
      </Box>
      <ListenerBox />
      <ReferenceBox />
    </div>
  );
}

// ---- panel ----------------------------------------------------------------------------------------------------

function InfoDialog({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      title={t('Extension info')}
      onClose={onClose}
      footer={
        <div className="menu_button" onClick={onClose}>
          {t('Close')}
        </div>
      }
    >
      <div className="th-info">
        <span className="th-info-name">
          <b>Tavern</b> Helper
        </span>
        <span>Ver {TH_VERSION}</span>
        <div className="th-info-notes">
          <div>{t('Authors: KAKAA, 青空莉想做舞台少女的狗')}</div>
          <div>{t('This extension is free to use; commercial use of any kind is prohibited')}</div>
          <div>{t('Scripts may be risky; make sure they are safe before running them')}</div>
          <div>{t`myTavern port: UI and script API match Tavern Helper ${TH_VERSION}`}</div>
        </div>
        <div className="th-info-links">
          <a href="https://n0vi028.github.io/JS-Slash-Runner-Doc" target="_blank" rel="noreferrer" title={t('Documentation')}>
            <i className="fa-solid fa-book"></i>
          </a>
          <a href="https://github.com/N0VI028/JS-Slash-Runner" target="_blank" rel="noreferrer" title="GitHub">
            <i className="fa-brands fa-github"></i>
          </a>
        </div>
      </div>
    </Modal>
  );
}

const TABS = [
  { key: 'render', name: 'Render', icon: 'fa-magic-wand-sparkles', Component: RenderTab },
  { key: 'script', name: 'Scripts', icon: 'fa-dice-d6', Component: ScriptTab },
  { key: 'toolbox', name: 'Toolbox', icon: 'fa-toolbox', Component: ToolboxTab },
  { key: 'optimize', name: 'Optimize', icon: 'fa-circle-nodes', Component: OptimizeTab },
  { key: 'developer', name: 'Developer', icon: 'fa-tools', Component: DeveloperTab },
] as const;

export function TavernHelperPanel() {
  useVersion();
  useSubscribe(liveListener.subscribe);
  const [stored, setTab] = useLocalStorage<string>('TH-Panel:active_tab', 'render');
  const active = TABS.some(tab => tab.key === stored) ? stored : 'render';
  const [info, setInfo] = useState(false);
  const listener = thSettings().listener;
  const devColor = listener.enabled ? (liveListener.connected() ? 'green' : 'rgb(170, 0, 0)') : undefined;
  const rootRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    rootRef.current?.style.setProperty('--th-quote-text', quoteTextColor());
  });
  return (
    <div className="inline-drawer" id="tavern_helper_panel" ref={rootRef}>
      <div className="inline-drawer-toggle inline-drawer-header">
        <b>{t('Tavern Helper')}</b>
        <div className="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div className="inline-drawer-content">
        <div className="th-panel">
        <div className="th-version">
          <span>Ver {TH_VERSION}</span>
          <div className="th-info-link" onClick={() => setInfo(true)}>
            <i className="fa-solid fa-circle-info" title={t('Extension info')}></i>
            <span>{t('Extension info')}</span>
          </div>
        </div>
        <div className="th-nav">
          {TABS.map(tab => (
            <div key={tab.key} className={`th-nav-item${active === tab.key ? ' active' : ''}`} onClick={() => setTab(tab.key)}>
              <div style={active !== tab.key && tab.key === 'developer' && devColor ? { color: devColor } : undefined}>
                <i className={`fa-solid ${tab.icon}`}></i>
                <span>{t(tab.name)}</span>
              </div>
            </div>
          ))}
        </div>
        <div className="th-content">
          {TABS.map(({ key, Component }) => (
            <div key={key} style={{ display: active === key ? undefined : 'none' }}>
              <Component />
            </div>
          ))}
        </div>
        </div>
      </div>
      {info ? <InfoDialog onClose={() => setInfo(false)} /> : null}
    </div>
  );
}

/** Keep the live listener in sync with the saved settings once settings exist. */
eventSource.on(event_types.APP_INITIALIZED, () => void liveListener.sync());
