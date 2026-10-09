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
import './tavern-helper.css';
import { SearchBar, quoteColor, quoteTextColor, regexFromString, thTools, type ThTool } from './th-tools';

const saveExt = () => void saveSettings({ extensionSettings: extensionSettings() });

const SOURCE_LABEL: Record<ScriptSource, string> = { global: '全局脚本库', character: '角色脚本库', preset: '预设脚本库' };

function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(getConverter().makeHtml(text));
}

function showHtml(html: string): void {
  void callGenericPopup(`<div class="th-markdown">${html}</div>`, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, okButton: '关闭', allowVerticalScrolling: true });
}

async function confirmHtml(html: string): Promise<boolean> {
  return (await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', { okButton: '确定', cancelButton: '取消' })) === POPUP_RESULT.AFFIRMATIVE;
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
            确认
          </div>
          <div className="menu_button" onClick={() => close(null)}>
            取消
          </div>
        </>
      }
    >
      <select className="text_pole" value={req.value} onChange={e => setReq({ ...req, value: e.target.value as ScriptSource })}>
        {options.map(s => (
          <option key={s} value={s}>
            {SOURCE_LABEL[s]}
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
      notify('success', tree.type === 'folder' ? `成功导入脚本文件夹 '${tree.name}'` : `成功导入脚本 '${tree.name}'`);
    } catch (err) {
      notify('error', (err as Error).message, `导入脚本文件 '${f.name}' 失败`);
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
        return notify('error', (err as Error).message, '变量不是有效的 JSON');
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
            确认
          </div>
          <div className="menu_button" onClick={onClose}>
            取消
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
    if (!form.name.trim()) return notify('error', '脚本名称不能为空', 'name');
    let data: Record<string, any>;
    try {
      data = JSON.parse(dataText || '{}');
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('变量列表必须是 JSON 对象');
    } catch (err) {
      return notify('error', (err as Error).message, 'data');
    }
    onSubmit({ ...form, data });
    onClose();
  };
  const truncated = form.content.length > CHAR_THRESHOLD && !expanded;
  const Max = ({ which }: { which: 'content' | 'info' | 'data' }) => <i className="fa-solid fa-maximize interactable mt-click" title="放大编辑" onClick={() => setMaximize(which)}></i>;
  return (
    <Modal
      title={script ? '编辑脚本' : '创建新脚本'}
      wide
      onClose={onClose}
      footer={
        <>
          <div className="menu_button" onClick={submit}>
            确认
          </div>
          <div className="menu_button" onClick={onClose}>
            取消
          </div>
        </>
      }
    >
      <div className="th-editor">
        <div className="th-editor-field">
          <strong>脚本名称</strong>
          <input className="text_pole" type="text" value={form.name} onChange={e => set({ name: e.target.value })} />
        </div>
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>脚本内容</strong>
            <Max which="content" />
          </div>
          {truncated ? (
            <div className="text_pole th-truncated">
              <pre>{form.content.slice(0, CHAR_THRESHOLD) + '\n...'}</pre>
              <div className="th-truncated-mask">
                <button className="menu_button interactable" onClick={() => setExpanded(true)}>
                  <i className="fa-solid fa-angles-down"></i> 展开编辑
                </button>
              </div>
            </div>
          ) : (
            <textarea className="text_pole mt-code" rows={8} placeholder="脚本的 JavaScript 代码" value={form.content} onChange={e => set({ content: e.target.value })} />
          )}
        </div>
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>作者备注</strong>
            <Max which="info" />
          </div>
          <textarea className="text_pole mt-code" rows={3} placeholder="脚本备注, 例如作者名、版本和注意事项等, 支持简单的 markdown 和 html" value={form.info} onChange={e => set({ info: e.target.value })} />
        </div>
        {target !== 'global' ? (
          <div className="th-editor-field">
            <strong>导出选项</strong>
            <small>控制此脚本随角色卡/预设导出时是否包含以下内容</small>
            <div className="flex-container alignItemsCenter">
              <label className="checkbox_label">
                <input type="checkbox" checked={form.export_with.data} onChange={e => set({ export_with: { ...form.export_with, data: e.target.checked } })} />
                <span>变量</span>
              </label>
              <label className="checkbox_label">
                <input type="checkbox" checked={form.export_with.button} onChange={e => set({ export_with: { ...form.export_with, button: e.target.checked } })} />
                <span>按钮</span>
              </label>
            </div>
          </div>
        ) : null}
        <div className="th-editor-field">
          <div className="th-editor-label">
            <strong>变量列表</strong>
            <Max which="data" />
          </div>
          <small>绑定到脚本的变量, 会随脚本一同导出</small>
          <textarea className="text_pole mt-code th-json" rows={7} value={dataText} onChange={e => setDataText(e.target.value)} spellCheck={false} />
        </div>
        <div className="th-editor-field">
          <div className="th-editor-buttons-head">
            <div className="flex-container flexFlowColumn flexNoGap">
              <div className="th-editor-label">
                <strong>按钮</strong>
                <div className="menu_button interactable" title="添加按钮" onClick={() => setButtons([...form.button.buttons, { name: '', visible: true }])}>
                  <i className="fa-solid fa-plus"></i>
                </div>
              </div>
              <small>需配合代码里的 getButtonEvent 使用</small>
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
                <input type="checkbox" title="显示" checked={b.visible} onChange={e => setButtons(form.button.buttons.map((x, j) => (j === i ? { ...x, visible: e.target.checked } : x)))} />
                <input className="text_pole" type="text" placeholder="按钮名称" value={b.name} onChange={e => setButtons(form.button.buttons.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <div className="menu_button interactable" title="删除" onClick={() => setButtons(form.button.buttons.filter((_, j) => j !== i))}>
                  <i className="fa-solid fa-trash"></i>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
      {maximize ? (
        <MaximizeEditor
          title={maximize === 'content' ? '脚本内容' : maximize === 'info' ? '作者备注' : '变量列表'}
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
    if (!form.name.trim()) return notify('error', '文件夹名称不能为空', 'name');
    onSubmit(form);
    onClose();
  };
  return (
    <Modal
      title={folder ? '编辑文件夹' : '创建新文件夹'}
      onClose={onClose}
      footer={
        <>
          <div className="menu_button" onClick={submit}>
            确认
          </div>
          <div className="menu_button" onClick={onClose}>
            取消
          </div>
        </>
      }
    >
      <div className="th-editor">
        <div className="th-editor-field">
          <strong>文件夹名称:</strong>
          <input className="text_pole" type="text" placeholder="请输入文件夹名称" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
        </div>
        <div className="th-editor-field">
          <strong>文件夹图标:</strong>
          <div className="flex-container alignItemsCenter th-folder-style">
            <label className="flex-container alignItemsCenter">
              <span>选择颜色</span>
              <input type="color" value={toHex(form.color)} onChange={e => setForm({ ...form, color: e.target.value })} />
            </label>
            <span className="flex-container alignItemsCenter">
              <span>选择图标</span>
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
              <input className="text_pole" placeholder="或输入 Font Awesome 类名, 如 fa-dragon" value={form.icon} onChange={e => setForm({ ...form, icon: e.target.value.trim() })} />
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
  const name = out.type === 'folder' ? `酒馆助手脚本文件夹-${out.name}.json` : `酒馆助手脚本-${out.name}.json`;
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
      title={tree.type === 'folder' ? `导出文件夹 '${tree.name}'` : `导出脚本 '${tree.name}'`}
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
            导出
          </div>
          <div className="menu_button" onClick={onClose}>
            取消
          </div>
        </>
      }
    >
      <div className="flex-container flexFlowColumn">
        <small>选择导出时要包含的内容</small>
        {scripts.map(s => (
          <div key={s.id} className="flex-container alignItemsCenter">
            {tree.type === 'folder' ? <b className="flex1 mt-ellipsis">{s.name}</b> : null}
            {!isEmpty(s.data) ? (
              <label className="checkbox_label">
                <input type="checkbox" checked={options[s.id].include_data} onChange={e => set(s.id, 'include_data', e.target.checked)} />
                <span>变量</span>
              </label>
            ) : null}
            {s.button.buttons.length ? (
              <label className="checkbox_label">
                <input type="checkbox" checked={options[s.id].include_button} onChange={e => set(s.id, 'include_button', e.target.checked)} />
                <span>按钮</span>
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
          title="启用/禁用"
          onClick={() => {
            script.enabled = !script.enabled;
            commit(ctx.source);
          }}
        >
          <i className={`fa-solid ${script.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`}></i>
        </div>
        <ToolButton name="查看作者备注" icon="fa-info-circle" onClick={() => showHtml(script.info ? renderMarkdown(script.info) : '未填写作者备注')} />
        <ToolButton name="编辑脚本" icon="fa-pencil" onClick={() => setEditing(true)} />
        <ToolButton name="更多操作" icon="fa-ellipsis-h" hidden={more} onClick={() => setMore(true)} />
        <ToolButton
          name="复制脚本"
          icon="fa-copy"
          hidden={!more}
          onClick={() => void ctx.pickTarget('选择复制目标').then(to => to && copyItem(ctx.source, script.id, to))}
        />
        <ToolButton
          name="移动脚本"
          icon="fa-arrow-right-arrow-left"
          hidden={!more}
          onClick={() => void ctx.pickTarget('选择移动目标', ctx.source).then(to => to && moveItem(ctx.source, script.id, to))}
        />
        <ToolButton name="导出脚本" icon="fa-file-export" hidden={!more} onClick={() => startExport(script, ctx.openExport)} />
        <ToolButton name="删除脚本" icon="fa-trash" onClick={() => void confirmHtml('<div>确定要删除脚本吗? 此操作无法撤销</div>').then(ok => ok && deleteItem(ctx.source, script.id))} />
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
            title="批量开关文件夹内脚本"
            onClick={e => {
              e.stopPropagation();
              folder.enabled = !folder.enabled;
              commit(ctx.source);
            }}
          >
            <i className={`fa-solid ${folder.enabled ? 'fa-toggle-on' : 'fa-toggle-off'}`}></i>
          </div>
          <FolderButton name="编辑文件夹" icon="fa-pencil" onClick={() => setEditing(true)} />
          <FolderButton name="移动文件夹" icon="fa-arrow-right-arrow-left" onClick={() => void ctx.pickTarget('选择移动目标', ctx.source).then(to => to && moveItem(ctx.source, folder.id, to))} />
          <FolderButton name="导出文件夹" icon="fa-file-export" onClick={() => startExport(folder, ctx.openExport)} />
          <FolderButton
            name="删除文件夹"
            icon="fa-trash"
            onClick={() => void confirmHtml('<div>确定要删除文件夹及其中所有脚本吗？此操作无法撤销</div>').then(ok => ok && deleteItem(ctx.source, folder.id))}
          />
          <FolderButton name="展开或折叠文件夹" icon={expanded ? 'fa-chevron-up' : 'fa-chevron-down'} onClick={() => setExpanded(!expanded)} />
        </div>
      </div>
      {expanded || (ctx.query !== null && childCtx.query !== null) ? (
        <div className="th-folder-children">
          {folder.scripts.map(s => (
            <ScriptItem key={s.id} script={s} ctx={childCtx} folderId={folder.id} folderEnabled={folder.enabled} />
          ))}
          {!folder.scripts.length ? <div className="th-empty">暂无脚本</div> : null}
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
        {!trees.length ? <div className="th-empty">暂无脚本</div> : null}
      </div>
    </>
  );
}

// ---- builtin library (Builtin.vue) ------------------------------------------------------------------------

const BUILTIN_BASE = 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource';
const builtin = (name: string, dir = name) => ({ name, content_url: `${BUILTIN_BASE}/dist/酒馆助手/${dir}/index.js`, info_url: `${BUILTIN_BASE}/src/酒馆助手/${dir}/README.md` });
const BUILTIN_CATEGORIES = [
  { key: 'experience', label: '体验优化', icon: 'fa-wand-magic-sparkles', scripts: [builtin('输入助手')] },
  { key: 'character card', label: '角色卡', icon: 'fa-address-card', scripts: [builtin('删除角色卡时删除绑定的主要世界书')] },
  {
    key: 'worldbook',
    label: '世界书',
    icon: 'fa-book',
    scripts: [builtin('世界书强制自定义排序'), builtin('一键禁用条目递归'), builtin('世界书繁简互换: 一键将繁体/简体世界书翻译成简体/繁体', '世界书繁简互换')],
  },
  {
    key: 'preset',
    label: '预设',
    icon: 'fa-sliders',
    scripts: [builtin('预设防误触'), builtin('预设条目更多按钮: 一键新增预设条目', '预设条目更多按钮'), builtin('保存预设条目时直接保存预设', '保存提示词时保存预设'), builtin('切换预设时提醒还没有保存')],
  },
  {
    key: 'binding',
    label: '联动和绑定',
    icon: 'fa-link',
    scripts: [builtin('标签化: 随世界书、预设或链接配置自动开关正则、提示词条目', '标签化'), builtin('角色卡绑定预设: 切换到某个角色卡时自动切换为对应预设', '角色卡绑定预设')],
  },
  {
    key: 'context',
    label: '模型上下文处理',
    icon: 'fa-layer-group',
    scripts: [builtin('深度条目排斥器: 让深度条目只能在 D0 或 D9999', '深度条目排斥器'), builtin('压缩相邻消息: 让 AI 对内容理解更连贯', '压缩相邻消息'), builtin('token数过多提醒: 防止玩傻子AI', 'token数过多提醒')],
  },
  { key: 'miscellaneous', label: '杂项', icon: 'fa-bucket', scripts: [builtin('取消代码块高亮')] },
];
type BuiltinScript = ReturnType<typeof builtin>;

async function fetchText(url: string, what: string): Promise<string> {
  const response = await fetch(url);
  if (!response.ok) return `${what}失败: (${response.status}) ${await response.text()}`;
  return response.text();
}

function Builtin({ onClose, pickTarget }: { onClose: () => void; pickTarget: ItemContext['pickTarget'] }) {
  const openInfo = async (b: BuiltinScript) => {
    notify('info', '正在加载作者备注...');
    showHtml(renderMarkdown(await fetchText(b.info_url, '获取脚本信息')));
  };
  const importScript = async (b: BuiltinScript) => {
    const target = await pickTarget('选择创建目标');
    if (!target) return;
    const script = normalizeScript({ type: 'script', enabled: false, name: b.name, id: uuidv4(), content: `import '${b.content_url}'`, info: await fetchText(b.info_url, '获取脚本信息'), button: { enabled: true, buttons: [] }, data: {} });
    pushTo(target, script);
    notify('success', `成功导入脚本: '${script.name}'`);
  };
  return (
    <Modal
      title="内置库"
      onClose={onClose}
      footer={
        <div className="menu_button" onClick={onClose}>
          关闭
        </div>
      }
    >
      <div className="th-builtin">
        <span>内置库更多是作为脚本能做什么的示例, 更多实用脚本请访问社区的工具区</span>
        <span>
          例如我个人除了内置库外还有{' '}
          <a href="https://stagedog.github.io/青空莉/作品集/" target="_blank" rel="noreferrer">
            这些脚本
          </a>
        </span>
        <span>
          如果需要制作脚本, 建议查看{' '}
          <a href="https://n0vi028.github.io/JS-Slash-Runner-Doc/guide/基本用法/如何正确使用酒馆助手.html" target="_blank" rel="noreferrer">
            官方编写模板配置教程
          </a>
        </span>
        {BUILTIN_CATEGORIES.map(c => (
          <div key={c.key} className="th-builtin-category">
            <div className="th-legend-divider">
              <i className={`fa-solid ${c.icon}`}></i> {c.label}
              <span></span>
            </div>
            {c.scripts.map(s => (
              <div key={s.name} className="th-builtin-item">
                <div className="flex1">{s.name}</div>
                <ToolButton name="查看作者备注" icon="fa-info-circle" onClick={() => void openInfo(s)} />
                <ToolButton name="导入脚本" icon="fa-plus" onClick={() => void importScript(s)} />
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
    const target = await pickTarget('选择创建目标');
    if (target) setCreating({ type, target });
  };
  const hasCharacter = !!session && !!st.character;
  return (
    <Box className="th-script-box">
      <div className="flex-container flexFlowColumn">
        <div className="th-toolbar">
          <div className="menu_button menu_button_icon interactable" onClick={() => void create('script')}>
            <i className="fa-solid fa-scroll"></i>
            <small>+ 脚本</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => void create('folder')}>
            <i className="fa-solid fa-folder-plus"></i>
            <small>+ 文件夹</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => void pickTarget('选择导入目标').then(t => t && importFiles(t))}>
            <i className="fa-solid fa-file-import"></i>
            <small>导入</small>
          </div>
          <div className="menu_button menu_button_icon interactable" onClick={() => setShowBuiltin(true)}>
            <i className="fa-solid fa-archive"></i>
            <small>内置库</small>
          </div>
        </div>
        <SearchBar placeholder="搜索（支持普通和/正则/）" onChange={setQuery} />
      </div>
      <Divider />
      <Container title="全局脚本" description="酒馆全局可用" source="global" query={query} pickTarget={pickTarget} openExport={setExporting} />
      {hasCharacter ? (
        <>
          <Divider />
          <Container title="角色脚本" description="绑定到当前角色卡" source="character" query={query} pickTarget={pickTarget} openExport={setExporting} />
        </>
      ) : null}
      <Divider />
      <Container title="预设脚本" description="绑定到当前预设" source="preset" query={query} pickTarget={pickTarget} openExport={setExporting} />
      <small className="mt-hint">脚本运行在隐藏的 iframe 中，拥有与页面相同的权限。只启用你信任的脚本。</small>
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
        <Row title="启用渲染器" description="启用后，符合条件的代码块将被渲染">
          <Toggle checked={render.enabled !== false} onChange={v => setRender({ enabled: v })} />
        </Row>
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-bolt"></i>渲染优化
          </>
        }
      >
        <Row title="渲染深度" description="设置需要渲染的楼层数，从最新楼层开始计数。为 0 时，将渲染所有楼层">
          <input className="text_pole th-depth-input" type="number" min={0} value={Number(render.depth ?? 0)} onChange={e => setRender({ depth: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} />
        </Row>
        <Divider />
        <Row title="忽略隐藏楼层" description="不渲染已经被设置为AI不可见的楼层，且不计入渲染深度设定的楼层数">
          <Toggle checked={!!render.depth_ignore_hidden} onChange={v => setRender({ depth_ignore_hidden: v })} />
        </Row>
        <Divider />
        <Row title="启用代码折叠" description="折叠指定类型的代码块，当选择“仅前端”时，将只折叠可渲染成前端界面但没被渲染的代码块">
          <RadioGroup
            value={String(render.collapse_code_block ?? 'frontend_only')}
            options={[
              { value: 'all', label: '全部' },
              { value: 'frontend_only', label: '仅前端' },
              { value: 'none', label: '禁用' },
            ]}
            onChange={v => setRender({ collapse_code_block: v })}
          />
        </Row>
        <Divider />
        <Row title="启用 Blob URL 渲染" description="使用 Blob URL 渲染前端界面，更方便 f12 开发者工具调试；但某些浏览器可能不支持">
          <Toggle checked={!!render.use_blob_url} onChange={v => setRender({ use_blob_url: v })} />
        </Row>
        <Divider />
        <Row title="取消前端代码高亮" description="避免酒馆对可渲染成前端界面的代码块进行语法高亮，从而提升渲染性能">
          <Toggle checked={render.optimize_hljs !== false} onChange={v => setRender({ optimize_hljs: v })} />
        </Row>
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-flask"></i>实验功能
          </>
        }
      >
        <Row title="启用兜底清理" description="对脚本附加的界面如悬浮球等进行兜底清理, 避免脚本关闭后界面残留；但遇到这种情况更建议提醒脚本作者修复（myTavern 暂不支持）" className="th-unsupported">
          <Toggle checked={!!render.use_cleanup_protector} disabled onChange={() => {}} />
        </Row>
        <Divider />
        <Row title="允许流式渲染" description="在AI流式输出时就渲染，某些前端界面可能无法这样渲染。此外，这可能与某些脚本、插件、酒馆美化不兼容（myTavern 暂不支持）" className="th-unsupported">
          <Toggle checked={!!render.allow_streaming} disabled onChange={() => {}} />
        </Row>
      </Box>
    </div>
  );
}

// ---- toolbox ------------------------------------------------------------------------------------------------

const AUDIO_MODES = ['repeat_one', 'repeat_all', 'shuffle', 'play_one_and_stop'] as const;
const AUDIO_MODE_TITLE: Record<string, string> = { repeat_all: '重复播放所有曲目', repeat_one: '重复播放当前曲目', shuffle: '随机播放', play_one_and_stop: '播放当前曲目并停止' };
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
      title="播放列表"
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
            确认
          </div>
          <div className="menu_button" onClick={onClose}>
            取消
          </div>
        </>
      }
    >
      <div className="flex-container flexFlowColumn">
        {list.map((item, i) => (
          <div key={item.url} className="flex-container flexnowrap alignItemsCenter">
            <input className="text_pole th-playlist-title" value={item.title} placeholder="标题" onChange={e => setList(list.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
            <input className="text_pole flex1" value={item.url} readOnly title={item.url} />
            <div className="menu_button fa-solid fa-trash" title="删除" onClick={() => setList(list.filter((_, j) => j !== i))}></div>
          </div>
        ))}
        {!list.length ? <div className="th-empty">播放列表为空</div> : null}
        <textarea className="text_pole" rows={3} placeholder="输入音频链接, 每行一个" value={urls} onChange={e => setUrls(e.target.value)} />
        <div className="menu_button menu_button_icon" onClick={add}>
          <i className="fa-solid fa-plus"></i>
          <span>添加</span>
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
        <div className="menu_button interactable" title="播放列表" onClick={() => setEditing(true)}>
          <i className="fa-solid fa-list-ol"></i>
        </div>
        <div className="menu_button interactable" title={AUDIO_MODE_TITLE[c.mode] ?? ''} onClick={() => setAudioSettings(type, { mode: AUDIO_MODES[(AUDIO_MODES.indexOf(c.mode as any) + 1) % AUDIO_MODES.length] })}>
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
    <Collapsible storageKey="TH-AudioPlayer:is_expanded" title="播放器" description="全局音频播放器" content={<Toggle checked={master} onChange={setAudioMasterEnabled} />}>
      <div className={`flex-container flexFlowColumn${master ? '' : ' th-disabled'}`}>
        <AudioController type="bgm" title="音乐" master={master} />
        <AudioController type="ambient" title="音效" master={master} />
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
        <Row title="提示词查看器" description="查看当前提示词发送情况，窗口开启时会监听新的发送及时更新显示">
          <ThButton onClick={() => thTools.open('prompt')}>打开</ThButton>
        </Row>
      </Box>
      <Box>
        <Row title="变量管理器" description="查看和管理全局、角色、聊天、消息楼层变量">
          <ThButton onClick={() => thTools.open('variables')}>打开</ThButton>
        </Row>
      </Box>
      <Box>
        <Row title="日志查看器" description="查看脚本和渲染界面的控制台日志">
          <ThButton onClick={() => thTools.open('logger')}>打开</ThButton>
        </Row>
      </Box>
      {wand
        ? createPortal(
            <div className="extension_container">
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('prompt')}>
                <div className="fa-fw fa-solid fa-magnifying-glass extensionsMenuExtensionButton" />
                <span>提示词查看器</span>
              </div>
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('variables')}>
                <div className="fa-fw fa-solid fa-square-root-variable extensionsMenuExtensionButton" />
                <span>变量管理器</span>
              </div>
              <div className="list-group-item flex-container flexGap5 interactable" tabIndex={0} role="listitem" onClick={fromWand('logger')}>
                <div className="fa-fw fa-solid fa-file-invoice extensionsMenuExtensionButton" />
                <span>日志查看器</span>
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
  better_message_to_load: `# \`要加载 # 条消息\` → \`要渲染 # 条消息\`

优化\`酒馆上方人头👤-要加载 # 条消息\`的作用: 原本它只是限制加载聊天时显示的楼层数量, 而现在, 它还会限制游玩酒馆过程中最多显示的楼层数量.

> myTavern 的聊天界面自带按需渲染, 此选项在 myTavern 中不起作用.`,
  better_character_update: `# 使用\`替换/更新角色卡\`功能时更新世界书

开启这个选项后, \`替换/更新角色卡\`将会同时更新角色卡绑定的世界书.

> myTavern 中此选项不起作用.`,
  better_character_export: `# 导出角色卡时始终携带最新世界书

开启这个选项后, 导出角色卡时必然携带最新世界书.

> myTavern 中此选项不起作用.`,
  force_recommended_worldbook_global_settings: `# 强制使用推荐的世界书全局设置

具体地, 推荐的全局设置如下:

- 扫描深度: 2
- 上下文百分比: 100
- Token 预算上限: 0
- 最小激活数: 0
- 最大深度: 0
- 最大递归深度: 0
- 插入策略: 角色世界书优先
- 包括名称: false
- 递归扫描: true
- 区分大小写: false
- 匹配整个单词: false
- 使用群组评分: false
- 溢出警报: false

现在角色卡作者默认均会用这样的全局设置, 本来就没有你去修改的必要.

然而, 有的旧世界书会需要 "禁止递归扫描". 这时请去内置库中使用 "一键禁用条目递归" 脚本, 对它进行处理.`,
  maximize_preset_context_length: `# 最大化预设上下文长度

启用后, 预设的\`上下文长度 (以词符数计)\` 将会被视为最大 (200w), 从而避免错误地截断本来可以完整发给 AI 的提示词.

\`上下文长度\`只是对提示词最大 token 数施加的限制: 在把提示词发送给 AI 前, 会先检查提示词长度是否超过这个限制; 如果超过则只截取部分提示词发给 AI.

但本就无法精确计算提示词 token 数, 再加上一些插件会对提示词进行处理 (例如酒馆助手宏会被替换, 提示词模板只有 \`if\` 成立的提示词才会真的发送……), 计算出的 token 数往往比实际 token 数高出非常多.

因此, 预设上下文长度太低只会错误地截断本来可以完整发给 AI 的提示词, 将它锁定成最大值可以避免这种情况, 并且不会对游玩产生负面影响.`,
  disable_incompatible_option: `# 禁用不兼容选项

强制禁用/启用酒馆中某些设置, 正常游玩酒馆时不可能需要调整这些设置:

- 自动修复生成的 Markdown → 关
- 修剪不完整的句子 → 关
- 禁止外部媒体 → 关
- 在响应中显示标签 → 关
- 在机器人消息中允许{{char}} → 开
- 在机器人消息中允许{{user}} → 开`,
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
          {title} <i className="fa-solid fa-circle-question note-link-span mt-click" onClick={() => showHtml(renderMarkdown(OPTIMIZE_HELP[name] ?? ''))}></i>
        </>
      }
    >
      <Toggle
        checked={!!o[name]}
        title={na ? 'myTavern 中不起作用' : undefined}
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
            <i className="fa-solid fa-gamepad"></i>性能
          </>
        }
      >
        <OptimizeRow title="[要加载 # 条消息] → [要渲染 # 条消息]" name="better_message_to_load" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-address-card"></i>角色卡
          </>
        }
      >
        <OptimizeRow title="使用[替换/更新角色卡]功能时更新世界书" name="better_character_update" />
        <Divider />
        <OptimizeRow title="导出角色卡时始终携带最新世界书" name="better_character_export" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-book"></i>世界书
          </>
        }
      >
        <OptimizeRow title="强制使用推荐的世界书全局设置" name="force_recommended_worldbook_global_settings" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-sliders"></i>预设
          </>
        }
      >
        <OptimizeRow title="最大化预设上下文长度" name="maximize_preset_context_length" />
      </Box>
      <Box
        legend={
          <>
            <i className="fa-solid fa-bucket"></i>杂项
          </>
        }
      >
        <OptimizeRow title="禁用不兼容选项" name="disable_incompatible_option" />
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
          <div className="th-row-title">实时监听</div>
          <div className="th-row-desc">连接编写模板，将代码修改实时同步到酒馆</div>
        </div>
        <i className="fa-solid fa-wifi" style={{ color: liveListener.connected() ? 'green' : 'rgb(170, 0, 0)' }}></i>
      </div>
      <div className="th-divider th-divider-major" />
      <div className="flex-container alignItemsCenter spaceBetween">
        <div className="flex-container">
          <label className="checkbox_label">
            <input type="checkbox" checked={!!cfg.enabled} onChange={e => set({ enabled: e.target.checked })} />
            <span>允许监听</span>
          </label>
          <label className="checkbox_label">
            <input type="checkbox" checked={cfg.enable_echo !== false} onChange={e => set({ enable_echo: e.target.checked })} />
            <span>启用弹窗报错</span>
          </label>
        </div>
        <a className="menu_button menu_button_icon interactable" href={DOC_URL} target="_blank" rel="noreferrer">
          <i className="fa-solid fa-book"></i>
          <small>使用方法</small>
        </a>
      </div>
      <div className="flex-container flexFlowColumn flexNoGap">
        <b>监听地址</b>
        <input className="text_pole" type="text" defaultValue={cfg.url} onBlur={e => e.target.value !== cfg.url && set({ url: e.target.value.trim() })} />
        <b>刷新间隔 (毫秒)</b>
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
    <Collapsible storageKey="TH-Reference:is_expanded" title="编写参考" description="编写脚本的参考文档">
      <div className="flex-container flexFlowColumn">
        <div>酒馆助手</div>
        <div className="flex-container alignItemsCenter">
          <div className="th-reference-button" onClick={() => window.open(DOC_URL, '_blank', 'noopener,noreferrer')}>
            查看教程及文档<i className="fa-solid fa-external-link"></i>
          </div>
          <div className="th-reference-button" onClick={() => setMenu(!menu)}>
            下载参考文件<i className="fa-solid fa-ellipsis-vertical"></i>
          </div>
        </div>
        {menu ? (
          <div className="list-group th-reference-menu">
            <a className="list-group-item" href={`${TH_DIST}/@types.zip`} download="@types.zip" target="_blank" rel="noopener noreferrer">
              电脑编写模板用 <i className="fa-solid fa-download"></i>
            </a>
            <a className="list-group-item" href={`${TH_DIST}/@types.txt`} download="@types.txt" target="_blank" rel="noopener noreferrer">
              手机或 AI 官网用 <i className="fa-solid fa-download"></i>
            </a>
          </div>
        ) : null}
      </div>
      <div className="th-divider" />
      <div className="flex-container flexFlowColumn">
        <div>酒馆STScript与宏</div>
        <div className="flex-container alignItemsCenter">
          <div className="th-reference-button" onClick={() => window.open('https://rentry.org/sillytavern-script-book', '_blank', 'noopener,noreferrer')}>
            查看手册<i className="fa-solid fa-external-link"></i>
          </div>
          <div className="th-reference-button" onClick={downloadSlash}>
            下载STScript参考文件<i className="fa-solid fa-download"></i>
          </div>
          <div className="th-reference-button" onClick={downloadMacros}>
            下载宏参考文件<i className="fa-solid fa-download"></i>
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
        <Row title="禁用酒馆助手宏" description="编写变量角色卡而非测试/游玩角色卡时，打开此开关，避免 {{get_message_variable::变量}} 等宏被替换">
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
      title="扩展信息"
      onClose={onClose}
      footer={
        <div className="menu_button" onClick={onClose}>
          关闭
        </div>
      }
    >
      <div className="th-info">
        <span className="th-info-name">
          <b>Tavern</b> Helper
        </span>
        <span>Ver {TH_VERSION}</span>
        <div className="th-info-notes">
          <div>作者：KAKAA，青空莉想做舞台少女的狗</div>
          <div>本扩展免费使用，禁止任何形式的商业用途</div>
          <div>脚本可能存在风险，请确保安全后再运行</div>
          <div>myTavern 移植版：界面与脚本接口对应酒馆助手 {TH_VERSION}</div>
        </div>
        <div className="th-info-links">
          <a href="https://n0vi028.github.io/JS-Slash-Runner-Doc" target="_blank" rel="noreferrer" title="文档">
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
  { key: 'render', name: '渲染', icon: 'fa-magic-wand-sparkles', Component: RenderTab },
  { key: 'script', name: '脚本', icon: 'fa-dice-d6', Component: ScriptTab },
  { key: 'toolbox', name: '工具', icon: 'fa-toolbox', Component: ToolboxTab },
  { key: 'optimize', name: '优化', icon: 'fa-circle-nodes', Component: OptimizeTab },
  { key: 'developer', name: '开发', icon: 'fa-tools', Component: DeveloperTab },
] as const;

export function TavernHelperPanel() {
  useVersion();
  useSubscribe(liveListener.subscribe);
  const [stored, setTab] = useLocalStorage<string>('TH-Panel:active_tab', 'render');
  const active = TABS.some(t => t.key === stored) ? stored : 'render';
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
        <b>酒馆助手</b>
        <div className="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
      </div>
      <div className="inline-drawer-content">
        <div className="th-panel">
        <div className="th-version">
          <span>Ver {TH_VERSION}</span>
          <div className="th-info-link" onClick={() => setInfo(true)}>
            <i className="fa-solid fa-circle-info" title="扩展信息"></i>
            <span>扩展信息</span>
          </div>
        </div>
        <div className="th-nav">
          {TABS.map(t => (
            <div key={t.key} className={`th-nav-item${active === t.key ? ' active' : ''}`} onClick={() => setTab(t.key)}>
              <div style={active !== t.key && t.key === 'developer' && devColor ? { color: devColor } : undefined}>
                <i className={`fa-solid ${t.icon}`}></i>
                <span>{t.name}</span>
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
