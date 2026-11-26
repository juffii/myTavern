/**
 * A panel's render error stays inside that panel. Without it one throw (a preset file missing prompts, an
 * unexpected shape somewhere) unmounts the whole React tree and leaves a blank page with only a console
 * error, which reads as the app freezing.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n';

interface Props {
  /** What is being rendered, for the console and the message ("Chat Completion settings"). */
  name: string;
  children: ReactNode;
}

interface State {
  error: Error | null;
}

export class PanelBoundary extends Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[myTavern] the ${this.props.name} panel failed to render`, error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="mt-fatal">
        <h3>{t('Something went wrong')}</h3>
        <div className="mt-fatal-where">{this.props.name}</div>
        <pre>{error.message}</pre>
        <div className="menu_button" onClick={() => this.setState({ error: null })}>
          {t('Retry')}
        </div>
      </div>
    );
  }
}
