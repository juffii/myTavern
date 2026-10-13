/** Default Author's Note lives alongside the current chat's note, as in SillyTavern. */
import { st } from '../st/state';
import { saveSettings } from '../store';
import { InlineDrawer, Range, TextArea, useVersion } from './kit';
import { t } from '../i18n';

export function AuthorNoteDefaults({ open = false }: { open?: boolean }) {
  useVersion();
  const an = st.settings?.authorNote;
  if (!an) return null;
  const save = (patch: Partial<typeof an>) => void saveSettings({ authorNote: { ...an, ...patch } });
  return <InlineDrawer title={t('Default author\'s note (new chats)')} open={open}>
    <div className="flex-container flexFlowColumn">
      <small className="mt-hint">{t('Used for new chats automatically; existing chats keep their own notes. Changes here save automatically, and the text saves when you leave the box.')}</small>
      <label>{t('Default note text')}<TextArea value={an.prompt} rows={5} placeholder={t('e.g. Narrate in the third person, focusing on the characters\' actions and dialogue.')} onCommit={prompt => save({ prompt })} /></label>
      <Range label={t('Insertion frequency (0 = disabled, 1 = every time)')} value={an.interval} min={0} max={100} onChange={interval => save({ interval })} />
      <label>{t('Default position')}<select className="text_pole" value={an.position} onChange={e => save({ position: Number(e.target.value) })}><option value={0}>{t('After the main prompt')}</option><option value={1}>{t('In chat @ depth')}</option><option value={2}>{t('Before the main prompt')}</option></select></label>
      {an.position === 1 && <Range label={t('Default depth')} value={an.depth} min={0} max={100} onChange={depth => save({ depth })} />}
      <label>{t('Default role')}<select className="text_pole" value={an.role} onChange={e => save({ role: Number(e.target.value) })}><option value={0}>{t('System')}</option><option value={1}>{t('User')}</option><option value={2}>AI</option></select></label>
    </div>
  </InlineDrawer>;
}
