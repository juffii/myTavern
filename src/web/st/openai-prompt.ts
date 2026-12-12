/**
 * ST scripts/openai.js: turning the chat into Chat Completion messages and a request, for extensions that
 * build a prompt themselves (Tavern Helper's generate). `prepareOpenAIMessages` lays the preset's prompt
 * out with myTavern's assembler (ChatSession.prepareOpenAIMessages); the rest follow ST's code.
 */
import { toSTMessage } from '@core/llm/content';
import type { PreparedOpenAIMessages } from '@core/session';
import { promptState as st, st as liveState, powerUser, name1, name2 } from './state';
import { eventSource, event_types } from './bus';
import { chatCompletionSettings } from './context';
import { ChatCompletionService } from './chat-completion-service';
import { parseExampleIntoIndividual } from './st-parity';

/** ST constants.js IGNORE_SYMBOL: a message with it in `extra` is left out of the prompt */
const IGNORE_SYMBOL = Symbol.for('ignore');
const character_names_behavior = { NONE: -1, DEFAULT: 0, COMPLETION: 1, CONTENT: 2 };

// ---- oai_settings ------------------------------------------------------------------------------------

/**
 * The keys of ST's `oai_settings` that a Chat Completion preset file holds, under the file's name where it
 * differs (ST openai.js settingsToUpdate). The connection ones are myTavern's connection profiles instead.
 * `stream_openai` is left out: Tavern Helper turns it off around a request and puts back what ST's streaming
 * checkbox shows, which in myTavern shows the preset, so writing it there would leave streaming off.
 */
const PRESET_KEYS: Record<string, string> = {
  temp_openai: 'temperature', freq_pen_openai: 'frequency_penalty', pres_pen_openai: 'presence_penalty', top_p_openai: 'top_p',
  top_k_openai: 'top_k', top_a_openai: 'top_a', min_p_openai: 'min_p', repetition_penalty_openai: 'repetition_penalty',
  ...Object.fromEntries([
    'max_context_unlocked', 'openai_max_context', 'openai_max_tokens', 'names_behavior', 'send_if_empty', 'impersonation_prompt',
    'new_chat_prompt', 'new_group_chat_prompt', 'new_example_chat_prompt', 'continue_nudge_prompt', 'bias_preset_selected',
    'wi_format', 'scenario_format', 'personality_format', 'group_nudge_prompt', 'prompts', 'prompt_order',
    'assistant_prefill', 'assistant_impersonation', 'use_sysprompt', 'squash_system_messages', 'media_inlining', 'inline_image_quality',
    'continue_prefill', 'continue_postfix', 'function_calling', 'tool_call_recurse_limit', 'tool_reasoning_mode', 'show_thoughts',
    'reasoning_effort', 'verbosity', 'enable_web_search', 'seed', 'n', 'request_images', 'request_image_aspect_ratio',
    'request_image_resolution', 'extensions',
  ].map(k => [k, k])),
};

/** The preset in use as last saved, and the save waiting for more changes (after the preset panel's way). */
let pendingSave: { name: string; preset: any; before: string; timer: ReturnType<typeof setTimeout> } | null = null;
function flushPresetSave(): void {
  const pending = pendingSave;
  if (!pending) return;
  clearTimeout(pending.timer);
  pendingSave = null;
  // a value a script set and put back (Tavern Helper turns streaming off around a request) leaves the file as it is
  if (JSON.stringify(pending.preset) === pending.before) return;
  void import('./data').then(m => m.savePresetKeepingSettings(pending.name, pending.preset)).catch(err => {
    console.error('[myTavern] Could not save the preset', err);
    (window as any).toastr?.error(String((err as Error)?.message ?? err), 'Could not save the preset');
  });
}
if (typeof window !== 'undefined') window.addEventListener('pagehide', flushPresetSave);

/** A preset value a script set on `oai_settings`: into the preset in use, the open chat, and its file. */
function editPresetInUse(key: string, value: unknown): void {
  const preset: any = liveState.preset;
  if (pendingSave && (pendingSave.preset !== preset || pendingSave.name !== liveState.presetName)) flushPresetSave();
  const before = pendingSave?.before ?? JSON.stringify(preset);
  preset[key] = value;
  if (pendingSave) clearTimeout(pendingSave.timer);
  pendingSave = { name: liveState.presetName, preset, before, timer: setTimeout(flushPresetSave, 1000) };
  void import('../store').then(m => m.applyLiveEdits());
}

/**
 * ST's `oai_settings`: one object, whose values follow the selected preset and connection. A preset value a
 * script assigns (Tavern Helper's replacePreset('in_use')) changes the preset in use and is saved to its
 * file; anything else assigned is kept (a connection setting) until the preset or the connection changes.
 * In a background chat's prompt hooks every assignment is kept that way, as the preset there is a copy.
 */
const assigned: Record<string, unknown> = {};
export const oaiSettings: Record<string, any> = new Proxy({}, {
  get: (_t, key) => (typeof key === 'string' && key in assigned ? assigned[key] : (chatCompletionSettings() as any)[key]),
  set: (_t, key, value) => {
    const presetKey = PRESET_KEYS[String(key)];
    if (presetKey && liveState.preset && st.preset === liveState.preset) {
      delete assigned[String(key)];
      editPresetInUse(presetKey, value);
    } else if (key === 'stream_openai' && value === (chatCompletionSettings() as any).stream_openai) {
      // streaming put back as the preset has it
      delete assigned[key];
    } else {
      assigned[String(key)] = value;
    }
    return true;
  },
  deleteProperty: (_t, key) => { delete assigned[String(key)]; return true; },
  has: (_t, key) => (typeof key === 'string' && key in assigned) || key in chatCompletionSettings(),
  ownKeys: () => [...new Set([...Object.keys(chatCompletionSettings()), ...Object.keys(assigned)])],
  getOwnPropertyDescriptor: (_t, key) => {
    const value = typeof key === 'string' && key in assigned ? assigned[key] : (chatCompletionSettings() as any)[key];
    return value === undefined && !(String(key) in assigned) ? undefined : { configurable: true, enumerable: true, writable: true, value };
  },
});
const forget = () => { for (const key of Object.keys(assigned)) delete assigned[key]; };
for (const event of [event_types.OAI_PRESET_CHANGED_AFTER, event_types.CHATCOMPLETION_SOURCE_CHANGED, event_types.CHATCOMPLETION_MODEL_CHANGED, event_types.CONNECTION_PROFILE_LOADED]) {
  if (event) eventSource.on(event, forget);
}

const currentModel = () => {
  const s = st.settings;
  return s?.profiles.find(x => x.id === s.activeProfile)?.model ?? '';
};

// ---- messages ----------------------------------------------------------------------------------------

/** ST getMediaDisplay / getMediaIndex */
const MEDIA_DISPLAY = ['list', 'gallery'];
const getMediaDisplay = (mes: any) => {
  const value = mes?.extra?.media_display || powerUser().media_display || 'list';
  return MEDIA_DISPLAY.includes(value) ? value : 'list';
};
const getMediaIndex = (mes: any) => {
  if (!Array.isArray(mes?.extra?.media)) return 0;
  const value = mes.extra?.media_index;
  return Number.isNaN(Number(value)) || value < 0 || value >= mes.extra.media.length ? 0 : value;
};

/** ST setOpenAIMessages: the chat as Chat Completion messages, newest first. */
export function setOpenAIMessages(chat: any[]): any[] {
  let j = 0;
  const messages: any[] = [];
  const settings = chatCompletionSettings();
  const currentApi = settings.chat_completion_source;
  const model = currentModel();
  const namesBehavior = Number(settings.names_behavior ?? character_names_behavior.DEFAULT);
  const group = !!st.groupId;
  const user = name1(), char = name2();
  for (let i = chat.length - 1; i >= 0; i--) {
    const mes = chat[j];
    let role = mes.is_user ? 'user' : 'assistant';
    let content = mes.mes;
    // a message flagged to be left out
    if (mes.extra?.[IGNORE_SYMBOL]) {
      j++;
      continue;
    }
    if (mes.extra?.type === 'narrator') role = 'system';
    // for groups or /sendas: the character's name before the text
    switch (namesBehavior) {
      case character_names_behavior.DEFAULT:
        if ((group && mes.name !== user) || (mes.force_avatar && mes.name !== user && mes.extra?.type !== 'narrator')) content = `${mes.name}: ${content}`;
        break;
      case character_names_behavior.CONTENT:
        if (mes.extra?.type !== 'narrator') content = `${mes.name}: ${content}`;
        break;
      default:
        break;
    }
    content = String(content ?? '').replace(/\r/gm, '');
    const invocations = mes?.extra?.tool_invocations?.slice();
    // thought signatures and reasoning only to the API and model that made them, and only the generating character's
    const isSameModel = mes?.extra?.api === currentApi && mes?.extra?.model === model;
    const isOtherGroupMember = group && mes.name !== char;
    const signature = isSameModel && !isOtherGroupMember ? mes?.extra?.reasoning_signature : null;
    const reasoning = isSameModel && !isOtherGroupMember ? String(mes?.extra?.reasoning ?? '') : '';
    if (Array.isArray(invocations)) {
      invocations.forEach((invocation: any, index: number) => {
        if (!isSameModel && (invocation.signature || invocation.reasoning)) {
          const copy = structuredClone(invocation);
          delete copy.signature;
          delete copy.reasoning;
          invocations[index] = copy;
        }
      });
    }
    messages[i] = { role, content, name: mes.name, media: mes?.extra?.media, mediaDisplay: getMediaDisplay(mes), mediaIndex: getMediaIndex(mes), invocations, signature, reasoning };
    j++;
  }
  return messages;
}

/** ST setOpenAIMessageExamples: the example blocks as Chat Completion messages (an array of arrays). */
export function setOpenAIMessageExamples(mesExamplesArray: string[]): any[] {
  const examples: any[] = [];
  for (const item of mesExamplesArray ?? []) {
    // <START> becomes {Example Dialogue:}, as ST does
    const replaced = String(item).replace(/<START>/i, '{Example Dialogue:}').replace(/\r/gm, '');
    examples.push(parseExampleIntoIndividual(replaced, true));
  }
  return examples;
}

export let openai_messages_count = 0;

/**
 * ST prepareOpenAIMessages: the prompt the preset makes around the given parts, as [messages, token counts].
 * As in ST, CHAT_COMPLETION_PROMPT_READY is emitted with the messages, which listeners may edit.
 */
export async function prepareOpenAIMessages(data: PreparedOpenAIMessages & Record<string, any>, dryRun = false): Promise<[any[] | null, Record<string, number> | false]> {
  const session = st.session;
  if (!session) return [null, false];
  const messages = await session.prepareOpenAIMessages({
    type: data.type,
    charDescription: data.charDescription,
    charPersonality: data.charPersonality,
    scenario: data.Scenario ?? data.scenario,
    personaDescription: data.personaDescription,
    worldInfoBefore: data.worldInfoBefore,
    worldInfoAfter: data.worldInfoAfter,
    bias: data.bias,
    quietPrompt: data.quietPrompt,
    systemPromptOverride: data.systemPromptOverride,
    jailbreakPromptOverride: data.jailbreakPromptOverride,
    messages: data.messages,
    messageExamples: data.messageExamples,
  });
  const chat = messages.map(toSTMessage);
  const eventData = { chat, dryRun };
  await eventSource.emit(event_types.CHAT_COMPLETION_PROMPT_READY, eventData);
  openai_messages_count = eventData.chat.filter((x: any) => !x?.tool_calls && ['user', 'assistant', 'tool'].includes(x?.role)).length || 0;
  return [eventData.chat, {}];
}

// ---- requests ----------------------------------------------------------------------------------------

/** ST getCustomStoppingStrings: the stop strings from the settings, with the ephemeral ones scripts add. */
function stoppingStrings(): string[] {
  const ephemeral = [...(((globalThis as any).__mtEphemeralStops ?? new Set()) as Set<string>)];
  try {
    const list = JSON.parse(String(powerUser().custom_stopping_strings ?? '[]'));
    return [...(Array.isArray(list) ? list.map(String) : []), ...ephemeral].filter(Boolean);
  } catch {
    return ephemeral;
  }
}

/**
 * ST createGenerationParameters: the body of a Chat Completion request (`/api/backends/chat-completions/generate`)
 * from the settings, for the selected connection. myTavern's server sends it as the connection asks.
 */
export async function createGenerationParameters(settings: Record<string, any>, model: string, type: string, messages: any[], { jsonSchema = null, tools, tool_choice }: { jsonSchema?: any; tools?: any[]; tool_choice?: unknown } = {}) {
  if (!Array.isArray(messages)) throw new Error('messages must be an array');
  messages = messages.filter(msg => msg && typeof msg === 'object');
  const s = settings ?? oaiSettings;
  const isQuiet = type === 'quiet';
  const isImpersonate = type === 'impersonate';
  const isContinue = type === 'continue';
  const stream = !!s.stream_openai && !isQuiet;
  const canMultiSwipe = Number(s.n ?? 1) > 1 && !isContinue && !isImpersonate && !isQuiet;
  const num = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : Number(v));
  const groupNames = st.groupId ? st.session?.config.groupNames ?? [] : [];
  const generate_data: Record<string, any> = ChatCompletionService.createRequestData({
    type,
    messages,
    model,
    temperature: num(s.temp_openai ?? s.temperature),
    frequency_penalty: num(s.freq_pen_openai ?? s.frequency_penalty),
    presence_penalty: num(s.pres_pen_openai ?? s.presence_penalty),
    top_p: num(s.top_p_openai ?? s.top_p),
    top_k: num(s.top_k_openai ?? s.top_k),
    min_p: num(s.min_p_openai ?? s.min_p),
    top_a: num(s.top_a_openai ?? s.top_a),
    repetition_penalty: num(s.repetition_penalty_openai ?? s.repetition_penalty),
    max_tokens: num(s.openai_max_tokens),
    stream,
    logit_bias: {},
    stop: stoppingStrings(),
    chat_completion_source: s.chat_completion_source,
    n: canMultiSwipe ? Number(s.n) : undefined,
    user_name: name1(),
    char_name: name2(),
    group_names: groupNames,
    include_reasoning: !!s.show_thoughts,
    reasoning_effort: s.reasoning_effort,
    verbosity: s.verbosity,
    enable_web_search: !!s.enable_web_search,
    request_images: !!s.request_images,
    custom_prompt_post_processing: s.custom_prompt_post_processing,
    seed: num(s.seed) !== undefined && Number(s.seed) >= 0 ? Number(s.seed) : undefined,
    ...(s.chat_completion_source === 'custom' ? { custom_url: s.custom_url, custom_include_body: s.custom_include_body, custom_exclude_body: s.custom_exclude_body, custom_include_headers: s.custom_include_headers } : {}),
    ...(s.reverse_proxy ? { reverse_proxy: s.reverse_proxy, proxy_password: s.proxy_password } : {}),
    ...(s.chat_completion_source === 'openrouter' ? { middleout: s.openrouter_middleout, use_fallback: s.openrouter_use_fallback, provider: s.openrouter_providers, quantizations: s.openrouter_quantizations, allow_fallbacks: s.openrouter_allow_fallbacks } : {}),
    ...(Array.isArray(tools) && tools.length ? { tools, tool_choice: tool_choice ?? 'auto' } : {}),
    ...(jsonSchema ? { json_schema: jsonSchema } : {}),
  });
  return { generate_data, stream, canMultiSwipe };
}

/**
 * ST sendOpenAIRequest: sends `messages` with the settings; the response data, or with streaming on the
 * function whose generator yields `{ text, swipes, toolCalls, state }`.
 */
export async function sendOpenAIRequest(type: string, messages: any[], signal?: AbortSignal | null, { jsonSchema = null }: { jsonSchema?: any } = {}): Promise<any> {
  signal ??= new AbortController().signal;
  const { generate_data, stream } = await createGenerationParameters(oaiSettings, currentModel(), type, messages, { jsonSchema });
  await eventSource.emit(event_types.CHAT_COMPLETION_SETTINGS_READY, generate_data);
  return ChatCompletionService.sendRequest({ ...generate_data, stream }, false, signal);
}

/**
 * ST getStreamingReply: the text of one streamed chunk, its reasoning added to `state.reasoning` (when
 * thoughts are shown) and pictures to `state.images`. myTavern's server streams every source as OpenAI-style
 * chunks; Claude's and Google's own chunk shapes are read too.
 */
export function getStreamingReply(data: any, state: any, { overrideShowThoughts = null }: { chatCompletionSource?: string | null; overrideShowThoughts?: boolean | null } = {}): string {
  const showThoughts = overrideShowThoughts ?? oaiSettings.show_thoughts;
  state ??= {};
  state.reasoning ??= '';
  state.images ??= [];
  state.toolSignatures ??= {};
  if (Array.isArray(data?.choices)) {
    const choice = data.choices[0] ?? {};
    const delta = choice.delta ?? choice.message ?? {};
    if (showThoughts) state.reasoning += String(delta.reasoning_content ?? delta.reasoning ?? '');
    if (typeof delta.signature === 'string' && delta.signature) state.signature = (state.signature ?? '') + delta.signature;
    const images = (delta.images ?? []).filter((x: any) => x?.type === 'image_url').map((x: any) => x?.image_url?.url).filter((url: unknown) => typeof url === 'string' && url.startsWith('data:'));
    if (images.length) state.images.push(...images);
    return String(delta.content ?? choice.text ?? '');
  }
  if (data?.delta) {
    if (showThoughts) state.reasoning += String(data.delta.thinking ?? '');
    return String(data.delta.text ?? '');
  }
  const parts = data?.candidates?.[0]?.content?.parts ?? [];
  if (showThoughts) state.reasoning += parts.filter((x: any) => x.thought).map((x: any) => x.text)[0] ?? '';
  return parts.filter((x: any) => !x.thought).map((x: any) => x.text)[0] ?? '';
}

/** ST reasoning.js extractReasoningFromData: the reasoning of a non-streamed response (when thoughts are shown). */
export function extractReasoningFromData(data: any, { ignoreShowThoughts = false }: { mainApi?: string | null; ignoreShowThoughts?: boolean; textGenType?: string | null; chatCompletionSource?: string | null } = {}): string {
  if (!ignoreShowThoughts && !oaiSettings.show_thoughts) return '';
  // myTavern's server answers every source in the OpenAI shape; Claude's and Google's own are read too
  const message = data?.choices?.[0]?.message;
  if (message) return String(message.reasoning_content ?? message.reasoning ?? '');
  if (Array.isArray(data?.content)) return data.content.filter((part: any) => part.type === 'thinking').map((part: any) => part.thinking).join('\n\n');
  return data?.responseContent?.parts?.filter((part: any) => part.thought)?.map((part: any) => part.text)?.join('\n\n') ?? '';
}
