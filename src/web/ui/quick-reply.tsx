import { useEffect, useRef, useState, type ReactNode } from 'react';
import { addQuickReply, normalizeQuickReplySet, parseQuickReplyText, type QuickReply, type QuickReplySet, type SetLink } from '@core/quick-reply';
import { st, chatMetadata } from '../st/state';
import { qrSets, qrSettings, loadQuickReplySets, saveQuickReplySet, saveQuickReplyConfig, renameQuickReplySet, deleteQuickReplySet, subscribeQuickReplies, executeQuickReply, transferQuickReplyBetweenSets } from '../st/quick-reply';
import { callGenericPopup, POPUP_TYPE, POPUP_RESULT } from '../st/popup';
import { download, pickFile } from '../st/util';
import { notify } from '../store';
import { Checkbox, InlineDrawer, Modal, TextInput, TextArea, useVersion, useLocalStorage } from './kit';
import { QuickReplyDebugger } from './quick-reply-debug';
import { QuickReplyScriptEditor } from './quick-reply-script';
import { t } from '../i18n';

function Action({ title, icon, id, disabled = false, onClick }: { title: string; icon: string; id?: string; disabled?: boolean; onClick: () => void }) {
  return <button type="button" id={id} title={title} aria-label={title} disabled={disabled} className={`menu_button menu_button_icon fa-solid ${icon}`} onClick={onClick} />;
}

function SortHandle({ index, count, move }: { index: number; count: number; move: (from: number, to: number) => void }) {
  return <div className="drag-handle ui-sortable-handle" role="button" tabIndex={0} title={t('Drag to reorder, or use the up and down arrow keys')} aria-label={t('Order')} draggable
    onDragStart={e => {
      e.dataTransfer.setData('text/x-quick-reply-index', String(index));
      e.dataTransfer.setData('text/x-quick-reply-list', e.currentTarget.closest('#qr--set-qrList, .qr--setList, #qr--ctxEditor')?.id ?? '');
      e.dataTransfer.effectAllowed = 'move';
    }}
    onKeyDown={e => {
      const to = e.key === 'ArrowUp' ? index - 1 : e.key === 'ArrowDown' ? index + 1 : -1;
      if (to >= 0 && to < count) { e.preventDefault(); move(index, to); }
    }}>☰</div>;
}

const reordered = <T,>(list: T[], from: number, to: number): T[] => {
  const next = [...list];
  if (from >= 0 && from < list.length && to >= 0 && to < list.length) next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
};

function DropRow({ children, index, move, className, ...props }: { children: ReactNode; index: number; move: (from: number, to: number) => void; className: string; 'data-qr-id'?: number }) {
  return <div {...props} className={className} onDragOver={e => { if (e.dataTransfer.types.includes('text/x-quick-reply-index')) e.preventDefault(); }}
    onDrop={e => {
      e.preventDefault();
      const scope = e.currentTarget.closest('#qr--set-qrList, .qr--setList, #qr--ctxEditor')?.id;
      if (e.dataTransfer.getData('text/x-quick-reply-list') !== scope) return;
      const from = e.dataTransfer.getData('text/x-quick-reply-index'); if (/^\d+$/.test(from)) move(Number(from), index);
    }}>{children}</div>;
}

const AUTO_FLAGS: Array<[string, string]> = [
  ['preventAutoExecute', 'Prevent auto-execute when triggered by another QR'], ['executeOnStartup', 'Execute on startup'], ['executeOnUser', 'Execute on user message'],
  ['executeOnAi', 'Execute on AI message'], ['executeOnChatChange', 'Execute on chat change'], ['executeOnNewChat', 'Execute on new chat'],
  ['executeBeforeGeneration', 'Execute before generation'],
];

function ReplyEditor({ set, reply, save, onClose }: { set: QuickReplySet; reply: QuickReply; save: (qr: QuickReply) => Promise<void>; onClose: () => void }) {
  const [draft, setDraft] = useState(() => structuredClone(reply));
  const [busy, setBusy] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [executeShortcut, setExecuteShortcut] = useLocalStorage('qr--executeShortcut', true);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const patch = (key: string, value: unknown) => setDraft(old => ({ ...old, [key]: value }));
  return <Modal title={t`${set.name}: ${reply.label || t('Quick Reply')}`} wide onClose={() => { if (!busy) onClose(); }} footer={<>
    <button type="button" className="menu_button" disabled={busy || executing} onClick={async () => {
      setBusy(true);
      try { await save(draft); onClose(); } catch (err) { notify('error', (err as Error).message); } finally { setBusy(false); }
    }}>{t('Save')}</button>
    <button type="button" className="menu_button" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
  </>}>
    <fieldset disabled={busy} className="mt-qr-fieldset">
      <div id="qr--modalEditor" className="flex-container mt-qr-editor">
        <div id="qr--main" className="flex1 flex-container flexFlowColumn">
          <label>{t('Label')}<input className="text_pole" value={draft.label} onChange={e => patch('label', e.target.value)} /></label>
          <label>{t('Title')}<input className="text_pole" value={draft.title ?? ''} onChange={e => patch('title', e.target.value)} /></label>
          <label>{t('Icon (Font Awesome)')}<input className="text_pole" placeholder="fa-star" value={draft.icon ?? ''} onChange={e => patch('icon', e.target.value)} /></label>
          <Checkbox label={t('Show label with icon')} checked={!!draft.showLabel} onChange={v => patch('showLabel', v)} />
          <QuickReplyScriptEditor value={draft.message} onChange={value => patch('message', value)} textarea={textarea} readOnly={executing} executeShortcut={!!executeShortcut} setExecuteShortcut={setExecuteShortcut} />
        </div>
        <div id="qr--qrOptions" className="flex1">
          <Checkbox label={t('Invisible (auto-execute only)')} checked={!!draft.isHidden} onChange={v => patch('isHidden', v)} />
          <hr /><b>{t('Auto-Execute')}</b>
          <div id="qr--autoExec">{AUTO_FLAGS.map(([key, label]) => <Checkbox key={key} label={t(label)} checked={!!draft[key]} onChange={v => patch(key, v)} />)}</div>
          <label>{t('Automation ID')}<input className="text_pole" value={draft.automationId ?? ''} onChange={e => patch('automationId', e.target.value)} /></label>
          <hr /><b>{t('Context Menu')}</b>
          <div id="qr--ctxEditor">{(draft.contextList ?? []).map((link, i) => <DropRow className="qr--ctxItem" key={i} index={i} move={(from, to) => patch('contextList', reordered(draft.contextList ?? [], from, to))}>
            <SortHandle index={i} count={draft.contextList!.length} move={(from, to) => patch('contextList', reordered(draft.contextList ?? [], from, to))} />
            <select className="text_pole flex1" aria-label={t('Context set')} value={link.set} onChange={e => patch('contextList', draft.contextList!.map((x, n) => n === i ? { ...x, set: e.target.value } : x))}>
              {!qrSets.some(s => s.name === link.set) && <option value={link.set}>{t`${link.set} (not found)`}</option>}
              {qrSets.map(s => <option key={s.name}>{s.name}</option>)}
            </select>
            <Checkbox label={t('Chaining')} checked={!!link.isChained} onChange={v => patch('contextList', draft.contextList!.map((x, n) => n === i ? { ...x, isChained: v } : x))} />
            <Action title={t('Remove context set')} icon="fa-trash-can" onClick={() => patch('contextList', draft.contextList!.filter((_x, n) => n !== i))} />
          </DropRow>)}</div>
          <Action title={t('Add context set')} icon="fa-plus" disabled={!qrSets.length} onClick={() => patch('contextList', [...(draft.contextList ?? []), { set: qrSets[0].name, isChained: false }])} />
        </div>
      </div>
    </fieldset>
    <QuickReplyDebugger set={set} draft={draft} textarea={textarea} onRunningChange={setExecuting} executeShortcut={!!executeShortcut} />
  </Modal>;
}

function ReplyTransfer({ set, reply, onClose }: { set: QuickReplySet; reply: QuickReply; onClose: () => void }) {
  const [target, setTarget] = useState(qrSets.find(s => s.name !== set.name)?.name ?? set.name);
  const [copy, setCopy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    setBusy(true); setError('');
    try { await transferQuickReplyBetweenSets(set.name, target, reply.id, copy); onClose(); }
    catch (err) { setError((err as Error).message); }
    finally { setBusy(false); }
  };
  return <Modal title={t('Transfer Quick Reply')} onClose={() => { if (!busy) onClose(); }} footer={<>
    <button type="button" className="menu_button" disabled={busy || !target || (!copy && target === set.name)} onClick={() => void submit()}>{copy ? t('Copy') : t('Move')}</button>
    <button type="button" className="menu_button" disabled={busy} onClick={onClose}>{t('Cancel')}</button>
  </>}>
    <div className="qr--transferModal">
      <p>{t`${set.name}: ${reply.label || reply.id}`}</p>
      <label htmlFor="qr--transferSelect">{t('Target set')}</label><select id="qr--transferSelect" className="qr--transferSelect text_pole" value={target} disabled={busy} onChange={e => setTarget(e.target.value)}>
        {qrSets.map(s => <option key={s.name}>{s.name}</option>)}
      </select>
      <Checkbox label={t('Copy to the target set (keep the original)')} checked={copy} onChange={v => { if (!busy) setCopy(v); }} />
      {error && <div role="alert">{error}</div>}
    </div>
  </Modal>;
}

export function QuickReplySettingsPanel() {
  useVersion();
  const [, rerender] = useState(0);
  const [selected, setSelected] = useState('');
  const [editing, setEditing] = useState<{ set: string; id: number } | null>(null);
  const [transferring, setTransferring] = useState<{ set: string; id: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const working = useRef(false);
  const [error, setError] = useState('');
  useEffect(() => subscribeQuickReplies(() => rerender(v => v + 1)), []);
  useEffect(() => {
    const edit = (event: Event) => { const detail = (event as CustomEvent).detail; setSelected(detail.set); setEditing(detail); };
    window.addEventListener('mytavern:edit-quick-reply', edit);
    return () => window.removeEventListener('mytavern:edit-quick-reply', edit);
  }, []);
  const set = qrSets.find(s => s.name === selected) ?? qrSets[0];
  const q = qrSettings();
  const run = async (action: () => Promise<unknown>) => {
    if (working.current) return;
    working.current = true; setBusy(true); setError('');
    try { await action(); } catch (err) { setError((err as Error).message); notify('error', (err as Error).message); }
    finally { working.current = false; setBusy(false); rerender(v => v + 1); }
  };
  const editSet = async (change: (draft: QuickReplySet) => void) => {
    if (!set) return;
    const previous = structuredClone(set);
    const draft = structuredClone(set); change(draft);
    Object.assign(set, draft);
    try { await saveQuickReplySet(draft); }
    catch (err) { Object.assign(set, previous); throw err; }
  };
  const namePrompt = async (title: string, initial = '') => {
    const name = await callGenericPopup(title, POPUP_TYPE.INPUT, initial);
    return typeof name === 'string' ? name.trim() : '';
  };
  const create = (duplicate = false) => void run(async () => {
    const name = await namePrompt(duplicate ? t('Duplicate set: new name') : t('New set name'), duplicate ? t`${set?.name ?? ''} copy` : '');
    if (!name) return;
    const draft = duplicate && set ? { ...structuredClone(set), name } : normalizeQuickReplySet({ name, qrList: [] });
    await saveQuickReplySet(draft, true); setSelected(name);
  });
  const importSet = () => void run(async () => {
    const [file] = await pickFile('.json'); if (!file) return;
    const draft = normalizeQuickReplySet(JSON.parse(await file.text()), file.name.replace(/\.json$/i, ''));
    if (qrSets.some(s => s.name.toLowerCase() === draft.name.toLowerCase())) {
      const name = await namePrompt(t('A set with this name exists; enter a new name'), t`${draft.name} imported`);
      if (!name) return; draft.name = name;
    }
    await saveQuickReplySet(draft, true); setSelected(draft.name);
  });
  const insertReplies = (data: Partial<QuickReply>[], beforeId?: number) => editSet(draft => {
    for (const props of data) {
      const added = addQuickReply(draft, props);
      if (beforeId !== undefined) {
        const index = draft.qrList.findIndex(qr => qr.id === beforeId);
        if (index < 0) throw new Error(t('The paste position no longer exists'));
        draft.qrList.pop(); draft.qrList.splice(index, 0, added);
      }
    }
  });
  const pasteReply = (beforeId?: number) => void run(async () => {
    if (!navigator.clipboard?.readText) throw new Error(t('The browser can\'t read the clipboard; import JSON instead'));
    const text = await navigator.clipboard.readText();
    await insertReplies([parseQuickReplyText(text)], beforeId);
  });
  const copyReply = (qr: QuickReply, cut = false) => void run(async () => {
    if (!navigator.clipboard?.writeText) throw new Error(t('The browser can\'t write to the clipboard; export JSON instead'));
    await navigator.clipboard.writeText(JSON.stringify(qr));
    if (cut) await editSet(draft => { draft.qrList = draft.qrList.filter(item => item.id !== qr.id); });
    else notify('success', t('Quick reply copied to the clipboard'));
  });
  const importReplies = () => void run(async () => {
    const files = await pickFile('.json', true); if (!files.length) return;
    const data = await Promise.all(files.map(async file => parseQuickReplyText(await file.text(), false)));
    await insertReplies(data);
  });
  const scopeList = (scope: 'global' | 'chat' | 'character', title: string) => {
    const avatar = st.character?.avatar;
    const config = scope === 'global' ? q.config : scope === 'chat' ? chatMetadata().quickReply : avatar ? q.characterConfigs[avatar] : undefined;
    const links: SetLink[] = config?.setList ?? [];
    const disabled = busy || (scope !== 'global' && !st.session);
    const update = (next: SetLink[]) => void run(async () => {
      if (scope === 'global') q.config.setList = next;
      else if (scope === 'chat') chatMetadata().quickReply = { ...(config ?? {}), setList: next };
      else if (avatar) q.characterConfigs[avatar] = { ...(config ?? {}), setList: next };
      await saveQuickReplyConfig();
    });
    const move = (from: number, to: number) => { if (!disabled) update(reordered(links, from, to)); };
    const unused = qrSets.find(s => !links.some(l => l.set === s.name));
    return <div id={`qr--${scope}`}>
      <div className="qr--head"><div className="qr--title">{title}</div><div className="qr--actions">
        <Action id={`qr--${scope}-setListAdd`} title={t`Add ${title}`} icon="fa-plus" disabled={disabled || !unused} onClick={() => { if (unused) update([...links, { set: unused.name, isVisible: true }]); }} />
      </div></div>
      <div id={`qr--${scope}-setList`} className="qr--setList">{links.map((link, i) => <DropRow className="qr--item" key={`${link.set}:${i}`} index={i} move={move}>
        <SortHandle index={i} count={links.length} move={move} />
        <select className="qr--set text_pole" aria-label={`${title} ${i + 1}`} disabled={disabled} value={link.set} onChange={e => update(links.map((l, n) => n === i ? { ...l, set: e.target.value } : l))}>
          {!qrSets.some(s => s.name === link.set) && <option value={link.set}>{t`${link.set} (not found)`}</option>}
          {qrSets.map(s => <option key={s.name} disabled={s.name !== link.set && links.some(l => l.set === s.name)}>{s.name}</option>)}
        </select>
        <label className="qr--visible" title={t('Only controls whether the buttons show; auto-execute still works')}><input type="checkbox" checked={link.isVisible !== false} disabled={disabled} onChange={e => update(links.map((l, n) => n === i ? { ...l, isVisible: e.target.checked } : l))} />{t('Buttons')}</label>
        <Action title={t('Edit set')} icon="fa-pencil" disabled={disabled} onClick={() => setSelected(link.set)} />
        <Action title={t('Remove this set')} icon="fa-trash-can" disabled={disabled} onClick={() => update(links.filter((_l, n) => n !== i))} />
      </DropRow>)}</div>
      {scope !== 'global' && !st.session && <small className="mt-faint">{t('Open a chat to set this.')}</small>}
    </div>;
  };
  const editorSet = editing && qrSets.find(s => s.name === editing.set);
  const editorReply = editorSet && editorSet.qrList.find(qr => qr.id === editing?.id);
  const transferSet = transferring && qrSets.find(s => s.name === transferring.set);
  const transferReply = transferSet && transferSet.qrList.find(qr => qr.id === transferring?.id);
  const moveReply = (from: number, to: number) => { if (!busy) void run(() => editSet(draft => { draft.qrList = reordered(draft.qrList, from, to); })); };
  return <div id="qr--settings"><InlineDrawer title={t('Quick Reply')}>
    <div className="mt-qr-panel" aria-busy={busy}>
      {error && <div role="alert" className="mt-hint">{error}</div>}
      <fieldset disabled={busy} className="mt-qr-fieldset">
        <Checkbox id="qr--isEnabled" label={t('Enable Quick Replies')} checked={q.isEnabled} onChange={v => void run(async () => { q.isEnabled = v; await saveQuickReplyConfig(); })} />
        <Checkbox id="qr--isCombined" label={t('Combine Quick Replies')} checked={q.isCombined} onChange={v => void run(async () => { q.isCombined = v; await saveQuickReplyConfig(); })} />
        <Checkbox id="qr--showPopoutButton" label={t('Show Popout Button (on Desktop)')} checked={q.showPopoutButton} onChange={v => void run(async () => { q.showPopoutButton = v; await saveQuickReplyConfig(); })} />
        <hr />{scopeList('global', t('Global Quick Reply Sets'))}<hr />{scopeList('chat', t('Chat Quick Reply Sets'))}<hr />{scopeList('character', t('Character Quick Reply Sets (Private)'))}<hr />
        <div id="qr--editor">
          <div className="qr--head"><div className="qr--title">{t('Edit Quick Replies')}</div><div className="qr--actions">
            <select id="qr--set" className="text_pole" aria-label={t('Edit set')} value={set?.name ?? ''} onChange={e => setSelected(e.target.value)}>{!qrSets.length && <option value="">{t('No sets')}</option>}{qrSets.map(s => <option key={s.name}>{s.name}</option>)}</select>
            <Action id="qr--set-rename" title={t('Rename set')} icon="fa-pencil" disabled={!set} onClick={() => void run(async () => { const name = await namePrompt(t('Rename set'), set.name); if (name) { await renameQuickReplySet(set.name, name); setSelected(name); } })} />
            <Action id="qr--set-new" title={t('New set')} icon="fa-plus" onClick={() => create()} />
            <Action id="qr--set-import" title={t('Import set')} icon="fa-file-import" onClick={importSet} />
            <Action id="qr--set-export" title={t('Export set')} icon="fa-file-export" disabled={!set} onClick={() => download(JSON.stringify(set, null, 4), `${set.name}.json`, 'application/json')} />
            <Action id="qr--set-duplicate" title={t('Duplicate set')} icon="fa-paste" disabled={!set} onClick={() => create(true)} />
            <Action id="qr--set-delete" title={t('Delete set')} icon="fa-trash-can redWarningBG" disabled={!set} onClick={() => void run(async () => { if (await callGenericPopup(t`Delete the set "${set.name}"?`, POPUP_TYPE.CONFIRM) === POPUP_RESULT.AFFIRMATIVE) await deleteQuickReplySet(set.name); })} />
          </div></div>
          {set && <>
            <div id="qr--set-settings">
              <Checkbox id="qr--disableSend" label={t('Disable Send (Insert Into Input Field)')} checked={set.disableSend} onChange={v => void run(() => editSet(draft => { draft.disableSend = v; }))} />
              <Checkbox id="qr--placeBeforeInput" label={t('Place Quick Reply Before Input')} checked={set.placeBeforeInput} onChange={v => void run(() => editSet(draft => { draft.placeBeforeInput = v; }))} />
              <div id="qr--injectInputContainer"><Checkbox id="qr--injectInput" label={<>{t('Inject user input automatically')} ({t('if disabled, use the')} <code>{'{{input}}'}</code> {t('macro for manual injection')})</>} checked={set.injectInput} onChange={v => void run(() => editSet(draft => { draft.injectInput = v; }))} /></div>
              <div className="flex-container alignItemsCenter">
                <label className="flex1">{t('Color')}<TextInput value={set.color} onCommit={v => void run(() => editSet(draft => { draft.color = v || 'transparent'; }))} /></label>
                <button id="qr--colorClear" type="button" className="menu_button" onClick={() => void run(() => editSet(draft => { draft.color = 'transparent'; }))}>{t('Clear')}</button>
              </div>
              <div id="qr--onlyBorderColorContainer"><Checkbox id="qr--onlyBorderColor" label={t('Only use color as border accent')} checked={set.onlyBorderColor} onChange={v => void run(() => editSet(draft => { draft.onlyBorderColor = v; }))} /></div>
            </div>
            <div id="qr--set-qrList" className="qr--qrList"><div className="qr--set-qrListContents">{set.qrList.map((qr, i) => <DropRow className="qr--set-item" data-qr-id={qr.id} key={qr.id} index={i} move={moveReply}>
              <div className="qr--content">
                <SortHandle index={i} count={set.qrList.length} move={moveReply} />
                <div className="qr--set-itemLabelContainer"><i className={`qr--set-itemIcon ${qr.icon ? `fa-solid ${qr.icon}` : ''}`} /><TextInput className="qr--set-itemLabel" value={qr.label} onCommit={v => void run(() => editSet(draft => { draft.qrList[i].label = v; }))} /></div>
                <Action title={t`Edit ${qr.label || qr.id}`} icon="fa-pencil" onClick={() => setEditing({ set: set.name, id: qr.id })} />
                <TextArea className="qr--set-itemMessage" rows={2} value={qr.message} onCommit={v => void run(() => editSet(draft => { draft.qrList[i].message = v; }))} />
                <div className="qr--actions">
                  <Action title={t`Execute ${qr.label || qr.id}`} icon="fa-play" onClick={() => void run(() => executeQuickReply(set, qr, {}, { isRun: true }))} />
                  <Action title={t`Duplicate ${qr.label || qr.id}`} icon="fa-copy" onClick={() => void run(() => editSet(draft => { const added = addQuickReply(draft, structuredClone(qr)); draft.qrList.pop(); draft.qrList.splice(i + 1, 0, added); }))} />
                  <Action title={t`Transfer ${qr.label || qr.id}`} icon="fa-truck-arrow-right" onClick={() => setTransferring({ set: set.name, id: qr.id })} />
                  <Action title={t`Copy to clipboard: ${qr.label || qr.id}`} icon="fa-clipboard" onClick={() => copyReply(qr)} />
                  <Action title={t`Cut ${qr.label || qr.id}`} icon="fa-cut" onClick={() => copyReply(qr, true)} />
                  <Action title={t`Paste before ${qr.label || qr.id}`} icon="fa-paste" onClick={() => pasteReply(qr.id)} />
                  <Action title={t`Export ${qr.label || qr.id}`} icon="fa-file-export" onClick={() => download(JSON.stringify(qr, null, 4), `${qr.label || qr.id}.qr.json`, 'application/json')} />
                  <Action title={t`Delete ${qr.label || qr.id}`} icon="fa-trash-can" onClick={() => void run(async () => { if (await callGenericPopup(t`Delete the quick reply "${qr.label || qr.id}"?`, POPUP_TYPE.CONFIRM) === POPUP_RESULT.AFFIRMATIVE) await editSet(draft => { draft.qrList.splice(i, 1); }); })} />
                </div>
              </div>
            </DropRow>)}</div></div>
            <div className="qr--set-qrListActions">
              <Action id="qr--set-add" title={t('Add quick reply')} icon="fa-plus" onClick={() => void run(async () => { let id = 0; await editSet(draft => { id = addQuickReply(draft).id; }); setEditing({ set: set.name, id }); })} />
              <Action id="qr--set-paste" title={t('Paste quick reply from clipboard')} icon="fa-paste" onClick={() => pasteReply()} />
              <Action id="qr--set-importQr" title={t('Import quick reply')} icon="fa-file-import" onClick={importReplies} />
            </div>
          </>}
        </div>
        <button type="button" aria-label={t('Reload')} className="menu_button menu_button_icon" onClick={() => void run(loadQuickReplySets)}><i className="fa-solid fa-rotate" />{t('Reload')}</button>
      </fieldset>
    </div>
  </InlineDrawer>
    {editorSet && editorReply && <ReplyEditor key={`${editorSet.name}:${editorReply.id}`} set={editorSet} reply={editorReply} onClose={() => setEditing(null)} save={async qr => {
      const draft = structuredClone(editorSet); const index = draft.qrList.findIndex(x => x.id === qr.id); draft.qrList[index] = qr; await saveQuickReplySet(draft);
    }} />}
    {transferSet && transferReply && <ReplyTransfer key={`${transferSet.name}:${transferReply.id}`} set={transferSet} reply={transferReply} onClose={() => setTransferring(null)} />}
  </div>;
}
