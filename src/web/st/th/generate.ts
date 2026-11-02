/**
 * Tavern Helper generate() / generateRaw(): one-off completions that do not touch the chat.
 * Event sequence as in JS-Slash-Runner: js_generation_requested (listeners may change the config) →
 * GENERATION_AFTER_COMMANDS → GENERATE_AFTER_DATA → CHAT_COMPLETION_SETTINGS_READY → js_generation_started →
 * js_stream_token_received_* / js_reasoning_token_received_* → js_generation_before_end (listeners may
 * rewrite the text) → js_generation_ended.
 */
import { RegexPlacement } from '@core/st/types';
import type { LLMMessage, LLMRequest } from '@core/llm/types';
import type { InlineConnection } from '@core/llm/connections';
import { postProcess, type PostProcessing } from '@core/prompt/postprocess';
import { promptState as st } from '../state';
import { st as liveState } from '../state';
import { eventSource, event_types } from '../bus';
import { api } from '../../api';
import { uuidv4 } from '../util';
import { getPreset } from './preset';
import { snakeCase } from 'lodash-es';
import { t } from '../../i18n';

const controllers = new Map<string, AbortController>();
const pending = new Map<string, Promise<void>>();
export async function stopBackgroundAndWait(): Promise<void> {
  for (const controller of controllers.values()) controller.abort();
  await Promise.all([...pending.values()]);
}

export function getProxyPresetNames(): string[] {
  return (st.settings?.proxyPresets ?? []).map(p => p.name);
}

export async function getModelList(customApi: { apiurl: string; key?: string; source?: string; key_profile?: string }): Promise<string[]> {
  const conn = inlineConnection(customApi);
  if (!conn) return [];
  const models = await api.inlineModels(conn);
  return [...new Set(models.map(m => String(m ?? '').trim()).filter(Boolean))].sort();
}

export function stopGenerationById(id: string): boolean {
  const c = controllers.get(id);
  if (!c) return false;
  c.abort(t`Generation ID '${id}' stopped`);
  controllers.delete(id);
  void eventSource.emit(event_types.GENERATION_STOPPED, id);
  return true;
}

export function stopAllGeneration(): boolean {
  for (const [id, c] of controllers) {
    c.abort(t`Generation ID '${id}' stopped`);
    void eventSource.emit(event_types.GENERATION_STOPPED, id);
  }
  controllers.clear();
  st.session?.stop();
  return true;
}

type Num = 'same_as_preset' | 'unset' | number | undefined;
const pick = (v: Num, preset: number | undefined) => (v === 'unset' ? undefined : typeof v === 'number' ? v : preset);

interface Params {
  response_length?: number;
  stop?: string[];
  prefill?: string;
  generation_id?: string;
  user_input?: string;
  use_preset: boolean;
  stream?: boolean;
  overrides?: any;
  injects?: any[];
  max_chat_history?: number;
  order?: Array<string | { role: string; content: string }>;
  custom_api?: any;
  tools?: any[];
  tool_choice?: any;
  json_schema?: any;
  should_return_reasoning?: boolean;
}

/**
 * TH createGenerateResult: the plain text, or an object when reasoning was asked for or the reply has
 * tool calls; the object carries only the metadata that is present.
 */
function generateResult(content: string, details: { reasoning?: string; reasoning_signature?: string; tool_calls?: any[] }, shouldReturnReasoning = false): string | Record<string, unknown> {
  const metadata = {
    ...(details.reasoning ? { reasoning: details.reasoning } : {}),
    ...(details.reasoning_signature ? { reasoning_signature: details.reasoning_signature } : {}),
  };
  const toolCalls = details.tool_calls?.length ? { tool_calls: details.tool_calls } : {};
  if (!shouldReturnReasoning && !('tool_calls' in toolCalls)) return content;
  return { content, ...metadata, ...toolCalls };
}

/**
 * Tavern Helper's custom_api as a connection of its own: the address (`apiurl`) with its source
 * (an OpenAI-compatible endpoint by default), model and key. myTavern adds `key_profile`, the id of a
 * connection profile whose key to use (it stays on the server), and `post_processing`. Without an
 * address or a key the request goes to the chat's connection, with `model` and the parameters given.
 */
function inlineConnection(ca: any): InlineConnection | null {
  if (!ca || !(ca.apiurl || ca.key || ca.key_profile)) return null;
  const url = String(ca.apiurl ?? '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  const source = typeof ca.source === 'string' && ca.source && ca.source !== 'openai' ? ca.source : url ? 'custom' : 'openai';
  return {
    source, baseUrl: url, model: String(ca.model ?? ''), key: String(ca.key ?? ''),
    ...(typeof ca.key_profile === 'string' && ca.key_profile ? { keyProfile: ca.key_profile } : {}),
    postProcessing: typeof ca.post_processing === 'string' ? ca.post_processing : 'none',
    ...(ca.custom_include_headers && typeof ca.custom_include_headers === 'object' ? { extraHeaders: ca.custom_include_headers } : {}),
    ...(ca.custom_include_body && typeof ca.custom_include_body === 'object' ? { extraBody: ca.custom_include_body } : {}),
  };
}

async function run(p: Params): Promise<any> {
  const owner = st.session;
  if (!owner) throw new Error(t('No chat is open, so nothing can be generated'));
  const session = owner.createRequestContext();
  const id = p.generation_id || uuidv4();
  if (controllers.has(id)) throw new Error(t`A request with ID '${id}' is in progress; can't start a generation with the same ID`);
  const controller = new AbortController();
  controllers.set(id, controller);
  let finish!: () => void;
  pending.set(id, new Promise(resolve => { finish = resolve; }));
  let releasePreparation: (() => void) | undefined;
  try {
    releasePreparation = session.beginPromptPreparation();
    let userInput = p.user_input ?? '';
    userInput = p.use_preset ? session.substitute(session.regexed(userInput, RegexPlacement.USER_INPUT)) : session.substitute(userInput);
    await eventSource.emit(event_types.GENERATION_AFTER_COMMANDS, 'normal', {}, false);

    let messages = await session.buildCustomPrompt({
      userInput,
      injects: p.injects,
      maxChatHistory: p.max_chat_history,
      overrides: p.overrides,
      order: p.use_preset ? undefined : (p.order ?? ['world_info_before', 'persona_description', 'char_description', 'char_personality', 'scenario', 'world_info_after', 'dialogue_examples', 'chat_history', 'user_input']) as any,
    });
    if (p.prefill) messages.push({ role: 'assistant', content: session.substitute(p.prefill) });
    const afterData = { prompt: messages };
    await eventSource.emit(event_types.GENERATE_AFTER_DATA, afterData, false);
    messages = afterData.prompt;
    const ready = await session.prepareRequest(messages, 'normal', p.json_schema, {
      ...(p.response_length && p.response_length > 0 ? { max_tokens: p.response_length } : {}),
      ...(p.stop ? { stop: [...(session.config.request.stop ?? []), ...p.stop] } : {}),
    });
    messages = ready.messages;
    releasePreparation(); releasePreparation = undefined;
    controller.signal.throwIfAborted();

    const ca = p.custom_api;
    await eventSource.emit('js_generation_started', id);
    let text = '';
    let reasoning = '';
    let signature = '';
    let emittedText = 0;
    let emittedReasoning = 0;
    const toolCalls: any[] = [];
    // TH onProgressStreaming: each tick reports both the text and the reasoning so far
    const progress = () => {
      if (!p.stream) return;
      void eventSource.emit('js_stream_token_received_fully', text, id);
      void eventSource.emit('js_stream_token_received_incrementally', text.slice(emittedText), id);
      void eventSource.emit('js_reasoning_token_received_fully', reasoning, id);
      void eventSource.emit('js_reasoning_token_received_incrementally', reasoning.slice(emittedReasoning), id);
      emittedText = text.length;
      emittedReasoning = reasoning.length;
    };
    const onText = (delta: string) => {
      text += delta;
      progress();
    };
    const onReasoning = (delta: string) => {
      reasoning += delta;
      progress();
    };

    // custom_api: another connection (its own address, key, model), or the chat's with other parameters
    const conn = inlineConnection(ca);
    const toolDefs = p.tools?.length ? p.tools.map((t: any) => ({ name: t.function?.name ?? t.name, description: t.function?.description ?? t.description ?? '', parameters: t.function?.parameters ?? t.parameters ?? {} })) : undefined;
    const req: LLMRequest = {
      ...ready.request,
      // settings of the chat's connection that would not mean the same on another
      ...(conn ? { reasoning_effort: undefined, web_search: undefined, logit_bias: undefined, tool_reasoning: undefined } : {}),
      messages: postProcess(messages, (conn ? conn.postProcessing : session.config.postProcessing) as PostProcessing ?? 'none', { charName: session.charName, userName: session.config.userName }, !!toolDefs),
      model: ca?.model || (conn ? '' : ready.request.model),
      max_tokens: pick(ca?.max_tokens, ready.request.max_tokens),
      temperature: pick(ca?.temperature, ready.request.temperature),
      frequency_penalty: pick(ca?.frequency_penalty, ready.request.frequency_penalty),
      presence_penalty: pick(ca?.presence_penalty, ready.request.presence_penalty),
      top_p: pick(ca?.top_p, ready.request.top_p),
      top_k: pick(ca?.top_k, ready.request.top_k),
      ...(toolDefs ? { tools: toolDefs, tool_choice: ['none', 'auto', 'required'].includes(p.tool_choice) ? (p.tool_choice as LLMRequest['tool_choice']) : undefined } : {}),
    };
    for (const k of Array.isArray(ca?.custom_exclude_body) ? ca.custom_exclude_body : []) delete (req as any)[k];
    const events = conn
      ? api.stream(conn, req, controller.signal, false, { source: 'script', chat: owner.file || undefined, character: owner.charName })
      : session.streamFn(req, controller.signal, { source: 'script' });
    for await (const ev of events) {
      controller.signal.throwIfAborted();
      if (ev.type === 'text') onText(ev.delta);
      else if (ev.type === 'reasoning') onReasoning(ev.delta);
      else if (ev.type === 'signature') signature += ev.delta;
      else if (ev.type === 'tool_call') {
        const t = (toolCalls[ev.index] ??= { id: ev.id, type: 'function', function: { name: '', arguments: '' } });
        if (ev.id) t.id = ev.id;
        if (ev.name) t.function.name += ev.name;
        if (ev.argsDelta) t.function.arguments += ev.argsDelta;
      } else if (ev.type === 'error') throw new Error(ev.message);
    }

    controller.signal.throwIfAborted();
    if (owner.closed || liveState.session !== owner) throw new Error('The source chat was closed during generation');
    const details = { reasoning, reasoning_signature: signature };
    if (p.tools?.length && toolCalls.length) {
      void eventSource.emit('js_generation_before_end', { message: text, ...(reasoning ? { reasoning } : {}) }, id);
      void eventSource.emit('js_generation_ended', text, id, reasoning || undefined);
      // providers number tool calls by their place among all the reply's blocks (Anthropic: after thinking
      // and text), so the array has holes where those were; the result lists the calls only
      return generateResult(text, { ...details, tool_calls: toolCalls.filter(Boolean) }, p.should_return_reasoning);
    }
    const result: { message: string; reasoning?: string } = { message: text, ...(reasoning ? { reasoning } : {}) };
    await eventSource.emit('js_generation_before_end', result, id);
    void eventSource.emit('js_generation_ended', result.message, id, reasoning || undefined);
    return generateResult(result.message, details, p.should_return_reasoning);
  } finally {
    releasePreparation?.();
    controllers.delete(id);
    pending.delete(id); finish();
  }
}

export async function generate(config: any = {}): Promise<any> {
  config.generation_id = config.generation_id || uuidv4();
  await eventSource.emit('js_generation_requested', config.generation_id, 'generate', config);
  if (config.preset_name && config.preset_name !== 'in_use') {
    // generate with another preset = generateRaw over that preset's prompts
    const preset = getPreset(config.preset_name);
    const enabled = preset.prompts.filter((p: any) => p.enabled);
    const inChat = enabled.filter((p: any) => p.position?.type === 'in_chat');
    const ordered = enabled.filter((p: any) => p.position?.type !== 'in_chat');
    const order = ordered
      .map((p: any) => (['worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'worldInfoAfter', 'dialogueExamples', 'chatHistory'].includes(p.id) ? snakeCase(p.id) : { role: p.role, content: p.content ?? '' }))
      .filter((p: any) => typeof p === 'string' || p.content.trim());
    const injects = [...(config.injects ?? []), ...inChat.map((p: any) => ({ position: 'in_chat', depth: p.position.depth, role: p.role, content: p.content ?? '' })).filter((p: any) => p.content.trim())];
    return runRaw({ ...config, ordered_prompts: order, injects, custom_api: { ...(config.custom_api ?? {}), max_tokens: preset.settings.max_completion_tokens, temperature: preset.settings.temperature } });
  }
  return run({
    generation_id: config.generation_id,
    user_input: config.user_input,
    use_preset: true,
    stream: config.should_stream ?? false,
    overrides: config.overrides ? { ...config.overrides } : undefined,
    injects: config.injects,
    max_chat_history: typeof config.max_chat_history === 'number' ? config.max_chat_history : undefined,
    custom_api: config.custom_api,
    tools: config.tools,
    tool_choice: config.tool_choice,
    json_schema: config.json_schema,
    should_return_reasoning: config.should_return_reasoning,
  });
}

export async function generateRaw(config: any = {}): Promise<any> {
  config.generation_id = config.generation_id || uuidv4();
  await eventSource.emit('js_generation_requested', config.generation_id, 'generateRaw', config);
  return runRaw(config);
}

function runRaw(config: any): Promise<any> {
  return run({
    response_length: config.response_length,
    stop: config.stop,
    prefill: config.prefill,
    generation_id: config.generation_id,
    user_input: config.user_input,
    use_preset: false,
    stream: config.should_stream ?? false,
    overrides: config.overrides,
    injects: config.injects,
    max_chat_history: typeof config.max_chat_history === 'number' ? config.max_chat_history : undefined,
    order: config.ordered_prompts,
    custom_api: config.custom_api,
    tools: config.tools,
    tool_choice: config.tool_choice,
    json_schema: config.json_schema,
    should_return_reasoning: config.should_return_reasoning,
  });
}

/** ST generateQuietPrompt (SillyTavern.generateQuietPrompt) */
export async function generateQuietPrompt(arg: any, quietToLoud = false, _skipWIAN = false): Promise<string> {
  const s = st.session;
  if (!s) throw new Error('no chat is open');
  const prompt = typeof arg === 'string' ? arg : arg?.quietPrompt ?? '';
  return s.generate('quiet', { quietPrompt: prompt, quietToLoud: typeof arg === 'object' ? !!arg?.quietToLoud : quietToLoud, skipWIAN: typeof arg === 'object' ? !!arg?.skipWIAN : _skipWIAN,
    quietName: arg?.quietName, forceChid: typeof arg?.forceChId === 'number' ? arg.forceChId : undefined, responseLength: arg?.responseLength,
    stoppingStrings: arg?.stop, prefill: arg?.prefill, trimToSentence: !!arg?.trimToSentence,
  });
}

export type { LLMMessage };
export { api };
