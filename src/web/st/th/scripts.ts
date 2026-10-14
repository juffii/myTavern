/**
 * Tavern Helper scripts: global (extension settings), preset (preset extensions) and
 * character (card extensions) script trees. Enabled scripts run in hidden iframes named
 * `TH-script--<name>--<id>`, built like JS-Slash-Runner's (parent jQuery + predefine).
 */
import { cloneDeep, debounce, isEqual } from 'lodash-es';
import { st, extensionSettings } from '../state';
import { extensionEnabled } from '../extensions';
import { saveCharacterDebounced, savePresetData } from '../data';
import { asWriteOwner, writeOwner } from '../write-owner';
import type { AgentToolCall } from '@core/st/types';
import { getButtonId } from './frame';
import { uuidv4 } from '../util';
import './logs';
import { disposeIframe } from './iframe-lifecycle';

export interface ScriptButton {
  name: string;
  visible: boolean;
}

export interface Script {
  type: 'script';
  enabled: boolean;
  name: string;
  id: string;
  content: string;
  info: string;
  button: { enabled: boolean; buttons: ScriptButton[] };
  data: Record<string, any>;
  export_with?: { data: boolean; button: boolean };
  [k: string]: unknown;
}

export interface ScriptFolder {
  type: 'folder';
  enabled: boolean;
  name: string;
  id: string;
  icon?: string;
  color?: string;
  scripts: Script[];
  [k: string]: unknown;
}

export type ScriptTree = Script | ScriptFolder;
export type ScriptSource = 'global' | 'preset' | 'character';

/** Fill in TH's defaults in place, so references held by running scripts stay attached to the tree. */
export function normalizeScript(raw: any): Script {
  const s = raw && typeof raw === 'object' ? raw : {};
  s.type = 'script';
  s.enabled ??= false;
  s.name = String(s.name ?? '');
  s.id = String(s.id ?? uuidv4());
  s.content = String(s.content ?? '');
  s.info = String(s.info ?? '');
  if (!s.button || typeof s.button !== 'object') s.button = {};
  s.button.enabled ??= true;
  if (!Array.isArray(s.button.buttons)) s.button.buttons = [];
  for (const b of s.button.buttons) {
    b.name = String(b?.name ?? '');
    b.visible = b?.visible !== false;
  }
  if (!s.data || typeof s.data !== 'object' || Array.isArray(s.data)) s.data = {};
  s.export_with ??= { data: true, button: true };
  return s as Script;
}

export function normalizeTree(raw: any): ScriptTree {
  if (raw?.type === 'folder' || Array.isArray(raw?.scripts)) {
    raw.type = 'folder';
    raw.enabled ??= false;
    raw.name = String(raw.name ?? '');
    raw.id = String(raw.id ?? uuidv4());
    raw.icon ??= 'fa-solid fa-folder';
    raw.scripts = (raw.scripts ?? []).map(normalizeScript);
    return raw as ScriptFolder;
  }
  return normalizeScript(raw);
}

export function flattenTrees(trees: ScriptTree[], enabledOnly = true): Script[] {
  const out: Script[] = [];
  for (const t of trees) {
    if (enabledOnly && !t.enabled) continue;
    if (t.type === 'folder') out.push(...t.scripts.filter(s => !enabledOnly || s.enabled));
    else out.push(t);
  }
  return out;
}

// ---- where each tree lives -------------------------------------------------------------

const SETTING_DEFAULTS = {
  audio: {
    enabled: true,
    bgm: { enabled: true, mode: 'repeat_all', muted: false, volume: 50 },
    ambient: { enabled: true, mode: 'play_one_and_stop', muted: false, volume: 50 },
  },
  listener: { enabled: false, enable_echo: true, url: 'http://localhost:6621', duration: 1000 },
  macro: { enabled: true },
  optimize: {
    disable_incompatible_option: true,
    better_message_to_load: true,
    better_character_update: true,
    better_character_export: true,
    better_character_deletion: true,
    force_recommended_worldbook_global_settings: true,
    save_preset_when_saving_preset_entries: true,
    maximize_preset_context_length: true,
  },
  render: {
    enabled: true,
    collapse_code_block: 'frontend_only',
    allow_streaming: false,
    use_blob_url: false,
    use_cleanup_protector: false,
    optimize_hljs: true,
    depth: 0,
    depth_ignore_hidden: false,
  },
  script: {
    enabled: { global: true, presets: [], characters: [] },
    popuped: { presets: [], characters: [] },
    scripts: [],
  },
};

function fillDefaults(target: any, defaults: any): void {
  for (const [k, v] of Object.entries(defaults)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
      fillDefaults(target[k], v);
    } else if (target[k] === undefined || (Array.isArray(v) && !Array.isArray(target[k]))) {
      target[k] = cloneDeep(v);
    }
  }
}

/** Tavern Helper settings block (extension_settings.tavern_helper) with TH's defaults filled in. */
export function thSettings(): any {
  const ext = extensionSettings();
  ext.tavern_helper ??= {};
  const th = ext.tavern_helper;
  fillDefaults(th, SETTING_DEFAULTS);
  if (typeof th.render.depth !== 'number' || !Number.isFinite(th.render.depth)) th.render.depth = 0;
  return th;
}

/** Character tavern_helper extension block, normalizing the legacy array-of-pairs format. */
export function characterTH(): { scripts: any[]; variables: Record<string, any> } | null {
  const c = st.character;
  if (!c) return null;
  const ext = (c.data.extensions ??= {});
  let th: any = ext.tavern_helper;
  if (Array.isArray(th)) th = Object.fromEntries(th);
  if (!th || typeof th !== 'object') th = {};
  if (!Array.isArray(th.scripts)) th.scripts = Array.isArray(ext.TavernHelper_scripts) ? ext.TavernHelper_scripts : [];
  if (!th.variables || typeof th.variables !== 'object') th.variables = (ext.TavernHelper_characterScriptVariables as any) ?? {};
  ext.tavern_helper = th;
  return th;
}

export function presetTH(): { scripts: any[]; variables: Record<string, any> } | null {
  const p = st.preset;
  if (!p) return null;
  p.extensions ??= {};
  let th: any = (p.extensions as any).tavern_helper;
  if (Array.isArray(th)) th = Object.fromEntries(th);
  if (!th || typeof th !== 'object') th = {};
  th.scripts ??= [];
  th.variables ??= {};
  (p.extensions as any).tavern_helper = th;
  return th;
}

export function getTrees(source: ScriptSource): ScriptTree[] {
  switch (source) {
    case 'global':
      return (thSettings().script.scripts as any[]).map((t, i, arr) => (arr[i] = normalizeTree(t)));
    case 'character': {
      const th = characterTH();
      return th ? th.scripts.map((t, i, arr) => (arr[i] = normalizeTree(t))) : [];
    }
    case 'preset': {
      const th = presetTH();
      return th ? th.scripts.map((t, i, arr) => (arr[i] = normalizeTree(t))) : [];
    }
  }
}

export function setTrees(source: ScriptSource, trees: ScriptTree[]): void {
  const normalized = trees.map(normalizeTree);
  switch (source) {
    case 'global':
      thSettings().script.scripts = normalized;
      break;
    case 'character': {
      const th = characterTH();
      if (th) th.scripts = normalized;
      break;
    }
    case 'preset': {
      const th = presetTH();
      if (th) th.scripts = normalized;
      break;
    }
  }
  persist(source);
  void runtime.reload();
}

/** Whether a source's scripts may run (global switch / trusted card / trusted preset). */
export function isSourceEnabled(source: ScriptSource): boolean {
  const s = st.settings;
  if (!s || !extensionEnabled('JS-Slash-Runner')) return false;
  switch (source) {
    case 'global':
      return thSettings().script.enabled.global !== false;
    case 'character':
      return !!st.character && s.trustedScripts.includes(st.character.avatar);
    case 'preset':
      return !!st.presetName && (s.trustedPresetScripts ?? []).includes(st.presetName);
  }
}

/**
 * Turn a script library on or off (TH's container switch). myTavern keeps the trust lists in its own
 * settings and mirrors them into `tavern_helper.script.enabled` (cards by avatar file name, presets by
 * name, as TH stores them).
 */
export async function setSourceEnabled(source: ScriptSource, enabled: boolean): Promise<void> {
  const s = st.settings;
  if (!s) return;
  const th = thSettings();
  const toggle = (list: string[], item: string) => (enabled ? (list.includes(item) ? list : [...list, item]) : list.filter(x => x !== item));
  if (source === 'global') {
    th.script.enabled.global = enabled;
    await st.saveSettings({ extensionSettings: extensionSettings() });
  } else if (source === 'character') {
    const c = st.character;
    if (!c) return;
    th.script.enabled.characters = toggle(th.script.enabled.characters, c.avatar);
    await st.saveSettings({ trustedScripts: toggle(s.trustedScripts, c.avatar), extensionSettings: extensionSettings() });
  } else {
    if (!st.presetName) return;
    th.script.enabled.presets = toggle(th.script.enabled.presets, st.presetName);
    await st.saveSettings({ trustedPresetScripts: toggle(s.trustedPresetScripts ?? [], st.presetName), extensionSettings: extensionSettings() });
  }
  await runtime.reload();
}

/** the tool call a delayed preset save was asked for during, which its write is recorded on */
let presetOwner: AgentToolCall | undefined;
const persistPreset = debounce(() => {
  const owner = presetOwner;
  presetOwner = undefined;
  if (st.preset && st.presetName) void asWriteOwner(owner, () => savePresetData(st.presetName, st.preset!)).catch(err => console.error('[myTavern] saving preset failed', err));
}, 1500);
const persistGlobal = debounce(() => void st.saveSettings({ extensionSettings: extensionSettings() }), 1000);

export function persist(source: ScriptSource): void {
  if (source === 'global') persistGlobal();
  else if (source === 'character') saveCharacterDebounced();
  else {
    presetOwner = writeOwner() ?? presetOwner;
    persistPreset();
  }
}

// ---- runtime ----------------------------------------------------------------------------

interface Running {
  script: Script;
  source: ScriptSource;
  iframe: HTMLIFrameElement;
  content: string;
}

const THIRD_PARTY_SCRIPT = `<script src="https://testingcf.jsdelivr.net/npm/vue/dist/vue.runtime.global.prod.min.js"></script>
<script src="https://testingcf.jsdelivr.net/npm/vue-router/dist/vue-router.global.prod.min.js"></script>`;

export function scriptSrcdoc(content: string, blob = false): string {
  const body = content.match(/^\s*```[^\n]*\n(.*)\n```\s*$/is)?.[1] ?? content;
  return `<!DOCTYPE html>
<html>
<head>
${blob ? `<base href="${location.origin}/">` : ''}
${THIRD_PARTY_SCRIPT}
<script src="/th/parent_jquery.js"></script>
<script src="/th/predefine.js"></script>
</head>
<body>
<script type="module">
${body}
</script>
</body>
</html>
`;
}

export function useBlobUrl(): boolean {
  return !!thSettings().render.use_blob_url;
}

/** srcdoc, or a Blob URL when "启用 Blob URL 渲染" is on (easier to find in devtools). */
export function setFrameContent(iframe: HTMLIFrameElement, html: string): void {
  revokeFrameUrl(iframe);
  if (useBlobUrl()) {
    iframe.removeAttribute('srcdoc');
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    iframe.dataset.blobUrl = url;
    iframe.src = url;
  } else { iframe.removeAttribute('src'); iframe.srcdoc = html; }
}

export function revokeFrameUrl(iframe: HTMLIFrameElement): void {
  const url = iframe.dataset.blobUrl;
  if (url) { URL.revokeObjectURL(url); delete iframe.dataset.blobUrl; }
}

class ScriptRuntime {
  private running = new Map<string, Running>();
  private container: HTMLDivElement | null = null;
  private listeners = new Set<() => void>();
  /** resolves when the current batch of iframes has loaded (or timed out) */
  ready: Promise<void> = Promise.resolve();

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  changed(): void {
    for (const fn of this.listeners) fn();
  }

  private host(): HTMLDivElement {
    if (!this.container) {
      this.container = document.createElement('div');
      this.container.id = 'mt-script-iframes';
      this.container.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;left:-9999px;top:0;';
      this.container.setAttribute('aria-hidden', 'true');
      document.body.appendChild(this.container);
    }
    return this.container;
  }

  /** Every script that should run now, with its source. */
  enabledScripts(): Array<{ script: Script; source: ScriptSource }> {
    const out: Array<{ script: Script; source: ScriptSource }> = [];
    for (const source of ['global', 'preset', 'character'] as ScriptSource[]) {
      if (!isSourceEnabled(source)) continue;
      for (const script of flattenTrees(getTrees(source))) if (script.content?.trim()) out.push({ script, source });
    }
    return out.sort((a, b) => (a.script.id < b.script.id ? -1 : a.script.id > b.script.id ? 1 : 0));
  }

  get(scriptId: string): Script | undefined {
    return this.running.get(scriptId)?.script ?? this.enabledScripts().find(x => x.script.id === scriptId)?.script;
  }

  sourceOf(scriptId: string): ScriptSource | undefined {
    return this.running.get(scriptId)?.source ?? this.enabledScripts().find(x => x.script.id === scriptId)?.source;
  }

  /**
   * Tavern Helper's script list in the extensions panel (`#tavern_helper div[data-script-id]`, global →
   * preset → character). Scripts read it: MVU elects the last listed running copy of itself as the active one.
   */
  private syncScriptListDom(): void {
    let host = document.getElementById('tavern_helper');
    if (!host) {
      host = document.createElement('div');
      host.id = 'tavern_helper';
      host.style.display = 'none';
      (document.getElementById('extensions_settings') ?? document.body).appendChild(host);
    }
    const ids: string[] = [];
    for (const source of ['global', 'preset', 'character'] as ScriptSource[]) {
      if (!isSourceEnabled(source)) continue;
      for (const script of flattenTrees(getTrees(source))) ids.push(script.id);
    }
    host.replaceChildren(
      ...ids.map(id => {
        const div = document.createElement('div');
        div.dataset.scriptId = id;
        return div;
      }),
    );
  }

  /** Start / stop iframes so they match the enabled scripts. */
  async reload(force = false): Promise<void> {
    this.syncScriptListDom();
    const wanted = this.enabledScripts();
    const ids = new Set(wanted.map(w => w.script.id));
    for (const [id, r] of this.running) {
      const w = wanted.find(x => x.script.id === id);
      if (!ids.has(id) || force || (w && w.script.content !== r.content)) this.stop(id);
    }
    const loads: Promise<void>[] = [];
    for (const { script, source } of wanted) {
      const existing = this.running.get(script.id);
      if (existing) {
        existing.script = script;
        existing.source = source;
        continue;
      }
      const iframe = document.createElement('iframe');
      const name = `TH-script--${script.name}--${script.id}`;
      iframe.id = name;
      iframe.name = name;
      iframe.style.display = 'none';
      setFrameContent(iframe, scriptSrcdoc(script.content, useBlobUrl()));
      loads.push(
        new Promise<void>(resolve => {
          const t = setTimeout(resolve, 15000);
          iframe.addEventListener('load', () => {
            clearTimeout(t);
            resolve();
          });
        }),
      );
      this.host().appendChild(iframe);
      this.running.set(script.id, { script, source, iframe, content: script.content });
    }
    this.ready = Promise.all(loads).then(() => undefined);
    this.changed();
    await this.ready;
  }

  stop(id: string): void {
    const r = this.running.get(id);
    if (!r) return;
    this.running.delete(id);
    disposeIframe(r.iframe);
  }

  stopAll(): void {
    for (const id of [...this.running.keys()]) this.stop(id);
    this.changed();
  }

  /** Restart every running script (live listener, render settings). */
  async reloadAll(): Promise<void> {
    await this.reload(true);
  }

  /** Restart one script (button in the script manager). */
  async restart(id: string): Promise<void> {
    this.stop(id);
    await this.reload();
  }

  isRunning(id: string): boolean {
    return this.running.has(id);
  }

  /** Visible buttons of running scripts, for the button bar. */
  buttons(): Array<{ scriptId: string; name: string; id: string }> {
    const out: Array<{ scriptId: string; name: string; id: string }> = [];
    for (const r of this.running.values()) {
      const b = r.script.button;
      if (!b?.enabled) continue;
      for (const btn of b.buttons ?? []) if (btn.visible) out.push({ scriptId: r.script.id, name: btn.name, id: getButtonId(r.script.id, btn.name) });
    }
    return out;
  }

  buttonMap(): Record<string, Array<{ button_id: string; button_name: string }>> {
    const map: Record<string, Array<{ button_id: string; button_name: string }>> = {};
    for (const r of this.running.values()) {
      if (!r.script.button?.enabled) continue;
      const visible = r.script.button.buttons.filter(b => b.visible);
      if (visible.length) map[r.script.id] = visible.map(b => ({ button_id: getButtonId(r.script.id, b.name), button_name: b.name }));
    }
    return map;
  }

  setButtons(scriptId: string, buttons: ScriptButton[]): void {
    const script = this.get(scriptId);
    if (!script) return;
    if (isEqual(script.button.buttons, buttons)) return;
    script.button.buttons = cloneDeep(buttons);
    const src = this.sourceOf(scriptId);
    if (src) persist(src);
    this.changed();
  }

  setInfo(scriptId: string, info: string): void {
    const script = this.get(scriptId);
    if (!script || script.info === info) return;
    script.info = info;
    const src = this.sourceOf(scriptId);
    if (src) persist(src);
    this.changed();
  }

  /** Script data (TH "script variables"), live object. */
  data(scriptId: string): Record<string, any> {
    const script = this.get(scriptId);
    if (!script) return {};
    script.data ??= {};
    return script.data;
  }

  setData(scriptId: string, data: Record<string, any>): void {
    const script = this.get(scriptId);
    if (!script) return;
    script.data = data;
    const src = this.sourceOf(scriptId);
    if (src) persist(src);
  }
}

export const runtime = new ScriptRuntime();
