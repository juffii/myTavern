/**
 * Persona management drawer (#PersonaManagement) in ST's layout: persona list (search / sort / grid)
 * on the left; the current persona's controls, description, position, connections (default /
 * character / chat locks) and global settings on the right.
 */
import { useEffect, useMemo, useState } from 'react';
import type { Persona } from '@core/st/types';
import { TokenCount } from './token-count';
import { st, powerUser, chatMetadata } from '../st/state';
import { worldNames } from '../st/data';
import { eventSource, event_types } from '../st/bus';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { download, escapeHtml, getFileText, pickFile } from '../st/util';
import { createPersona, deletePersona } from '../st/personas';
import { api } from '../api';
import { currentLanguage, t } from '../i18n';
import { notify, saveSettings, selectPersona, useApp } from '../store';
import { useLocalStorage, useVersion } from './kit';

function updatePersona(avatar: string, patch: Partial<Persona>) {
  const s = st.settings!;
  void saveSettings({ personas: s.personas.map(p => (p.avatar === avatar ? { ...p, ...patch } : p)) }, { reload: true }).then(() => eventSource.emit(event_types.PERSONA_UPDATED, avatar));
}

function Description({ persona }: { persona: Persona }) {
  const [v, setV] = useState(persona.description ?? '');
  useEffect(() => setV(persona.description ?? ''), [persona.avatar, persona.description]);
  const expand = async () => {
    const value = await callGenericPopup(t('Expand the editor'), POPUP_TYPE.INPUT, v, { rows: 20, wide: true });
    if (typeof value === 'string' && value !== (persona.description ?? '')) { setV(value); updatePersona(persona.avatar, { description: value }); }
  };
  return (
    <>
      <h4 className="flex-container alignItemsBaseline">
        <span>{t('Persona Description')}</span>
        <i className="editor_maximize fa-solid fa-maximize right_menu_button" data-for="persona_description" title={t('Expand the editor')} onClick={() => void expand()}></i>
      </h4>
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
          <span>{t('Tokens persona description', 'Tokens')}</span>: <span id="persona_description_token_count"><TokenCount text={v} /></span>
        </div>
      </div>
    </>
  );
}

/** ST's user stats popup (Usage Stats). */
async function showStats() {
  const stats = await api.stats();
  const language = currentLanguage() || undefined;
  const unit = (n: number, u: string) => new Intl.NumberFormat(language, { style: 'unit', unit: u, unitDisplay: 'long' }).format(n);
  // ST humanizeGenTime: days, hours, minutes, then seconds
  let left = Math.floor(stats.total_gen_time / 1000);
  const parts = [[86400, 'day'], [3600, 'hour'], [60, 'minute']].flatMap(([size, u]) => {
    const n = Math.floor(left / (size as number)); left %= size as number;
    return n ? [unit(n, u as string)] : [];
  });
  const chatTime = [...parts, unit(left, 'second')].join(' ');
  // ST: how long ago the first chat was, roughly
  let since = t('Never');
  if (stats.date_first_chat) {
    const days = (Date.now() - stats.date_first_chat) / 86400000;
    const [n, u] = days >= 365 ? [days / 365, 'year'] : days >= 30 ? [days / 30, 'month'] : days >= 1 ? [days, 'day'] : [days * 24, 'hour'];
    since = new Intl.RelativeTimeFormat(language, { numeric: 'auto' }).format(-Math.round(n), u as Intl.RelativeTimeFormatUnit);
  }
  const block = (name: string, value: string | number) => `<div class="rm_stat_block"><div class="rm_stat_name">${escapeHtml(name)}:</div><div class="rm_stat_value">${escapeHtml(String(value))}</div></div>`;
  const html = `<h3>${escapeHtml(t('${0} Stats').replace('${0}', t('User')))}</h3>`
    + block(t('Chatting Since'), since) + block(t('Chat Time'), chatTime)
    + block(t('User Messages'), stats.user_msg_count) + block(t('Character Messages'), stats.non_user_msg_count)
    + block(t('User Words'), stats.user_word_count) + block(t('Character Words'), stats.non_user_word_count)
    + block(t('Swipes'), stats.total_swipe_count);
  await callGenericPopup(html, POPUP_TYPE.TEXT);
}

const PAGE_SIZES = [5, 10, 25, 50, 100, 250, 500, 1000];

/** ST's paginationjs bar (range, « < > », page size) as the persona list shows it. */
function Pagination({ total, page, pageSize, setPage, setPageSize }: { total: number; page: number; pageSize: number; setPage: (page: number) => void; setPageSize: (size: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const first = page <= 0, last = page >= pages - 1;
  const link = (className: string, title: string, text: string, target: number, disabled: boolean) => (
    <li className={`${className} ${disabled ? 'disabled' : ''}`} title={t(title)} onClick={() => !disabled && setPage(target)}><a>{text}</a></li>
  );
  return (
    <div className="paginationjs">
      <div className="paginationjs-nav J-paginationjs-nav">{total ? `${page * pageSize + 1}-${Math.min(total, (page + 1) * pageSize)} .. ${total}` : '0-0 .. 0'}</div>
      <div className="paginationjs-pages">
        <ul>
          {link('paginationjs-first', 'First page', '«', 0, first)}
          {link('paginationjs-prev', 'Previous page', '<', page - 1, first)}
          {link('paginationjs-next', 'Next page', '>', page + 1, last)}
          {link('paginationjs-last', 'Last page', '»', pages - 1, last)}
        </ul>
      </div>
      <div className="paginationjs-size-changer">
        <select value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(0); }}>
          {PAGE_SIZES.map(n => <option key={n} value={n}>{n} {t('/ page')}</option>)}
        </select>
      </div>
    </div>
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
  const [pageSize, setPageSize] = useLocalStorage('mytavern:personaPageSize', 5);
  const [page, setPage] = useState(0);
  const s = st.settings;
  const list = useMemo(() => {
    const all = [...(s?.personas ?? [])];
    const q = query.trim().toLowerCase();
    const filtered = q ? all.filter(p => p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q)) : all;
    return filtered.sort((a, b) => (sort === 'desc' ? b.name.localeCompare(a.name) : a.name.localeCompare(b.name)));
  }, [s?.personas, query, sort]);
  // ST navigateToAvatar: show the page of the current persona
  const currentIndex = list.findIndex(p => p.avatar === s?.personaAvatar);
  useEffect(() => { if (currentIndex >= 0) setPage(Math.floor(currentIndex / pageSize)); }, [s?.personaAvatar, pageSize]);
  if (!s) return null;
  const current = s.personas.find(p => p.avatar === s.personaAvatar) ?? null;
  const pu = powerUser();

  const pages = Math.max(1, Math.ceil(list.length / pageSize));
  const currentPage = Math.min(page, pages - 1);
  const shown = list.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const create = async () => {
    const name = await callGenericPopup(t('Enter a name for this persona:'), POPUP_TYPE.INPUT, '');
    if (!name || typeof name !== 'string') return;
    const avatar = await createPersona(name, {});
    await selectPersona(avatar);
  };
  const rename = async () => {
    if (!current) return;
    const name = await callGenericPopup(t('Enter a name for this persona:'), POPUP_TYPE.INPUT, current.name);
    if (name && typeof name === 'string' && name !== current.name) {
      const oldName = current.name;
      updatePersona(current.avatar, { name });
      void eventSource.emit(event_types.PERSONA_RENAMED, { avatarId: current.avatar, oldName, newName: name });
    }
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
    const blob = await fetch(api.userAvatarUrl(current.avatar, true)).then(r => r.blob());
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
    // one persona per character unless several are allowed (then a popup picks one when a chat opens)
    const others = pu.persona_allow_multi_connections ? s.personas : s.personas.map(p => (p.avatar === current.avatar ? p : { ...p, connections: (p.connections ?? []).filter(c => !(c.type === 'character' && c.id === charAvatar)) }));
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
          <div className="menu_button menu_button_icon user_stats_button" title={t('Click for stats!')} onClick={() => void showStats().catch(err => notify('error', (err as Error).message))}>
            <i className="fa-solid fa-ranking-star"></i>
            <span>{t('Usage Stats')}</span>
          </div>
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
            <div id="create_dummy_persona" className="menu_button menu_button_icon" title={t('Create a dummy persona')} onClick={() => void create()}>
              <i className="fa-solid fa-person-circle-question fa-fw"></i>
              <div>{t('Create')}</div>
            </div>
            <input id="persona_search_bar" className="text_pole width100p flex1 margin0" type="search" placeholder={t('Search...')} value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
            <select id="persona_sort_order" className="margin0" value={sort} onChange={e => setSort(e.target.value)}>
              <option value="asc">A-Z</option>
              <option value="desc">Z-A</option>
            </select>
            <div id="persona_pagination_container" className="flex1">
              <Pagination total={list.length} page={currentPage} pageSize={pageSize} setPage={setPage} setPageSize={setPageSize} />
            </div>
            <i id="persona_grid_toggle" className="fa-solid fa-table-cells-large menu_button" title={t('Toggle grid view')} onClick={() => setGrid(!grid)}></i>
          </div>
          <div id="user_avatar_block" className={grid ? 'gridView' : ''}>
            {shown.map(p => (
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
                <div id="lock_persona_to_char" className={`menu_button menu_button_icon ${lockedChar ? 'toggleEnabled' : ''}`} title={t('Click to lock your selected persona to the current character. Click again to remove the lock.')} onClick={toggleCharLock}>
                  <i className={`icon fa-solid ${lockedChar ? 'fa-lock' : 'fa-unlock'} fa-fw`}></i>
                  <div>{t('Character')}</div>
                </div>
                <div id="lock_user_name" className={`menu_button menu_button_icon ${lockedChat ? 'toggleEnabled' : ''}`} title={t('Click to lock your selected persona to the current chat. Click again to remove the lock.')} onClick={toggleChatLock}>
                  <i className={`icon fa-solid ${lockedChat ? 'fa-lock' : 'fa-unlock'} fa-fw`}></i>
                  <div>{t('Chat')}</div>
                </div>
              </div>
              <div id="persona_connections_list" className="text_muted m-b-1 avatars_inline avatars_multiline scroll-reset-container expander">
                {connected.length ? connected.map(c => (
                  <div key={c.avatar} className="avatar" title={c.name}>
                    <img src={api.avatarUrl(c.avatar)} alt={c.name} />
                  </div>
                )) : t('[No character connections. Click one of the buttons above to connect this persona.]')}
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
            <div className="range-block">
              <label className="checkbox_label" title={t('When multiple personas are connected to a character, a popup will appear to select which one to use')}>
                <input type="checkbox" checked={!!pu.persona_allow_multi_connections} onChange={e => { pu.persona_allow_multi_connections = e.target.checked; void saveSettings({ powerUser: pu }); }} />
                <span>{t('Allow multiple persona connections per character')}</span>
              </label>
            </div>
            <div className="range-block">
              <label className="checkbox_label" title={t('Whenever a persona is selected, it will be locked to the current chat and automatically selected when the chat is opened.')}>
                <input type="checkbox" checked={!!pu.persona_auto_lock} onChange={e => { pu.persona_auto_lock = e.target.checked; void saveSettings({ powerUser: pu }); }} />
                <span>{t('Auto-lock a chosen persona to the chat')}</span>
              </label>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
