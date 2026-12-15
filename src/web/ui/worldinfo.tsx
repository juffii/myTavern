/**
 * World Info drawer (#WorldInfo): the active global books (select2), the collapsible activation
 * settings, and the world info explorer (worldinfo-explorer.tsx), where books, their folders and
 * entries are browsed and edited. Entries keep every ST field, so the files stay correct for ST;
 * myTavern itself attaches triggered (green) entries at message depth 0 (after the latest user
 * message) with their identity and lifecycle, and places blue in-chat entries at their configured
 * message depth.
 */
import { useEffect, useState } from 'react';
import { st } from '../st/state';
import { watchWorlds, worldNames } from '../st/data';
import { t } from '../i18n';
import { saveSettings } from '../store';
import { Select2, useExternal, useVersion } from './kit';
import { WorldExplorer } from './worldinfo-explorer';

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
                  <select className="flexGrow margin0" value={wi.characterStrategy} onChange={e => set({ characterStrategy: Number(e.target.value) })}>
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
  // books made, deleted or renamed by a tool call, a script or another page
  useExternal(watchWorlds, () => worldNames.join('\u0000'));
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
          <WorldExplorer />
        </div>
      </div>
    </div>
  );
}
