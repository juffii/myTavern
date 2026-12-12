/** React root: renders each panel into its place in the ST page skeleton (index.html) via portals. */
import { useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useApp } from '../store';
import { AIConfigPanel } from './ai-config';
import { ApiPanel } from './api-panel';
import { FormattingPanel } from './formatting';
import { AgentPanel } from './agent';
import { WorldInfoPanel } from './worldinfo';
import { UserSettingsPanel } from './user-settings';
import { BackgroundsPanel } from './backgrounds';
import { ExtensionsHeader, ExtensionsRight } from './extensions';
import { RegexSettings } from './regex';
import { PersonaPanel } from './persona';
import { CharactersPanel } from './characters';
import { Dialogs } from './dialogs';
import { restorePins } from './shell';
import { Welcome, TemporaryChatStatus } from './welcome';
import { NewChatIntro } from './new-chat';
import { ScriptAutocomplete } from './script-autocomplete';
import { ExpressionStage } from './expressions';
import { PanelBoundary } from './error-boundary';
import { t } from '../i18n';

function Portal({ target, children }: { target: string; children: ReactNode }) {
  const el = document.getElementById(target);
  return el ? createPortal(children, el) : null;
}

/** A panel in its place on the page; a render error stays inside it instead of blanking the whole app. */
function Panel({ target, name, children }: { target: string; name: string; children: ReactNode }) {
  return (
    <Portal target={target}>
      <PanelBoundary name={name}>{children}</PanelBoundary>
    </Portal>
  );
}

export function App() {
  const ready = useApp(s => s.ready);
  const error = useApp(s => s.error);
  const [, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  useEffect(() => {
    if (ready) requestAnimationFrame(restorePins);
  }, [ready]);
  if (error)
    return (
      <Portal target="sheld">
        <div className="mt-fatal mt-startup-fatal">
          <h3>{t('Startup failed')}</h3>
          <pre>{error}</pre>
          <div className="menu_button" onClick={() => location.reload()}>
            {t('Retry')}
          </div>
        </div>
      </Portal>
    );
  if (!ready) return null;
  return (
    <>
      <Panel target="mt-ai-config" name={t('Chat Completion settings')}>
        <AIConfigPanel />
      </Panel>
      <Panel target="mt-api" name={t('API Connections')}>
        <ApiPanel />
      </Panel>
      <Panel target="mt-formatting" name={t('Formatting')}>
        <FormattingPanel />
      </Panel>
      <Panel target="mt-agent" name={t('Agent')}>
        <AgentPanel />
      </Panel>
      <Panel target="mt-worldinfo" name={t('World Info')}>
        <WorldInfoPanel />
      </Panel>
      <Panel target="mt-user-settings" name={t('User Settings')}>
        <UserSettingsPanel />
      </Panel>
      <Panel target="mt-backgrounds" name={t('Backgrounds')}>
        <BackgroundsPanel />
      </Panel>
      <Panel target="mt-extensions-header" name={t('Extensions')}>
        <ExtensionsHeader />
      </Panel>
      <Panel target="mt-extensions-right" name={t('Extensions')}>
        <ExtensionsRight />
      </Panel>
      <Panel target="regex_container" name={t('Regex')}>
        <RegexSettings />
      </Panel>
      <Panel target="mt-persona" name={t('Persona Management')}>
        <PersonaPanel />
      </Panel>
      <Panel target="mt-characters" name={t('Character Management')}>
        <CharactersPanel />
      </Panel>
      <PanelBoundary name={t('Welcome')}>
        <Welcome />
      </PanelBoundary>
      <PanelBoundary name={t('Welcome')}>
        <NewChatIntro />
      </PanelBoundary>
      <TemporaryChatStatus />
      <Dialogs />
      <ScriptAutocomplete />
      <ExpressionStage />
    </>
  );
}
