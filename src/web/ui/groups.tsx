import type { ChatGroup } from '@core/st/types';
import { st } from '../st/state';
import { api } from '../api';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { openGroupChat, refreshGroups, closeChat, useApp, notify } from '../store';
import { useVersion } from './kit';
import { eventSource, event_types } from '../st/bus';

export async function createGroup(): Promise<void> {
  const name = await callGenericPopup('群聊名称', POPUP_TYPE.INPUT, 'New Group');
  if (typeof name !== 'string' || !name.trim()) return;
  try { const group = await api.createGroup({ name: name.trim(), members: [] }); await refreshGroups(); await openGroupChat(group.id); }
  catch (error) { notify('error', (error as Error).message); }
}

function Avatars({ group }: { group: ChatGroup }) {
  return <div className="avatar"><div className="collage">{group.members.slice(0, 4).map(avatar => <img key={avatar} src={api.avatarUrl(avatar)} alt="" />)}</div></div>;
}

export function GroupList({ query = '', favoritesOnly = false }) {
  useVersion();
  return <>{st.groups.filter(g => (!query || g.name.toLowerCase().includes(query.toLowerCase())) && (!favoritesOnly || g.fav)).map(group => <button type="button" key={group.id} className={`group_select character_select ${st.groupId === group.id ? 'mt-selected' : ''}`} data-id={group.id} onClick={() => void openGroupChat(group.id)}>
    <Avatars group={group} /><div className="ch_name flex1">{group.name}<small className="ch_additional_info">{group.members.length} 名成员</small></div><i className="fa-solid fa-users" />
  </button>)}</>;
}

export function GroupEditor({ id }: { id: string }) {
  useVersion(); const group = st.groups.find(g => g.id === id); if (!group) return null;
  const save = async (patch: Partial<ChatGroup>) => {
    try {
      const saved = await api.saveGroup({ ...group, ...patch }); Object.assign(group, saved);
      useApp.setState(s => ({ version: s.version + 1 })); await eventSource.emit(event_types.GROUP_UPDATED, group);
    } catch (error) { notify('error', (error as Error).message); }
  };
  const move = (index: number, delta: number) => { const members = [...group.members]; const to = index + delta; if (to < 0 || to >= members.length) return; [members[index], members[to]] = [members[to], members[index]]; void save({ members }); };
  const disabled = (avatar: string) => group.disabled_members.includes(avatar);
  const remove = async () => {
    if (await callGenericPopup(`删除群聊「${group.name}」及其聊天文件？`, POPUP_TYPE.CONFIRM) !== POPUP_RESULT.AFFIRMATIVE) return;
    try { if (st.groupId === id) await closeChat(); await api.deleteGroup(id); await refreshGroups(); useApp.setState({ editing: null }); }
    catch (error) { notify('error', (error as Error).message); }
  };
  return <div id="rm_group_chats_block" className="right_menu flex-container flexFlowColumn" style={{ display: 'flex' }}>
    <div className="flex-container"><button type="button" id="rm_button_back" className="menu_button fa-solid fa-left-long" aria-label="返回角色列表" onClick={() => useApp.setState({ editing: null })} /><input id="rm_group_chat_name" className="text_pole flex1" aria-label="群聊名称" defaultValue={group.name} key={group.name} onBlur={e => e.target.value.trim() && e.target.value !== group.name && void save({ name: e.target.value.trim() })} /><button type="button" className="menu_button fa-solid fa-trash-can" aria-label="删除群聊" onClick={() => void remove()} /></div>
    <label className="checkbox_label"><input type="checkbox" id="rm_group_fav" checked={!!group.fav} onChange={e => void save({ fav: e.target.checked })} />收藏</label>
    <label>回复顺序<select id="rm_group_activation_strategy" className="text_pole" value={group.activation_strategy} onChange={e => void save({ activation_strategy: Number(e.target.value) })}><option value={0}>自然顺序</option><option value={1}>列表顺序</option><option value={2}>手动</option><option value={3}>轮流随机</option></select></label>
    <label>角色卡处理<select id="rm_group_generation_mode" className="text_pole" value={group.generation_mode} onChange={e => void save({ generation_mode: Number(e.target.value) })}><option value={0}>切换角色卡</option><option value={1}>合并启用的角色卡</option><option value={2}>合并全部角色卡</option></select></label>
    {group.generation_mode !== 0 && <><label>字段前缀<input id="rm_group_generation_mode_join_prefix" className="text_pole" defaultValue={group.generation_mode_join_prefix ?? ''} onBlur={e => void save({ generation_mode_join_prefix: e.target.value })} /></label><label>字段后缀<input id="rm_group_generation_mode_join_suffix" className="text_pole" defaultValue={group.generation_mode_join_suffix ?? ''} onBlur={e => void save({ generation_mode_join_suffix: e.target.value })} /></label></>}
    <label className="checkbox_label"><input type="checkbox" id="rm_group_allow_self_responses" checked={!!group.allow_self_responses} onChange={e => void save({ allow_self_responses: e.target.checked })} />允许角色连续回复</label>
    <h4>群聊成员</h4>
    <div id="rm_group_members">{group.members.map((avatar, index) => { const card = st.characters.find(c => c.avatar === avatar); return <div key={avatar} className={`group_member flex-container alignItemsCenter ${disabled(avatar) ? 'disabled' : ''}`} data-id={avatar} data-chid={st.characters.indexOf(card!)}>
      <div className="avatar"><img src={api.avatarUrl(avatar)} alt="" /></div><span className="flex1">{card?.name ?? avatar}</span>
      <button type="button" data-action={disabled(avatar) ? 'enable' : 'disable'} className={`menu_button fa-solid ${disabled(avatar) ? 'fa-toggle-off' : 'fa-toggle-on'}`} aria-label={`${disabled(avatar) ? '启用' : '禁用'} ${card?.name ?? avatar}`} onClick={() => void save({ disabled_members: disabled(avatar) ? group.disabled_members.filter(a => a !== avatar) : [...group.disabled_members, avatar] })} />
      <button type="button" data-action="talk" className="menu_button fa-solid fa-comment" title="生成此成员的回复" disabled={!!st.session?.groupBusy} onClick={() => void st.session?.generate('normal', { forceChid: st.characters.findIndex(c => c.avatar === avatar) })} />
      <button type="button" data-action="up" className="menu_button fa-solid fa-arrow-up" aria-label="上移成员" disabled={index === 0} onClick={() => move(index, -1)} /><button type="button" data-action="down" className="menu_button fa-solid fa-arrow-down" aria-label="下移成员" disabled={index === group.members.length - 1} onClick={() => move(index, 1)} />
      <button type="button" data-action="remove" className="menu_button fa-solid fa-xmark" aria-label={`移除 ${card?.name ?? avatar}`} onClick={() => void save({ members: group.members.filter(a => a !== avatar), disabled_members: group.disabled_members.filter(a => a !== avatar) })} />
    </div>; })}</div>
    <label>添加成员<select id="rm_group_add_members" className="text_pole" value="" onChange={e => { if (e.target.value) void save({ members: [...group.members, e.target.value] }); }}><option value="">选择角色…</option>{st.characters.filter(c => !group.members.includes(c.avatar)).map(c => <option key={c.avatar} value={c.avatar}>{c.name}</option>)}</select></label>
  </div>;
}
