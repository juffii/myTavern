/**
 * SPreset compatibility: the preset extension SPreset stores per-preset JavaScript in
 * `extensions.SPreset`. `FinalRequestProcessing` runs on the final request before it is sent, the same
 * way SPreset's own fetch hook does it in ST: a function `({ request }) => request` over the ST-shaped
 * request (messages / tools / sampler fields).
 *
 * The preset must be trusted (the same list as Tavern Helper preset scripts): it is arbitrary code.
 * ChatSquash (history merged into one block), FinalRequestProcessing and the text form of
 * OutputPreprocessing are implemented; MessageInjections and the tool-call form are not.
 */
import { toSTWire, fromSTWire } from '@core/llm/st-wire';
import type { LLMRequest } from '@core/llm/types';
import { FunctionSandbox } from './function-sandbox';
import { st } from './state';

type Factory = (input: any) => any;
const factories = new Map<string, { factory: Factory; sandbox: FunctionSandbox }>();

export function spresetFinalRequestConfig(): { enabled: boolean; script: string } | null {
  const cfg = (st.preset as any)?.extensions?.SPreset?.FinalRequestProcessing;
  if (!cfg || typeof cfg !== 'object') return null;
  return { enabled: !!cfg.enabled, script: typeof cfg.script === 'string' ? cfg.script : '' };
}

/** The preset's FinalRequestProcessing script may run: enabled and the preset is trusted. */
export function spresetFinalRequestAvailable(): boolean {
  const cfg = spresetFinalRequestConfig();
  if (!cfg?.enabled || !cfg.script.trim()) return false;
  return !!st.presetName && (st.settings?.trustedPresetScripts ?? []).includes(st.presetName);
}

async function factoryFor(script: string): Promise<Factory> {
  const hit = factories.get(script);
  if (hit) return hit.factory;
  const sandbox = new FunctionSandbox();
  try {
    const factory = await sandbox.run((src: string) => (0, eval)(`(${src})`), [script]);
    if (typeof factory !== 'function') throw new Error('the script did not evaluate to a function');
    factories.set(script, { factory, sandbox });
    return factory;
  } catch (err) {
    sandbox.destroy(true);
    throw err;
  }
}

/** Apply the preset's FinalRequestProcessing to a request; the original request on any failure. */
export async function applySpresetFinalRequest(request: LLMRequest): Promise<LLMRequest> {
  if (!spresetFinalRequestAvailable()) return request;
  const script = spresetFinalRequestConfig()!.script;
  try {
    const factory = await factoryFor(script);
    const wire = toSTWire(request);
    const next = await factory({ request: wire });
    if (!next || typeof next !== 'object' || !Array.isArray((next as any).messages)) return request;
    const rebuilt = fromSTWire(next as Record<string, any>);
    return { ...request, ...rebuilt, messages: rebuilt.messages };
  } catch (err) {
    console.error('[SPreset] FinalRequestProcessing failed', err);
    return request;
  }
}

/** Drop the compiled scripts (preset changed / page torn down). */
export function resetSpresetScripts(): void {
  for (const { sandbox } of factories.values()) sandbox.destroy(true);
  factories.clear();
}

// ---- OutputPreprocessing -------------------------------------------------------------------------

export function spresetOutputConfig(): { enabled: boolean; consumeToolCalls: boolean; script: string } | null {
  const cfg = (st.preset as any)?.extensions?.SPreset?.OutputPreprocessing;
  if (!cfg || typeof cfg !== 'object') return null;
  return { enabled: !!cfg.enabled, consumeToolCalls: !!cfg.consumeToolCalls, script: typeof cfg.script === 'string' ? cfg.script : '' };
}

/**
 * ST SPreset OutputPreprocessing in its text form: `({ buffer, final, state }) => ({ output, hold, state })`.
 * `output` is the transformed text so far and `hold` is a suffix withheld until more text arrives; the
 * returned function gives only the not-yet-emitted part. The tool-call form (consumeToolCalls) is not
 * implemented: those presets get the plain stream.
 */
export function spresetOutputAvailable(): boolean {
  const cfg = spresetOutputConfig();
  if (!cfg?.enabled || cfg.consumeToolCalls || !cfg.script.trim()) return false;
  return !!st.presetName && (st.settings?.trustedPresetScripts ?? []).includes(st.presetName);
}

export type OutputPush = (delta: string, final?: boolean) => Promise<string>;export async function createSpresetOutputProcessor(): Promise<OutputPush | null> {
  if (!spresetOutputAvailable()) return null;
  let fn: Factory;
  try { fn = await factoryFor(spresetOutputConfig()!.script); } catch (err) { console.error('[SPreset] OutputPreprocessing failed to compile', err); return null; }
  let buffer = '', emitted = 0;
  let state: any = {};
  return async (delta, final = false) => {
    if (delta) buffer += delta;
    let res: any;
    try {
      res = await fn({ buffer, final, state });
    } catch (err) {
      console.error('[SPreset] OutputPreprocessing failed', err);
      const plain = buffer.slice(emitted);
      emitted = buffer.length;
      return plain;
    }
    state = res?.state ?? state;
    const output = typeof res?.output === 'string' ? res.output : buffer;
    const hold = final ? '' : (typeof res?.hold === 'string' ? res.hold : '');
    const stable = hold && output.endsWith(hold) ? output.slice(0, output.length - hold.length) : output;
    if (stable.length < emitted) emitted = stable.length;
    const out = stable.slice(emitted);
    emitted = stable.length;
    return out;
  };
}

// ---- ChatSquash ----------------------------------------------------------------------------------

export interface ChatSquashConfig {
  enabled: boolean;
  conditionalEnabled: boolean;
  conditionalTag: string;
  role: 'system' | 'user' | 'assistant';
  userPrefix: string;
  userSuffix: string;
  charPrefix: string;
  charSuffix: string;
  prefixSystem: string;
  suffixSystem: string;
  separator: string;
  postScriptEnabled: boolean;
  postScript: string;
}

export function spresetChatSquashConfig(): ChatSquashConfig | null {
  const cfg = (st.preset as any)?.extensions?.SPreset?.ChatSquash;
  if (!cfg || typeof cfg !== 'object') return null;
  const role = ['system', 'user', 'assistant'].includes(cfg.role) ? cfg.role : 'system';
  return {
    enabled: !!cfg.enabled,
    conditionalEnabled: !!cfg.conditional_enabled,
    conditionalTag: String(cfg.conditional_tag ?? ''),
    role,
    userPrefix: String(cfg.user_prefix ?? ''),
    userSuffix: String(cfg.user_suffix ?? ''),
    charPrefix: String(cfg.char_prefix ?? ''),
    charSuffix: String(cfg.char_suffix ?? ''),
    prefixSystem: String(cfg.prefix_system ?? ''),
    suffixSystem: String(cfg.suffix_system ?? ''),
    separator: cfg.enable_squashed_separator ? String(cfg.squashed_separator_string ?? '') : '',
    postScriptEnabled: !!cfg.squashed_post_script_enable,
    postScript: typeof cfg.squashed_post_script === 'string' ? cfg.squashed_post_script : '',
  };
}

export function spresetChatSquashAvailable(): boolean {
  const cfg = spresetChatSquashConfig();
  if (!cfg?.enabled) return false;
  return !!st.presetName && (st.settings?.trustedPresetScripts ?? []).includes(st.presetName);
}

/**
 * ST ChatSquash: the history before the latest user input is merged into one message with the preset's
 * prefixes/suffixes and separator, optionally post-processed by the preset's script. System prompts
 * stay where they are; the latest user input stays the last message.
 */
export async function applySpresetChatSquash(request: LLMRequest): Promise<LLMRequest> {
  if (!spresetChatSquashAvailable()) return request;
  const cfg = spresetChatSquashConfig()!;
  const messages = request.messages;
  const lastUser = messages.findLastIndex(m => m.role === 'user');
  const head = lastUser > 0 ? messages.slice(0, lastUser) : [...messages];
  const tail = lastUser > 0 ? messages.slice(lastUser) : [];
  if (cfg.conditionalEnabled && cfg.conditionalTag && !messages.some(m => String(m.content ?? '').includes(cfg.conditionalTag))) return request;

  const squashed = head.filter(m => m.role === 'user' || m.role === 'assistant');
  if (!squashed.length) return request;
  let text = squashed.map(m => {
    const prefix = m.role === 'user' ? cfg.userPrefix : cfg.charPrefix;
    const suffix = m.role === 'user' ? cfg.userSuffix : cfg.charSuffix;
    return `${prefix}${m.content ?? ''}${suffix}`;
  }).join(cfg.separator);
  text = `${cfg.prefixSystem}${text}${cfg.suffixSystem}`;
  if (cfg.postScriptEnabled && cfg.postScript.trim()) {
    try {
      const fn = await factoryFor(cfg.postScript);
      const out = await fn(text);
      if (typeof out === 'string') text = out;
    } catch (err) {
      console.error('[SPreset] ChatSquash post script failed', err);
    }
  }
  const systems = head.filter(m => m.role === 'system');
  const merged = { role: cfg.role, content: text } as LLMRequest['messages'][number];
  return { ...request, messages: [...systems, merged, ...tail] };
}

// ---- MessageInjections ---------------------------------------------------------------------------

export function spresetMessageInjectionsAvailable(): boolean {
  const cfg = (st.preset as any)?.extensions?.SPreset?.MessageInjections;
  if (!cfg || typeof cfg !== 'object') return false;
  const anyEnabled = Object.values(cfg as Record<string, any>).some(x => x && x.enabled);
  if (!anyEnabled) return false;
  return !!st.presetName && (st.settings?.trustedPresetScripts ?? []).includes(st.presetName);
}

/**
 * ST SPreset MessageInjections: enabled entries append an assistant message carrying their reasoning
 * and tool calls, followed by the tool messages of their tool results. Presets use it to force a tool
 * round (state sync) or to prefill an assistant turn.
 */
export function applySpresetMessageInjections(request: LLMRequest): LLMRequest {
  if (!spresetMessageInjectionsAvailable()) return request;
  const cfg = (st.preset as any).extensions.SPreset.MessageInjections as Record<string, any>;
  const injections = Object.values(cfg).filter(x => x && x.enabled);
  if (!injections.length) return request;
  const messages = [...request.messages];
  for (const injection of injections) {
    const calls = Array.isArray(injection.toolCalls) ? injection.toolCalls : [];
    const assistant: LLMRequest['messages'][number] = { role: 'assistant', content: String(injection.reasoning ?? '') };
    if (calls.length) {
      assistant.tool_calls = calls.map((call: any, i: number) => ({
        id: String(call?.id ?? `call_${i}`),
        name: String(call?.name ?? ''),
        arguments: typeof call?.arguments === 'string' ? call.arguments : JSON.stringify(call?.arguments ?? {}),
      }));
    }
    if (String(injection.signature ?? '')) assistant.reasoningSignature = String(injection.signature);
    if (assistant.content || assistant.tool_calls?.length) messages.push(assistant);
    for (const result of Array.isArray(injection.toolResults) ? injection.toolResults : []) {
      messages.push({
        role: 'tool',
        tool_call_id: String(result?.tool_call_id ?? result?.id ?? assistant.tool_calls?.[0]?.id ?? ''),
        content: typeof result?.content === 'string' ? result.content : String(result?.result ?? ''),
      });
    }
  }
  return { ...request, messages };
}

// ---- OutputPreprocessing.consumeToolCalls --------------------------------------------------------

export function spresetConsumeToolCallsAvailable(): boolean {
  const cfg = spresetOutputConfig();
  if (!cfg?.enabled || !cfg.consumeToolCalls) return false;
  return !!st.presetName && (st.settings?.trustedPresetScripts ?? []).includes(st.presetName);
}

export type ToolCallFormatter = (calls: Array<{ id?: string; name?: string; arguments: string }>, defaultText?: string) => Promise<string>;

/** The preset's formatter for consumed tool calls: `({ calls, defaultText }) => text`. */
export async function createSpresetToolCallFormatter(): Promise<ToolCallFormatter | null> {
  const fmt = (st.preset as any)?.extensions?.SPreset?.OutputPreprocessing?.toolCallFormatter;
  if (!fmt?.enabled || typeof fmt.script !== 'string' || !fmt.script.trim()) return null;
  let fn: Factory;
  try { fn = await factoryFor(fmt.script); } catch (err) { console.error('[SPreset] toolCallFormatter failed to compile', err); return null; }
  return async (calls, defaultText = '') => {
    try {
      const out = await fn({ calls, defaultText });
      return typeof out === 'string' ? out : String(out ?? '');
    } catch (err) {
      console.error('[SPreset] toolCallFormatter failed', err);
      return defaultText;
    }
  };
}
