/**
 * Persona management drawer (#PersonaManagement) in ST's layout: persona list (search / sort / grid)
 * on the left; the current persona's controls, description, position, connections (default /
 * character / chat locks) and global settings on the right.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Persona } from '@core/st/types';
import { countTokens } from '@core/tokens';
import { st, powerUser, chatMetadata } from '../st/state';
import { worldNames } from '../st/data';
import { eventSource, event_types } from '../st/bus';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { download, escapeHtml, getFileText, pickFile } from '../st/util';
import { createPersona, deletePersona } from '../st/th/character';
import { api } from '../api';
import { t } from '../i18n';
import { notify, saveSettings, selectPersona, useApp } from '../store';
import { useLocalStorage, useVersion } from './kit';

function updatePersona(avatar: string, patch: Partial<Persona>) {
  const s = st.settings!;
  void saveSettings({ personas: s.personas.map(p => (p.avatar === avatar ? { ...p, ...patch } : p)) }, { reload: true }).then(() => eventSource.emit(event_types.PERSONA_UPDATED, avatar));
}

function Description({ persona }: { persona: Persona }) {
  const [v, setV] = useState(persona.description ?? '');
  useEffect(() => setV(persona.description ?? ''), [persona.avatar, persona.description]);
  return (
    <>
      <textarea
        id="persona_description"
        className="text_pole textarea_compact"
        rows={8}
        placeholder={t('Example: [{{user}} is a 28-year-old Romanian cat girl.]')}
        value={v}
        onChange={e => setV(e.target.value)}
        onBlur={() => v !== (persona.description ?? '') && updatePersona(persona.avatar, { description: v })}
      />
      <div className="flex-container justifySpaceBetween">
        <h4>{t('Position')}</h4>
        <div className="extension_token_counter widthFitContent">
          <span>{t('Tokens persona description', 'Tokens')}</span>: <span id="persona_description_token_count">{countTokens(v)}</span>
        </div>
      </div>
    </>
  );
}

/** ST personas backup format: { personas: {avatar: name}, persona_descriptions: {avatar: {...}}, default_persona } */
function backup() {
  const s = st.settings!;
  const personas = Object.fromEntries(s.personas.map(p => [p.avatar, p.name]));
  const persona_descriptions = Object.fromEntries(s.personas.map(p => [p.avatar, { description: p.description, position: p.position ?? 0, depth: p.depth ?? 2, role: p.role ?? 0, lorebook: p.lorebook ?? '', title: p.title ?? '', connections: p.connections ?? [] }]));
  download(JSON.stringify({ personas, persona_descriptions, default_persona: powerUser().default_persona ?? null }, null, 4), `personas_${Date.now()}.json`, 'application/json');
}

async function restore() {
  const [f] = await pickFile('.json');
  if (!f) return;
  try {
    const data = JSON.parse(await getFileText(f));
    if (!data.personas || !data.persona_descriptions) throw new Error(t('Invalid file format'));
    const list = [...st.settings!.personas];
    for (const [avatar, name] of Object.entries<string>(data.personas)) {
      const d = data.persona_descriptions[avatar] ?? {};
      const next: Persona = { avatar, name, description: d.description ?? '', position: d.position ?? 0, depth: d.depth ?? 2, role: d.role ?? 0, lorebook: d.lorebook ?? '', title: d.title ?? '', connections: d.connections ?? [] };
      const i = list.findIndex(p => p.avatar === avatar);
      if (i === -1) list.push(next);
      else list[i] = next;
    }
    if (data.default_persona) powerUser().default_persona = data.default_persona;
    await saveSettings({ personas: list, powerUser: powerUser() }, { reload: true });
    notify('success', t('Personas restored successfully.'));
  } catch (err) {
    notify('error', (err as Error).message);
  }
}

function PersonaItem({ p, selected, stamp }: { p: Persona; selected: boolean; stamp: number }) {
  const isDefault = powerUser().default_persona === p.avatar;
  const lockedChat = st.session && chatMetadata().persona === p.avatar;
  const lockedChar = !!st.character && (p.connections ?? []).some(c => c.type === 'character' && c.id === st.character!.avatar);
  const desc = p.description || t('No persona description', '[No description]');
  return (
    <div className={`avatar-container ${selected ? 'selected' : ''} ${isDefault ? 'default_persona' : ''} ${lockedChat ? 'locked_to_chat' : ''} ${lockedChar ? 'locked_to_character' : ''}`} data-avatar-id={p.avatar} onClick={() => void selectPersona(p.avatar)}>
      <div className="avatar" data-avatar-id={p.avatar} title={p.avatar}>
        <img src={`${api.userAvatarUrl(p.avatar)}${stamp ? `&t=${stamp}` : ''}`} alt="User Avatar" />
      </div>
      <div className="flex-container wide100pLess70px character_select_container">
        <div className="wide100p character_name_block">
          <span className="ch_name flex1">{p.name || '[Unnamed Persona]'}</span>
          <small className="ch_additional_info">{p.title ?? ''}</small>
        </div>
        <div className={`ch_description ${p.description ? '' : 'text_muted'}`}>{desc.split('\n').length < 3 ? `${desc}\n \n ` : desc}</div>
        <div className="avatar_container_states buttons_block">
          <div className="locked_to_chat_label avatar_state has_hover_label menu_button menu_button_icon disabled" title={t('Persona is locked to the current chat')}>
            <i className="icon fa-solid fa-lock fa-fw"></i>
            <i className="label_icon icon fa-solid fa-comments fa-fw"></i>
            <div className="label">{t('Chat')}</div>
          </div>
          <div className="locked_to_character_label avatar_state has_hover_label menu_button menu_button_icon disabled" title={t('Persona is locked to the current character')}>
            <i className="icon fa-solid fa-lock fa-fw"></i>
            <i className="label_icon icon fa-solid fa-user fa-fw"></i>
            <div className="label">{t('Character')}</div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function PersonaPanel() {
  useVersion();
  const session = useApp(s => s.session);
  const characters = useApp(s => s.characters);
  const [stamp, setStamp] = useState(0);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useLocalStorage('mytavern:personaSort', 'asc');
  const [grid, setGrid] = useLocalStorage('mytavern:personaGrid', false);
  const s = st.settings;
  const list = useMemo(() => {
    const all = [...(s?.personas ?? [])];
    const q = query.trim().toLowerCase();
    const filtered = q ? all.filter(p => p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q)) : all;
    return filtered.sort((a, b) => (sort === 'desc' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name)));
  }, [s?.personas, query, sort]);
  if (!s) return null;
  const current = s.personas.find(p => p.avatar === s.personaAvatar) ?? null;
  const pu = powerUser();

  const create = async (withImage: boolean) => {
    const file = withImage ? (await pickFile('image/*'))[0] : undefined;
    if (withImage && !file) return;
    const name = await callGenericPopup(t('Enter a name for this persona:'), POPUP_TYPE.INPUT, '');
    if (!name || typeof name !== 'string') return;
    const avatar = await createPersona(name, file ? { avatar: file } : {});
    await selectPersona(avatar);
  };
  const rename = async () => {
    if (!current) return;
    const name = await callGenericPopup(t('Enter a name for this persona:'), POPUP_TYPE.INPUT, current.name);
    if (name && typeof name === 'string' && name !== current.name) updatePersona(current.avatar, { name });
  };
  const syncName = async () => {
    const ses = st.session;
    if (!current || !ses) return;
    if (!(await callGenericPopup(`<h3>${escapeHtml(t('Are you sure?'))}</h3>${escapeHtml(t('This will change the name of all your messages in this chat to the name of the current persona.', `All user messages in this chat will be renamed to ${current.name}.`))}`, POPUP_TYPE.CONFIRM))) return;
    for (const m of ses.messages) if (m.is_user) m.name = current.name;
    ses.touch();
    ses.ui?.reloaded();
  };
  const changeImage = async () => {
    if (!current) return;
    const [f] = await pickFile('image/*');
    if (!f) return;
    await api.uploadUserAvatar(f, current.avatar);
    setStamp(Date.now());
  };
  const duplicate = async () => {
    if (!current) return;
    const blob = await fetch(api.userAvatarUrl(current.avatar)).then(r => r.blob());
    const avatar = await createPersona(`${current.name} (1)`, { ...current, avatar: blob });
    await selectPersona(avatar);
  };
  const remove = async () => {
    if (!current) return;
    if (!(await callGenericPopup(`<h3>${escapeHtml(t('Delete Persona'))}: ${escapeHtml(current.name)}</h3>${escapeHtml(t('Are you sure you want to delete this avatar?', 'Are you sure you want to delete this avatar?'))}<br>${escapeHtml(t('All information associated with its linked persona will be lost.'))}`, POPUP_TYPE.CONFIRM))) return;
    await deletePersona(current.avatar);
    if (pu.default_persona === current.avatar) pu.default_persona = null;
    const next = st.settings!.personas[0];
    if (next) await selectPersona(next.avatar);
  };
  const linkLore = async () => {
    if (!current) return;
    const html = `<h3>${escapeHtml(t('Persona Lorebook for'))} ${escapeHtml(current.name)}</h3><select id="mt_persona_lore" class="text_pole"><option value="">--- ${escapeHtml(t('None'))} ---</option>${worldNames.map(n => `<option value="${escapeHtml(n)}" ${n === current.lorebook ? 'selected' : ''}>${escapeHtml(n)}</option>`).join('')}</select>`;
    let lore = current.lorebook ?? '';
    const ok = await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', {
      okButton: t('Save'),
      onClosing: () => {
        lore = (document.getElementById('mt_persona_lore') as HTMLSelectElement | null)?.value ?? '';
        return true;
      },
    });
    if (ok) updatePersona(current.avatar, { lorebook: lore });
  };
  const toggleDefault = () => {
    if (!current) return;
    pu.default_persona = pu.default_persona === current.avatar ? null : current.avatar;
    void saveSettings({ powerUser: pu });
  };
  const charAvatar = st.character?.avatar;
  const lockedChar = !!current && !!charAvatar && (current.connections ?? []).some(c => c.type === 'character' && c.id === charAvatar);
  const toggleCharLock = () => {
    if (!current || !charAvatar) return;
    const others = s.personas.map(p => (p.avatar === current.avatar ? p : { ...p, connections: (p.connections ?? []).filter(c => !(c.type === 'character' && c.id === charAvatar)) }));
    const conns = (current.connections ?? []).filter(c => !(c.type === 'character' && c.id === charAvatar));
    void saveSettings({ personas: others.map(p => (p.avatar === current.avatar ? { ...p, connections: lockedChar ? conns : [...conns, { type: 'character' as const, id: charAvatar }] } : p)) });
  };
  const lockedChat = !!session && chatMetadata().persona === current?.avatar;
  const toggleChatLock = () => {
    if (!current || !st.session) return;
    if (lockedChat) delete chatMetadata().persona;
    else chatMetadata().persona = current.avatar;
    st.session.touch();
    useApp.setState(x => ({ version: x.version + 1 }));
  };
  const connected = current ? characters.filter(c => (current.connections ?? []).some(x => x.type === 'character' && x.id === c.avatar)) : [];
  return (
    <div className="flex-container wide100p alignitemscenter spaceBetween flexNoGap">
      <div className="flex-container alignItemsBaseline wide100p">
        <div className="flex1 flex-container alignItemsBaseline">
          <h3 className="margin0">
            <span>{t('Persona Management')}</span>
            <a href="https://docs.sillytavern.app/usage/core-concepts/personas/" target="_blank" rel="noreferrer">
              <span className="fa-solid fa-circle-question note-link-span"></span>
            </a>
          </h3>
        </div>
        <div className="flex-container">
          <div id="personas_backup" className="menu_button menu_button_icon" title={t('Backup your personas to a file')} onClick={backup}>
            <i className="fa-solid fa-file-export"></i>
            <span>{t('Backup')}</span>
          </div>
          <div id="personas_restore" className="menu_button menu_button_icon" title={t('Restore your personas from a file')} onClick={() => void restore()}>
            <i className="fa-solid fa-file-import"></i>
            <span>{t('Restore')}</span>
          </div>
        </div>
      </div>
      <div id="persona-management-block" className="flex-container wide100p flexGap10">
        <div className="persona_management_left_column flex1 overflowHidden wide100p">
          <div className="flex-container marginBot10 alignitemscenter">
            <div id="create_dummy_persona" className="menu_button menu_button_icon" title={t('Create a dummy persona')} onClick={() => void create(false)}>
              <i className="fa-solid fa-person-circle-question fa-fw"></i>
              <div>{t('Create')}</div>
            </div>
            <input id="persona_search_bar" className="text_pole width100p flex1 margin0" type="search" placeholder={t('Search...')} value={query} onChange={e => setQuery(e.target.value)} />
            <select id="persona_sort_order" className="margin0" value={sort} onChange={e => setSort(e.target.value)}>
              <option value="asc">A-Z</option>
              <option value="desc">Z-A</option>
            </select>
            <div id="persona_pagination_container" className="flex1"></div>
            <i id="persona_grid_toggle" className="fa-solid fa-table-cells-large menu_button" title={t('Toggle grid view')} onClick={() => setGrid(!grid)}></i>
          </div>
          <div id="user_avatar_block" className={grid ? 'gridView' : ''}>
            <div className="avatar_upload" onClick={() => void create(true)}>
              +
            </div>
            {list.map(p => (
              <PersonaItem key={p.avatar} p={p} selected={p.avatar === s.personaAvatar} stamp={stamp} />
            ))}
          </div>
        </div>
        <div className="persona_management_right_column flex1">
          {current ? (
            <div className="persona_management_current_persona">
              <h4 className="standoutHeader">{t('Current Persona')}</h4>
              <div id="persona_controls" className="flex-container">
                <h5 id="your_name" className="persona_name">
                  {current.name}
                </h5>
                <div className="persona_controls_buttons_block buttons_block">
                  <div className="menu_button fa-solid fa-pencil" title={t('Rename Persona')} onClick={() => void rename()}></div>
                  <div className="menu_button fa-solid fa-sync" title={t('Click to set user name for all messages')} onClick={() => void syncName()}></div>
                  <div className={`menu_button fa-solid fa-globe ${current.lorebook ? 'world_set' : ''}`} title={t('persona_lore_button_title')} onClick={() => void linkLore()}></div>
                  <div className="menu_button fa-solid fa-image" title={t('Change Persona Image')} onClick={() => void changeImage()}></div>
                  <div className="menu_button fa-solid fa-clone" title={t('Duplicate Persona')} onClick={() => void duplicate()}></div>
                  <div className="menu_button fa-solid fa-skull red_button" title={t('Delete Persona')} onClick={() => void remove()}></div>
                </div>
                <label className="flex1 height100p">
                  <select
                    id="persona-management-dropdown"
                    className="text_pole"
                    value="default"
                    onChange={e => {
                      if (e.target.value === 'lore') void linkLore();
                    }}
                  >
                    <option value="default" disabled>
                      {t('More...')}
                    </option>
                    <option value="lore">{t('Link to Persona Lorebook')}</option>
                  </select>
                </label>
              </div>
              <h4 className="flex-container alignItemsBaseline">
                <span>{t('Persona Description')}</span>
              </h4>
              <Description persona={current} />
              <div className="persona_management_description_position_container">
                <select id="persona_description_position" value={current.position ?? 0} onChange={e => updatePersona(current.avatar, { position: Number(e.target.value) })}>
                  <option value={9}>{t('None (disabled)')}</option>
                  <option value={0}>{t('In Story String / Prompt Manager')}</option>
                  <option value={2}>{t("Top of Author's Note")}</option>
                  <option value={3}>{t("Bottom of Author's Note")}</option>
                  <option value={4}>{t('In-chat @ Depth')}</option>
                </select>
                {current.position === 4 ? (
                  <div id="persona_depth_position_settings" className="flex-container">
                    <div className="flex1">
                      <label htmlFor="persona_depth_value">{t('Depth:')}</label>
                      <input id="persona_depth_value" className="text_pole" type="number" min={0} max={9999} step={1} value={current.depth ?? 2} onChange={e => updatePersona(current.avatar, { depth: Number(e.target.value) })} />
                    </div>
                    <div className="flex1">
                      <label htmlFor="persona_depth_role">{t('Role:')}</label>
                      <select id="persona_depth_role" className="text_pole" value={current.role ?? 0} onChange={e => updatePersona(current.avatar, { role: Number(e.target.value) })}>
                        <option value={0}>{t('System')}</option>
                        <option value={1}>{t('User')}</option>
                        <option value={2}>{t('Assistant')}</option>
                      </select>
                    </div>
                  </div>
                ) : null}
              </div>
              <h4>{t('Connections')}</h4>
              <div id="persona_connections_buttons" className="flex-container">
                <div id="lock_persona_default" className={`menu_button menu_button_icon ${pu.default_persona === current.avatar ? 'toggleEnabled' : ''}`} title={t('Click to select this as default persona for the new chats. Click again to remove it.')} onClick={toggleDefault}>
                  <i className="icon fa-solid fa-crown fa-fw"></i>
                  <div>{t('Default')}</div>
                </div>
                <div id="lock_persona_to_char" className={`menu_button menu_button_icon ${lockedChar ? 'toggleEnabled' : ''} ${charAvatar ? '' : 'disabled'}`} title={t('Click to lock your selected persona to the current character. Click again to remove the lock.')} onClick={toggleCharLock}>
                  <i className={`icon fa-solid ${lockedChar ? 'fa-lock' : 'fa-unlock'} fa-fw`}></i>
                  <div>{t('Character')}</div>
                </div>
                <div id="lock_user_name" className={`menu_button menu_button_icon ${lockedChat ? 'toggleEnabled' : ''} ${session ? '' : 'disabled'}`} title={t('Click to lock your selected persona to the current chat. Click again to remove the lock.')} onClick={toggleChatLock}>
                  <i className={`icon fa-solid ${lockedChat ? 'fa-lock' : 'fa-unlock'} fa-fw`}></i>
                  <div>{t('Chat')}</div>
                </div>
              </div>
              <div id="persona_connections_list" className="text_muted m-b-1 avatars_inline avatars_multiline scroll-reset-container expander">
                {connected.map(c => (
                  <div key={c.avatar} className="avatar" title={c.name}>
                    <img src={api.avatarUrl(c.avatar)} alt={c.name} />
                  </div>
                ))}
              </div>
            </div>
          ) : null}
          <div className="persona_management_global_settings">
            <h4 className="standoutHeader">{t('Global Settings')}</h4>
            <div className="range-block">
              <label className="checkbox_label">
                <input
                  type="checkbox"
                  checked={!!pu.persona_show_notifications}
                  onChange={e => {
                    pu.persona_show_notifications = e.target.checked;
                    void saveSettings({ powerUser: pu });
                  }}
                />
                <span>{t('Show notifications on switching personas')}</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
