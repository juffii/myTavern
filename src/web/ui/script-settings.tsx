import { useState } from 'react';
import { powerUser } from '../st/state';
import { saveSettings } from '../store';
import { t } from '../i18n';
import { useVersion } from './kit';
import { PARSER_FLAG } from '@core/stscript-model';

/** ST index.html `AutoCompleteToggle` drawer + `STscriptToggles`, backed by power_user.stscript. */
export function ScriptSettings() {
  useVersion();
  const [open, setOpen] = useState(false);
  const pu = powerUser(), settings = pu.stscript ?? {}, autocomplete = settings.autocomplete ?? {}, flags = settings.parser?.flags ?? {};
  const save = (patch: Record<string, any>) => { pu.stscript = { ...settings, ...patch }; void saveSettings({ powerUser: pu }); };
  const auto = (patch: Record<string, any>) => save({ autocomplete: { ...autocomplete, ...patch } });
  const scale = autocomplete.font?.scale ?? 0.8;
  const setScale = (value: number) => { if (value >= 0.5 && value <= 2) auto({ font: { ...autocomplete.font, scale: value } }); };
  const widthOptions: Array<[number, string, string]> = [[0, 'input', 'chat input box'], [1, 'chat', 'entire chat width'], [2, 'full', 'full window width']];
  const flagRows = [
    ['strict_escaping', 'STRICT_ESCAPING', PARSER_FLAG.STRICT_ESCAPING, 'Switch to stricter escaping, allowing all delimiting characters to be escaped with a backslash, and backslashes to be escaped as well.', 'Switch to stricter escaping, allowing all delimiting characters to be escaped with a backslash, and backslashes to be escaped as well.', 'strict-escaping'],
    ['replace_getvar', 'REPLACE_GETVAR', PARSER_FLAG.REPLACE_GETVAR, 'stscript_parser_flag_replace_getvar_label', 'Prevents {{getvar::}} {{getglobalvar::}} macros from having literal macro-like values auto-evaluated.\ne.g. "{{newline}}" remains as literal string "{{newline}}"\n\n(This is done by internally replacing {{getvar::}} {{getglobalvar::}} macros with scoped variables.)', 'replace-variable-macros'],
  ] as const;
  return (
    <>
      <div {...{ name: 'AutoCompleteToggle' }} className="inline-drawer wide100p flexFlowColumn">
        <div className="inline-drawer-header userSettingsInnerExpandable mt-click-header" title={t('Options for the various autocomplete input boxes.')} onClick={() => setOpen(!open)}>
          <b>
            <span>{t('AutoComplete Settings')}</span>
          </b>
          <div className={`fa-solid inline-drawer-icon ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
        </div>
        {open ? (
          <div className="inline-drawer-content" style={{ display: 'block' }}>
            <div className="flex1" data-mt-search title={t('When to show the autocomplete for slash commands and macros.')}>
              <label htmlFor="stscript_autocomplete_state">
                <small>{t('Visibility')}</small>
              </label>
              <select id="stscript_autocomplete_state" value={autocomplete.state ?? 2} onChange={e => auto({ state: Number(e.target.value) })}>
                <option value={0}>{t("Don't show")}</option>
                <option value={1}>{t('Input length > 1')}</option>
                <option value={2}>{t('Always show')}</option>
              </select>
            </div>
            <label className="checkbox_label" htmlFor="stscript_autocomplete_autoHide">
              <input id="stscript_autocomplete_autoHide" type="checkbox" checked={!!autocomplete.autoHide} onChange={e => auto({ autoHide: e.target.checked })} />
              <small>{t('Automatically hide details')}</small>
            </label>
            <label className="checkbox_label" htmlFor="stscript_autocomplete_showInAllMacroFields" title={t('Show macro autocomplete in all macro-enabled fields. When off, autocomplete only shows in expanded editors or when pressing Ctrl+Space.')}>
              <input id="stscript_autocomplete_showInAllMacroFields" type="checkbox" checked={!!autocomplete.showInAllMacroFields} onChange={e => auto({ showInAllMacroFields: e.target.checked })} />
              <small>{t('Show in all macro fields')}</small>
            </label>
            <div className="flex-container">
              <div className="flex1" data-mt-search title={t('Determines how entries are found for autocomplete.')}>
                <label htmlFor="stscript_matching">
                  <small>{t('Autocomplete Matching', 'Matching')}</small>
                </label>
                <select id="stscript_matching" value={settings.matching ?? 'fuzzy'} onChange={e => save({ matching: e.target.value })}>
                  <option value="strict">{t('Starts with')}</option>
                  <option value="includes">{t('Includes')}</option>
                  <option value="fuzzy">{t('Fuzzy')}</option>
                </select>
              </div>
              <div className="flex1" data-mt-search title={t('Sets the style of the autocomplete.')}>
                <label htmlFor="stscript_autocomplete_style">
                  <small>{t('Autocomplete Style', 'Style')}</small>
                </label>
                <select id="stscript_autocomplete_style" value={autocomplete.style ?? 'theme'} onChange={e => auto({ style: e.target.value })}>
                  <option value="theme">{t('Follow Theme')}</option>
                  <option value="dark">{t('Dark')}</option>
                  <option value="light">{t('Light')}</option>
                </select>
              </div>
            </div>
            <div data-mt-search title={t('Determines which keys select an item from the AutoComplete suggestions')}>
              <label htmlFor="stscript_autocomplete_select">
                <small>{t('Keyboard', 'Keyboard:')}</small>
              </label>
              <select id="stscript_autocomplete_select" value={autocomplete.select ?? 3} onChange={e => auto({ select: Number(e.target.value) })}>
                <option value={3}>{t('Select with Tab or Enter')}</option>
                <option value={1}>{t('Select with Tab')}</option>
                <option value={2}>{t('Select with Enter')}</option>
              </select>
            </div>
            <div className="flex-container flexFlowColumn gap0" data-mt-search title={t('Sets the font size of the autocomplete.')}>
              <label htmlFor="stscript_autocomplete_font_scale">
                <small>{t('Font Scale')}</small>
              </label>
              <input className="neo-range-slider" type="range" id="stscript_autocomplete_font_scale" min={0.5} max={2} step={0.01} value={scale} onChange={e => setScale(Number(e.target.value))} />
              <input className="neo-range-input" type="number" id="stscript_autocomplete_font_scale_counter" min={0.5} max={2} step={0.01} value={scale} onChange={e => setScale(Number(e.target.value))} />
            </div>
            <div data-mt-search title={t('Sets the width of the autocomplete.')}>
              <label>
                <small>{t('Autocomplete Width', 'Width')}</small>
              </label>
              <div className="doubleRangeContainer">
                {(['left', 'right'] as const).map(side => (
                  <div key={side} className="doubleRangeInputContainer">
                    <input
                      type="range"
                      id={`stscript_autocomplete_width_${side}`}
                      list={`stscript_autocomplete_width_${side}_values`}
                      min={0}
                      max={2}
                      step={1}
                      value={autocomplete.width?.[side] ?? 1}
                      onChange={e => auto({ width: { left: 1, right: 1, ...autocomplete.width, [side]: Number(e.target.value) } })}
                    />
                    <datalist id={`stscript_autocomplete_width_${side}_values`}>
                      {widthOptions.map(([v, label, title]) => (
                        <option key={v} value={v} label={label} title={t(title)}></option>
                      ))}
                    </datalist>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}
      </div>
      <div id="STscriptToggles" {...{ name: 'STscriptToggles' }}>
        <h4>{t('STscript Settings')}</h4>
        <div title={t('Sets default flags for the STscript parser.')}>
          <label>
            <small>{t('Parser Flags')}</small>
          </label>
          {flagRows.map(([id, label, flag, titleKey, titleText, anchor]) => (
            <label key={id} className="checkbox_label" title={t(titleKey, titleText)}>
              <input id={`stscript_parser_flag_${id}`} type="checkbox" checked={!!flags[flag]} onChange={e => save({ parser: { ...settings.parser, flags: { ...flags, [flag]: e.target.checked } } })} />
              <span>
                <small>{t(label)}</small>
              </span>
              <a href={`https://docs.sillytavern.app/usage/st-script/#${anchor}`} target="_blank" rel="noreferrer" className="notes-link">
                <span className="fa-solid fa-circle-question note-link-span"></span>
              </a>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}
