import { st } from './state';
import { sourceOf } from '@core/llm/connections';
import { loadPresetData } from './data';

/** SillyTavern custom-request.js API, using the local provider proxy. */
export class ChatCompletionService {
  static TYPE = 'openai';
  static createRequestData(custom: Record<string, any> = {}): Record<string, any> {
    const profile = st.settings?.profiles.find(p => p.id === st.settings?.activeProfile), source = profile && sourceOf(profile);
    const sameSource = !custom.chat_completion_source || custom.chat_completion_source === source?.id;
    const payload = { stream: false, model: sameSource ? profile?.model : undefined, chat_completion_source: source?.id, ...(sameSource && source?.id === 'custom' ? { custom_url: profile?.baseUrl } : sameSource && source?.proxy && profile?.baseUrl !== source.url ? { reverse_proxy: profile?.baseUrl } : {}), use_sysprompt: true, ...custom };
    return Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== undefined));
  }
  static async presetToGeneratePayload(preset: Record<string, any>, overridePreset: Record<string, any> = {}, overridePayload: Record<string, any> = {}) {
    if (!preset || typeof preset !== 'object') throw new Error('Invalid preset: must be an object');
    const p = { ...preset, ...overridePreset }, payload: Record<string, any> = {};
    const fields: Record<string, string> = { temperature: 'temperature', top_p: 'top_p', top_k: 'top_k', min_p: 'min_p', top_a: 'top_a', repetition_penalty: 'repetition_penalty', openrouter_middleout: 'middleout', frequency_penalty: 'frequency_penalty', presence_penalty: 'presence_penalty', openai_max_tokens: 'max_tokens', stream_openai: 'stream', seed: 'seed', reasoning_effort: 'reasoning_effort', verbosity: 'verbosity', custom_url: 'custom_url', custom_prompt_post_processing: 'custom_prompt_post_processing', n: 'n', stop: 'stop' };
    for (const [from, to] of Object.entries(fields)) if (p[from] !== undefined) payload[to] = p[from];
    return this.createRequestData({ ...payload, ...overridePayload });
  }
  static async processRequest(requestData: Record<string, any>, options: { presetName?: string } = {}, extractData = true, signal: AbortSignal | null = null): Promise<any> {
    let payload = this.createRequestData(requestData);
    if (options.presetName) { const preset = await loadPresetData(options.presetName); if (preset) payload = await this.presetToGeneratePayload(preset, {}, payload); }
    return this.sendRequest(payload, extractData, signal);
  }
  static async sendRequest(data: Record<string, any>, extractData = true, signal: AbortSignal | null = null): Promise<any> {
    const response = await fetch('/api/backends/chat-completions/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data), signal: signal ?? undefined });
    if (!response.ok) throw new Error(`HTTP ${response.status}: ${await response.text()}`);
    if (!data.stream) {
      const json = await response.json(); if (json.error) throw new Error(String(json.error.message ?? json.error));
      if (!extractData) return json;
      const message = json.choices?.[0]?.message ?? {}, content = message.content ?? '';
      return { content: data.json_schema ? JSON.parse(content) : content, reasoning: message.reasoning_content ?? message.reasoning ?? '', ...(message.tool_calls?.length ? { tool_calls: message.tool_calls } : {}) };
    }
    if (!response.body) throw new Error('Missing response stream');
    // ST resolves to the generator function (custom-request.js `return async function* streamData()`):
    // callers iterate `generator()`, and script.js stores it as streamingProcessor.generator
    return async function* () {
      const reader = response.body!.getReader(), decoder = new TextDecoder();
      let buffer = '', text = ''; const swipes: string[] = [], state: Record<string, any> = { reasoning: '', images: [], signature: '', toolSignatures: {}, toolCalls: [] };
      try {
        for (;;) {
          const { value, done } = await reader.read(); buffer += decoder.decode(value, { stream: !done });
          if (done && buffer) buffer += '\n\n';
          buffer = buffer.replace(/\r\n/g, '\n'); let end: number;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const event = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            const raw = event.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
            if (!raw) continue; if (raw === '[DONE]') return;
            const json = JSON.parse(raw); if (json.error) throw new Error(String(json.error.message ?? json.error));
            for (const choice of json.choices ?? []) {
              const delta = choice.delta ?? choice.message ?? {}, content = typeof delta.content === 'string' ? delta.content : '';
              if (choice.index > 0) swipes[choice.index - 1] = (swipes[choice.index - 1] ?? '') + content; else text += content;
              state.reasoning += delta.reasoning_content ?? delta.reasoning ?? delta.thinking ?? '';
              // the reasoning's signature (Claude), sent back with the message for tool calls to keep their thinking
              if (typeof delta.signature === 'string') state.signature += delta.signature;
              for (const part of delta.tool_calls ?? []) { const call = state.toolCalls[part.index ?? 0] ??= { id: part.id, type: 'function', function: { name: '', arguments: '' } }; if (part.id) call.id = part.id; call.function.name += part.function?.name ?? ''; call.function.arguments += part.function?.arguments ?? ''; }
            }
            yield { text, swipes: [...swipes], state: { ...state }, logprobs: json.choices?.[0]?.logprobs ?? null };
          }
          if (done) return;
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    };
  }
}
