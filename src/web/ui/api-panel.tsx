/** ST's profile recording, source forms and explicit Connect workflow. */
import { useEffect, useRef, useState } from 'react';
import { parse as parseYaml } from 'yaml';
import { COMPLETION_SOURCES, connectionSettings, recordConnection, sourcePatch, normalizeEndpoint, sourceOf, type CompletionSource } from '@core/llm/connections';
import type { ConnectionSettings } from '@core/llm/types';
import { st } from '../st/state';
import { eventSource, event_types } from '../st/bus';
import { callGenericPopup, Popup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { copyText, uuidv4 } from '../st/util';
import { api, type Profile } from '../api';
import { activeProfile, notify, persistSettings, refreshSession, saveSettings, useApp } from '../store';
import { t } from '../i18n';
import { useVersion } from './kit';
import { extensionEnabled } from '../st/extensions';

export { sourceOf } from '@core/llm/connections';
function report(error: unknown) { notify('error', (error as Error).message); }

async function updateProfile(id: string, patch: Partial<Profile>) {
  const s = st.settings!;
  await saveSettings({ profiles: s.profiles.map(p => p.id === id ? {
    ...p, saved: p.draft ? undefined : p.saved ?? recordConnection(p, s.presetName), ...patch,
  } : p) }, { reload: true });
}

function IconButton({ id, icon, title, disabled = false, onClick }: { id: string; icon: string; title: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" id={id} className={`menu_button fa-solid ${icon}${disabled ? ' disabled' : ''}`} title={t(title)} aria-label={t(title)} disabled={disabled} onClick={onClick} />;
}

const PROFILE_FIELDS: Array<[keyof ConnectionSettings, string]> = [
  ['source', 'API'], ['baseUrl', 'Server URL'], ['model', 'Model'], ['presetName', 'Settings Preset'],
  ['keyId', 'Secret'],
  ['proxyPresetId', 'Proxy Preset'],
  ['postProcessing', 'Prompt Post-Processing'], ['toolMode', '工具调用方式'],
  ['cacheMode', '缓存模式'],
  ['extraBody', 'Additional Body Parameters'], ['extraHeaders', 'Additional HTTP Headers'], ['excludeBody', 'Excluded Body Parameters'],
  ['bypassStatusCheck', 'Bypass API status check'], ['showExternalModels', 'Show "External" models (provided by API)'],
];

function profilePopup(profile: Profile) {
  const root = document.createElement('div'); root.className = 'mt-connection-details';
  const values = profile.saved ?? recordConnection(profile, st.settings!.presetName);
  for (const [key, label] of PROFILE_FIELDS) {
    const row = document.createElement('label'); row.className = 'checkbox_label';
    const checkbox = document.createElement('input');
    checkbox.type = 'checkbox'; checkbox.name = key; checkbox.checked = !(profile.excludedSettings ?? []).includes(key);
    const text = document.createElement('span');
    text.textContent = `${t(label)}: ${values[key] === undefined ? '—' : typeof values[key] === 'object' ? JSON.stringify(values[key]) : String(values[key])}`;
    row.append(checkbox, text); root.append(row);
  }
  return root;
}

function acceptKeys(settings: { profiles: Profile[] }) {
  if (!st.settings) return;
  st.settings.profiles = st.settings.profiles.map(p => {
    const saved = settings.profiles.find(x => x.id === p.id);
    return saved && sourceOf(saved).id === sourceOf(p).id ? { ...p, hasKey: saved.hasKey, keyId: saved.keyId, hasProxyPassword: saved.hasProxyPassword } : p;
  });
  useApp.setState(state => ({ version: state.version + 1 }));
}

function acceptProxySettings(settings: Awaited<ReturnType<typeof api.saveProxy>>) {
  if (!st.settings) return;
  st.settings.proxyPresets = settings.proxyPresets;
  acceptKeys(settings);
  for (const p of st.settings.profiles) {
    const saved = settings.profiles.find(x => x.id === p.id);
    if (saved && sourceOf(saved).id === sourceOf(p).id && saved.baseUrl === p.baseUrl) p.proxyPresetId = saved.proxyPresetId;
  }
}

function ConnectionProfiles({ profile, onApplied }: { profile: Profile; onApplied: () => void }) {
  const s = st.settings!;
  const [details, setDetails] = useState(false);
  const [busy, setBusy] = useState(false);
  const selected = !profile.draft;
  const dirty = !!profile.saved && Object.entries(profile.saved).some(([key, value]) =>
    JSON.stringify(connectionSettings(profile, s.presetName)[key as keyof ConnectionSettings]) !== JSON.stringify(value));
  const run = async (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try { await action(); } catch (err) { report(err); } finally { setBusy(false); }
  };
  const validName = (value: unknown): value is string => {
    if (typeof value !== 'string') return false;
    if (!value.trim() || value.trim() === '<None>') { notify('error', t('Name cannot be empty.')); return false; }
    if (st.settings!.profiles.some(p => !p.draft && p.id !== profile.id && p.name === value.trim())) {
      notify('error', t('A profile with the same name already exists.')); return false;
    }
    return true;
  };
  const restore = (p: Profile): Profile => {
    const { presetName: _preset, ...fields } = p.saved ?? {};
    return { ...p, ...fields };
  };
  const apply = async (id: string) => {
    await persistSettings();
    const current = activeProfile();
    if (!id) {
      const { saved: _saved, keyRef: _key, ...fields } = current;
      const draft = { ...fields, id: uuidv4(), name: '<None>', draft: true };
      await saveSettings({ profiles: [...st.settings!.profiles.filter(p => !p.draft).map(restore), draft], activeProfile: draft.id }, { reload: true });
      await persistSettings();
      acceptKeys(await api.copyKeys(draft.id, current.id));
      return;
    }
    const target = st.settings!.profiles.find(p => p.id === id)!;
    const presetName = target.saved?.presetName;
    await saveSettings({ profiles: st.settings!.profiles.map(restore), activeProfile: id, ...(presetName ? { presetName } : {}) }, { reload: true });
    await persistSettings();
    onApplied();
  };
  const create = async () => {
    const baseName = profile.draft ? `${sourceOf(profile).label} ${profile.model}`.trim() : profile.name;
    let suggested = baseName; let number = 2;
    while (st.settings!.profiles.some(p => !p.draft && p.name === suggested)) suggested = `${baseName} (${number++})`;
    const content = profilePopup({ ...activeProfile(), saved: undefined, excludedSettings: [] });
    const heading = document.createElement('h3'); heading.textContent = t('Creating a Connection Profile'); content.prepend(heading);
    const prompt = document.createElement('h3'); prompt.textContent = t('Enter a name:'); content.append(prompt);
    const name = await callGenericPopup(content, POPUP_TYPE.INPUT, suggested);
    if (!validName(name)) return;
    if (st.settings!.profiles.some(p => !p.draft && p.name === name.trim())) { notify('error', t('A profile with the same name already exists.')); return; }
    const current = activeProfile();
    const excludedSettings = [...content.querySelectorAll<HTMLInputElement>('input:not(:checked)')].map(input => input.name as keyof ConnectionSettings);
    if (excludedSettings.includes('source')) excludedSettings.push('provider');
    const { keyRef: _key, hasKey: _has, ...fields } = current;
    const next: Profile = { ...fields, id: uuidv4(), name: name.trim(), draft: false, excludedSettings, saved: recordConnection({ ...current, excludedSettings }, st.settings!.presetName) };
    await saveSettings({ profiles: [...st.settings!.profiles.map(restore), next], activeProfile: next.id }, { reload: true });
    await persistSettings();
    acceptKeys(await api.copyKeys(next.id, current.id));
  };
  const update = async () => {
    await updateProfile(profile.id, { saved: recordConnection(activeProfile(), st.settings!.presetName) });
    await persistSettings();
    notify('success', t('Connection profile updated'));
  };
  const edit = async () => {
    const content = profilePopup(profile);
    let alsoUpdate = false;
    const name = await callGenericPopup(content, POPUP_TYPE.INPUT, profile.name, {
      customButtons: [{ text: t('Save and Update'), result: POPUP_RESULT.AFFIRMATIVE, action: () => { alsoUpdate = true; } }],
    });
    if (!validName(name)) return;
    const excludedSettings = [...content.querySelectorAll<HTMLInputElement>('input:not(:checked)')].map(input => input.name as keyof ConnectionSettings);
    if (excludedSettings.includes('source')) excludedSettings.push('provider');
    const edited = { ...activeProfile(), name: name.trim(), excludedSettings };
    const saved = alsoUpdate ? recordConnection(edited, st.settings!.presetName) : { ...(profile.saved ?? recordConnection(profile, st.settings!.presetName)) };
    for (const key of excludedSettings) delete saved[key];
    await updateProfile(profile.id, { name: edited.name, excludedSettings, saved });
  };
  const remove = async () => {
    if (await callGenericPopup(t('Are you sure you want to delete the selected profile?'), POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return;
    await apply('');
    await saveSettings({ profiles: st.settings!.profiles.filter(p => p.id !== profile.id) });
  };
  return <div id="connection_manager" className="wide100p">
    <div className="flex-container alignItemsBaseline">
      <h3 className="margin0"><span>{t('Connection Profile')}</span> <a href="https://docs.sillytavern.app/usage/core-concepts/connection-profiles" target="_blank" rel="noopener noreferrer" className="notes-link"><span className="fa-solid fa-circle-question note-link-span" /></a></h3>
      {busy ? <i id="connection_profile_spinner" className="fa-solid fa-spinner fa-spin" /> : null}
    </div>
    <div className="flex-container mt-connection-profile-bar">
      <select className="text_pole flex1" id="connection_profiles" aria-label={t('Connection Profile')} value={selected ? profile.id : ''} disabled={busy} onChange={e => { const id = e.target.value; void run(() => apply(id)); }}>
        <option value="">{'<None>'}</option>
        {s.profiles.filter(p => !p.draft).sort((a, b) => a.name.localeCompare(b.name)).map(p => <option key={p.id} value={p.id}>{p.name}{p.id === profile.id && dirty ? ' *' : ''}</option>)}
      </select>
      <IconButton id="view_connection_profile" icon="fa-info-circle" title="View connection profile details" onClick={() => setDetails(!details)} />
      <IconButton id="create_connection_profile" icon="fa-file-circle-plus" title="Create a new connection profile" disabled={busy} onClick={() => void run(create)} />
      <IconButton id="update_connection_profile" icon="fa-save" title="Update a connection profile" disabled={!selected || busy} onClick={() => void run(update)} />
      <IconButton id="edit_connection_profile" icon="fa-pencil" title="Edit a connection profile" disabled={!selected || busy} onClick={() => void run(edit)} />
      <IconButton id="reload_connection_profile" icon="fa-recycle" title="Reload a connection profile" disabled={!selected || busy} onClick={() => void run(async () => { await apply(profile.id); notify('success', t('Connection profile reloaded')); })} />
      <IconButton id="delete_connection_profile" icon="fa-trash-can" title="Delete a connection profile" disabled={!selected || busy || profile.id === 'mock'} onClick={() => void run(remove)} />
    </div>
    {details ? <div id="connection_profile_details_content">{selected ? <dl>{PROFILE_FIELDS.filter(([key]) => !(profile.excludedSettings ?? []).includes(key)).map(([key, label]) => {
      const value = (profile.saved ?? connectionSettings(profile, s.presetName))[key];
      return <div key={key}><dt>{t(label)}</dt><dd>{value === undefined ? '—' : typeof value === 'object' ? JSON.stringify(value) : String(value)}</dd></div>;
    })}</dl> : t('No profile selected')}</div> : null}
  </div>;
}

/** SillyTavern's secret key manager (templates secretKeyManager / secretKeyManagerListItem). */
async function manageKeys(profile: Profile, onChanged: () => void) {
  await persistSettings();
  const source = sourceOf(profile);
  const el = (tag: string, className = '', text?: string) => {
    const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node;
  };
  const iconButton = (icon: string, title: string, fn: () => void, disabled = false) => {
    const b = el('button', `menu_button menu_button_icon${disabled ? ' disabled' : ''}`) as HTMLButtonElement;
    b.type = 'button'; b.title = t(title); b.setAttribute('aria-label', t(title));
    b.append(el('i', `fa-fw fa-solid ${icon}`)); b.addEventListener('click', fn); return b;
  };
  const root = el('div', 'secretKeyManager');
  const subtitle = el('div', 'secretKeyManagerSubtitle');
  const info = el('div', 'secretKeyManagerInfo');
  const line = (label: string, value: HTMLElement) => { const row = el('div', 'flex-container'); row.append(el('div', '', t(label)), value); info.append(row); };
  line('API:', el('span', '', source.label));
  line('Key:', el('code', '', `api_key_${source.id}`));
  const actions = el('div', 'secretKeyManagerActions');
  const add = el('button', 'menu_button menu_button_icon') as HTMLButtonElement;
  add.type = 'button'; add.append(el('i', 'fa-solid fa-plus'), el('span', '', t('Add Secret')));
  actions.append(add); subtitle.append(info, actions);
  const header = el('div', 'secretKeyManagerHeader'); header.append(subtitle);
  const list = el('div', 'secretKeyManagerList');
  const empty = el('div', 'secretKeyManagerListEmpty'); empty.append(el('span', '', t('No secrets saved.')));
  root.append(header, el('hr'), list, empty);

  let busy = false;
  const action = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    busy = true;
    try { await fn(); onChanged(); await render(); } catch (err) { report(err); } finally { busy = false; }
  };
  const render = async () => {
    const keys = await api.keys(profile.id, source.id);
    const scroll = list.scrollTop;
    empty.style.display = keys.length ? 'none' : '';
    list.replaceChildren(...keys.map(key => {
      const item = el('div', `secretKeyManagerItem${key.active ? ' active' : ''}`);
      const itemInfo = el('div', 'secretKeyManagerItemInfo');
      const head = el('div', 'secretKeyManagerItemHeader'); head.append(el('strong', '', key.name), ' ', el('small', '', key.value));
      const sub = el('div', 'secretKeyManagerItemSubtitle');
      const id = el('span', 'secretKeyManagerItemId', key.id); id.title = t('Copy ID');
      id.addEventListener('click', () => void copyText(key.id).then(() => notify('info', t('Secret ID copied to clipboard.'))));
      sub.append(el('strong', '', 'ID:'), ' ', id);
      itemInfo.append(head, sub);
      const buttons = el('div', 'secretKeyManagerItemActions');
      const row1 = el('div', 'secretKeyManagerItemActionsRow'), row2 = el('div', 'secretKeyManagerItemActionsRow');
      row1.append(
        iconButton('fa-check', 'Select', () => void action(async () => acceptKeys(await api.manageKey(profile.id, key.id, 'select', undefined, source.id))), key.active),
        iconButton('fa-copy', 'Copy', () => void api.keyValue(profile.id, key.id)
          .then(r => copyText(r.value)).then(() => notify('info', t('Secret value copied to clipboard.')))
          .catch(() => notify('error', t('The key exposure might be disabled by the server config.'), t('Failed to copy secret value')))),
      );
      row2.append(
        iconButton('fa-pen-to-square', 'Rename', () => void action(async () => {
          const name = await Popup.show.input(t('Rename Secret'), t('Enter new label for the secret:'), key.name);
          if (name?.trim()) acceptKeys(await api.manageKey(profile.id, key.id, 'rename', name.trim(), source.id));
        })),
        iconButton('fa-trash', 'Delete', () => void action(async () => {
          if (await Popup.show.confirm(t('Delete Secret: ${0}').replace('${0}', key.name), t('Are you sure you want to delete this secret? This action cannot be undone.')) === POPUP_RESULT.AFFIRMATIVE)
            acceptKeys(await api.manageKey(profile.id, key.id, 'delete', undefined, source.id));
        })),
      );
      buttons.append(row1, row2);
      item.append(itemInfo, buttons);
      return item;
    }));
    list.scrollTop = scroll;
  };
  add.addEventListener('click', () => void action(async () => {
    let label = '';
    const value = await Popup.show.input(t('Add Secret'), t(source.keyLabel), '', {
      customInputs: [{ id: 'newSecretLabel', type: 'text', label: t('Label (optional):') }],
      onClose: popup => { if (popup.result) label = String(popup.inputResults?.get('newSecretLabel') ?? '').trim(); },
    });
    // an empty key would clear the connection's key here, so nothing is added
    if (!value?.trim()) return;
    acceptKeys(await api.addKey(profile.id, value.trim(), label || `API Key ${list.childElementCount + 1}`, source.id));
  }));
  await render();
  await callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, large: true, onOpen: () => {
    const active = list.querySelector<HTMLElement>('.active');
    if (active) list.scrollTop = active.offsetTop - list.offsetTop - list.clientHeight / 2;
  } });
}

function CompletionsNote() {
  return <small><span>{t("Doesn't work? Try adding")}</span> <code>/v1</code> <span>{t('at the end!')}</span> <b>{t('completions note prefix', '')}</b><code>/chat/completions</code> <b>{t('suffix will be added automatically.')}</b></small>;
}

function EndpointForm({ profile, src, password, onPassword }: { profile: Profile; src: CompletionSource; password: string | null; onPassword: (value: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const [peek, setPeek] = useState(false);
  const [proxyBusy, setProxyBusy] = useState(false);
  const proxies = st.settings!.proxyPresets ?? [{ id: 'none', name: 'None', url: '' }];
  const selectedProxy = proxies.find(p => p.id === profile.proxyPresetId);
  const [proxyName, setProxyName] = useState(selectedProxy?.name ?? '');
  useEffect(() => setProxyName(selectedProxy?.name ?? ''), [selectedProxy?.id, selectedProxy?.name]);
  const proxyAction = async (action: 'save' | 'delete') => {
    if (proxyBusy) return;
    setProxyBusy(true);
    const current = () => activeProfile().id === profile.id && sourceOf(activeProfile()).id === src.id;
    try {
      await persistSettings();
      if (!current()) return;
      if (action === 'save') {
        if (!proxyName.trim() || proxyName.trim() === 'None') throw new Error(t('Please enter a proxy name'));
        if (password !== null) {
          const saved = await api.proxyPassword(profile.id, password, src.id);
          if (!current()) return;
          acceptProxySettings(saved); onPassword(null);
        }
        const saved = await api.saveProxy(profile.id, proxyName.trim(), src.id);
        if (current()) acceptProxySettings(saved);
      } else {
        if (!selectedProxy || selectedProxy.id === 'none') return;
        if (await callGenericPopup(t('Delete Proxy?'), POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return;
        acceptProxySettings(await api.deleteProxy(selectedProxy.id));
        await updateProfile(profile.id, { baseUrl: src.url, proxyPresetId: 'none' });
        if (current()) onPassword(null);
      }
    } catch (err) { report(err); } finally { setProxyBusy(false); }
  };
  const proxied = !!src.url && normalizeEndpoint(profile.baseUrl) !== normalizeEndpoint(src.url);
  if (src.id === 'custom') return <>
    <h4><label htmlFor="custom_api_url_text">{t('Custom Endpoint (Base URL)')}</label></h4>
    <input id="custom_api_url_text" className="text_pole wide100p" autoComplete="off" placeholder={t('Example: http://localhost:1234/v1')} value={profile.baseUrl} onChange={e => void updateProfile(profile.id, { baseUrl: e.target.value })} />
    <div><CompletionsNote /></div>
  </>;
  if (!src.proxy) return null;
  return <div className="inline-drawer wide100p">
    <button type="button" className="inline-drawer-header mt-click-header mt-api-drawer-toggle" aria-expanded={open} onClick={() => setOpen(!open)}><b>{t('Reverse Proxy')}</b><span className={`fa-solid inline-drawer-icon ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`} /></button>
    {open ? <div className="inline-drawer-content" style={{ display: 'block' }}>
      <div className="flex-container">
        <select id="openai_proxy_preset" className="text_pole flex1" aria-label={t('Proxy Preset')} value={profile.proxyPresetId ?? ''} onChange={e => {
          const proxy = proxies.find(p => p.id === e.target.value); if (!proxy) return;
          onPassword(null); void updateProfile(profile.id, { baseUrl: proxy.url || src.url, proxyPresetId: proxy.id });
        }}><option value="">{t('Proxy Preset')}</option>{proxies.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
        <IconButton id="save_proxy" icon="fa-save" title="Save Proxy" disabled={proxyBusy} onClick={() => void proxyAction('save')} />
        <IconButton id="delete_proxy" icon="fa-trash" title="Delete Proxy" disabled={proxyBusy || !selectedProxy || selectedProxy.id === 'none'} onClick={() => void proxyAction('delete')} />
      </div>
      <label htmlFor="openai_reverse_proxy_name" className="range-block-title justifyLeft">{t('Proxy Name')}</label>
      <div className="toggle-description justifyLeft">{t('This will show up as your saved preset.')}</div>
      <input id="openai_reverse_proxy_name" className="text_pole wide100p" placeholder="..." value={proxyName} onChange={e => setProxyName(e.target.value)} />
      <label htmlFor="openai_reverse_proxy" className="range-block-title justifyLeft">{t('Proxy Server URL')}</label>
      <div className="toggle-description justifyLeft wide100p">{t('Alternative server URL (leave empty to use the default value).')}</div>
      <input id="openai_reverse_proxy" type="text" className="text_pole wide100p" placeholder={src.url} value={proxied ? profile.baseUrl : ''} onChange={e => void updateProfile(profile.id, { baseUrl: e.target.value || src.url, proxyPresetId: undefined })} />
      {src.provider === 'openai' ? <CompletionsNote /> : null}
      <label htmlFor="openai_proxy_password" className="range-block-title justifyLeft">{t('Proxy Password')}</label>
      <div className="toggle-description justifyLeft">{t('Will be used as a password for the proxy instead of API key.')}</div>
      <div className="flex-container">
        <input id="openai_proxy_password" className="text_pole flex1" type={peek ? 'text' : 'password'} autoComplete="off" placeholder={profile.hasProxyPassword ? `✔️ ${t('Key saved')}` : ''} value={password ?? ''} onChange={e => onPassword(e.target.value)} />
        <IconButton id="openai_proxy_password_show" icon={peek ? 'fa-eye' : 'fa-eye-slash'} title="Peek a password" onClick={() => setPeek(!peek)} />
      </div>
      {proxied ? <div className="neutral_warning reverse_proxy_warning">{t('Make sure that your reverse proxy is trustworthy before entering your API key.')}</div> : null}
    </div> : null}
  </div>;
}

function ModelPicker({ profile, models, catalog }: { profile: Profile; models: string[]; catalog: Array<{ id: string; name: string }> }) {
  const src = sourceOf(profile);
  // the models the connection reports; SillyTavern's built-in list lags behind (and a reverse proxy may offer others)
  const list = models.map(id => ({ id, name: catalog.find(m => m.id === id)?.name ?? id }));
  const update = (model: string) => void updateProfile(profile.id, { model });
  const pickerId = `model_${src.id === 'makersuite' ? 'google' : src.id}_select`;
  const picker = <select id={pickerId} className="text_pole model_custom_select" aria-label={t(src.id === 'custom' ? 'Available Models' : src.modelLabel)} value={profile.model} onChange={e => e.target.value && update(e.target.value)}>
    {!list.some(m => m.id === profile.model) ? <option value={profile.model}>{profile.model || t('-- Connect to the API --')}</option> : null}
    {list.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
  </select>;
  return <>
    <h4><label htmlFor={src.id === 'custom' ? 'custom_model_id' : list.length ? pickerId : `model_${src.id}_id`}>{t(src.modelLabel)}</label></h4>
    {src.id === 'custom' || !list.length ? <input list="model_custom_select_fill" id={src.id === 'custom' ? 'custom_model_id' : `model_${src.id}_id`} className="text_pole wide100p" autoComplete="off" placeholder={t('Example: gpt-4o')} value={profile.model} onChange={e => update(e.target.value)} /> : picker}
    <datalist id="model_custom_select_fill">{models.map(m => <option key={m} value={m} />)}</datalist>
    {src.id === 'custom' ? <><h4>{t('Available Models')}</h4><div className="flex-container">{picker}</div></> : null}
  </>;
}

async function additionalParameters(profile: Profile) {
  const root = document.createElement('div'); root.className = 'mt-api-parameters';
  const fields: Array<[string, string, unknown]> = [
    ['custom_include_body', 'Additional Body Parameters', profile.extraBody ?? {}],
    ['custom_exclude_body', 'Excluded Body Parameters', profile.excludeBody ?? []],
    ['custom_include_headers', 'Additional HTTP Headers', profile.extraHeaders ?? {}],
  ];
  for (const [id, title, value] of fields) {
    const label = document.createElement('label'); label.htmlFor = id; label.textContent = t(title);
    const input = document.createElement('textarea'); input.id = id; input.rows = 5; input.className = 'text_pole wide100p'; input.value = JSON.stringify(value, null, 2);
    root.append(label, input);
  }
  const parse = (id: string) => parseYaml(root.querySelector<HTMLTextAreaElement>(`#${id}`)!.value) ?? (id === 'custom_exclude_body' ? [] : {});
  await callGenericPopup(root, POPUP_TYPE.TEXT, '', { wide: true, leftAlign: true, okButton: t('Save'), cancelButton: t('Cancel'), onClosing: async popup => {
    if (popup.result !== POPUP_RESULT.AFFIRMATIVE) return;
    try {
      const extraBody = parse('custom_include_body'); const extraHeaders = parse('custom_include_headers'); const excludeBody = parse('custom_exclude_body');
      if (!extraBody || typeof extraBody !== 'object' || Array.isArray(extraBody)) throw new Error(t('Additional Body Parameters') + ': ' + t('Expected an object'));
      if (!extraHeaders || typeof extraHeaders !== 'object' || Array.isArray(extraHeaders) || Object.values(extraHeaders).some(v => typeof v !== 'string')) throw new Error(t('Additional HTTP Headers') + ': ' + t('Expected string values'));
      if (!Array.isArray(excludeBody) || excludeBody.some(v => typeof v !== 'string')) throw new Error(t('Excluded Body Parameters') + ': ' + t('Expected a list of parameter names'));
      await updateProfile(profile.id, { extraBody, extraHeaders, excludeBody });
    } catch (err) { report(err); return false; }
  } });
}

type Status = { ok: boolean; text: string };

export function ApiPanel() {
  useVersion();
  const [models, setModels] = useState<string[]>([]);
  const [catalog, setCatalog] = useState<Record<string, Array<{ id: string; name: string }>>>({});
  const [status, setStatus] = useState<Status>({ ok: false, text: '' });
  const [busy, setBusy] = useState<'connect' | 'test' | null>(null);
  const [key, setKey] = useState('');
  const [proxyPassword, setProxyPassword] = useState<string | null>(null);
  const proxyDraft = useRef<string | null>(null);
  const keyDraft = useRef('');
  const operation = useRef<AbortController | null>(null);
  const requestNumber = useRef(0);
  const connectRef = useRef<() => void>(() => {});
  const lastProfile = useRef('');
  const s = st.settings;
  const p = s ? activeProfile(s) : null;
  const src = p ? sourceOf(p) : null;
  const identity = p ? JSON.stringify([p.id, src?.id, p.baseUrl, p.extraHeaders, p.extraBody, p.excludeBody, p.bypassStatusCheck]) : '';
  const cancel = () => { ++requestNumber.current; operation.current?.abort(); operation.current = null; setBusy(null); };
  useEffect(() => {
    void api.modelCatalog().then(setCatalog).catch(report);
    return () => { ++requestNumber.current; operation.current?.abort(); };
  }, []);
  useEffect(() => { cancel(); setModels([]); setStatus({ ok: false, text: '' }); }, [identity]);
  useEffect(() => {
    if (busy === 'test') { cancel(); setStatus({ ok: false, text: '' }); }
  }, [p?.model]);
  useEffect(() => {
    keyDraft.current = ''; setKey('');
    proxyDraft.current = null; setProxyPassword(null);
    if (p && lastProfile.current !== p.id) {
      lastProfile.current = p.id;
      if (s?.autoConnect) connectRef.current();
    }
  }, [p?.id, src?.id]);
  useEffect(() => {
    st.onlineStatus = status.ok ? status.text || t('Valid') : 'no_connection';
    void eventSource.emit(event_types.ONLINE_STATUS_CHANGED, st.onlineStatus);
  }, [status.ok, status.text]);
  if (!s || !p || !src) return null;
  const request = async (kind: 'connect' | 'test') => {
    if (operation.current) return;
    if (kind === 'test' && useApp.getState().generating) { notify('info', t('Please wait for the previous request to complete.')); return; }
    const expectedId = activeProfile().id;
    const controller = new AbortController(); operation.current = controller;
    const number = ++requestNumber.current;
    setBusy(kind); setStatus({ ok: false, text: t('Connecting...') });
    const current = () => number === requestNumber.current && !controller.signal.aborted && activeProfile().id === expectedId;
    try {
      await persistSettings();
      if (!current()) return;
      if (keyDraft.current.trim()) {
        const result = await api.setKey(expectedId, keyDraft.current.trim(), sourceOf(activeProfile()).id);
        if (!current()) return;
        acceptKeys(result); keyDraft.current = ''; setKey('');
      }
      if (proxyDraft.current !== null) {
        const result = await api.proxyPassword(expectedId, proxyDraft.current, sourceOf(activeProfile()).id);
        if (!current()) return;
        acceptProxySettings(result); proxyDraft.current = null; setProxyPassword(null);
      }
      const live = activeProfile(); const source = sourceOf(live); const endpoint = normalizeEndpoint(live.baseUrl);
      if (source.id !== 'mock') {
        let url: URL;
        try { url = new URL(endpoint); } catch { throw new Error(t('Please enter a valid API URL.')); }
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error(t('Please enter a valid API URL.'));
        if (!live.hasKey && source.id !== 'custom' && !(source.proxy && endpoint !== normalizeEndpoint(source.url))) throw new Error(t('Missing key'));
      }
      if (kind === 'connect') {
        const canBypass = source.id === 'custom' || (source.id === 'openai' && live.bypassStatusCheck);
        let list: string[];
        try { list = await api.models(live.id, controller.signal); }
        catch (err) {
          if (!current()) return;
          if (!canBypass) throw err;
          setModels([]); setStatus({ ok: true, text: t('Status check bypassed') }); return;
        }
        if (!current()) return;
        setModels(list);
        if (!live.model && list.length) await updateProfile(live.id, { model: list[0] });
        if (current()) setStatus({ ok: true, text: list.length || !canBypass ? t('Valid') : t('Status check bypassed') });
      } else {
        if (!live.model.trim()) throw new Error(t('Enter a Model ID'));
        const model = live.model.trim(); let reply = ''; let done = false;
        for await (const ev of api.stream(live.id, { model, messages: [{ role: 'user', content: 'Hi' }], max_tokens: 64 }, controller.signal, false, { source: 'test' })) {
          if (!current() || activeProfile().model.trim() !== model) return;
          if (ev.type === 'error') throw new Error(ev.message);
          if (ev.type === 'text') reply += ev.delta;
          if (ev.type === 'done') done = true;
        }
        if (!current()) return;
        if (!done || !reply.trim()) throw new Error(t('Empty response from API'));
        setStatus({ ok: true, text: t('Valid') }); notify('success', t('API connection successful!'));
      }
    } catch (err) {
      if (!current()) return;
      setStatus({ ok: false, text: t('No connection...') });
      notify('error', `${kind === 'test' ? t('Could not get a reply from API. Check your connection settings / API key and try again.') + ' ' : ''}${(err as Error).message}`);
    } finally {
      if (current()) { operation.current = null; setBusy(null); }
      await refreshSession();
    }
  };
  connectRef.current = () => { void request('connect'); };
  const changeSource = async (id: string) => {
    cancel();
    const patch = sourcePatch(p, id);
    if (!patch.model && catalog[id]?.length) patch.model = catalog[id][0].id;
    if (p.id === 'mock' && id !== 'mock') {
      const draft: Profile = { id: uuidv4(), name: '<None>', draft: true, provider: 'openai', baseUrl: '', model: '', ...patch };
      await saveSettings({ profiles: [...s.profiles.filter(x => !x.draft), draft], activeProfile: draft.id }, { reload: true });
    } else await updateProfile(p.id, patch);
  };
  const keyChanged = () => { cancel(); setModels([]); setStatus({ ok: false, text: '' }); };
  return <div className="flex-container flexFlowColumn mt-api-section">
    {extensionEnabled('connection-manager') && <ConnectionProfiles profile={p} onApplied={() => connectRef.current()} />}
    <h3 className="margin0" id="title_api">{t('API')}</h3>
    <div id="main-API-selector-block"><select id="main_api" aria-label={t('API')} value="openai" disabled><option value="openai">{t('Chat Completion')}</option></select></div>
    <div id="openai_api">
      <h4 className="margin0"><label htmlFor="chat_completion_source">{t('Chat Completion Source')}</label></h4>
      <select id="chat_completion_source" value={src.id} onChange={e => void changeSource(e.target.value).catch(report)}>
        <optgroup>{COMPLETION_SOURCES.slice(0, 2).map(source => <option key={source.id} value={source.id}>{t(source.label)}</option>)}</optgroup>
        <optgroup>{COMPLETION_SOURCES.slice(2, -1).map(source => <option key={source.id} value={source.id}>{source.label}</option>)}</optgroup>
        <optgroup><option value="mock">{t('Mock (offline test)', '模拟（离线测试）')}</option></optgroup>
      </select>
      {src.id !== 'mock' ? <form key={`${p.id}:${src.id}`} id={`${src.id}_form`} onSubmit={e => { e.preventDefault(); void request('connect'); }}>
        <EndpointForm profile={p} src={src} password={proxyPassword} onPassword={value => { proxyDraft.current = value; setProxyPassword(value); keyChanged(); }} />
        <h4>{src.keyUrl ? <a href={src.keyUrl} target="_blank" rel="noopener noreferrer">{t(src.keyLabel)}</a> : <label htmlFor={`api_key_${src.id}`}>{t(src.keyLabel)}</label>} {src.id === 'custom' ? <small>{t('(Optional)')}</small> : null}</h4>
        <div className="flex-container">
          <input id={`api_key_${src.id}`} name={`api_key_${src.id}`} className="text_pole flex1" type="text" autoComplete="off" aria-label={t(src.keyLabel)} placeholder={p.hasKey ? `✔️ ${t('Key saved')}` : `❌ ${t('Missing key')}`} value={key} onChange={e => { keyDraft.current = e.target.value; setKey(e.target.value); keyChanged(); }} />
          <button type="button" title={t('Manage API keys')} aria-label={t('Manage API keys')} className="menu_button fa-solid fa-key fa-fw manage-api-keys" onClick={() => void manageKeys(p, keyChanged).catch(report)} />
        </div>
        {key ? <div data-for={`api_key_${src.id}`} className="neutral_warning">{t("For privacy reasons, your API key will be hidden after you click 'Connect'.")}</div> : null}
        <ModelPicker profile={p} models={models} catalog={catalog[src.id] ?? []} />
        {src.id === 'openai' ? <>
          <label className="checkbox_label" htmlFor="openai_bypass_status_check"><input id="openai_bypass_status_check" type="checkbox" checked={!!p.bypassStatusCheck} onChange={e => void updateProfile(p.id, { bypassStatusCheck: e.target.checked })} /><span>{t('Bypass API status check')}</span></label>        </> : null}
        <button type="submit" hidden aria-hidden="true" />
      </form> : null}
      {src.id === 'custom' ? <div id="prompt_post_processing_form">
        <h4><label htmlFor="custom_prompt_post_processing">{t('Prompt Post-Processing')}</label> <a href="https://docs.sillytavern.app/usage/api-connections/openai/#prompt-post-processing" target="_blank" rel="noopener noreferrer" className="notes-link"><span className="fa-solid fa-circle-question note-link-span" /></a></h4>
        <select id="custom_prompt_post_processing" className="text_pole" title={t('Applies additional processing to the prompt before sending it to the API.')} value={p.postProcessing ?? 'none'} onChange={e => void updateProfile(p.id, { postProcessing: e.target.value })}>
          <option value="none">{t('prompt_post_processing_none', 'None')}</option>
          <optgroup label={t('With Tools')}>
            <option value="merge_tools">{t('prompt_post_processing_merge_tools', 'Merge consecutive roles (with tools)')}</option>
            <option value="semi_tools">{t('prompt_post_processing_semi_tools', 'Semi-strict (alternating roles; with tools)')}</option>
            <option value="strict_tools">{t('prompt_post_processing_strict_tools', 'Strict (user first, alternating roles; with tools)')}</option>
          </optgroup>
          <optgroup label={t('No Tools')}>
            <option value="merge">{t('prompt_post_processing_merge', 'Merge consecutive roles (no tools)')}</option>
            <option value="semi">{t('prompt_post_processing_semi', 'Semi-strict (alternating roles; no tools)')}</option>
            <option value="strict">{t('prompt_post_processing_strict', 'Strict (user first, alternating roles; no tools)')}</option>
            <option value="single">{t('prompt_post_processing_single', 'Single user message (no tools)')}</option>
          </optgroup>
        </select>
      </div> : null}
      <div className="flex-container mt-api-actions">
        {busy ? <button type="button" className="api_loading menu_button menu_button_icon" onClick={() => { cancel(); setStatus({ ok: false, text: '' }); }}><i className="fa-solid fa-spinner fa-spin" />{t('Cancel')}</button> : <button type="button" id="api_button_openai" className="api_button menu_button menu_button_icon" onClick={() => void request('connect')}>{t('Connect')}</button>}
        {src.id === 'custom' ? <button type="button" id="customize_additional_parameters" className="menu_button menu_button_icon" onClick={() => void additionalParameters(p).catch(report)}>{t('Additional Parameters')}</button> : null}
        <button type="button" id="test_api_button" className="menu_button menu_button_icon" disabled={!!busy} title={t("Verifies your API connection by sending a short test message. Be aware that you'll be credited for it!")} onClick={() => void request('test')}>{t('Test Message')}</button>
      </div>
      <div className="online_status" role="status" aria-live="polite"><div className={`online_status_indicator${status.ok ? ' success' : ''}`} /><div className="online_status_text">{status.text || t('No connection...')}</div></div>
    </div>
    <div className="flex-container alignitemscenter spaceBetween wide100p"><label htmlFor="auto-connect-checkbox" className="checkbox_label"><input id="auto-connect-checkbox" type="checkbox" checked={!!s.autoConnect} onChange={e => void saveSettings({ autoConnect: e.target.checked })} /><span>{t('Auto-connect to Last Server')}</span></label></div>
    <div className="inline-drawer wide100p mt-api-agent-settings">
      <details><summary>{t('工具调用方式')}</summary><select className="text_pole" aria-label="工具调用方式" value={p.toolMode ?? 'native'} onChange={e => void updateProfile(p.id, { toolMode: e.target.value as Profile['toolMode'] })}><option value="native">原生工具调用</option><option value="text">文本协议（用于不支持工具调用的接口）</option><option value="off">关闭</option></select></details>
    </div>
  </div>;
}
