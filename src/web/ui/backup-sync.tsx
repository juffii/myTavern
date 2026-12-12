/**
 * Backup & sync (User Settings): the backup download and import, and the sync of this user's folder with other
 * myTavern servers and encrypted buckets (src/server/sync). Opened from User Settings, loaded only then: nothing
 * of it is asked for when the page starts.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { Modal } from './kit';
import { t } from '../i18n';
import { notify, persistSettings } from '../store';
import { account } from '../account';
import { callGenericPopup, POPUP_TYPE } from '../st/popup';
import { escapeHtml, pickFile } from '../st/util';
import './backup-sync.css';

interface RunResult {
  time: number; ok: boolean; error?: string; received: number; sent: number; deletedHere: number; deletedThere: number;
  conflicts: number; skipped: number; run?: string; undo?: boolean;
}
interface RemoteView {
  id: string; kind: 'mytavern' | 's3'; name: string; created: number; last?: RunResult; undoable: boolean;
  url?: string; device?: { id: string; name: string };
  endpoint?: string; region?: string; bucket?: string; prefix?: string; pathStyle?: boolean; accessKeyId?: string;
}
interface SyncView {
  device: { id: string; name: string };
  options: { auto: boolean; secrets: boolean; extensions: boolean };
  remotes: RemoteView[];
  peers: Array<{ id: string; name: string; created: number; last?: { time: number; received: number; sent: number; deleted: number } }>;
  running: string | null;
  privateAllowed: boolean;
}

/** A request to the sync routes: the JSON answer, or the server's error thrown. */
async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-cache' });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `${res.status} ${res.statusText}`);
  return data as T;
}

const when = (ms: number) => new Date(ms).toLocaleString();

function Section({ title, children, hint }: { title: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mt-bs-section">
      <h4 className="margin0">{title}</h4>
      {hint ? <small className="mt-hint">{hint}</small> : null}
      {children}
    </div>
  );
}

function Outcome({ r, running }: { r?: RunResult; running: boolean }) {
  if (running) return <small className="mt-bs-outcome"><i className="fa-solid fa-rotate fa-spin"></i> {t('Syncing…')}</small>;
  if (!r) return <small className="mt-bs-outcome mt-faint">{t('Not synced yet')}</small>;
  if (!r.ok) return <small className="mt-bs-outcome mt-err" title={r.error}>{t`Last sync ${when(r.time)} failed: ${r.error ?? ''}`}</small>;
  if (r.undo) return <small className="mt-bs-outcome">{t`Undone at ${when(r.time)}: ${r.received} files restored, ${r.deletedHere} removed`}</small>;
  return (
    <small className="mt-bs-outcome">
      {t`Last sync ${when(r.time)}`}
      {' · '}<span title={t('Files brought here / sent there')}><i className="fa-solid fa-arrow-down"></i> {r.received + r.deletedHere} <i className="fa-solid fa-arrow-up"></i> {r.sent + r.deletedThere}</span>
      {r.conflicts ? <> · <span className="mt-warn">{t`${r.conflicts} conflicts kept`}</span></> : null}
      {r.skipped ? <> · <span className="mt-faint" title={t('Left for the next sync: a chat a reply is being written into, or a file that changed during the sync')}>{t`${r.skipped} left for later`}</span></> : null}
    </small>
  );
}

function BackupSyncPanel({ onClose }: { onClose: () => void }) {
  const [view, setView] = useState<SyncView | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [importSecrets, setImportSecrets] = useState(false);
  const [pairing, setPairing] = useState<{ code: string; expires: number; addresses: string[] } | null>(null);
  const [lan, setLan] = useState({ url: '', code: '', name: '' });
  const [s3, setS3] = useState({ name: '', endpoint: '', region: '', bucket: '', prefix: 'mytavern/', pathStyle: false, accessKeyId: '', secretAccessKey: '', passphrase: '' });
  const [s3Note, setS3Note] = useState<{ ok: boolean; text: string } | null>(null);
  const [adding, setAdding] = useState<'' | 'mytavern' | 's3'>('');
  const [now, setNow] = useState(Date.now());
  const mounted = useRef(true);

  const load = useCallback(async () => {
    try {
      const v = await call<SyncView>('GET', '/api/sync');
      if (mounted.current) setView(v);
      setError('');
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);
  // while a sync runs (one started here, or by the timers), the list is read again until it ends
  useEffect(() => {
    if (!view?.running) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [view?.running, load]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [pairing]);

  const act = async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    try {
      await work();
    } catch (err) {
      notify('error', (err as Error).message);
    } finally {
      if (mounted.current) setBusy('');
    }
  };

  const exportBackup = () => act('export', async () => {
    notify('info', t('Please wait for the download to start.'));
    const res = await fetch('/api/users/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: account().handle }) });
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error ?? res.statusText);
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `${account().handle}.zip`;
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  });

  const importBackup = () => act('import', async () => {
    const [file] = await pickFile('.zip,application/zip');
    if (!file) return;
    const html = `<h3>${escapeHtml(t('Import a backup'))}</h3>
<div class="justifyLeft"><p>${escapeHtml(t`The data in ${file.name} replaces all of this account's characters, chats, world books, presets and settings.`)}</p>
<p>${escapeHtml(t('What you have now is kept as a zip in backups/import for 30 days. A backup made by SillyTavern can be imported too: its settings are added to yours rather than replacing them.'))}</p>
<p>${escapeHtml(importSecrets ? t('The API keys in the zip are imported too.') : t('API keys in the zip are not imported (the box is not ticked); your keys stay as they are.'))}</p></div>`;
    if (!(await callGenericPopup(html, POPUP_TYPE.CONFIRM, '', { okButton: t('popup-button-import', 'Import'), wider: true }))) return;
    // this page's unsaved changes first, so they are in the copy of what is replaced
    await persistSettings();
    notify('info', t('Importing… the page reloads when it is done.'));
    const res = await fetch(`/api/sync/import?secrets=${importSecrets ? 1 : 0}`, { method: 'POST', headers: { 'Content-Type': 'application/zip' }, body: file });
    const data = await res.json().catch(() => null);
    if (!res.ok) throw new Error(data?.error ?? res.statusText);
    location.reload();
  });

  const setOption = (patch: Record<string, unknown>) => act('options', async () => setView(await call<SyncView>('PATCH', '/api/sync/options', patch)));

  const syncNow = (id: string) => act(`run:${id}`, async () => {
    setView(v => (v ? { ...v, running: id } : v));
    const answer = await call<SyncView & { result: RunResult | null }>('POST', `/api/sync/remotes/${encodeURIComponent(id)}/run`);
    setView(answer);
    if (answer.result && !answer.result.ok) notify('error', answer.result.error ?? t('The sync failed'));
  });

  const undo = (r: RemoteView) => act(`undo:${r.id}`, async () => {
    const sure = await callGenericPopup(`<p>${escapeHtml(t`Undo the last sync with ${r.name}? The files it overwrote or deleted here come back, the files it brought here go (into backups/sync). The next sync carries the restored files to the other side.`)}</p>`, POPUP_TYPE.CONFIRM);
    if (!sure) return;
    setView(await call<SyncView>('POST', `/api/sync/remotes/${encodeURIComponent(r.id)}/undo`));
    notify('success', t('The last sync was undone.'));
  });

  const remove = (r: RemoteView) => act(`remove:${r.id}`, async () => {
    if (!(await callGenericPopup(`<p>${escapeHtml(t`Stop syncing with ${r.name}? Nothing is deleted on either side.`)}</p>`, POPUP_TYPE.CONFIRM))) return;
    setView(await call<SyncView>('DELETE', `/api/sync/remotes/${encodeURIComponent(r.id)}`));
  });

  const unpair = (p: SyncView['peers'][number]) => act(`peer:${p.id}`, async () => {
    if (!(await callGenericPopup(`<p>${escapeHtml(t`End the pairing with ${p.name}? It can no longer sync with this account.`)}</p>`, POPUP_TYPE.CONFIRM))) return;
    setView(await call<SyncView>('DELETE', `/api/sync/peers/${encodeURIComponent(p.id)}`));
  });

  const makeCode = () => act('code', async () => setPairing(await call('POST', '/api/sync/pairing-code')));

  const pair = () => act('pair', async () => {
    setView(await call<SyncView>('POST', '/api/sync/remotes', { kind: 'mytavern', ...lan }));
    setLan({ url: '', code: '', name: '' });
    setAdding('');
    notify('success', t('Paired. The first sync can start now.'));
  });

  const testS3 = () => act('s3-test', async () => {
    setS3Note(null);
    try {
      const r = await call<{ existing: boolean }>('POST', '/api/sync/s3-test', s3);
      setS3Note({ ok: true, text: r.existing ? t('It works. The bucket has myTavern data already, and the passphrase opens it.') : t('It works. The bucket has no myTavern data yet.') });
    } catch (err) {
      setS3Note({ ok: false, text: (err as Error).message });
    }
  });

  const addS3 = () => act('s3-add', async () => {
    setS3Note(null);
    try {
      setView(await call<SyncView>('POST', '/api/sync/remotes', { kind: 's3', ...s3 }));
    } catch (err) {
      setS3Note({ ok: false, text: (err as Error).message });
      return;
    }
    setS3(v => ({ ...v, secretAccessKey: '', passphrase: '' }));
    setAdding('');
    notify('success', t('The bucket was added. The first sync can start now.'));
  });

  const plainHttp = (url?: string) => !!url && /^http:\/\//i.test(url);
  const field = (label: string, input: ReactNode, hint?: ReactNode) => (
    <label className="mt-bs-field">
      {/* ST's own words for some labels end in a colon; these sit above their fields */}
      <small>{label.replace(/[:：]\s*$/, '')}</small>
      {input}
      {hint ? <small className="mt-hint">{hint}</small> : null}
    </label>
  );
  const input = <K extends keyof typeof s3>(k: K, type = 'text', placeholder = '') => (
    <input className="text_pole" type={type} value={String(s3[k])} placeholder={placeholder} autoComplete={type === 'password' ? 'new-password' : 'off'} onChange={e => setS3(v => ({ ...v, [k]: e.target.value }))} />
  );

  return (
    <Modal title={t('Backup & sync')} onClose={onClose} wide className="mt-backup-sync">
      <div className="mt-bs" id="mt_backup_sync">
        <Section title={t('Backup')} hint={t('A zip of everything in this account: characters, chats, world books, presets, settings, pictures and the rest. API keys are left out of the download.')}>
          <div className="flex-container alignItemsCenter">
            <div className={`menu_button menu_button_icon ${busy === 'export' ? 'disabled' : ''}`} id="mt_bs_export" onClick={() => void exportBackup()}>
              <i className="fa-solid fa-file-export"></i><span>{t('Download backup')}</span>
            </div>
            <div className={`menu_button menu_button_icon ${busy === 'import' ? 'disabled' : ''}`} id="mt_bs_import" onClick={() => void importBackup()}>
              <i className="fa-solid fa-file-import"></i><span>{t('Import backup…')}</span>
            </div>
            <label className="checkbox_label">
              <input type="checkbox" checked={importSecrets} onChange={e => setImportSecrets(e.target.checked)} />
              <small>{t('Also import the API keys in the zip')}</small>
            </label>
          </div>
        </Section>

        <Section title={t('Sync')} hint={t('Keep this account the same on several devices: another myTavern (on your network, or reachable through a tunnel), or an encrypted S3 bucket. Changes go both ways; nothing a sync overwrites or deletes is lost (it is kept in backups/sync for 30 days).')}>
          {error ? <div className="mt-err">{error}</div> : null}
          {!view ? <small className="mt-faint">{t('Loading…')}</small> : (
            <>
              <div className="mt-bs-options">
                <label className="checkbox_label"><input type="checkbox" checked={view.options.auto} onChange={e => setOption({ auto: e.target.checked })} /><small>{t('Sync automatically (a minute after a change, and every 5 minutes)')}</small></label>
                <label className="checkbox_label"><input type="checkbox" checked={view.options.secrets} onChange={e => setOption({ secrets: e.target.checked })} /><small>{t('Include API keys (secrets.json, script-secrets.json)')}</small></label>
                <label className="checkbox_label"><input type="checkbox" checked={view.options.extensions} onChange={e => setOption({ extensions: e.target.checked })} /><small>{t('Include extensions')}</small></label>
                <small className="mt-hint">{t('With another myTavern, API keys and extensions travel only when both devices have the box ticked.')}</small>
                <div className="flex-container alignItemsCenter">
                  <small>{t('This device\'s name:')}</small>
                  <input className="text_pole widthNatural flex1" defaultValue={view.device.name} key={view.device.name} onBlur={e => e.target.value.trim() && e.target.value !== view.device.name && setOption({ device: e.target.value })} />
                </div>
              </div>

              <div className="mt-bs-list" id="mt_bs_remotes">
                {!view.remotes.length && !view.peers.length ? <small className="mt-faint">{t('No remotes yet.')}</small> : null}
                {view.remotes.map(r => (
                  <div key={r.id} className="mt-bs-remote" data-remote={r.id}>
                    <div className="mt-bs-remote-head">
                      <i className={`fa-solid fa-fw ${r.kind === 's3' ? 'fa-bucket' : 'fa-server'}`}></i>
                      <b>{r.name}</b>
                      <small className="mt-faint mt-bs-address">{r.kind === 's3' ? `${r.bucket}/${r.prefix ?? ''} · ${r.endpoint}` : r.url}</small>
                    </div>
                    {plainHttp(r.url) ? <small className="mt-warn"><i className="fa-solid fa-triangle-exclamation"></i> {t('This address uses plain http: what is synced travels unencrypted on the network.')}</small> : null}
                    <Outcome r={r.last} running={view.running === r.id || busy === `run:${r.id}`} />
                    <div className="flex-container">
                      <div className={`menu_button menu_button_icon ${view.running ? 'disabled' : ''}`} data-action="run" onClick={() => !view.running && void syncNow(r.id)}><i className="fa-solid fa-rotate"></i><span>{t('Sync now')}</span></div>
                      <div className={`menu_button menu_button_icon ${!r.undoable || view.running ? 'disabled' : ''}`} data-action="undo" onClick={() => r.undoable && !view.running && void undo(r)}><i className="fa-solid fa-rotate-left"></i><span>{t('Undo last sync')}</span></div>
                      <div className="menu_button menu_button_icon" data-action="remove" onClick={() => void remove(r)}><i className="fa-solid fa-trash-can"></i><span>{t('Remove')}</span></div>
                    </div>
                  </div>
                ))}
                {view.peers.map(p => (
                  <div key={p.id} className="mt-bs-remote" data-peer={p.id}>
                    <div className="mt-bs-remote-head">
                      <i className="fa-solid fa-fw fa-laptop"></i>
                      <b>{p.name}</b>
                      <small className="mt-faint">{t('syncs with this account (paired here)')}</small>
                    </div>
                    <small className="mt-bs-outcome">{p.last ? t`Last sync ${when(p.last.time)} · ${p.last.sent} files sent here, ${p.last.received} taken` : t('Not synced yet')}</small>
                    <div className="flex-container">
                      <div className="menu_button menu_button_icon" data-action="unpair" onClick={() => void unpair(p)}><i className="fa-solid fa-link-slash"></i><span>{t('Unpair')}</span></div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex-container">
                <div className={`menu_button menu_button_icon ${adding === 'mytavern' ? 'active' : ''}`} id="mt_bs_add_mytavern" onClick={() => setAdding(adding === 'mytavern' ? '' : 'mytavern')}><i className="fa-solid fa-server"></i><span>{t('Add a myTavern')}</span></div>
                <div className={`menu_button menu_button_icon ${adding === 's3' ? 'active' : ''}`} id="mt_bs_add_s3" onClick={() => setAdding(adding === 's3' ? '' : 's3')}><i className="fa-solid fa-bucket"></i><span>{t('Add an S3 bucket')}</span></div>
                <div className={`menu_button menu_button_icon ${busy === 'code' ? 'disabled' : ''}`} id="mt_bs_code" onClick={() => void makeCode()}><i className="fa-solid fa-key"></i><span>{t('Make a pairing code')}</span></div>
              </div>

              {pairing ? (
                <div className="mt-bs-box" id="mt_bs_pairing">
                  <div className="mt-bs-code">{pairing.code}</div>
                  <small>{pairing.expires > now ? t`On the other device, choose "Add a myTavern" and enter this code with one of these addresses. It works once, for ${Math.max(0, Math.ceil((pairing.expires - now) / 60000))} more minutes.` : t('This code has expired. Make a new one.')}</small>
                  <ul className="mt-bs-addresses">{pairing.addresses.map(a => <li key={a}><code>{a}</code></li>)}</ul>
                  <small className="mt-hint">{t('An address the other device can reach: one on the same network, or this server\'s https address through a tunnel. Only the other device needs to reach this one.')}</small>
                </div>
              ) : null}

              {adding === 'mytavern' ? (
                <div className="mt-bs-box" id="mt_bs_lan_form">
                  <small className="mt-hint">{t('On the other myTavern, open Backup & sync and make a pairing code; then enter its address and the code here.')}</small>
                  {field(t('Address'), <input className="text_pole" value={lan.url} placeholder="http://192.168.1.20:8100" onChange={e => setLan(v => ({ ...v, url: e.target.value }))} />,
                    plainHttp(lan.url) || (lan.url && !/^https?:\/\//i.test(lan.url)) ? <span className="mt-warn">{t('Over plain http, what is synced travels unencrypted on the network.')}</span> : null)}
                  {field(t('Pairing code'), <input className="text_pole" value={lan.code} placeholder="ABCD-EFGH" onChange={e => setLan(v => ({ ...v, code: e.target.value }))} />)}
                  {field(t('A name for it'), <input className="text_pole" value={lan.name} placeholder={t('Desktop')} onChange={e => setLan(v => ({ ...v, name: e.target.value }))} />)}
                  <div className="flex-container"><div className={`menu_button menu_button_icon ${busy === 'pair' || !lan.url || !lan.code ? 'disabled' : ''}`} id="mt_bs_pair" onClick={() => lan.url && lan.code && void pair()}><i className="fa-solid fa-link"></i><span>{t('Pair')}</span></div></div>
                </div>
              ) : null}

              {adding === 's3' ? (
                <div className="mt-bs-box" id="mt_bs_s3_form">
                  <small className="mt-hint">{t('Everything is encrypted on this server before it is uploaded, with a key made from the passphrase. Keep the passphrase somewhere safe: without it nobody can read the data in the bucket, you included. Use the same passphrase on every device.')}</small>
                  <div className="mt-bs-grid">
                    {field(t('Name'), input('name', 'text', t('My bucket')))}
                    {field(t('Endpoint'), input('endpoint', 'text', 'https://s3.eu-central-1.amazonaws.com'))}
                    {field(t('Region'), input('region', 'text', 'us-east-1'))}
                    {field(t('Bucket'), input('bucket'))}
                    {field(t('Key prefix'), input('prefix', 'text', 'mytavern/'))}
                    {field(t('Access key id'), input('accessKeyId'))}
                    {field(t('Secret access key'), input('secretAccessKey', 'password'))}
                    {field(t('Passphrase'), input('passphrase', 'password'))}
                  </div>
                  <label className="checkbox_label"><input type="checkbox" checked={s3.pathStyle} onChange={e => setS3(v => ({ ...v, pathStyle: e.target.checked }))} /><small>{t('Path-style addressing (endpoint/bucket/key; MinIO and some others need it)')}</small></label>
                  {s3Note ? <div className={s3Note.ok ? 'mt-ok' : 'mt-err'} id="mt_bs_s3_note">{s3Note.text}</div> : null}
                  <div className="flex-container">
                    <div className={`menu_button menu_button_icon ${busy.startsWith('s3') ? 'disabled' : ''}`} id="mt_bs_s3_test" onClick={() => void testS3()}><i className="fa-solid fa-vial"></i><span>{t('Test')}</span></div>
                    <div className={`menu_button menu_button_icon ${busy.startsWith('s3') ? 'disabled' : ''}`} id="mt_bs_s3_add" onClick={() => void addS3()}><i className="fa-solid fa-plus"></i><span>{t('Add')}</span></div>
                  </div>
                </div>
              ) : null}
            </>
          )}
        </Section>
      </div>
    </Modal>
  );
}

/** Open the panel (User Settings' "Backup & sync"). */
export function openBackupSync(): void {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  root.render(<BackupSyncPanel onClose={() => { root.unmount(); host.remove(); }} />);
}
