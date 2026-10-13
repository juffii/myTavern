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
import { ExtensionsHeader, ExtensionsLeft, ExtensionsRight } from './extensions';
import { RegexSettings } from './regex';
import { PersonaPanel } from './persona';
import { CharactersPanel } from './characters';
import { Dialogs } from './dialogs';
import { ThToolWindows } from './th-tools';
import { restorePins } from './shell';
import { Welcome, TemporaryChatStatus } from './welcome';
import { ScriptAutocomplete } from './script-autocomplete';
import { ExpressionStage } from './expressions';
import { t } from '../i18n';

function Portal({ target, children }: { target: string; children: ReactNode }) {
  const el = document.getElementById(target);
  return el ? createPortal(children, el) : null;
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
        <div className="mt-fatal">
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
      <Portal target="mt-ai-config">
        <AIConfigPanel />
      </Portal>
      <Portal target="mt-api">
        <ApiPanel />
      </Portal>
      <Portal target="mt-formatting">
        <FormattingPanel />
      </Portal>
      <Portal target="mt-agent">
        <AgentPanel />
      </Portal>
      <Portal target="mt-worldinfo">
        <WorldInfoPanel />
      </Portal>
      <Portal target="mt-user-settings">
        <UserSettingsPanel />
      </Portal>
      <Portal target="mt-backgrounds">
        <BackgroundsPanel />
      </Portal>
      <Portal target="mt-extensions-header">
        <ExtensionsHeader />
      </Portal>
      <Portal target="mt-extensions-left">
        <ExtensionsLeft />
      </Portal>
      <Portal target="mt-extensions-right">
        <ExtensionsRight />
      </Portal>
      <Portal target="regex_container">
        <RegexSettings />
      </Portal>
      <Portal target="mt-persona">
        <PersonaPanel />
      </Portal>
      <Portal target="mt-characters">
        <CharactersPanel />
      </Portal>
      <Welcome />
      <TemporaryChatStatus />
      <Dialogs />
      <ThToolWindows />
      <ScriptAutocomplete />
      <ExpressionStage />
    </>
  );
}
