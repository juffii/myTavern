/**
 * User settings drawer (#user-settings-block) in ST's three-column layout: UI theme and colours,
 * character handling and miscellaneous options, chat/message handling. Only options myTavern
 * actually honours are shown; values live in the imported power_user copy (never written to ST).
 */
import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { st, powerUser } from '../st/state';
import { reloadMarkdownProcessor } from '../st/format';
import { applyTheme } from '../st/theme';
import { chatRenderer } from '../st/chat-dom';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { download, escapeHtml, getFileText, pickFile } from '../st/util';
import { api } from '../api';
import { LANGUAGES, currentLanguage, t } from '../i18n';
import { notify, persistSettings, saveSettings, reloadChat, useApp } from '../store';
import { useVersion } from './kit';
import { ScriptSettings } from './script-settings';
import { accountsOn, isAdminUser, onAccountChange } from '../account';

/** ST power-user.js saveTheme fields. */
const THEME_KEYS = [
  'blur_strength', 'main_text_color', 'italics_text_color', 'underline_text_color', 'quote_text_color', 'blur_tint_color', 'chat_tint_color',
  'user_mes_blur_tint_color', 'bot_mes_blur_tint_color', 'shadow_color', 'shadow_width', 'border_color', 'font_scale', 'fast_ui_mode', 'waifuMode',
  'avatar_style', 'chat_display', 'noShadows', 'chat_width', 'timer_enabled', 'timestamps_enabled', 'timestamp_model_icon', 'mesIDDisplay_enabled',
  'hideChatAvatars_enabled', 'message_token_count_enabled', 'expand_message_actions', 'enableZenSliders', 'enableLabMode', 'hotswap_enabled',
  'custom_css', 'bogus_folders', 'reduced_motion', 'compact_input_area',
];

const RERENDER_KEYS = new Set(['forbid_external_media', 'encode_tags', 'auto_fix_generated_markdown', 'allow_name2_display', 'chat_truncation']);

function setPU(key: string, value: unknown) {
  powerUser()[key] = value;
  applyTheme();
  void saveSettings({ powerUser: powerUser() });
  if (key === 'toastr_position') applyToastrPosition();
  if (RERENDER_KEYS.has(key)) {
    reloadMarkdownProcessor();
    chatRenderer.reloaded();
  }
  useApp.setState(s => ({ version: s.version + 1 }));
}

export function applyToastrPosition(): void {
  const toastr = (window as any).toastr;
  if (toastr?.options) toastr.options.positionClass = String(powerUser().toastr_position || 'toast-top-center');
}

function Check({ k, label, title, children, def = false, invert = false }: { k: string; label: string; title?: string; children?: ReactNode; def?: boolean; invert?: boolean }) {
  const raw = powerUser()[k];
  const value = raw === undefined ? def : !!raw;
  return (
    <label className="checkbox_label" title={title ? t(title) : undefined}>
      <input type="checkbox" checked={invert ? !value : value} onChange={e => setPU(k, invert ? !e.target.checked : e.target.checked)} />
      <small>{t(label)}</small>
      {children}
    </label>
  );
}

function NeoSlider({ k, label, info, icon, min, max, step, def }: { k: string; label: string; info?: string; icon?: ReactNode; min: number; max: number; step: number; def: number }) {
  const value = Number(powerUser()[k] ?? def);
  return (
    <div className="alignitemscenter flex-container flexFlowColumn flexBasis48p flexGrow flexShrink gap0">
      <small>
        <span>
          <span>{t(label)}</span> {icon}
        </span>
        {info ? <div className="fa-solid fa-circle-info opacity50p" title={t(info)}></div> : null}
      </small>
      <input className="neo-range-slider" type="range" min={min} max={max} step={step} value={value} onChange={e => setPU(k, Number(e.target.value))} />
      <input className="neo-range-input" type="number" min={min} max={max} step={step} value={value} onChange={e => setPU(k, Number(e.target.value))} />
    </div>
  );
}

/** ST's <toolcool-color-picker> web component (lib/toolcool-color-picker.js). */
function ColorPicker({ k, label }: { k: string; label: string }) {
  const ref = useRef<HTMLElement & { color?: string }>(null);
  const value = String(powerUser()[k] ?? '');
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (value && el.color !== value) el.color = value;
    const onChange = (e: Event) => {
      const rgba = (e as CustomEvent).detail?.rgba;
      if (rgba && rgba !== powerUser()[k]) setPU(k, rgba);
    };
    el.addEventListener('change', onChange);
    return () => el.removeEventListener('change', onChange);
  }, [k, value]);
  return (
    <div className="flex-container">
      {createElement('toolcool-color-picker', { ref, color: value || undefined })}
      <span>{t(label)}</span>
    </div>
  );
}

function ThemeBlock() {
  const [themes, setThemes] = useState<Array<{ name: string; data: any }>>([]);
  const reload = () => void api.themes().then(setThemes).catch(() => setThemes([]));
  useEffect(reload, []);
  const current = String(powerUser().theme ?? '');
  const apply = (name: string) => {
    const theme = themes.find(x => x.name === name)?.data;
    if (!theme) return;
    const pu = powerUser();
    for (const [k, v] of Object.entries(theme)) if (k !== 'name') pu[k] = v;
    pu.theme = name;
    applyTheme();
    void saveSettings({ powerUser: pu });
    reloadMarkdownProcessor();
    chatRenderer.reloaded();
    useApp.setState(s => ({ version: s.version + 1 }));
  };
  const snapshot = () => Object.fromEntries(THEME_KEYS.filter(k => powerUser()[k] !== undefined).map(k => [k, powerUser()[k]]));
  const save = async (name: string) => {
    await api.saveTheme(name, snapshot());
    powerUser().theme = name;
    void saveSettings({ powerUser: powerUser() });
    reload();
    notify('success', 'Theme saved.');
  };
  const saveAs = async () => {
    const name = await callGenericPopup('Enter a theme preset name:', POPUP_TYPE.INPUT, current);
    if (name && typeof name === 'string') await save(name);
  };
  const remove = async () => {
    if (!current || !(await callGenericPopup(`<div><div>${t('Are you sure you want to delete the theme?')}</div><b>"${escapeHtml(current)}"</b></div>`, POPUP_TYPE.CONFIRM))) return;
    await api.deleteTheme(current);
    notify('success', 'Theme deleted.');
    reload();
  };
  const importTheme = async () => {
    const [f] = await pickFile('.json');
    if (!f) return;
    try {
      const data = JSON.parse(await getFileText(f));
      const name = String(data.name || f.name.replace(/\.json$/i, ''));
      await api.saveTheme(name, data);
      const list = await api.themes();
      setThemes(list);
      const theme = list.find(x => x.name === name)?.data;
      if (theme) {
        Object.assign(powerUser(), theme, { theme: name });
        applyTheme();
        void saveSettings({ powerUser: powerUser() });
      }
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  return (
    <div id="UI-presets-block" className="flex-container flexFlowColumn">
      <h4 className="title_restorable">
        <span>{t('UI Theme')}</span>
        <div className="flex-container">
          <div className="menu_button menu_button_icon margin0" title={t('Import a theme file')} onClick={() => void importTheme()}>
            <i className="fa-solid fa-file-import"></i>
          </div>
          <div className="menu_button menu_button_icon margin0" title={t('Export a theme file')} onClick={() => download(JSON.stringify({ name: current, ...snapshot() }, null, 4), `${current || 'theme'}.json`, 'application/json')}>
            <i className="fa-solid fa-file-export"></i>
          </div>
          <div className="menu_button menu_button_icon margin0" title={t('Delete a theme')} onClick={() => void remove()}>
            <i className="fa-solid fa-trash-can"></i>
          </div>
        </div>
      </h4>
      <div className="flex-container flexnowrap alignitemscenter">
        <select id="themes" className="margin0" value={current} onChange={e => apply(e.target.value)}>
          {!themes.some(x => x.name === current) ? <option value={current}>{current}</option> : null}
          {themes.map(x => (
            <option key={x.name} value={x.name}>
              {x.name}
            </option>
          ))}
        </select>
        <div title={t('Update a theme file')} className="menu_button margin0" onClick={() => current && void save(current)}>
          <i className="fa-solid fa-save"></i>
        </div>
        <div title={t('Save as a new theme')} className="menu_button margin0" onClick={() => void saveAs()}>
          <i className="fa-solid fa-file-circle-plus"></i>
        </div>
      </div>
    </div>
  );
}

function ThemeColors() {
  const [open, setOpen] = useState(false);
  const colors: Array<[string, string]> = [
    ['main_text_color', 'Main Text'],
    ['italics_text_color', 'Italics Text'],
    ['underline_text_color', 'Underlined Text'],
    ['quote_text_color', 'Quote Text'],
    ['shadow_color', 'Shadow Color'],
    ['chat_tint_color', 'Chat Background'],
    ['blur_tint_color', 'UI Background'],
    ['border_color', 'UI Border'],
    ['user_mes_blur_tint_color', 'User Message Blur Tint'],
    ['bot_mes_blur_tint_color', 'AI Message Blur Tint'],
  ];
  return (
    <div className="inline-drawer wide100p flexFlowColumn">
      <div className="inline-drawer-header userSettingsInnerExpandable mt-click-header" title={t('Specify colors for your theme.')} onClick={() => setOpen(!open)}>
        <b>
          <span>{t('Theme Colors')}</span>
        </b>
        <div className={`fa-solid inline-drawer-icon ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
      </div>
      {open ? (
        <div className="inline-drawer-content" style={{ display: 'block' }}>
          <div id="color-picker-block" className="flex-container flexFlowColumn flexNoGap">
            {colors.map(([k, label]) => (
              <ColorPicker key={k} k={k} label={label} />
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function LanguageSelect() {
  let stored = '';
  try {
    stored = localStorage.getItem('language') ?? '';
  } catch {
    stored = '';
  }
  return (
    <div id="UI-language-block" className="flex-container alignItemsBaseline">
      <span>{t('UI Language', 'Language:')}</span>
      <select
        id="ui_language_select"
        className="flex1 margin0 text_pole"
        value={stored}
        title={currentLanguage()}
        onChange={e => {
          try {
            if (e.target.value) localStorage.setItem('language', e.target.value);
            else localStorage.removeItem('language');
          } catch {
            /* storage unavailable */
          }
          location.reload();
        }}
      >
        <option value="">{t('Default')}</option>
        <option value="en">English</option>
        {LANGUAGES.map(l => (
          <option key={l.lang} value={l.lang}>
            {l.display}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * ST's account buttons (index.html #account_controls), with accounts on only: the Account popup, the Admin
 * Panel (admins) and logging out, which ./st/user.ts runs.
 */
function AccountControls() {
  const [, redraw] = useState(0);
  // a promotion or demotion shows from the next read of the account (st/user.ts getCurrentUser)
  useEffect(() => onAccountChange(() => redraw(n => n + 1)), []);
  if (!accountsOn()) return null;
  return (
    <div id="account_controls" className="flex-container" data-require-accounts>
      <div id="account_button" className="margin0 menu_button_icon menu_button">
        <i className="fa-fw fa-solid fa-user-shield"></i>
        <span>{t('Account')}</span>
      </div>
      {isAdminUser() ? (
        <div id="admin_button" className="margin0 menu_button_icon menu_button">
          <i className="fa-fw fa-solid fa-user-tie"></i>
          <span>{t('Admin Panel')}</span>
        </div>
      ) : null}
      <div id="logout_button" className="margin0 menu_button_icon menu_button">
        <i className="fa-fw fa-solid fa-right-from-bracket"></i>
        <span>{t('Logout')}</span>
      </div>
    </div>
  );
}

/** What /api/st-import says the import adds and overwrites (server/st-import.ts STImportPreview). */
interface STImportPreview {
  profiles: Array<{ name: string; source: string; model: string }>;
  skipped: Array<{ name: string; reason: string }>;
  overwrite: { globalLorebooks: string[]; personas: string[]; persona: string; presetName: string };
}

/**
 * Re-import from SillyTavern: connection profiles with their API keys are added under ST's names; the world
 * info settings, global lorebooks, personas and selected preset are overwritten. The dialog lists each, and the
 * server reads ST's files again when the user confirms. The page reloads to take the new settings.
 */
async function reimportFromST(): Promise<void> {
  const res = await fetch('/api/st-import', { cache: 'no-cache' });
  if (!res.ok) return notify('error', (await res.json().catch(() => null))?.error ?? res.statusText);
  const preview = (await res.json()) as STImportPreview;
  const list = (items: string[]) => (items.length ? `<ul>${items.map(x => `<li>${escapeHtml(x)}</li>`).join('')}</ul>` : `<p>${escapeHtml(t('None'))}</p>`);
  const o = preview.overwrite;
  const html = `<h3>${escapeHtml(t('Re-import from SillyTavern'))}</h3>
<div class="justifyLeft">
<h4>${escapeHtml(t('Added'))}</h4>
<p>${escapeHtml(t("Connection profiles, each with the API keys of its source from SillyTavern's secrets.json:"))}</p>
${list(preview.profiles.map(p => [p.name, p.model].filter(Boolean).join(' · ')))}
${preview.skipped.length ? `<p>${escapeHtml(t('Left out:'))}</p>${list(preview.skipped.map(x => `${x.name} (${x.reason})`))}` : ''}
<h4>${escapeHtml(t('Overwritten'))}</h4>
<ul>
<li>${escapeHtml(t('World Info settings'))}</li>
<li>${escapeHtml(t`Global lorebooks: ${o.globalLorebooks.length ? o.globalLorebooks.join(', ') : t('None')}`)}</li>
<li>${escapeHtml(t`Personas: ${o.personas.length ? o.personas.join(', ') : t('None')}`)}${o.persona ? ` (${escapeHtml(t`selected: ${o.persona}`)})` : ''}</li>
${o.presetName ? `<li>${escapeHtml(t`Selected preset: ${o.presetName}`)}</li>` : ''}
</ul>
<small>${escapeHtml(t('Nothing else changes. The page reloads after the import.'))}</small>
</div>`;
  if (!(await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', { okButton: t('popup-button-import', 'Import'), allowVerticalScrolling: true, wider: true }))) return;
  // this page's unsaved changes first, so the import is not saved over afterwards
  await persistSettings();
  const done = await fetch('/api/st-import', { method: 'POST' });
  if (!done.ok) return notify('error', (await done.json().catch(() => null))?.error ?? done.statusText);
  location.reload();
}

export function UserSettingsPanel() {
  useVersion();
  const [query, setQuery] = useState('');
  const contentRef = useRef<HTMLDivElement>(null);
  // ST searchSettings: hide the options whose text doesn't match
  useEffect(() => {
    const root = contentRef.current;
    if (!root) return;
    const q = query.trim().toLowerCase();
    for (const el of root.querySelectorAll<HTMLElement>('.checkbox_label, [data-mt-search]')) {
      el.style.display = !q || (el.textContent ?? '').toLowerCase().includes(q) ? '' : 'none';
    }
  });
  const s = st.settings;
  if (!s) return null;
  const pu = powerUser();
  const ui = s.ui;

  const row = (label: string, control: ReactNode, title?: string) => (
    <div className="flex-container alignItemsBaseline" data-mt-search title={title ? t(title) : undefined}>
      <span>{t(label)}</span>
      {control}
    </div>
  );
  const sel = (k: string, def: string | number, options: Array<[string | number, string]>) => (
    <select className="widthNatural flex1 margin0 text_pole" value={String(pu[k] ?? def)} onChange={e => setPU(k, typeof def === 'number' ? Number(e.target.value) : e.target.value)}>
      {options.map(([v, l]) => (
        <option key={String(v)} value={String(v)}>
          {t(l)}
        </option>
      ))}
    </select>
  );
  return (
    <>
      <div className="flex-container flexFlowColumn">
        <div className="flex-container flexFlowRow alignitemscenter spaceBetween">
          <div className="flex-container">
            <div className="flex-container flexnowrap alignItemsBaseline">
              <h3 className="margin0">
                <span>{t('User Settings')}</span>
                <a href="https://docs.sillytavern.app/usage/user-settings/" className="notes-link" target="_blank" rel="noreferrer">
                  <span className="fa-solid fa-circle-question note-link-span"></span>
                </a>
              </h3>
            </div>
          </div>
          <LanguageSelect />
          <small id="version_display">myTavern {__MYTAVERN_VERSION__}</small>
        </div>
        <div className="flex-container flexFlowRow">
          <AccountControls />
          <textarea id="settingsSearch" className="textarea_compact flex1" rows={1} placeholder={t('Search Settings')} value={query} onChange={e => setQuery(e.target.value)}></textarea>
        </div>
      </div>
      <div id="user-settings-block-content" className="flex-container spaceEvenly" ref={contentRef}>
        <div id="UI-Theme-Block" className="flex-container flexFlowColumn wide100p flex1">
          <ThemeBlock />
          <div className="flex-container flexFlowColumn flexNoGap">
            <div className="flex-container flexFlowColumn">
              {row(
                'Avatar Style:',
                sel('avatar_style', 0, [
                  [0, 'Circle'],
                  [2, 'Square'],
                  [3, 'Rounded'],
                  [1, 'Rectangle'],
                ]),
                'This style applies to all avatars globaly, including your Persona, Character Management, Account selection, etc.',
              )}
              {row(
                'Chat Style:',
                sel('chat_display', 0, [
                  [0, 'Flat'],
                  [1, 'Bubbles'],
                  [2, 'Document'],
                ]),
              )}
              {row(
                'Notifications:',
                sel('toastr_position', 'toast-top-center', [
                  ['toast-top-left', 'Top Left'],
                  ['toast-top-center', 'Top Center'],
                  ['toast-top-right', 'Top Right'],
                  ['toast-bottom-left', 'Bottom Left'],
                  ['toast-bottom-center', 'Bottom Center'],
                  ['toast-bottom-right', 'Bottom Right'],
                ]),
              )}
            </div>
            <ThemeColors />
            <hr />
            <div className="flex-container">
              <NeoSlider k="chat_width" label="Chat Width" info="Width of the main chat window in % of screen width" icon={<i className="fa-solid fa-desktop"></i>} min={25} max={100} step={1} def={50} />
              <NeoSlider k="font_scale" label="Font Scale" info="Font size" min={0.5} max={1.5} step={0.01} def={1} />
              <NeoSlider k="blur_strength" label="Blur Strength" info="Blur strength on UI panels." min={0} max={30} step={1} def={10} />
              <NeoSlider k="shadow_width" label="Text Shadow Width" info="Strength of the text shadows" min={0} max={5} step={1} def={2} />
            </div>
            <hr />
            <div>
              <Check k="reduced_motion" label="Reduced Motion" title="Disable animations and transitions" />
              <Check k="fast_ui_mode" label="No Blur Effect" title="Remove blur from window backgrounds, for faster rendering." />
              <Check k="noShadows" label="No Text Shadows" title="Remove text shadow effect." />
              <Check k="waifuMode" label="Waifu Mode" title="Reduce chat height, and put a static sprite behind the chat window." />
              <Check k="expand_message_actions" label="Auto-Expand Message Actions" title="Always show the full list of the Message Actions context items for chat messages, instead of hiding them behind '...'." />
              <Check k="timer_enabled" label="Message Timer" title="Time the AI's message generation, and show the duration in the chat log." />
              <Check k="timestamps_enabled" label="Chat Timestamps" title="Show a timestamp for each message in the chat log." />
              <Check k="timestamp_model_icon" label="Model Icon" title="Show an icon for the API that generated the message." />
              <Check k="mesIDDisplay_enabled" label="Message IDs" title="Show sequential message numbers in the chat log." />
              <Check k="hideChatAvatars_enabled" label="Hide Chat Avatars" title="Hide avatars, only in chat messages." />
              <Check k="message_token_count_enabled" label="Show Message Token Count" title="Show the number of tokens for each message in the chat log." />
              <Check k="compact_input_area" label="Compact Input Area (Mobile)" title="Single-row message input area. Mobile only, no effect on PC.">
                <i className="fa-solid fa-mobile-screen-button"></i>
              </Check>
              <Check k="show_swipe_num_all_messages" label="Swipe # for All Messages" title="Display swipe numbers for all messages, not just the last." />
              <Check k="hotswap_enabled" label="Characters Hotswap" def title="In the Character Management panel, show quick selection buttons for favorited characters." />
              <Check k="click_to_edit" label="Click to Edit" title="Click the message text in the chat log to edit it." />
            </div>
          </div>
        </div>
        <div id="UI-Customization" className="flex-container flexFlowColumn wide100p flexNoGap flex1">
          <div>
            <h4>{t('Character Handling')}</h4>
            <div className="flex-container alignitemscenter" data-mt-search title={t('If set in the advanced character definitions, this field will be displayed in the characters list.')}>
              <label>
                <small>{t('Char List Subheader')}</small>
              </label>
              <select className="widthNatural flex1 margin0" value={String(pu.aux_field ?? 'character_version')} onChange={e => setPU('aux_field', e.target.value)}>
                <option value="character_version">{t('Character Version')}</option>
                <option value="creator">{t('Created by')}</option>
              </select>
            </div>
            <Check k="show_card_avatar_urls" label="Show avatar filenames" title="Show actual file names on the disk, in the characters list display only." />
          </div>
          <div>
            <h4>
              <span>{t('Miscellaneous')}</span>
            </h4>
            <div className="flex-container flexGap2">
              <div className="menu_button whitespacenowrap" title={t('Reload and redraw the currently open chat.')} onClick={() => void reloadChat()}>
                <small>{t('Reload Chat')}</small>
              </div>
              {/* the panel's code loads when it is opened (backup-sync.tsx) */}
              <div id="mt_backup_sync_button" className="menu_button whitespacenowrap" data-mt-search title={t('Download or import a backup of this account, and sync it with other devices')} onClick={() => void import('./backup-sync').then(m => m.openBackupSync())}>
                <small>{t('Backup & sync')}</small>
              </div>
              {/* the SillyTavern folder is the machine owner's: the server names it to admins only */}
              {st.boot?.st.available && isAdminUser() ? (
                <div id="mt_st_reimport" className="menu_button whitespacenowrap" data-mt-search title={t("Import connection profiles with their API keys, personas, World Info settings and the selected preset from SillyTavern's settings.json and secrets.json")} onClick={() => void reimportFromST()}>
                  <small>{t('Re-import from SillyTavern')}</small>
                </div>
              ) : null}
            </div>
            <Check k="world_import_dialog" def label="Lorebook Import Dialog" title="Ask to import the World Info/Lorebook for every new character with embedded lorebook. If unchecked, a brief message will be shown instead." />
            <div id="CustomCSS-block" className="flex-container flexFlowColumn">
              <h4 className="title_restorable" title={t('Apply a custom CSS style to all of the ST GUI.')}>
                <span>{t('Custom CSS')}</span>
              </h4>
              <div id="CustomCSS-textAreaBlock" className="flex-container flexnowrap alignitemscenter">
                <CustomCss />
              </div>
            </div>
          </div>
        </div>
        <div id="power-user-options-block" className="flex-container wide100p flex1">
          <div id="power-user-option-checkboxes">
            <div>
              <h4>{t('Chat/Message Handling')}</h4>
              <div className="flex-container">
                <div className="alignitemscenter flex-container flexFlowColumn flexBasis48p flexGrow flexShrink gap0">
                  <small>
                    <span>{t('# Messages to Load')}</span>
                    <div className="fa-solid fa-circle-info opacity50p" title={t('The number of chat history messages to load before pagination.')}></div>
                  </small>
                  <input className="neo-range-slider" type="range" min={0} max={1000} step={5} value={Number(pu.chat_truncation ?? 100)} onChange={e => setPU('chat_truncation', Number(e.target.value))} />
                  <input className="neo-range-input" type="number" min={0} max={1000} step={5} value={Number(pu.chat_truncation ?? 100)} onChange={e => setPU('chat_truncation', Number(e.target.value))} />
                  <small>{t('(0 = All)')}</small>
                </div>
              </div>
              <div className="flex-container alignitemscenter" data-mt-search>
                <small>{t('Send on Enter')}</small>
                <select className="widthNatural flex1 margin0" value={String(pu.send_on_enter ?? 0)} onChange={e => setPU('send_on_enter', Number(e.target.value))}>
                  <option value="-1">{t('Disabled')}</option>
                  <option value="0">{t('Automatic (PC)')}</option>
                  <option value="1">{t('Enabled')}</option>
                </select>
              </div>
              <Check k="quick_continue" label="Quick 'Continue' button" title="Show a button in the input area to ask the AI to continue (extend) its last message." />
              <Check k="quick_impersonate" label="Quick 'Impersonate' button" title="Show a button in the input area to ask the AI to impersonate your character for a single message." />
              <Check k="gestures" def label="Gestures" title="Allow using swiping gestures on the last in-chat message to trigger swipe generation. Mobile only, no effect on PC">
                <i className="fa-solid fa-mobile-screen-button"></i>
              </Check>
              <Check k="auto_load_chat" def label="Auto-load Last Chat" />
              <Check k="auto_scroll_chat_to_bottom" def label="Auto-scroll Chat" />
              <Check k="auto_fix_generated_markdown" label="Auto-fix Markdown" />
              <Check k="forbid_external_media" label="Forbid External Media" title="Disallow embedded media from other domains in chat messages." />
              <Check k="allow_name2_display" label="Allow {{char}}: in bot messages" />
              <Check k="encode_tags" label="Show tags in responses" title="Skip encoding < and > characters in message text, allowing a subset of HTML markup as well as Markdown." />
            </div>
            <ScriptSettings />
          </div>
        </div>
      </div>
    </>
  );
}

function CustomCss() {
  const [v, setV] = useState(String(powerUser().custom_css ?? ''));
  return <textarea id="customCSS" className="text_pole margin0 margin-r5 textarea_compact monospace" rows={8} value={v} onChange={e => setV(e.target.value)} onBlur={() => v !== powerUser().custom_css && setPU('custom_css', v)} />;
}
