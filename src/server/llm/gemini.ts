/**
 * Google AI Studio's own Gemini API (generateContent), as ST's sendMakerSuiteRequest / convertGooglePrompt use it:
 * system instruction, function calling with thought signatures, thinking budgets and levels, Google Search,
 * image output and inline image / video / audio input.
 */
import type { ConnectionProfile, LLMMessage, LLMRequest, LLMStreamEvent } from '../../core/llm/types';
import { errorText, readSSE } from './sse';

export const GEMINI_URL = 'https://generativelanguage.googleapis.com';

/**
 * ST GEMINI_SAFETY: every adjustable filter off.
 * v1beta.SafetySetting is `category` + `threshold` here (the Interactions API's `type` value is rejected
 * by :generateContent with "Unknown name \"type\""). HARM_CATEGORY_JAILBREAK is newer than ST's list and
 * covers "prompts attempting to bypass the safety guidelines", so it has to be off as well. The built-in
 * core-harm protection (child safety) is not one of these and is not adjustable.
 */
const SAFETY = ['HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_SEXUALLY_EXPLICIT', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_CIVIC_INTEGRITY', 'HARM_CATEGORY_JAILBREAK']
  .map(category => ({ category, threshold: 'OFF' }));

/** ST's image generation models (responseModalities text + image) */
const IMAGE_MODELS = ['gemini-2.0-flash-exp', 'gemini-2.0-flash-exp-image-generation', 'gemini-2.0-flash-preview-image-generation', 'gemini-2.5-flash-image-preview', 'gemini-2.5-flash-image', 'gemini-3-pro-image', 'gemini-3.1-flash-image'];
const NO_SEARCH_MODELS = ['gemini-2.0-flash-lite', 'gemini-2.0-flash-lite-001', 'gemini-2.0-flash-lite-preview-02-05', 'gemini-robotics-er-1.5-preview'];
const MEDIA_RESOLUTION: Record<string, string> = { low: 'media_resolution_low', high: 'media_resolution_high' };
/** Gemini 3 and after need a signature on replayed function calls; ST's bypass value stands in for a missing one. */
export const SKIP_SIGNATURE = 'skip_thought_signature_validator';

/** Gemini 3 and the generations after it (Gemini 4: gemini-4-argon) */
export const isGemini3Plus = (m: string) => /gemini-(?:[3-9]|[1-9]\d)(?![\d])/.test(m);
/** Gemini 4 and after: thinking levels low / medium / high (https://ai.google.dev/gemini-api/docs/thinking) */
const isGemini4Plus = (m: string) => /gemini-(?:[4-9]|[1-9]\d)(?![\d])/.test(m);
const isThinkingConfigModel = (m: string) => (/^gemini-2.5-(flash|pro)/.test(m) && !/-image(-preview)?$/.test(m)) || /^gemini-3[.\d]*-(flash|pro)/.test(m) || (isGemini4Plus(m) && !/-image/.test(m));
/** sampling parameters ignored (https://ai.google.dev/gemini-api/docs/latest-model): the newest 3.x Flash models, Gemini 4 */
const noSamplingModel = (m: string) => /gemini-3\.[678]-flash|gemini-3\.5-flash-lite/.test(m) || isGemini4Plus(m);
const noPrefillModel = (m: string) => /gemini-3\.[678]-flash|gemini-3\.5-flash-lite/.test(m);

/** ST calculateGoogleBudgetTokens: a thinking budget (2.5) or level (3 and after); undefined = the model's default. */
export function geminiThinking(model: string, effort: string | undefined, maxTokens: number): number | string | undefined {
  const e = effort || 'auto';
  if (isGemini4Plus(model)) return ({ min: 'low', low: 'low', medium: 'medium', high: 'high', max: 'high' } as Record<string, string>)[e];
  if (/gemini-3[.\d]*-pro/.test(model)) return ({ min: 'low', low: 'low', medium: 'low', high: 'high', max: 'high' } as Record<string, string>)[e];
  if (/gemini-3[.\d]*-flash/.test(model)) {
    // https://ai.google.dev/gemini-api/docs/models/gemini-3.7-flash
    const noMinimal = /gemini-3\.[78]-flash/.test(model);
    return ({ min: noMinimal ? 'low' : 'minimal', low: 'low', medium: 'medium', high: 'high', max: 'high' } as Record<string, string>)[e];
  }
  if (e === 'auto') return -1;
  const share: Record<string, number> = { low: 0.1, medium: 0.25, high: 0.5, max: 1 };
  if (/flash-lite/.test(model)) return e === 'min' ? 0 : Math.max(Math.min(Math.floor(maxTokens * (share[e] ?? 0)), 24576), 512);
  if (/flash/.test(model)) return e === 'min' ? 0 : Math.min(Math.floor(maxTokens * (share[e] ?? 0)), 24576);
  if (/pro/.test(model)) return Math.max(Math.min(e === 'min' ? 128 : Math.floor(maxTokens * (share[e] ?? 0)), 32768), 128);
  return undefined;
}

/** The thought signatures of a Gemini reply, kept as the message's reasoningSignature. */
interface GeminiSignatures { gemini: { text?: string; calls?: Array<string | null> } }
export function signaturesOf(signature: string | undefined): GeminiSignatures['gemini'] | undefined {
  if (!signature?.startsWith('{')) return undefined;
  try {
    const parsed = JSON.parse(signature) as Partial<GeminiSignatures>;
    return parsed.gemini && typeof parsed.gemini === 'object' ? parsed.gemini : undefined;
  } catch {
    return undefined;
  }
}

/** Gemini takes an OpenAPI subset of JSON Schema: other keywords are dropped, a type list becomes nullable. */
const SCHEMA_KEYS = new Set(['type', 'format', 'title', 'description', 'nullable', 'enum', 'maxItems', 'minItems', 'properties', 'required', 'minProperties', 'maxProperties', 'minLength', 'maxLength', 'pattern', 'example', 'anyOf', 'propertyOrdering', 'default', 'items', 'minimum', 'maximum']);
export function geminiSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(geminiSchema);
  if (!schema || typeof schema !== 'object') return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (!SCHEMA_KEYS.has(key)) continue;
    if (key === 'properties' && value && typeof value === 'object') out.properties = Object.fromEntries(Object.entries(value).map(([k, v]) => [k, geminiSchema(v)]));
    else if (key === 'type' && Array.isArray(value)) {
      const types = value.filter(t => t !== 'null');
      out.type = types[0] ?? 'string';
      if (types.length < value.length) out.nullable = true;
    } else out[key] = key === 'items' || key === 'anyOf' ? geminiSchema(value) : value;
  }
  return out;
}

const parseArgs = (text: string): unknown => {
  try {
    return JSON.parse(text || '{}');
  } catch {
    return {};
  }
};

/** ST convertGooglePrompt: Gemini contents (user / model) and the system instruction. */
export function geminiContents(messages: LLMMessage[], model: string, useSystemPrompt: boolean): { contents: Array<{ role: string; parts: Array<Record<string, any>> }>; system: string[] } {
  const msgs = [...messages];
  const system: string[] = [];
  if (useSystemPrompt) while (msgs.length > 1 && msgs[0].role === 'system') system.push(msgs.shift()!.content);
  const toolNames = new Map<string, string>();
  const contents: Array<{ role: string; parts: Array<Record<string, any>> }> = [];
  const gemini3 = isGemini3Plus(model);
  msgs.forEach((m, index) => {
    const role = m.role === 'assistant' ? (noPrefillModel(model) && index === msgs.length - 1 ? 'user' : 'model') : 'user';
    const parts: Array<Record<string, any>> = [];
    const named = (text: string) => (m.name && m.role !== 'tool' && !text.startsWith(`${m.name}: `) ? `${m.name}: ${text}` : text);
    const inline = (url: unknown, fallback: string, detail?: string) => {
      const data = /^data:([^;,]+)?(?:;[^,]*)?,(.*)$/s.exec(String(url ?? ''));
      if (!data) return;
      const resolution = detail ? MEDIA_RESOLUTION[detail] : undefined;
      parts.push({ inlineData: { mimeType: data[1] || fallback, data: data[2] }, ...(gemini3 && resolution ? { mediaResolution: { level: resolution } } : {}) });
    };
    if (m.role === 'tool') {
      const name = toolNames.get(m.tool_call_id ?? '') ?? m.name ?? 'unknown';
      const response = { functionResponse: { name, response: { name, content: m.content } } };
      parts.push(response);
      const at = parts.length;
      for (const b of m.blocks ?? []) if (b.type === 'image_url') inline(b.image_url?.url, 'image/png');
      // Gemini 3 and after take a result's pictures in it (multimodal function responses); before, they follow it
      if (gemini3 && parts.length > at) (response.functionResponse as Record<string, unknown>).parts = parts.splice(at).map(({ inlineData }) => ({ inlineData }));
    } else if (m.blocks) {
      for (const b of m.blocks) {
        if (b.type === 'text') parts.push({ text: named(String(b.text ?? '')) });
        else if (b.type === 'image_url') inline(b.image_url?.url, 'image/png', b.image_url?.detail);
        else if (b.type === 'video_url') inline(b.video_url?.url, 'video/mp4', b.video_url?.detail);
        else if (b.type === 'audio_url') inline(b.audio_url?.url, 'audio/mpeg');
      }
    } else if (m.content) parts.push({ text: named(m.content) });
    const signatures = m.role === 'assistant' ? signaturesOf(m.reasoningSignature) : undefined;
    (m.tool_calls ?? []).forEach((call, i) => {
      toolNames.set(call.id, call.name);
      const signature = signatures?.calls?.[i] ?? (gemini3 ? SKIP_SIGNATURE : undefined);
      parts.push({ functionCall: { name: call.name, args: parseArgs(call.arguments) }, ...(signature ? { thoughtSignature: signature } : {}) });
    });
    // the reply's own signature goes back on its text; Gemini 3 image models want the bypass on what they made
    if (role === 'model') for (const part of parts) {
      if (signatures?.text && typeof part.text === 'string') part.thoughtSignature = signatures.text;
      else if (gemini3 && /-image/.test(model) && !part.thoughtSignature && (typeof part.text === 'string' || part.inlineData)) part.thoughtSignature = SKIP_SIGNATURE;
    }
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) {
      // consecutive turns of a role merge, texts joined (ST)
      for (const part of parts) {
        const textPart = typeof part.text === 'string' && !part.thoughtSignature ? last.parts.find(p => typeof p.text === 'string' && !p.thoughtSignature) : undefined;
        if (textPart) textPart.text += `\n\n${part.text}`;
        else last.parts.push(part);
      }
    } else contents.push({ role, parts });
  });
  if (!contents.length) contents.push({ role: 'user', parts: [{ text: '' }] });
  return { contents, system };
}

export function buildGeminiBody(profile: ConnectionProfile, req: LLMRequest): Record<string, unknown> {
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const isGemma = /gemma-3/.test(model);
  const imageModality = !!req.request_images && (IMAGE_MODELS.includes(model) || /-image(-preview)?$/.test(model));
  const useSystemPrompt = !imageModality && !isGemma && req.use_sysprompt !== false;
  const { contents, system } = geminiContents(req.messages, model, useSystemPrompt);
  const format = req.response_format as { type?: string; json_schema?: any } | undefined;
  const schema: any = format?.json_schema ?? req.json_schema;
  const generationConfig: Record<string, unknown> = {
    candidateCount: 1,
    ...(req.stop?.length ? { stopSequences: req.stop } : {}),
    ...(req.max_tokens ? { maxOutputTokens: req.max_tokens } : {}),
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.top_p !== undefined ? { topP: req.top_p } : {}),
    ...(req.top_k ? { topK: req.top_k } : {}),
    ...(typeof req.seed === 'number' && req.seed >= 0 ? { seed: req.seed } : {}),
    ...(schema ? { responseMimeType: 'application/json', responseSchema: geminiSchema(schema.schema ?? schema) } : format?.type === 'json_object' ? { responseMimeType: 'application/json' } : {}),
  };
  // https://ai.google.dev/gemini-api/docs/latest-model#api-changes-and-parameter-updates
  if (noSamplingModel(model)) for (const key of ['temperature', 'topP', 'topK', 'candidateCount']) delete generationConfig[key];
  if (imageModality) {
    generationConfig.responseModalities = ['text', 'image'];
    const imageConfig: Record<string, string> = {};
    if (req.image_size && isGemini3Plus(model)) imageConfig.imageSize = req.image_size;
    if (req.image_aspect_ratio) imageConfig.aspectRatio = req.image_aspect_ratio;
    if (Object.keys(imageConfig).length) generationConfig.imageConfig = imageConfig;
  }
  if (isThinkingConfigModel(model)) {
    const thinking = geminiThinking(model, req.reasoning_effort, req.max_tokens || 4096);
    generationConfig.thinkingConfig = {
      includeThoughts: true,
      ...(typeof thinking === 'number' ? { thinkingBudget: thinking } : typeof thinking === 'string' ? { thinkingLevel: thinking } : {}),
    };
  }
  const tools: Array<Record<string, unknown>> = [];
  if (req.tools?.length && !imageModality && !isGemma) {
    tools.push({ function_declarations: req.tools.map(t => {
      const parameters = geminiSchema(t.parameters) as Record<string, any> | undefined;
      const empty = !parameters?.properties || !Object.keys(parameters.properties).length;
      return { name: t.name, description: t.description, ...(empty ? {} : { parameters }) };
    }) });
  }
  // ST: Google Search only without function calling
  if (req.web_search && !imageModality && !isGemma && !model.includes('learnlm') && !NO_SEARCH_MODELS.includes(model) && !tools.length) tools.push({ google_search: {} });
  const body: Record<string, unknown> = { contents, safetySettings: SAFETY, generationConfig };
  if (useSystemPrompt && system.length) body.systemInstruction = { parts: system.map(text => ({ text })) };
  if (tools.length) {
    body.tools = tools;
    const mode = req.tool_choice === 'none' ? 'NONE' : req.tool_choice === 'required' ? 'ANY' : req.tool_choice === 'auto' ? 'AUTO' : undefined;
    if (mode && tools.some(t => t.function_declarations)) body.toolConfig = { functionCallingConfig: { mode } };
  }
  const result = { ...body, ...(profile.extraBody ?? {}) };
  delete result.model;
  for (const key of profile.excludeBody ?? []) delete result[key];
  return result;
}

/** The API root: a proxy may already end in its version. */
function apiBase(profile: ConnectionProfile): string {
  const base = profile.baseUrl.replace(/\/+$/, '') || GEMINI_URL;
  return /\/v1(beta|alpha)?\d*$/.test(base) ? base : `${base}/v1beta`;
}

export async function* streamGemini(profile: ConnectionProfile, key: string | null, req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const model = typeof profile.extraBody?.model === 'string' ? profile.extraBody.model : req.model || profile.model;
  const stream = req.stream !== false;
  const url = `${apiBase(profile)}/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(profile.extraHeaders ?? {}) };
  if (key) headers['x-goog-api-key'] = key;
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(buildGeminiBody(profile, req)), signal });
  } catch (err) {
    if (signal.aborted) return;
    yield { type: 'error', message: `request failed: ${(err as Error).message}` };
    return;
  }
  if (!res.ok || !res.body) {
    yield { type: 'error', message: `${res.status} ${await errorText(res)}`, status: res.status };
    return;
  }
  const reader = new GeminiReader();
  if (stream) {
    for await (const ev of readSSE(res.body, signal)) {
      let chunk: any;
      try {
        chunk = JSON.parse(ev.data);
      } catch {
        continue;
      }
      yield* reader.read(chunk);
    }
  } else yield* reader.read(await res.json());
  yield* reader.end();
}

/** Turns generateContent chunks into stream events: text, thoughts, function calls, images, signatures and usage. */
export class GeminiReader {
  private calls = 0;
  private callSignatures: Array<string | null> = [];
  private textSignature: string | undefined;
  private usage: any;
  private model: string | undefined;
  private finish: string | undefined;
  private blocked: string | undefined;
  private produced = false;

  *read(chunk: any): Generator<LLMStreamEvent> {
    if (chunk?.error) {
      yield { type: 'error', message: chunk.error.message ?? 'stream error', status: chunk.error.code };
      return;
    }
    if (chunk?.usageMetadata) this.usage = chunk.usageMetadata;
    if (chunk?.modelVersion) this.model = chunk.modelVersion;
    if (chunk?.promptFeedback?.blockReason) this.blocked = chunk.promptFeedback.blockReason;
    const candidate = chunk?.candidates?.[0];
    if (!candidate) return;
    if (candidate.finishReason) this.finish = candidate.finishReason;
    for (const part of candidate.content?.parts ?? []) {
      if (part.functionCall) {
        const index = this.calls++;
        this.callSignatures[index] = part.thoughtSignature ?? null;
        this.produced = true;
        yield { type: 'tool_call', index, id: part.functionCall.id || `call_${Date.now().toString(36)}_${index}`, name: part.functionCall.name, argsDelta: JSON.stringify(part.functionCall.args ?? {}) };
        continue;
      }
      if (part.thoughtSignature) this.textSignature = part.thoughtSignature;
      if (part.inlineData?.data) {
        this.produced = true;
        yield { type: 'image', url: `data:${part.inlineData.mimeType || 'image/png'};base64,${part.inlineData.data}` };
      } else if (typeof part.text === 'string' && part.text) {
        if (part.thought) yield { type: 'reasoning', delta: part.text };
        else {
          this.produced = true;
          yield { type: 'text', delta: part.text };
        }
      }
    }
  }

  *end(): Generator<LLMStreamEvent> {
    if (this.blocked && !this.produced) {
      yield { type: 'error', message: `Prompt was blocked due to: ${this.blocked}` };
      return;
    }
    if (this.textSignature || this.callSignatures.some(Boolean)) {
      const gemini: GeminiSignatures['gemini'] = {};
      if (this.textSignature) gemini.text = this.textSignature;
      if (this.callSignatures.some(Boolean)) gemini.calls = this.callSignatures;
      yield { type: 'signature', delta: JSON.stringify({ gemini }) };
    }
    if (this.usage) {
      const u = this.usage;
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      // output is billed with the thoughts
      yield { type: 'usage', input: num(u.promptTokenCount) + num(u.toolUsePromptTokenCount), output: num(u.candidatesTokenCount) + num(u.thoughtsTokenCount), cached: num(u.cachedContentTokenCount) || undefined, reasoning: num(u.thoughtsTokenCount) || undefined, ...(this.model ? { model: this.model } : {}) };
    }
    yield { type: 'done', finishReason: this.finish?.toLowerCase() };
  }
}

export async function listGeminiModels(profile: ConnectionProfile, key: string | null, signal?: AbortSignal): Promise<string[]> {
  const timeout = AbortSignal.timeout(30000);
  const models: string[] = [];
  let page = '';
  do {
    const res = await fetch(`${apiBase(profile)}/models?pageSize=1000${page ? `&pageToken=${encodeURIComponent(page)}` : ''}`, {
      headers: { ...(profile.extraHeaders ?? {}), ...(key ? { 'x-goog-api-key': key } : {}) },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    if (!res.ok) throw new Error(`${res.status} ${await errorText(res)}`);
    const j: any = await res.json();
    if (!Array.isArray(j.models)) throw new Error('Invalid model list response');
    for (const m of j.models) {
      if (Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes('generateContent')) continue;
      if (typeof m.name === 'string') models.push(m.name.replace(/^models\//, ''));
    }
    page = typeof j.nextPageToken === 'string' ? j.nextPageToken : '';
  } while (page);
  return [...new Set(models)].sort();
}
