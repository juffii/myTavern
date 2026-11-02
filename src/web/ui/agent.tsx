/**
 * myTavern-specific agent options, separate from SillyTavern's formatting settings: how tools are
 * offered to the model (for every connection), what tool calls may do without asking (and what the
 * open chat allows them), whether the process is shown in chat, and the tools scripts and
 * extensions have registered.
 */
import type { ReactNode } from 'react';
import { postProcessingAllowsTools, type PostProcessing } from '@core/prompt/postprocess';
import type { AppSettings } from '../api';
import { functionTools } from '../st/context';
import { st } from '../st/state';
import { chatRenderer, TOOL_CALL_RENDERS } from '../st/chat-dom';
import { ROLLBACK_MODES } from '../st/changes';
import { accessLabel, chatGrants, setChatGrants } from '../st/permissions';
import { activeProfile, saveSettings } from '../store';
import { t } from '../i18n';
import { InlineDrawer, Range, useExternal, useVersion } from './kit';

const TOOL_MODES: Array<[AppSettings['toolMode'], string]> = [
  ['native', 'Native tool calling'],
  ['text', 'Text protocol (for APIs without tool calling)'],
  ['off', 'Off'],
];

const PERMISSION_MODES: Array<[NonNullable<AppSettings['permissionMode']>, string]> = [
  ['ask', 'Ask unless allowed in this chat'],
  ['allow', 'Accept automatically (commands on this computer still ask)'],
  ['bypass', 'Bypass permissions (commands on this computer included)'],
];

const json = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v, null, 2) ?? '');

const MAX_STEPS = 200;

/** The tool call recursion limit (settings.maxSteps; 0 = no limit), shared by the agent panel and AI settings. */
export function StepLimit({ label, title }: { label: ReactNode; title: string }) {
  const steps = st.settings?.maxSteps ?? 6;
  const save = (v: number) => void saveSettings({ maxSteps: v }, { reload: true });
  return (
    <div title={title}>
      {steps > 0 ? (
        <Range label={label} value={steps} min={1} max={MAX_STEPS} onChange={v => Number.isFinite(v) && save(Math.max(1, Math.min(MAX_STEPS, Math.round(v))))} />
      ) : <div className="range-block-title">{label}</div>}
      <label className="checkbox_label">
        <input type="checkbox" checked={steps <= 0} onChange={e => save(e.target.checked ? 0 : 30)} />
        <span>{t('Unlimited (until the model stops calling tools, or you stop it)')}</span>
      </label>
    </div>
  );
}

/** "TH-script--name--id" → "name", "TH-message--3--0" → "Message #3, frame #0" */
function sourceName(owner: string): string {
  const m = owner.match(/^TH-(script|message)--(.*)--(.*)$/);
  if (!m) return owner;
  return m[1] === 'script' ? m[2] || t('Untitled script') : t`Message #${m[2]}, frame #${m[3]}`;
}

function ToolRow({ tool }: { tool: (typeof functionTools.tools)[number] }) {
  const owner = functionTools.ownerOf(tool.name);
  const params = Object.keys(tool.parameters?.properties ?? {});
  const on = functionTools.isToolEnabled(tool.name);
  return (
    <details className={on ? 'mt-agent-tool' : 'mt-agent-tool mt-agent-tool-off'}>
      <summary>
        <input
          type="checkbox"
          checked={on}
          aria-label={t`Enable ${tool.name}`}
          title={on ? t('Enabled: uncheck to stop offering it to the model') : t('Disabled: not offered to the model')}
          onChange={e => functionTools.setToolEnabled(tool.name, e.target.checked)}
        />
        <code>{tool.name}</code>
        {tool.stealth ? <span className="mt-agent-badge" title={t('After the call the model is not asked to continue, and the result is not shown in chat')}>{t('Stealth')}</span> : null}
        <span className="mt-agent-badge" title={owner ? t`Registered by: ${owner}` : undefined}>{owner ? sourceName(owner) : t('Extension / STscript')}</span>
      </summary>
      {tool.description ? <div className="mt-agent-desc">{tool.description}</div> : null}
      <small className="mt-faint">{t('Parameters:')} {params.length ? params.join(t(', ')) : t('None')}</small>
      {params.length ? <pre>{json(tool.parameters)}</pre> : null}
    </details>
  );
}

export function AgentPanel() {
  useVersion();
  const tools = useExternal(functionTools.subscribe, () => functionTools.tools);
  const s = st.settings;
  if (!s) return null;
  const mode = s.toolMode ?? 'native';
  const ui = s.ui;
  const post = (activeProfile(s)?.postProcessing || 'none') as PostProcessing;
  const grants = chatGrants();
  return (
    <div className="flex-container flexFlowColumn mt-agent-panel">
      <h3 className="margin0">{t('Agent')}</h3>

      <label className="flex-container flexFlowColumn flexNoGap">
        <small>{t('Tool calling')}</small>
        <select className="text_pole" aria-label={t('Tool calling')} value={mode} onChange={e => void saveSettings({ toolMode: e.target.value as AppSettings['toolMode'] }, { reload: true })}>
          {TOOL_MODES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
        </select>
      </label>
      <small className="mt-hint">{t('If the API rejects native calls, the request is retried with the text protocol.')}</small>
      {mode !== 'off' && !postProcessingAllowsTools(post) ? (
        <div className="mt-agent-status mt-warn">
          <i className="fa-solid fa-fw fa-triangle-exclamation"></i>
          <span>{t`Prompt post-processing "${post}" removes tools; in the API connection, change it to "None" or an option "with tools".`}</span>
        </div>
      ) : null}
      <label className="flex-container flexFlowColumn flexNoGap">
        <small>{t('Permissions of tool calls')}</small>
        <select className="text_pole" aria-label={t('Permissions of tool calls')} value={s.permissionMode ?? 'ask'} onChange={e => void saveSettings({ permissionMode: e.target.value as AppSettings['permissionMode'] })}>
          {PERMISSION_MODES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
        </select>
      </label>
      <small className="mt-hint">{t('Reading or changing lorebooks, presets and character cards, running slash commands, changing or deleting messages: when a tool call does what the chat does not allow yet, you are asked above the message box (allow for this reply, always allow in this chat, or deny and tell the AI why).')} {t('A tool that runs commands on this computer (allowShell in config.json) asks in every mode but bypass: a command can do anything you can.')}</small>
      {st.session ? (
        <div className="mt-agent-rules">
          <small>{t('Always allowed in this chat:')}</small>
          {grants.length ? grants.map(g => (
            <span key={`${g.access}:${g.kind}:${g.name}`} className="mt-agent-badge">
              {accessLabel(g, g.access)}
              <i className="fa-solid fa-xmark interactable" role="button" tabIndex={0} title={t('Withdraw')} aria-label={t('Withdraw')}
                onClick={() => setChatGrants(grants.filter(x => x !== g))}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setChatGrants(grants.filter(x => x !== g)); }} />
            </span>
          )) : <small className="mt-faint">{t('Nothing yet')}</small>}
        </div>
      ) : null}
      <StepLimit
        label={t('Tool Call Recurse Limit')}
        title={t('The most requests to the model per generation (including the final answer). At the limit, the last step is sent without tools. The same setting as Tool Call Recurse Limit in AI Response Configuration.')}
      />
      <label className="flex-container flexFlowColumn flexNoGap" title={t('Timeline: a timeline on the left, one dot per thought or call, with IN / OUT boxes; click to expand all\nCollapsed: one summary line per step, expanding to the list of calls, each expandable to its input and output\nSillyTavern style: a header like the reasoning block, expanding to the list of calls with a quote line\nHidden: tool call messages are not shown')}>
        <small>{t('Message rendering')}</small>
        <select
          className="text_pole"
          aria-label={t('Message rendering')}
          value={ui.toolCallRender ?? 'block'}
          onChange={e => {
            void saveSettings({ ui: { ...ui, toolCallRender: e.target.value as typeof ui.toolCallRender } });
            chatRenderer.reloaded();
          }}
        >
          {TOOL_CALL_RENDERS.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
        </select>
      </label>

      <label className="flex-container flexFlowColumn flexNoGap" title={t('When regenerating, swiping, deleting messages or swipes, or branching: whether to undo what tools in the dropped messages changed in character cards, lorebooks, presets and chat variables. Anything edited by hand since is left alone by default.')}>
        <small>{t('Undo changes made by tools')}</small>
        <select className="text_pole" aria-label={t('Undo changes made by tools')} value={s.rollback ?? 'ask'} onChange={e => void saveSettings({ rollback: e.target.value as AppSettings['rollback'] })}>
          {ROLLBACK_MODES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}
        </select>
      </label>
      <small className="mt-hint">{t('Applies when regenerating, swiping, deleting and branching; actions from slash commands, and those of scripts not recorded on a message, are not undone.')}</small>

      <InlineDrawer title={t`Available tools (${tools.length})`} open>
        {tools.length ? tools.map(tool => <ToolRow key={tool.name} tool={tool} />) : <small className="mt-hint">{t('No tools are registered. Tools are registered by character card scripts (Tavern Helper), extensions or /tools-register.')}</small>}
        {tools.length ? <small className="mt-hint">{t('Unchecked tools are not offered to the model. The switches only apply to tools registered right now: when a tool is unregistered (e.g. its script stops) its switch is cleared, and it is enabled again when registered.')}</small> : null}
      </InlineDrawer>
    </div>
  );
}
