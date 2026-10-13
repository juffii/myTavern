/** SillyTavern's native AdvancedFormatting markup, bound to myTavern settings.
 * Keep layout/locale keys in formatting.html in sync with the upstream panel.
 */
import { useEffect, useRef, useState } from 'react';
import { st } from '../st/state';
import { notify, saveSettings } from '../store';
import { useVersion } from './kit';
import { api } from '../api';
import { applyLocale, t } from '../i18n';
import { executeSlashCommands } from '../st/slash';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import markup from './formatting.html?raw';

type Kind = 'context' | 'instruct' | 'sysprompt' | 'reasoning';
type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
type Templates = Partial<Record<Kind, Array<{ name: string; data: Record<string, any> }>>>;
const kinds: Kind[] = ['context', 'instruct', 'sysprompt', 'reasoning'];
const selectIds: Record<Kind, string> = { context: 'context_presets', instruct: 'instruct_presets', sysprompt: 'sysprompt_select', reasoning: 'reasoning_select' };
const rootKeys: Record<string, string> = {
  'always-force-name2-checkbox': 'always_force_name2', 'collapse-newlines-checkbox': 'collapse_newlines',
  trim_sentences_checkbox: 'trim_sentences', 'chat-show-reply-prefix-checkbox': 'show_user_prompt_bias',
  start_reply_with: 'user_prompt_bias', context_derived: 'context_derived', instruct_derived: 'instruct_derived',
};
// These options have no implementation in myTavern yet. Show their upstream placement and
// saved value, but prevent edits rather than suggesting that they affect generation.
const unsupported = new Set([
  'context_derived', 'instruct_derived', 'instruct_bind_to_context', 'bind_model_templates',
  'collapse-newlines-checkbox', 'trim_spaces', 'trim_sentences_checkbox', 'token_padding',
  'reasoning_auto_parse', 'reasoning_auto_expand', 'reasoning_show_hidden',
  'reasoning_add_to_prompts', 'reasoning_max_additions', 'chat-show-reply-prefix-checkbox',
]);
const defaults: Record<string, unknown> = {
  'context.story_string_position': 0, 'context.story_string_depth': 1, 'context.story_string_role': 0,
  'context.use_stop_strings': true, 'context.names_as_stop_strings': true,
  'instruct.wrap': true, 'instruct.macro': true, 'instruct.names_behavior': 'force', 'instruct.sequences_as_stop_strings': true,
  'reasoning.max_additions': 1, tokenizer: 99, token_padding: 64, trim_spaces: true,
  always_force_name2: true, custom_stopping_strings_macro: true, show_user_prompt_bias: true,
};

function settingPath(id: string): [Kind | null, string] {
  if (rootKeys[id]) return [null, rootKeys[id]];
  const kind = kinds.find(k => id.startsWith(`${k}_`));
  return kind ? [kind, id.slice(kind.length + 1)] : [null, id];
}

function fitTextarea(el: HTMLTextAreaElement) {
  if (!el.getClientRects().length) return;
  el.style.height = '0px';
  el.style.height = `${Math.min(320, Math.max(24, el.scrollHeight + 2))}px`;
}

async function commit(el: Control) {
  const pu = st.settings!.powerUser;
  if (el.disabled || unsupported.has(el.id)) return;
  let value: unknown = el instanceof HTMLInputElement && el.type === 'checkbox' ? el.checked : el.value;
  if (el.id === 'custom_stopping_strings') {
    try {
      const list: unknown = JSON.parse(String(value).trim() || '[]');
      if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw new Error();
      value = JSON.stringify(list);
      el.setCustomValidity(''); el.removeAttribute('aria-invalid');
    } catch {
      el.setCustomValidity(t('Enter a JSON array of strings, e.g. ["[END]"].'));
      el.setAttribute('aria-invalid', 'true');
      notify('error', t('Invalid stopping strings; the change was not saved. Enter an array of strings, e.g. ["[END]"].'));
      return;
    }
  }
  const [kind, key] = settingPath(el.id);
  if (el instanceof HTMLInputElement && el.type === 'number' || ['tokenizer', 'context_story_string_position', 'context_story_string_role'].includes(el.id)) {
    value = Number(value);
    if (!Number.isFinite(value)) return;
  }
  const patch = kind ? { [kind]: { ...pu[kind], [key]: value } } : { [key]: value };
  await saveSettings({ powerUser: { ...pu, ...patch } }, { reload: true });
}

export function FormattingPanel() {
  const version = useVersion();
  const root = useRef<HTMLDivElement>(null);
  const [templates, setTemplates] = useState<Templates>({});
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    const el = root.current!;
    applyLocale(el);
    // File-management operations have no server API yet; preserve their familiar placement.
    for (const button of el.querySelectorAll<HTMLElement>('[data-preset-manager-update], [data-preset-manager-rename], [data-preset-manager-new], [data-preset-manager-import], [data-preset-manager-export], [data-preset-manager-delete], #af_master_import, #af_master_export')) {
      button.setAttribute('aria-disabled', 'true');
      button.title += ` ${t('(template file management is not in myTavern yet)')}`;
      button.style.cursor = 'not-allowed';
      if (!button.closest('[data-cc-null]')) button.classList.add('opacity50p');
    }
    for (const id of unsupported) {
      const control = el.querySelector<Control>(`#${id}`);
      if (!control) continue;
      control.disabled = true;
      const label = control.closest<HTMLElement>('label') ?? control.parentElement!;
      label.title = `${label.title ? `${label.title}\n` : ''}${t('This option is not in myTavern yet.')}`;
      if (!label.closest('[data-cc-null]')) label.classList.add('opacity50p');
    }
    // Label native ST controls that have a visual <small> label rather than <label for>.
    for (const control of el.querySelectorAll<Control>('input[id], select[id], textarea[id]')) {
      const label = el.querySelector<HTMLElement>(`label[for="${control.id}"]`);
      const name = label?.textContent?.trim() || control.parentElement?.querySelector('small')?.textContent?.trim();
      if (name) control.setAttribute('aria-label', name);
    }
    el.querySelector('#custom_stopping_strings')?.setAttribute('aria-label', t('Custom Stopping Strings'));
    el.querySelector('#start_reply_with')?.setAttribute('aria-label', t('Start Reply With'));
    const fitAll = () => el.querySelectorAll<HTMLTextAreaElement>('textarea').forEach(fitTextarea);
    el.addEventListener('toggle', fitAll, true);
    const drawer = el.closest('.drawer-content');
    drawer?.addEventListener('mt-drawer-open', fitAll);
    const resize = new ResizeObserver(fitAll); resize.observe(el);
    return () => { el.removeEventListener('toggle', fitAll, true); drawer?.removeEventListener('mt-drawer-open', fitAll); resize.disconnect(); };
  }, []);

  useEffect(() => {
    let active = true;
    void Promise.all(kinds.map(async kind => [kind, await api.templates(kind)] as const)).then(entries => {
      if (active) { setTemplates(Object.fromEntries(entries)); setLoaded(true); }
    }).catch(() => { if (active) notify('error', t('Could not load the formatting templates; reload the page and try again.')); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    const el = root.current, pu = st.settings?.powerUser;
    if (!el || !pu) return;
    for (const kind of kinds) {
      const select = el.querySelector<HTMLSelectElement>(`#${selectIds[kind]}`)!;
      const current = String(pu[kind]?.[kind === 'context' || kind === 'instruct' ? 'preset' : 'name'] ?? '');
      const names = (templates[kind] ?? []).map(x => x.name);
      if (current && !names.includes(current)) names.unshift(current);
      select.replaceChildren(...(names.length ? names.map(name => new Option(name, name)) : [new Option(loaded ? t('No templates available') : t('Loading templates…'), '')]));
      if (!current && names.length) select.prepend(new Option(t('Choose a template…'), ''));
      select.value = current;
      select.disabled = !loaded || !names.length;
      select.setAttribute('aria-label', t({ context: 'Context Template', instruct: 'Instruct Template', sysprompt: 'System Prompt', reasoning: 'Reasoning Formatting' }[kind]));
      for (const button of el.querySelectorAll<HTMLElement>(`[data-preset-manager-restore="${kind}"]`)) {
        const available = !!templates[kind]?.some(x => x.name === current);
        button.setAttribute('aria-disabled', String(!available));
        button.title = `${t('Restore current template')} ${t('(reloads the saved template)')}`;
        button.tabIndex = available ? 0 : -1;
      }
    }
    for (const control of el.querySelectorAll<Control>('input[id], select[id], textarea[id]')) {
      if (control instanceof HTMLInputElement && control.type === 'file' || Object.values(selectIds).includes(control.id) || control === document.activeElement) continue;
      const [kind, key] = settingPath(control.id);
      const name = kind && pu[kind]?.[kind === 'context' || kind === 'instruct' ? 'preset' : 'name'];
      const preset = kind ? templates[kind]?.find(x => x.name === name)?.data : undefined;
      const value = (kind ? pu[kind]?.[key] ?? preset?.[key] : pu[key]) ?? defaults[kind ? `${kind}.${key}` : key];
      if (control instanceof HTMLInputElement && control.type === 'checkbox') control.checked = !!value;
      else control.value = String(value ?? '');
      if (control instanceof HTMLTextAreaElement) fitTextarea(control);
    }
    const injected = el.querySelector<HTMLElement>('#context_story_string_inject_settings');
    if (injected) injected.style.display = Number(pu.context?.story_string_position ?? 0) === 1 ? '' : 'none';
  }, [version, templates, loaded]);

  useEffect(() => {
    const el = root.current!;
    const change = (event: Event) => {
      const control = event.target;
      if (!(control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) || !control.id || control.disabled) return;
      const kind = kinds.find(k => selectIds[k] === control.id);
      if (kind) {
        if (control.value) void executeSlashCommands(`/${kind === 'reasoning' ? 'reasoning-template' : kind}${kind === 'sysprompt' ? ' forceGet=true' : ''} ${JSON.stringify(control.value)}`);
      } else void commit(control);
    };
    const input = (event: Event) => {
      if (event.target instanceof HTMLTextAreaElement) {
        event.target.setCustomValidity(''); event.target.removeAttribute('aria-invalid'); fitTextarea(event.target);
      }
    };
    const click = async (event: Event) => {
      const target = (event.target as HTMLElement).closest<HTMLElement>('[aria-disabled], [data-preset-manager-restore], .editor_maximize');
      if (!target || !el.contains(target)) return;
      if (target.getAttribute('aria-disabled') === 'true') { event.preventDefault(); return; }
      const kind = target.dataset.presetManagerRestore as Kind | undefined;
      if (kind) {
        const select = el.querySelector<HTMLSelectElement>(`#${selectIds[kind]}`)!;
        if (select.value) change({ target: select } as unknown as Event);
      } else if (target.classList.contains('editor_maximize')) {
        const control = el.querySelector<HTMLTextAreaElement>(`#${target.dataset.for}`);
        if (!control || control.disabled) return;
        const value = await callGenericPopup(t('Expand the editor'), POPUP_TYPE.INPUT, control.value, { rows: 20, wide: true });
        if (typeof value === 'string') { control.value = value; await commit(control); fitTextarea(control); }
      }
    };
    const key = (event: KeyboardEvent) => {
      if ((event.key === 'Enter' || event.key === ' ') && (event.target as HTMLElement).matches('[data-preset-manager-restore]')) { event.preventDefault(); void click(event); }
    };
    el.addEventListener('change', change); el.addEventListener('input', input); el.addEventListener('click', click); el.addEventListener('keydown', key);
    return () => { el.removeEventListener('change', change); el.removeEventListener('input', input); el.removeEventListener('click', click); el.removeEventListener('keydown', key); };
  }, []);

  return <div ref={root} dangerouslySetInnerHTML={{ __html: markup }} />;
}
