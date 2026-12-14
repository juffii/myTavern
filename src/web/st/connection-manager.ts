import Fuse from 'fuse.js';
import type { Register } from './slash-app';
import { st, extensionSettings } from './state';
import { api, type Profile } from '../api';
import { presetSourceParams, sourceOf, recordConnection } from '@core/llm/connections';
import type { LLMMessage, LLMRequest, LLMTool } from '@core/llm/types';
import { messageOfWire, placeCacheBreakpoints, toolChoiceOf, toolOf } from '@core/llm/st-wire';
import { eventSource, event_types } from './bus';
import { loadPresetData } from './data';
import { StreamingDisplay } from './streaming-display';
import { Closure } from './slash';
import { extensionEnabled } from './extensions';
import { postProcess, type PostProcessing } from '@core/prompt/postprocess';

const truth = (v: string) => /^(true|on|yes|1)$/i.test(v);
const falsey = (v: string) => /^(false|off|no|0)$/i.test(v);
const active = () => st.settings!.profiles.find(p => p.id === st.settings!.activeProfile)!;
const find = (text: string) => st.settings!.profiles.find(p => !p.draft && (p.id === text || p.name.toLowerCase() === text.toLowerCase())) ?? new Fuse(st.settings!.profiles.filter(p => !p.draft), { keys: ['name'] }).search(text)[0]?.item;
export function nativeProfile(profile: Profile): Record<string, any> {
  const saved = profile.saved ?? recordConnection(profile, st.settings!.presetName), ext = extensionSettings().connectionManager?.profiles?.find((p: any) => p.id === profile.id) ?? {};
  const source = saved.source ?? sourceOf(profile).id;
  const fields = { api: source === 'custom' ? 'custom' : source, 'api-url': saved.baseUrl, model: saved.model, preset: saved.presetName, proxy: st.settings!.proxyPresets?.find(p => p.id === saved.proxyPresetId)?.name, 'secret-id': saved.keyId, 'prompt-post-processing': saved.postProcessing };
  const excludes: Record<string, string> = { source: 'api', baseUrl: 'api-url', model: 'model', presetName: 'preset', proxyPresetId: 'proxy', keyId: 'secret-id', postProcessing: 'prompt-post-processing' };
  return { ...ext, ...Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== undefined && !(profile.excludedSettings ?? []).some(field => excludes[field] === key))), id: profile.id, name: profile.name, exclude: (profile.excludedSettings ?? []).map(key => excludes[key] ?? key) };
}
export function syncConnectionManager(): void {
  if (!st.settings) return; const ext = extensionSettings(); ext.connectionManager ??= { profiles: [], selectedProfile: null };
  const profiles = st.settings.profiles.filter(p => !p.draft).map(nativeProfile); ext.connectionManager.profiles.splice(0, ext.connectionManager.profiles.length, ...profiles);
  ext.connectionManager.selectedProfile = active()?.draft ? null : st.settings.activeProfile;
}

export class ConnectionManagerRequestService {
  static defaultSendRequestParams = { stream: false, signal: null, extractData: true, includePreset: true, includeInstruct: true, instructSettings: {} };
  static getAllowedTypes() { return { openai: 'Chat Completion' }; }
  static getSupportedProfiles() { if (!extensionEnabled('connection-manager')) throw new Error('Connection Manager is not available'); syncConnectionManager(); return extensionSettings().connectionManager.profiles.filter((p: any) => this.isProfileSupported(p)); }
  static getProfile(id: string) { syncConnectionManager(); const p = extensionSettings().connectionManager.profiles.find((p: any) => p.id === id); if (!p) throw new Error(`Profile not found (ID: ${id})`); return p; }
  static isProfileSupported(profile: any) { return !!st.settings?.profiles.some(p => !p.draft && p.id === profile?.id); }
  static validateProfile(profile: any) { if (!this.isProfileSupported(profile)) throw new Error('Unsupported connection profile'); return { selected: 'openai', source: profile.api, type: undefined }; }
  static getProfileIcon(id = extensionSettings().connectionManager?.selectedProfile): HTMLImageElement | null {
    if (!extensionEnabled('connection-manager') || !id) return null; const p = st.settings?.profiles.find(p => p.id === id); if (!p) return null;
    const image = new Image(); image.src = `/img/${sourceOf(p).id === 'claude' ? 'claude' : 'openai'}.svg`; image.alt = sourceOf(p).label; return image;
  }
  static constructPrompt(prompt: string | LLMMessage[], profileId: string, _settings?: any) { this.validateProfile(this.getProfile(profileId)); return prompt; }
  static async sendRequest(profileId: string, prompt: string | LLMMessage[], maxTokens: number, options: any = {}, override: any = {}): Promise<any> {
    if (!extensionEnabled('connection-manager')) throw new Error('Connection Manager is not available');
    const profile = st.settings!.profiles.find(p => p.id === profileId); if (!profile || profile.draft) throw new Error(`Profile not found: ${profileId}`);
    const { persistSettings } = await import('../store'); await persistSettings();
    const opts = { ...this.defaultSendRequestParams, ...options };
    // ST sends the messages and merges the override in the OpenAI form: tool calls and tools as { type: 'function', function },
    // thinking as reasoning_content, a forced tool as an object
    const { tools: wireTools, tool_choice: wireChoice, ...rest } = override ?? {};
    const tools = Array.isArray(wireTools) ? wireTools.map(toolOf).filter((t): t is LLMTool => !!t) : undefined;
    const choice = toolChoiceOf(wireChoice);
    override = { ...rest, ...(tools?.length ? { tools } : {}), ...(choice ? { tool_choice: choice } : {}) };
    const saved: any = { ...profile, ...profile.saved }; for (const field of profile.excludedSettings ?? []) saved[field] = (active() as any)[field];
    const preset = opts.includePreset ? await loadPresetData(saved.presetName ?? st.settings!.presetName) : null;
    const request: LLMRequest = { model: saved.model, messages: Array.isArray(prompt) ? placeCacheBreakpoints(prompt.map(messageOfWire)) : [{ role: 'user', content: prompt }], stream: !!opts.stream,
      ...(preset ? { temperature: preset.temperature, top_p: preset.top_p, ...presetSourceParams(preset, sourceOf(saved).id), frequency_penalty: preset.frequency_penalty, presence_penalty: preset.presence_penalty, reasoning_effort: preset.reasoning_effort, verbosity: preset.verbosity, cache_retention: preset.cache_retention === 'long' ? 'long' : undefined, seed: Number(preset.seed ?? -1) } : {}), max_tokens: maxTokens, ...override };
    request.messages = postProcess(request.messages, (override.custom_prompt_post_processing ?? saved.postProcessing ?? 'none') as PostProcessing, { charName: st.character?.name ?? '', userName: st.session?.config.userName ?? 'User' }, !!request.tools?.length);
    const chunks = async function* () {
      let text = '', reasoning = '', signature = ''; const calls: any[] = [];
      for await (const event of api.stream(profileId, request, opts.signal ?? undefined, true, { source: 'extension', chat: st.session?.file || undefined, character: st.session?.charName })) {
        if (event.type === 'error') throw new Error(event.message);
        if (event.type === 'text') text += event.delta;
        if (event.type === 'reasoning') reasoning += event.delta;
        if (event.type === 'signature') signature += event.delta;
        if (event.type === 'tool_call') { const call = calls[event.index] ??= { id: event.id, type: 'function', function: { name: '', arguments: '' } }; if (event.id) call.id = event.id; if (event.name) call.function.name += event.name; if (event.argsDelta) call.function.arguments += event.argsDelta; }
        yield { text, swipes: [], state: { reasoning, signature, images: [], toolSignatures: {}, toolCalls: calls }, logprobs: null };
      }
    };
    if (opts.stream) return chunks;
    let last: any = { text: '', state: { reasoning: '', toolCalls: [] } }; for await (const chunk of chunks()) last = chunk;
    const result = { content: last.text, reasoning: last.state.reasoning, tool_calls: last.state.toolCalls };
    return opts.extractData ? result : { choices: [{ message: { role: 'assistant', ...result } }] };
  }
}

export function installConnectionSlashCommands(register: Register): void {
  register('profile-list', () => JSON.stringify(st.settings!.profiles.filter(p => !p.draft).map(p => p.name)));
  register('profile-get', (ctx, cmd) => { const p = ctx.text(cmd) ? find(ctx.text(cmd)) : active(); return p && !p.draft ? JSON.stringify(nativeProfile(p)) : ''; });
  register('profile', async (ctx, cmd) => {
    const text = ctx.text(cmd); if (!text) return active()?.draft ? '<None>' : active()?.name ?? '<None>';
    const { saveSettings, persistSettings } = await import('../store'); await persistSettings(); const current = active();
    if (text === '<None>') { const draft = { ...current, id: crypto.randomUUID(), name: '<None>', draft: true, saved: undefined }; await saveSettings({ profiles: [...st.settings!.profiles.filter(p => !p.draft), draft], activeProfile: draft.id }, { reload: true }); await persistSettings(); await api.copyKeys(draft.id, current.id); syncConnectionManager(); return '<None>'; }
    const p = find(text); if (!p) return '';
    const restored = st.settings!.profiles.map(p => ({ ...p, ...p.saved }));
    await saveSettings({ profiles: restored, activeProfile: p.id, ...(p.saved?.presetName ? { presetName: p.saved.presetName } : {}) }, { reload: true }); syncConnectionManager(); await eventSource.emit(event_types.CONNECTION_PROFILE_LOADED, nativeProfile(p)); return p.name;
  });
  register('profile-create', async (ctx, cmd) => {
    const name = ctx.text(cmd).trim(); if (!name || name === '<None>' || st.settings!.profiles.some(p => !p.draft && p.name === name)) return '';
    const { saveSettings, persistSettings, adoptSettings } = await import('../store'); await persistSettings(); const current = active();
    const profile: Profile = { ...current, id: crypto.randomUUID(), name, draft: false, saved: recordConnection(current, st.settings!.presetName) };
    await saveSettings({ profiles: [...st.settings!.profiles.filter(p => !p.draft), profile], activeProfile: profile.id }, { reload: true }); await persistSettings(); await adoptSettings(await api.copyKeys(profile.id, current.id));
    syncConnectionManager(); await eventSource.emit(event_types.CONNECTION_PROFILE_CREATED, nativeProfile(profile)); return name;
  });
  register('profile-update', async () => {
    const current = active(); if (current.draft) return ''; const old = nativeProfile(current), next = { ...current, saved: recordConnection(current, st.settings!.presetName) };
    const { saveSettings } = await import('../store'); await saveSettings({ profiles: st.settings!.profiles.map(p => p.id === current.id ? next : p) }); syncConnectionManager(); await eventSource.emit(event_types.CONNECTION_PROFILE_UPDATED, old, nativeProfile(next)); return current.name;
  });
  register('profile-genstream', async (ctx, cmd) => {
    const text = ctx.text(cmd); if (!text) return ''; const p = ctx.arg(cmd, 'profile') ? find(ctx.arg(cmd, 'profile')) : active(); if (!p || p.draft) return '';
    const display: any = new StreamingDisplay(); const controller = new AbortController(), stopClosure = cmd.named.onStop, completeClosure = cmd.named.onComplete;
    const locks = truth(ctx.arg(cmd, 'lock')) ? Array.from(document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('#send_textarea, #send_but')).map(el => ({ el, disabled: el.disabled })) : [];
    for (const { el } of locks) el.disabled = true;
    const generating = ctx.arg(cmd, 'generating', 'Generating...');
    display.show({ label: generating, icon: ConnectionManagerRequestService.getProfileIcon(p.id), onStop: falsey(ctx.arg(cmd, 'stop')) ? null : async () => { controller.abort(); if (stopClosure instanceof Closure) await ctx.run(stopClosure.getCopy()); } });
    let result = '', reasoning = '';
    try {
      const system = ctx.arg(cmd, 'system'), messages: LLMMessage[] = [...(system ? [{ role: 'system' as const, content: system }] : []), { role: 'user', content: text }], maxTokens = Number(ctx.arg(cmd, 'length', '2048')) || 2048;
      try {
        const generator = await ConnectionManagerRequestService.sendRequest(p.id, messages, maxTokens, { stream: true, signal: controller.signal });
        for await (const chunk of generator()) { result = chunk.text; reasoning = chunk.state.reasoning; display.updateReasoning(reasoning).updateContent(result); }
      } catch (error) {
        if (controller.signal.aborted) throw error;
        const response = await ConnectionManagerRequestService.sendRequest(p.id, messages, maxTokens, { stream: false, signal: controller.signal });
        result = response.content; reasoning = response.reasoning; display.updateReasoning(reasoning).updateContent(result);
      }
      const rawDelay = ctx.arg(cmd, 'delay', '3000'), delay = rawDelay.toLowerCase() === 'infinite' || Number(rawDelay) < 0 ? null : Number.isNaN(Number(rawDelay)) ? 3000 : Number(rawDelay);
      display.complete({ label: ctx.arg(cmd, 'completed', 'Generated'), delay }); if (completeClosure instanceof Closure) await ctx.run(completeClosure.getCopy());
    } catch (error) { if (!controller.signal.aborted) { display.hide({ instant: true }); throw error; } display.markStopped({ label: `${generating} [Stopped]` }); }
    finally { for (const { el, disabled } of locks) el.disabled = disabled; }
    const format = st.settings!.powerUser.reasoning; if (truth(ctx.arg(cmd, 'reasoning')) && reasoning && format?.prefix && format?.suffix) return `${ctx.sub(format.prefix)}${reasoning}${ctx.sub(format.suffix)}${ctx.sub(format.separator ?? '')}${result}`; return result;
  });
}
