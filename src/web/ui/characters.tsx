/**
 * Right drawer (#right-nav-panel) in ST's layout: hotswaps, the selected character's name and token
 * counts, the character list (create / import / sort / search / tag filter / grid) and the
 * character create/edit form with ST's More... menu, tags, creator's notes, description and first
 * message, plus the Advanced Definitions panel, alternate greetings and the lorebook link popup.
 */
import { accountStorage } from '../st/account-storage';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { TokenCount, useTokenCounts } from './token-count';
import type { Character, CharacterSummary } from '@core/st/types';
import { api } from '../api';
import { t } from '../i18n';
import { st, powerUser, chatMetadata, name1 } from '../st/state';
import { saveCharacterDebounced, worldNames } from '../st/data';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { escapeHtml, pickFile, download } from '../st/util';
import { setCurrentCharLorebooks } from '../st/lorebook-binding';
import { importEmbeddedWorld, offerEmbeddedImports } from '../st/embedded';
import { createPersona } from '../st/personas';
import { importFromExternalUrl } from '../st/st-compat';
import { useApp, selectCharacter, refreshCharacters, closeChat, notify, saveSettings, refreshSession } from '../store';
import { Modal, Select2, useLocalStorage, useVersion } from './kit';
import { openDrawerById } from './shell';
import { ASSISTANT_KEY, DEFAULT_ASSISTANT, welcomeAssistant } from './welcome';
import { GroupList, GroupEditor, createGroup } from './groups';
import { eventSource, event_types } from '../st/bus';
import { entityTags, setEntityTags } from '../st/tags';

const NEW = '__new__';

type Sort = { label: string; fn: (a: CharacterSummary, b: CharacterSummary) => number };
const SORTS: Record<string, Sort> = {
  'name-asc': { label: 'A-Z', fn: (a, b) => a.name.localeCompare(b.name) },
  'name-desc': { label: 'Z-A', fn: (a, b) => b.name.localeCompare(a.name) },
  newest: { label: 'Newest', fn: (a, b) => (b.date_added ?? 0) - (a.date_added ?? 0) },
  oldest: { label: 'Oldest', fn: (a, b) => (a.date_added ?? 0) - (b.date_added ?? 0) },
  fav: { label: 'Favorites', fn: (a, b) => Number(b.fav) - Number(a.fav) || a.name.localeCompare(b.name) },
  recent: { label: 'Recent', fn: (a, b) => (b.dateLastChat ?? 0) - (a.dateLastChat ?? 0) },
  'chats-desc': { label: 'Most chats', fn: (a, b) => (b.chatCount ?? 0) - (a.chatCount ?? 0) },
  'chats-asc': { label: 'Least chats', fn: (a, b) => (a.chatCount ?? 0) - (b.chatCount ?? 0) },
  'size-desc': { label: 'Most tokens', fn: (a, b) => (b.data_size ?? 0) - (a.data_size ?? 0) },
  'size-asc': { label: 'Least tokens', fn: (a, b) => (a.data_size ?? 0) - (b.data_size ?? 0) },
  random: { label: 'Random', fn: () => Math.random() - 0.5 },
};

async function importCharacters(): Promise<void> {
  const files = await pickFile('.json,image/png,.yaml,.yml,.charx,.byaf', true);
  for (const f of files) {
    try {
      const r = await api.importCharacter(f, f.name, name1());
      notify('success', t('Character Created: ${0}').replace('${0}', r.name));
      await offerEmbeddedImports(r);
    } catch (err) {
      notify('error', `${f.name}: ${(err as Error).message}`);
    }
  }
  await refreshCharacters();
}

/** ST's #external_import_button: links or IDs, one per line, each imported as a card or lorebook (templates/importCharacters.html). */
async function importFromUrls(): Promise<void> {
  const source = (text: string, example: string, more = '') => `<li><span>${text}</span><br><span>${t('char_import_example', 'Example:')}</span> <tt>${escapeHtml(example)}</tt>${more}</li>`;
  const html = `<h3>${t('Import Characters')}</h3>
<h4>${t('Enter the URL of the content to import')}</h4>
<div class="sources_list justifyLeft">
  <span>${t('Supported sources:')}</span><br>
  <ul class="marginTop5 li-padding-bot5">
    ${source(t('char_import_1', 'Chub Character (Direct Link or ID)'), 'Anonymous/example-character')}
    ${source(t('char_import_2', 'Chub Lorebook (Direct Link or ID)'), 'lorebooks/bartleby/example-lorebook')}
    ${source(t('char_import_3', 'JanitorAI Character (Direct Link or UUID)'), 'ddd1498a-a370-4136-b138-a8cd9461fdfe_character-aqua-the-useless-goddess')}
    ${source(t('char_import_4', 'Pygmalion.chat Character (Direct Link or UUID)'), 'a7ca95a1-0c88-4e23-91b3-149db1e78ab9')}
    ${source(t('char_import_5', 'AICharacterCards.com Character (Direct Link or ID)'), 'AICC/aicharcards/the-game-master')}
    ${source(t('Direct link to a PNG or JSON character card, or a JSON lorebook, on any site'), 'https://files.catbox.moe/notarealfile.png')}
    ${source(t('char_import_8', 'RisuRealm Character (Direct Link)'), 'https://realm.risuai.net/character/3ca54c71-6efe-46a2-b9d0-4f62df23d712')}
    ${source(t('char_import_10', 'Perchance Character (Direct Link or UUID + .gz)'), 'https://perchance.org/ai-character-chat?data=Loreena~cb3a1b531477378db7cad0148ba62d71.gz', `<br><span>${t('char_import_example', 'Example:')}</span> <tt>Loreena~cb3a1b531477378db7cad0148ba62d71.gz</tt>`)}
  </ul>
</div>
<small><span>${t('Supports importing multiple characters.')}</span> <span>${t('Write each URL or ID into a new line.')}</span></small>`;
  const input = await callGenericPopup(html, POPUP_TYPE.INPUT, '', { allowVerticalScrolling: true, wider: true, okButton: t('popup-button-import', 'Import'), rows: 4 });
  if (!input) return;
  for (const url of String(input).split('\n').map(x => x.trim()).filter(Boolean)) await importFromExternalUrl(url);
}

const useCharTokens =(d: Character['data'] | undefined, name = '') => {
  const depth = String((d?.extensions?.depth_prompt as any)?.prompt ?? '');
  const [permanent, other] = useTokenCounts(d ? [
    { text: [name, d.description, d.personality, d.scenario, depth].join('\n') },
    { text: [d.first_mes, d.mes_example, d.system_prompt, d.post_history_instructions].join('\n') },
  ] : []);
  return { permanent: permanent ?? '—', total: permanent === undefined || other === undefined ? '—' : permanent + other };
};

// ---- list ----------------------------------------------------------------------------------------------

function CharacterBlock({ c, active, assistant, onOpen }: { c: CharacterSummary; active: boolean; assistant: boolean; onOpen: () => void }) {
  const pu = powerUser();
  const aux = (pu.aux_field === 'creator' ? c.creator : c.version) || '';
  return (
    <div className={`character_select entity_block flex-container wide100p alignitemsflexstart ${c.fav ? 'is_fav' : ''} ${active ? 'mt-active' : ''}`} tabIndex={0} onClick={onOpen}>
      <div className="avatar" title={`[Character] ${c.name}\nFile: ${c.avatar}`}>
        <img src={api.avatarUrl(c.avatar)} alt={c.name} loading="lazy" />
      </div>
      <div className="flex-container wide100pLess70px character_select_container">
        <div className="wide100p character_name_block">
          <span className="ch_name" title={`[Character] ${c.name}`}>
            {c.name}
          </span>
          {assistant ? (
            <small className="ch_assistant" title={t('This character will be used as a welcome page assistant.')}>
              <i className="fa-solid fa-sm fa-user-graduate"></i>
            </small>
          ) : null}
          {aux ? <small className="ch_additional_info character_version">{aux}</small> : null}
          {pu.show_card_avatar_urls ? <small className="ch_additional_info ch_avatar_url">{c.avatar}</small> : null}
        </div>
        <i className="ch_fav_icon fa-solid fa-star" style={{ display: 'none' }}></i>
        {c.creator_notes ? <div className="ch_description">{c.creator_notes}</div> : null}
        <div className="tags tags_inline">
          {entityTags(c.avatar).map(tag => (
            <span key={tag} className="tag">
              <span className="tag_name">{tag}</span>
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function CharacterList() {
  const characters = useApp(s => s.characters);
  const open = useApp(s => s.session?.character.avatar);
  useVersion();
  const [query, setQuery] = useState('');
  const [sort, setSort] = useLocalStorage('mytavern:charSort', 'name-asc');
  const [showSearch, setShowSearch] = useLocalStorage('mytavern:charSearchBar', true);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [favOnly, setFavOnly] = useState(false);
  const pu = powerUser();
  const assistant = welcomeAssistant();
  const allTags = [...new Set(characters.flatMap(c => entityTags(c.avatar)))].sort((a, b) => a.localeCompare(b));
  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    let filtered = q ? characters.filter(c => c.name.toLowerCase().includes(q) || entityTags(c.avatar).some(x => x.toLowerCase().includes(q)) || c.creator_notes?.toLowerCase().includes(q)) : characters;
    if (favOnly) filtered = filtered.filter(c => c.fav);
    if (tagFilter.length) filtered = filtered.filter(c => tagFilter.every(x => entityTags(c.avatar).includes(x)));
    return [...filtered].sort((SORTS[sort] ?? SORTS['name-asc']).fn);
  }, [characters, query, sort, favOnly, tagFilter, JSON.stringify(st.settings?.tagMap)]);
  const toggleGrid = () => {
    pu.charListGrid = !pu.charListGrid;
    document.body.classList.toggle('charListGrid', !!pu.charListGrid);
    void saveSettings({ powerUser: pu });
  };
  useEffect(() => {
    document.body.classList.toggle('charListGrid', !!pu.charListGrid);
  }, [pu.charListGrid]);
  return (
    <div id="rm_characters_block" className="right_menu" style={{ display: 'flex' }}>
      <div id="charListFixedTop">
        <div id="rm_button_bar">
          <div id="rm_button_create" title={t('Create New Character')} className="menu_button fa-solid fa-user-plus" onClick={() => useApp.setState({ editing: NEW })}></div>
          <button type="button" id="rm_button_group_chats" title={t('Create New Group')} aria-label="Create New Group" className="menu_button fa-solid fa-users" onClick={() => void createGroup()} />
          <div id="character_import_button" title={t('Import Character from File')} className="menu_button fa-solid fa-file-import" onClick={() => void importCharacters()}></div>
          <div id="external_import_button" title={t('Import content from external URL')} className="menu_button fa-solid fa-cloud-arrow-down" onClick={() => void importFromUrls()}></div>
          <div id="rm_buttons_container"></div>
          <select id="character_sort_order" className="flex1 text_pole textarea_compact" title={t('Characters sorting order')} value={sort} onChange={e => setSort(e.target.value)}>
            {Object.entries(SORTS).map(([k, v]) => (
              <option key={k} value={k}>
                {t(v.label)}
              </option>
            ))}
          </select>
          <div id="rm_button_search" className="right_menu_button fa-fw fa-solid fa-search" title={t('Toggle search bar')} onClick={() => setShowSearch(!showSearch)}></div>
        </div>
        <div id="form_character_search_form" style={{ display: showSearch ? '' : 'none' }}>
          <input id="character_search_bar" className="text_pole textarea_compact width100p" type="search" placeholder={t('Search...')} value={query} onChange={e => setQuery(e.target.value)} />
        </div>
        <div className="rm_tag_controls">
          <div className="tags rm_tag_filter">
            <span className={`tag actionable clearAllFilters ${favOnly || tagFilter.length ? '' : 'displayNone'}`} title={t('Clear all filters')} onClick={() => (setFavOnly(false), setTagFilter([]))}>
              <span className="tag_name fa-solid fa-xmark"></span>
            </span>
            <span className={`tag actionable ${favOnly ? 'selected' : ''}`} title={t('Show only favorites')} onClick={() => setFavOnly(!favOnly)}>
              <span className="tag_name fa-solid fa-star"></span>
            </span>
            {allTags.map(tag => (
              <span key={tag} className={`tag ${tagFilter.includes(tag) ? 'selected' : ''}`} onClick={() => setTagFilter(tagFilter.includes(tag) ? tagFilter.filter(x => x !== tag) : [...tagFilter, tag])}>
                <span className="tag_name">{tag}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
      <div id="rm_print_characters_pagination">
        <i id="charListGridToggle" className="fa-solid fa-table-cells-large menu_button" title={t('Toggle character grid view')} onClick={toggleGrid}></i>
        <div className="paginationjs-nav">
          {list.length} / {characters.length}
        </div>
      </div>
      <div id="rm_print_characters_block" className="flexFlowColumn">
        <GroupList query={query} favoritesOnly={favOnly} />
        {list.map(c => (
          <CharacterBlock key={c.avatar} c={c} active={c.avatar === open} assistant={c.avatar === assistant} onOpen={() => void selectCharacter(c.avatar).then(() => useApp.setState({ editing: c.avatar }))} />
        ))}
      </div>
    </div>
  );
}

// ---- popups ------------------------------------------------------------------------------------------

function WorldLink({ character, onClose }: { character: Character; onClose: () => void }) {
  const file = character.avatar.replace(/\.[^.]+$/, '');
  const [primary, setPrimary] = useState<string>((character.data.extensions?.world as string) ?? '');
  const [extra, setExtra] = useState<string[]>(st.settings?.charLore.find(x => x.name === file)?.extraBooks ?? []);
  const save = async () => {
    try {
      await setCurrentCharLorebooks({ primary: primary || null, additional: extra });
      onClose();
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  return (
    <Modal title="" onClose={onClose} footer={<div className="menu_button" onClick={() => void save()}>{t('Save')}</div>}>
      <div className="character_world range-block flexFlowColumn flex-container">
        <div className="range-block-title">
          <h3>
            <span>{t('Select a World Info file for')}</span> <span className="character_name">{character.name}</span>:
          </h3>
        </div>
        <h4>{t('Primary Lorebook')}</h4>
        <div className="range-block-counter justifyLeft flex-container flexFlowColumn margin-bot-10px">
          <span>{t('A selected World Info will be bound to this character as its own Lorebook.')}</span>
          <span>{t('When generating an AI reply, it will be combined with the entries from a global World Info selector.')}</span>
          <span>{t('Exporting a character would also export the selected Lorebook file embedded in the JSON data.')}</span>
        </div>
        <div className="range-block-range wide100p">
          <select className="character_world_info_selector wide100p" value={primary} onChange={e => setPrimary(e.target.value)}>
            <option value="">--- None ---</option>
            {worldNames.map(n => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </div>
        <div className="range-block-title">
          <h4>
            <span>{t('Additional Lorebooks')}</span>
          </h4>
        </div>
        <div className="range-block-counter justifyLeft flex-container flexFlowColumn margin-bot-10px">
          <span>{t('Associate one or more auxillary Lorebooks with this character.')}</span>
          <br />
          <span>{t("NOTE: These choices are optional and won't be preserved on character export!")}</span>
        </div>
        <div className="range-block-range wide100p">
          <Select2 className="character_extra_world_info_selector" value={extra} options={worldNames.map(n => ({ value: n, label: n }))} onChange={setExtra} />
        </div>
      </div>
    </Modal>
  );
}

function ChatLoreLink({ onClose }: { onClose: () => void }) {
  const md = chatMetadata();
  const [value, setValue] = useState<string>(String(md.world_info ?? ''));
  const save = async () => {
    if (value) md.world_info = value;
    else delete md.world_info;
    st.session?.touch();
    await refreshSession();
    onClose();
  };
  return (
    <Modal title="" onClose={onClose} footer={<div className="menu_button" onClick={() => void save()}>{t('Save')}</div>}>
      <div className="range-block flexFlowColumn flex-container">
        <h4>
          <span>{t('Chat Lorebook for')}</span> <span className="chat_name">{st.session?.file}</span>
        </h4>
        <div className="range-block-counter justifyLeft flex-container flexFlowColumn margin-bot-10px">
          <span>{t('chat_world_template_txt', 'A selected World Info will be bound to this chat. When generating an AI reply, it will be combined with the entries from global and character lorebooks.')}</span>
        </div>
        <select className="text_pole wide100p" value={value} onChange={e => setValue(e.target.value)}>
          <option value="">--- None ---</option>
          {worldNames.map(n => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </div>
    </Modal>
  );
}

function AlternateGreetings({ list, onChange, onClose }: { list: string[]; onChange: (v: string[]) => void; onClose: () => void }) {
  const [items, setItems] = useState<string[]>([...list]);
  const set = (next: string[]) => {
    setItems(next);
    onChange(next);
  };
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= items.length) return;
    const next = [...items];
    [next[i], next[j]] = [next[j], next[i]];
    set(next);
  };
  return (
    <Modal title="" wide onClose={onClose}>
      <div className="alternate_grettings flexFlowColumn flex-container">
        <div className="title_restorable">
          <h3>
            <span className="mdhotkey_location">{t('Alternate Greetings')}</span>
          </h3>
          <div className="menu_button menu_button_icon add_alternate_greeting" onClick={() => set([...items, ''])}>
            <i className="fa-solid fa-plus"></i>
            <span>{t('Add')}</span>
          </div>
        </div>
        <small className="justifyLeft">{t('Alternate_Greetings_desc')}</small>
        <hr />
        <div className="alternate_greetings_list flexFlowColumn flex-container wide100p">
          {!items.length ? (
            <strong className="alternate_grettings_hint margin-bot-10px">
              <span>{t('alternate_greetings_hint_1', 'Click the')}</span> <i className="fa-solid fa-plus"></i> <span>{t('alternate_greetings_hint_2', 'button to get started!')}</span>
            </strong>
          ) : null}
          {items.map((g, i) => (
            <div key={i} className="alternate_greeting">
              <details open>
                <summary>
                  <div className="title_restorable gap5px">
                    <div className="flex-container alignItemsCenter">
                      <strong>
                        <span>{t('Alternate Greeting #')}</span>
                        <span className="greeting_index">{i + 1}</span>
                      </strong>
                    </div>
                    <span className="expander"></span>
                    <div className="menu_button menu_button_icon move_up_alternate_greeting" title={t('Move up')} onClick={() => move(i, -1)}>
                      <i className="fa-solid fa-chevron-up"></i>
                    </div>
                    <div className="menu_button menu_button_icon move_down_alternate_greeting" title={t('Move down')} onClick={() => move(i, 1)}>
                      <i className="fa-solid fa-chevron-down"></i>
                    </div>
                    <div className="menu_button menu_button_icon delete_alternate_greeting" onClick={() => set(items.filter((_, j) => j !== i))}>
                      <i className="fa-solid fa-trash-alt"></i>
                      <span>{t('Delete')}</span>
                    </div>
                  </div>
                </summary>
                <textarea className="text_pole textarea_compact alternate_greeting_text mdHotkeys" rows={12} placeholder={t('(This will be the first message from the character that starts every chat)')} value={g} onChange={e => setItems(items.map((x, j) => (j === i ? e.target.value : x)))} onBlur={() => onChange(items)} />
              </details>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  );
}

/** Field textarea that commits on blur, with ST's token counter under it. */
function DefArea({ id, value, onCommit, rows = 4, placeholder, counter = true, className = 'text_pole' }: { id: string; value: string; onCommit: (v: string) => void; rows?: number; placeholder?: string; counter?: boolean; className?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return (
    <>
      <textarea id={id} className={className} rows={rows} placeholder={placeholder} autoComplete="off" value={v} onChange={e => setV(e.target.value)} onBlur={() => v !== value && onCommit(v)} />
      {counter ? (
        <div className="extension_token_counter">
          <span>{t('extension_token_counter', 'Tokens:')}</span> <span><TokenCount text={v} /></span>
        </div>
      ) : null}
    </>
  );
}

function Collapsible({ title, children }: { title: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="inline-drawer">
      <div className="inline-drawer-header mt-click-header" onClick={() => setOpen(!open)}>
        <h4>{title}</h4>
        <div className={`inline-drawer-icon fa-solid ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`}></div>
      </div>
      {open ? (
        <div className="inline-drawer-content" style={{ display: 'block' }}>
          {children}
        </div>
      ) : null}
    </div>
  );
}

/** ST #character_popup (Advanced Definitions). */
function AdvancedDefinitions({ name, d, set, onClose }: { name: string; d: Character['data']; set: (patch: Partial<Character['data']>) => void; onClose: () => void }) {
  const depth = ((d.extensions?.depth_prompt as any) ?? { prompt: '', depth: 4, role: 'system' }) as { prompt: string; depth: number; role: string };
  const setDepth = (patch: Partial<typeof depth>) => set({ extensions: { ...d.extensions, depth_prompt: { ...depth, ...patch } } as any });
  return createPortal(
    <div id="character_popup" className="flex-container flexFlowColumn flexNoGap" style={{ display: 'flex' }}>
      <div id="character_popup_text">
        <h3 id="character_popup-button-h3" className="margin0">
          {name}
        </h3>{' '}
        <span>- {t('Advanced Definitions')}</span>
      </div>
      <hr className="margin-bot-10px" />
      <div id="character_cross" className="fa-solid fa-circle-xmark" onClick={onClose}></div>
      <Collapsible
        title={
          <>
            <span>{t('Prompt Overrides')}</span> <small>{t('(For Chat Completion and Instruct Mode)')}</small>
          </>
        }
      >
        <small>{t('Insert {{original}} into either box to include the respective default prompt from system settings.')}</small>
        <div>
          <h4 className="flex-container alignItemsBaseline">
            <span>{t('Main Prompt')}</span>
          </h4>
          <DefArea id="system_prompt_textarea" rows={3} placeholder={t('Any contents here will replace the default Main Prompt used for this character. (v2 spec: system_prompt)')} value={d.system_prompt ?? ''} onCommit={v => set({ system_prompt: v })} />
        </div>
        <div>
          <h4 className="flex-container alignItemsBaseline">
            <span>{t('Post-History Instructions')}</span>
          </h4>
          <DefArea id="post_history_instructions_textarea" rows={3} placeholder={t('Any contents here will replace the default Post-History Instructions used for this character. (v2 spec: post_history_instructions)')} value={d.post_history_instructions ?? ''} onCommit={v => set({ post_history_instructions: v })} />
        </div>
      </Collapsible>
      <hr />
      <Collapsible
        title={
          <>
            <span>{t("Creator's Metadata")}</span> <small>{t('(Not sent with the AI Prompt)')}</small>
          </>
        }
      >
        <small>{t('Everything here is optional')}</small>
        <div className="flex-container flexnowrap">
          <div className="flex1">
            <h4>{t('Created by')}</h4>
            <DefArea id="creator_textarea" rows={2} counter={false} placeholder={t("(Botmaker's name / Contact Info)")} value={d.creator ?? ''} onCommit={v => set({ creator: v })} />
          </div>
          <div className="flex1">
            <h4>{t('Character Version')}</h4>
            <DefArea id="character_version_textarea" rows={2} counter={false} placeholder={t('(If you want to track character versions)')} value={d.character_version ?? ''} onCommit={v => set({ character_version: v })} />
          </div>
        </div>
        <div className="flex-container flexnowrap">
          <div className="flex1">
            <h4 className="flex-container alignItemsBaseline">
              <span>{t("Creator's Notes")}</span>
            </h4>
            <DefArea id="creator_notes_textarea" counter={false} placeholder={t('(Describe the bot, give use tips, or list the chat models it has been tested on. This will be displayed in the character list.)')} value={d.creator_notes ?? ''} onCommit={v => set({ creator_notes: v })} />
          </div>
          <div className="flex1">
            <h4 className="flex-container alignItemsBaseline">
              <span>{t('Tags to Embed')}</span>
            </h4>
            <DefArea id="tags_textarea" counter={false} placeholder={t('(Write a comma-separated list of tags)')} value={(d.tags ?? []).join(', ')} onCommit={v => set({ tags: v.split(',').map(x => x.trim()).filter(Boolean) })} />
          </div>
        </div>
      </Collapsible>
      <hr />
      <div id="personality_div">
        <h4 className="flex-container alignItemsBaseline">
          <span>{t('Personality summary')}</span>
        </h4>
        <DefArea id="personality_textarea" placeholder={t('(A brief description of the personality)')} value={d.personality ?? ''} onCommit={v => set({ personality: v })} />
      </div>
      <div id="scenario_div">
        <h4 className="flex-container alignItemsBaseline">
          <span>{t('Scenario')}</span>
        </h4>
        <DefArea id="scenario_pole" placeholder={t('(Circumstances and context of the interaction)')} value={d.scenario ?? ''} onCommit={v => set({ scenario: v })} />
      </div>
      <div id="depth_prompt_div" className="flex-container">
        <div className="flex1">
          <h4 className="flex-container alignItemsBaseline">
            <span>{t("Character's Note")}</span>
          </h4>
          <DefArea id="depth_prompt_prompt" rows={5} counter={false} placeholder={t('(Text to be inserted in-chat @ designated depth and role)')} value={depth.prompt ?? ''} onCommit={v => setDepth({ prompt: v })} />
        </div>
        <div>
          <h4>
            <span>{t('@ Depth')}</span>
          </h4>
          <input id="depth_prompt_depth" className="text_pole textarea_compact m-t-0" type="number" min={0} max={9999} value={depth.depth ?? 4} onChange={e => setDepth({ depth: Number(e.target.value) })} />
          <h4>
            <span>{t('Role')}</span>
          </h4>
          <select id="depth_prompt_role" className="text_pole textarea_compact m-t-0" value={depth.role ?? 'system'} onChange={e => setDepth({ role: e.target.value })}>
            <option value="system">{t('System')}</option>
            <option value="user">{t('User')}</option>
            <option value="assistant">{t('Assistant')}</option>
          </select>
          <div className="extension_token_counter">
            <span>{t('extension_token_counter', 'Tokens:')}</span> <span><TokenCount text={depth.prompt ?? ''} /></span>
          </div>
        </div>
      </div>
      <div id="talkativeness_div">
        <h4>
          <span>{t('Talkativeness')}</span>
        </h4>
        <h5>
          <span>{t('How often the character speaks in')}</span>&nbsp;<span className="warning">{t('group chats!')}</span>
        </h5>
        <input id="talkativeness_slider" type="range" min={0} max={1} step={0.05} value={Number(d.extensions?.talkativeness ?? 0.5)} onChange={e => set({ extensions: { ...d.extensions, talkativeness: Number(e.target.value) } as any })} />
        <div className="slider_hint">
          <span>{t('Shy')}</span>
          <span>{t('Normal')}</span>
          <span>{t('Chatty')}</span>
        </div>
      </div>
      <hr />
      <div id="mes_example_div" className="flex-container flexFlowColumn">
        <div>
          <h4 className="flex-container alignItemsBaseline">
            <span className="mdhotkey_location">{t('Examples of dialogue')}</span>
          </h4>
          <h5>
            <span>{t("Important to set the character's writing style.")}</span>
          </h5>
        </div>
        <DefArea id="mes_example_textarea" className="flexGrow mdHotkeys" rows={6} placeholder={t('(Examples of chat dialog. Begin each example with START on a new line.)')} value={d.mes_example ?? ''} onCommit={v => set({ mes_example: v })} />
      </div>
      <div id="character_popup_ok" className="menu_button" onClick={onClose}>
        {t('Save')}
      </div>
    </div>,
    document.body,
  );
}

// ---- editor ------------------------------------------------------------------------------------------

function emptyCharacter(): Character {
  return {
    avatar: '',
    name: '',
    data: { name: '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '', character_version: '', extensions: { talkativeness: 0.5, fav: false, world: '', depth_prompt: { prompt: '', depth: 4, role: 'system' } } as any },
  };
}

function TagEditor({ tags, onChange }: { tags: string[]; onChange: (v: string[]) => void }) {
  const [input, setInput] = useState('');
  const add = () => {
    const v = input.trim();
    if (v && !tags.includes(v)) onChange([...tags, v]);
    setInput('');
  };
  return (
    <div id="tags_div">
      <div className="tag_controls">
        <input id="tagInput" className="text_pole textarea_compact tag_input wide100p margin0" placeholder={t('Search / Create tags')} value={input} onChange={e => setInput(e.target.value)} onKeyDown={e => e.key === 'Enter' && (e.preventDefault(), add())} onBlur={add} />
      </div>
      <div id="tagList" className="tags">
        {tags.map(tag => (
          <span key={tag} className="tag">
            <span className="tag_name">{tag}</span>
            <i className="fa-solid fa-circle-xmark tag_remove" onClick={() => onChange(tags.filter(x => x !== tag))}></i>
          </span>
        ))}
      </div>
    </div>
  );
}

function CharacterEditor({ avatar }: { avatar: string }) {
  useVersion();
  const creating = avatar === NEW;
  const [draft] = useState<Character>(emptyCharacter);
  const [, force] = useState(0);
  const [modal, setModal] = useState<'world' | 'chatLore' | 'greetings' | 'advanced' | null>(null);
  const [exportOpen, setExportOpen] = useState(false);
  const [newAvatar, setNewAvatar] = useState<File | null>(null);
  const [spoiler, setSpoiler] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const avatarRef = useRef<HTMLInputElement>(null);
  const character = creating ? draft : st.character?.avatar === avatar ? st.character : null;
  if (!character) return null;
  const d = character.data;
  const set = (patch: Partial<typeof d>) => {
    Object.assign(d, patch);
    if (creating) return force(x => x + 1);
    saveCharacterDebounced(character);
    void refreshSession();
  };
  const preview = newAvatar ? URL.createObjectURL(newAvatar) : creating ? '/img/ai4.png' : api.avatarUrl(avatar);
  const pickAvatar = async (input: HTMLInputElement) => {
    const f = input.files?.[0];
    // the same file can be picked again
    input.value = '';
    if (!f) return;
    if (creating) return setNewAvatar(f);
    try {
      await api.replaceCharacterImage(avatar, f);
    } catch (err) {
      notify('error', (err as Error).message, t('Failed to change avatar'));
    }
  };
  const create = async () => {
    if (!character.name.trim()) return notify('error', t('Name is required'));
    d.name = character.name.trim();
    try {
      const r = await api.createCharacter({ ...character, name: d.name }, newAvatar ?? undefined);
      await refreshCharacters();
      await selectCharacter(r.avatar);
      useApp.setState({ editing: r.avatar });
    } catch (err) {
      notify('error', (err as Error).message);
    }
  };
  const toggleFav = () => {
    d.extensions ??= {} as any;
    d.extensions.fav = !d.extensions.fav;
    if (creating) return force(x => x + 1);
    saveCharacterDebounced(character);
    useApp.setState(s => ({ characters: s.characters.map(c => (c.avatar === avatar ? { ...c, fav: !!d.extensions.fav } : c)) }));
  };
  const del = async () => {
    const html = `<h3>${escapeHtml(t('Delete the character?'))}</h3><b><span>${escapeHtml(t('THIS IS PERMANENT!'))}</span><br><br><label for="del_char_checkbox" class="checkbox_label justifyCenter"><input type="checkbox" id="del_char_checkbox" /><small>${escapeHtml(t('Also delete the chat files'))}</small></label></b>`;
    let chats = false;
    const r = await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', {
      onClosing: () => {
        chats = !!(document.getElementById('del_char_checkbox') as HTMLInputElement | null)?.checked;
        return true;
      },
    });
    if (!r) return;
    await closeChat();
    await api.deleteCharacter(avatar, chats);
    useApp.setState({ editing: null });
    await refreshCharacters();
  };
  const duplicate = async () => {
    const html = `<div><h3>${escapeHtml(t('Are you sure you want to duplicate this character?'))}</h3><span>${escapeHtml(t('If you just want to start a new chat with the same character...', 'If you just want to start a new chat with the same character, use "Start new chat" option in the bottom-left options menu.'))}</span><br></div>`;
    if (!(await callGenericPopup(html, POPUP_TYPE.CONFIRM))) return;
    const { avatar: created } = await api.duplicateCharacter(avatar);
    await eventSource.emit(event_types.CHARACTER_DUPLICATED, { oldAvatar: avatar, newAvatar: created });
    await refreshCharacters();
    notify('success', t('Character Duplicated'));
  };
  const exportAs = (format: 'png' | 'json') => {
    setExportOpen(false);
    const a = document.createElement('a');
    a.href = api.characterExportUrl(avatar, format);
    a.download = `${avatar.replace(/\.[^.]+$/, '')}.${format}`;
    a.click();
  };
  const rename = async () => {
    const name = await callGenericPopup(t('New name:'), POPUP_TYPE.INPUT, character.name);
    if (!name || typeof name !== 'string' || name === character.name) return;
    character.name = name;
    set({ name });
    await refreshCharacters();
  };
  const convertToPersona = async () => {
    // asked of the server: the image may have changed in the last minutes
    const blob = await fetch(api.avatarUrl(avatar, true), { cache: 'no-cache' }).then(r => r.blob());
    await createPersona(character.name, { avatar: blob, description: d.description });
    notify('success', t('You can now pick ${0} as a persona in the Persona Management menu.').replace('${0}', character.name), t('Persona Created'));
  };
  const toggleAssistant = () => {
    try {
      if (welcomeAssistant() === avatar) accountStorage.setItem(ASSISTANT_KEY, DEFAULT_ASSISTANT);
      else accountStorage.setItem(ASSISTANT_KEY, avatar);
    } catch {
      /* storage unavailable */
    }
    useApp.setState(s => ({ version: s.version + 1 }));
  };
  const onMore = (v: string) => {
    if (v === 'world') setModal('world');
    else if (v === 'importLore') void importEmbeddedWorld(character, false);
    else if (v === 'persona') void convertToPersona();
    else if (v === 'rename') void rename();
    else if (v === 'assistant') toggleAssistant();
  };
  const hasWorld = !!d.extensions?.world || !!st.settings?.charLore.find(x => x.name === avatar.replace(/\.[^.]+$/, ''))?.extraBooks.length;
  const hasChatLore = !!st.session && !!chatMetadata().world_info;
  const connected = (st.settings?.personas ?? []).filter(p => (p.connections ?? []).some(c => c.type === 'character' && c.id === avatar));
  return (
    <div id="rm_ch_create_block" className="right_menu flex-container flexFlowColumn" style={{ display: 'flex' }}>
      <form id="mt_form_create" onSubmit={e => e.preventDefault()}>
        <div id="avatar-and-name-block">
          <div id="name_div" style={{ display: creating ? '' : 'none' }}>
            <input
              id="character_name_pole"
              className="text_pole"
              placeholder={t('Name this character')}
              autoComplete="off"
              value={character.name}
              onChange={e => {
                character.name = e.target.value;
                d.name = e.target.value;
                force(x => x + 1);
              }}
            />
            <div className="extension_token_counter">
              <span>{t('extension_token_counter', 'Tokens:')}</span> <span><TokenCount text={character.name} /></span>
            </div>
          </div>
          <div className="flex-container flexFlowColumn expander flexNoGap">
            <div id="avatar_div" className="avatar_div buttons_block alignitemsflexstart justifySpaceBetween flexnowrap">
              <label id="avatar_div_div" className="add_avatar avatar" title={t('Click to select a new avatar for this character')}>
                <img id="avatar_load_preview" src={preview} alt="avatar" />
                <input hidden type="file" ref={avatarRef} accept="image/*" onChange={e => void pickAvatar(e.target)} />
              </label>
              <div className="flex-container" id="avatar_controls">
                <div className="form_create_bottom_buttons_block buttons_block">
                  <div id="rm_button_back" className="menu_button fa-solid fa-left-long" onClick={() => useApp.setState({ editing: null })}></div>
                  <div id="favorite_button" className={`menu_button fa-solid fa-star ${d.extensions?.fav ? 'fav_on' : ''}`} title={t('Add to Favorites')} onClick={toggleFav}></div>
                  <div id="advanced_div" className="menu_button fa-solid fa-book" title={t('Advanced Definitions')} onClick={() => setModal('advanced')}></div>
                  {!creating ? (
                    <>
                      <div id="world_button" className={`menu_button fa-solid fa-globe ${hasWorld ? 'world_set' : ''}`} title={t('Link to World Info')} onClick={() => setModal('world')}></div>
                      <div className={`chat_lorebook_button menu_button fa-solid fa-passport ${hasChatLore ? 'world_set' : ''} ${st.session ? '' : 'disabled'}`} title={t('Chat Lore')} onClick={() => st.session && setModal('chatLore')}></div>
                      <div id="char_connections_button" className="menu_button fa-solid fa-face-smile" title={`${t('Connected Personas')}${connected.length ? `: ${connected.map(p => p.name).join(', ')}` : ''}`} onClick={() => openDrawerById('PersonaManagement')}></div>
                      <div style={{ position: 'relative' }}>
                        <div id="export_button" className="menu_button fa-solid fa-file-export" title={t('Export and Download')} onClick={() => setExportOpen(!exportOpen)}></div>
                        {exportOpen ? (
                          <div id="export_format_popup" className="list-group mt-export-popup">
                            <div className="export_format list-group-item" onClick={() => exportAs('png')}>
                              PNG
                            </div>
                            <div className="export_format list-group-item" onClick={() => exportAs('json')}>
                              JSON
                            </div>
                          </div>
                        ) : null}
                      </div>
                      <div id="dupe_button" className="menu_button fa-solid fa-clone" title={t('Duplicate Character')} onClick={() => void duplicate()}></div>
                      <div id="delete_button" className="menu_button fa-solid fa-skull red_button" title={t('Delete Character')} onClick={() => void del()}></div>
                    </>
                  ) : (
                    <label id="create_button_label" className="menu_button fa-solid fa-user-check" title={t('Create Character')} onClick={() => void create()}></label>
                  )}
                </div>
                {!creating ? (
                  <label className="flex1 height100p">
                    <select id="char-management-dropdown" className="text_pole" value="default" onChange={e => onMore(e.target.value)}>
                      <option value="default" disabled>
                        {t('More...')}
                      </option>
                      <option value="world">{t('Link to World Info')}</option>
                      <option value="importLore">{t('Import Card Lore')}</option>
                      <option value="persona">{t('Convert to Persona')}</option>
                      <option value="rename">{t('Rename')}</option>
                      <option value="assistant">{t('Set / Unset as Welcome Page Assistant')}</option>
                    </select>
                  </label>
                ) : null}
              </div>
            </div>
            <TagEditor tags={creating ? d.tags ?? [] : entityTags(avatar)} onChange={tags => creating ? set({ tags }) : void setEntityTags(avatar, tags)} />
          </div>
        </div>
        <div id="spoiler_free_desc" className="inline-drawer flex-container flexFlowColumn flexNoGap">
          <div className="inline-drawer-header padding0 gap5px standoutHeader mt-click-header" onClick={() => setNotesOpen(!notesOpen)}>
            <div id="creators_notes_div" className="title_restorable flexGap5 wide100p">
              <span className="flex1">{t("Creator's Notes")}</span>
              <div
                id="spoiler_free_desc_button"
                className={`margin0 menu_button fa-solid ${spoiler ? 'fa-eye-slash' : 'fa-eye'} fa-fw`}
                title={t('Show / Hide Description and First Message')}
                onClick={e => {
                  e.stopPropagation();
                  setSpoiler(!spoiler);
                }}
              ></div>
            </div>
            <div className="flex-container widthFitContent">
              <div className={`inline-drawer-icon fa-solid ${notesOpen ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'} interactable`}></div>
            </div>
          </div>
          {notesOpen ? (
            <div className="inline-drawer-content" style={{ display: 'block' }}>
              {d.creator_notes ? <div id="creator_notes_spoiler" style={{ whiteSpace: 'pre-wrap' }}>{d.creator_notes}</div> : <div id="creator_notes_empty">{t("No Creator's Notes provided.")}</div>}
            </div>
          ) : null}
        </div>
        {spoiler ? (
          <small id="creators_note_desc_hidden">{t('Character details are hidden.')}</small>
        ) : (
          <>
            <div id="descriptionWrapper" className="flex-container flexFlowColumn flex1">
              <div id="description_div" className="title_restorable">
                <div className="flex-container alignitemscenter">
                  <span className="mdhotkey_location">{t('Character Description', 'Description')}</span>
                  <a href="https://docs.sillytavern.app/usage/core-concepts/characterdesign/#character-description" className="notes-link" target="_blank" rel="noreferrer">
                    <span className="fa-solid fa-circle-question note-link-span"></span>
                  </a>
                </div>
              </div>
              <DefArea id="description_textarea" className="mdHotkeys" placeholder={t("Describe your character's physical and mental traits here.")} value={d.description ?? ''} onCommit={v => set({ description: v })} />
            </div>
            <div id="firstMessageWrapper" className="flex-container flexFlowColumn flex1">
              <div id="first_message_div" className="title_restorable">
                <div className="flex-container alignitemscenter flex1">
                  <span className="mdhotkey_location">{t('First message')}</span>
                  <a href="https://docs.sillytavern.app/usage/core-concepts/characterdesign/#first-message" className="notes-link" target="_blank" rel="noreferrer">
                    <span className="fa-solid fa-circle-question note-link-span"></span>
                  </a>
                </div>
                <div className="menu_button menu_button_icon margin0" title={t('Click to set additional greeting messages')} onClick={() => setModal('greetings')}>
                  <span>{t('Alt. Greetings')}</span>
                  {d.alternate_greetings?.length ? <span>({d.alternate_greetings.length})</span> : null}
                </div>
              </div>
              <DefArea id="firstmessage_textarea" className="mdHotkeys" placeholder={t('This will be the first message from the character that starts every chat.')} value={d.first_mes ?? ''} onCommit={v => set({ first_mes: v })} />
            </div>
          </>
        )}
      </form>
      {modal === 'advanced' ? <AdvancedDefinitions name={character.name} d={d} set={set} onClose={() => setModal(null)} /> : null}
      {modal === 'world' ? <WorldLink character={character} onClose={() => setModal(null)} /> : null}
      {modal === 'chatLore' ? <ChatLoreLink onClose={() => setModal(null)} /> : null}
      {modal === 'greetings' ? <AlternateGreetings list={d.alternate_greetings ?? []} onChange={list => set({ alternate_greetings: list })} onClose={() => setModal(null)} /> : null}
    </div>
  );
}

// ---- panel ----------------------------------------------------------------------------------------------

export function CharactersPanel() {
  const editing = useApp(s => s.editing);
  const session = useApp(s => s.session);
  const characters = useApp(s => s.characters);
  useVersion();
  const [infoHidden, setInfoHidden] = useState(false);
  const character = st.character ?? session?.character;
  const showEditor = editing === NEW || (!!editing && character?.avatar === editing);
  const counts = useCharTokens(showEditor && editing !== NEW ? character?.data : undefined, character?.name);
  const tokens = showEditor && character && editing !== NEW ? counts : null;
  const favs = characters.filter(c => c.fav);
  useEffect(() => {
    const block = document.getElementById('avatar-and-name-block');
    if (block) block.style.display = infoHidden ? 'none' : '';
  });
  return (
    <>
      <div id="CharListButtonAndHotSwaps" className="flex-container flexnowrap">
        <div className="flexFlowColumn flex-container">
          <div id="rm_button_panel_pin_div" className="alignitemsflexstart" title={t('Locked = Character Management panel will stay open')}>
            <input type="checkbox" id="rm_button_panel_pin" />
            <label htmlFor="rm_button_panel_pin">
              <div className="fa-solid unchecked fa-unlock right_menu_button"></div>
              <div className="fa-solid checked fa-lock right_menu_button"></div>
            </label>
          </div>
          <div className="right_menu_button fa-solid fa-list-ul" id="rm_button_characters" title={t('Select/Create Characters')} onClick={() => useApp.setState({ editing: null })}></div>
        </div>
        <div id="HotSwapWrapper" className="alignitemscenter flex-container margin0auto wide100p">
          <div className="hotswap avatars_inline scroll-reset-container expander" {...({ no_favs: t('Favorite characters to add them to HotSwaps') } as Record<string, string>)}>
            {favs.map(c => (
              <div key={c.avatar} className="avatar" title={`[Character] ${c.name}\nFile: ${c.avatar}`} onClick={() => void selectCharacter(c.avatar)}>
                <img src={api.avatarUrl(c.avatar)} alt={c.name} />
              </div>
            ))}
          </div>
        </div>
      </div>
      <div id="rm_PinAndTabs">
        <div id="right-nav-panel-tabs">
          <div id="rm_button_selected_ch">
            <h2 className="interactable" onClick={() => character && useApp.setState({ editing: character.avatar })}>
              {editing === NEW ? t('Create New Character') : st.groupId ? st.groups.find(g => g.id === st.groupId)?.name : (character?.name ?? '')}
            </h2>
          </div>
          {tokens ? (
            <div id="result_info" className="flex-container">
              <div id="result_info_text" title={t('Token counts may be inaccurate and provided just for reference.')}>
                <div>
                  <strong id="result_info_total_tokens" title={t('Total tokens')}>
                    {tokens.total}
                  </strong>
                  &nbsp;<span>{t('Tokens')}</span>
                </div>
                <div>
                  <small title={t('Permanent tokens')}>
                    (<span id="result_info_permanent_tokens">{tokens.permanent}</span>&nbsp;<span>{t('Permanent')}</span>)
                  </small>
                </div>
              </div>
              <i title={t('Toggle character info panel')} id="hideCharPanelAvatarButton" className={`fa-solid ${infoHidden ? 'fa-eye-slash' : 'fa-eye'} right_menu_button`} onClick={() => setInfoHidden(!infoHidden)}></i>
            </div>
          ) : null}
        </div>
      </div>
      <div className="scrollableInner">{editing?.startsWith('group:') ? <GroupEditor id={editing.slice(6)} /> : showEditor ? <CharacterEditor key={editing!} avatar={editing!} /> : <CharacterList />}</div>
    </>
  );
}

export { download };
