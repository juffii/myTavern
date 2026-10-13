import { describe, expect, it } from 'vitest';
import { GeminiReader, buildGeminiBody, geminiSchema, geminiThinking } from '../src/server/llm/gemini';
import type { ConnectionProfile, LLMMessage, LLMStreamEvent } from '../src/core/llm/types';

const google: ConnectionProfile = { id: 'g', name: 'Google', provider: 'gemini', source: 'makersuite', baseUrl: 'https://generativelanguage.googleapis.com', model: 'gemini-2.5-flash' };
const body = (messages: LLMMessage[], extra: Record<string, unknown> = {}, model = google.model): any => buildGeminiBody({ ...google, model }, { messages, ...extra });

describe('Gemini request (ST convertGooglePrompt / sendMakerSuiteRequest)', () => {
  it('sends leading system messages as the system instruction, unless the system prompt is off', () => {
    const messages: LLMMessage[] = [{ role: 'system', content: 'Rules' }, { role: 'user', content: 'Hi' }, { role: 'system', content: 'Note' }, { role: 'assistant', content: 'Hello' }];
    const on = body(messages);
    expect(on.systemInstruction).toEqual({ parts: [{ text: 'Rules' }] });
    expect(on.contents).toEqual([{ role: 'user', parts: [{ text: 'Hi\n\nNote' }] }, { role: 'model', parts: [{ text: 'Hello' }] }]);
    const off = body(messages, { use_sysprompt: false });
    expect(off).not.toHaveProperty('systemInstruction');
    expect(off.contents[0]).toEqual({ role: 'user', parts: [{ text: 'Rules\n\nHi\n\nNote' }] });
    expect(on.safetySettings.every((s: any) => s.threshold === 'OFF')).toBe(true);
  });

  it('replays function calls with their thought signatures and answers them by name', () => {
    const signature = JSON.stringify({ gemini: { text: 'T', calls: ['C0'] } });
    const messages: LLMMessage[] = [
      { role: 'user', content: 'Weather?' },
      { role: 'assistant', content: 'Checking', reasoningSignature: signature, tool_calls: [{ id: 'a', name: 'weather', arguments: '{"city":"Oslo"}' }] },
      { role: 'tool', content: 'Rain', tool_call_id: 'a' },
    ];
    const contents = body(messages).contents;
    expect(contents[1]).toEqual({ role: 'model', parts: [{ text: 'Checking', thoughtSignature: 'T' }, { functionCall: { name: 'weather', args: { city: 'Oslo' } }, thoughtSignature: 'C0' }] });
    expect(contents[2]).toEqual({ role: 'user', parts: [{ functionResponse: { name: 'weather', response: { name: 'weather', content: 'Rain' } } }] });
    // Gemini 3 requires a signature on every replayed call: ST's bypass stands in
    const unsigned = body([messages[0], { ...messages[1], reasoningSignature: undefined }, messages[2]], {}, 'gemini-3-pro-preview').contents;
    expect(unsigned[1].parts[1].thoughtSignature).toBe('skip_thought_signature_validator');
  });

  it('inlines pictures, video and audio', () => {
    const contents = body([{ role: 'user', content: 'Look', blocks: [
      { type: 'text', text: 'Look' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,AAA', detail: 'high' } },
      { type: 'video_url', video_url: { url: 'data:video/mp4;base64,BBB' } },
      { type: 'audio_url', audio_url: { url: 'data:audio/wav;base64,CCC' } },
    ] }]).contents;
    expect(contents[0].parts).toEqual([{ text: 'Look' }, { inlineData: { mimeType: 'image/png', data: 'AAA' } }, { inlineData: { mimeType: 'video/mp4', data: 'BBB' } }, { inlineData: { mimeType: 'audio/wav', data: 'CCC' } }]);
  });

  it('sets thinking, sampling, search and image output like ST', () => {
    const hi: LLMMessage[] = [{ role: 'user', content: 'Hi' }];
    expect(body(hi, { reasoning_effort: 'medium', max_tokens: 1000, top_k: 40 }).generationConfig).toMatchObject({ topK: 40, maxOutputTokens: 1000, thinkingConfig: { includeThoughts: true, thinkingBudget: 250 } });
    expect(body(hi, { reasoning_effort: 'min' }, 'gemini-3-flash-preview').generationConfig.thinkingConfig).toEqual({ includeThoughts: true, thinkingLevel: 'minimal' });
    expect(body(hi, { temperature: 0.5 }, 'gemini-3.8-flash').generationConfig).not.toHaveProperty('temperature');
    expect(body(hi, { web_search: true }).tools).toEqual([{ google_search: {} }]);
    // Google Search only without function calling
    const tool = { name: 'roll', description: 'Roll', parameters: { type: 'object', properties: { n: { type: ['integer', 'null'] } }, additionalProperties: false } };
    const withTools = body(hi, { web_search: true, tools: [tool], tool_choice: 'required' });
    expect(withTools.tools).toEqual([{ function_declarations: [{ name: 'roll', description: 'Roll', parameters: { type: 'object', properties: { n: { type: 'integer', nullable: true } } } }] }]);
    expect(withTools.toolConfig).toEqual({ functionCallingConfig: { mode: 'ANY' } });
    const image = body([{ role: 'system', content: 'Rules' }, ...hi], { request_images: true, image_aspect_ratio: '16:9' }, 'gemini-2.5-flash-image');
    expect(image.generationConfig).toMatchObject({ responseModalities: ['text', 'image'], imageConfig: { aspectRatio: '16:9' } });
    expect(image).not.toHaveProperty('systemInstruction');
  });

  it('maps reasoning effort to ST budgets and levels', () => {
    expect(geminiThinking('gemini-2.5-flash', 'auto', 1000)).toBe(-1);
    expect(geminiThinking('gemini-2.5-flash-lite', 'low', 1000)).toBe(512);
    expect(geminiThinking('gemini-2.5-pro', 'min', 1000)).toBe(128);
    expect(geminiThinking('gemini-3.7-flash', 'min', 1000)).toBe('low');
    expect(geminiThinking('gemini-3-pro-preview', 'auto', 1000)).toBeUndefined();
    expect(geminiSchema({ type: 'object', $schema: 'x', properties: { a: { type: 'string', const: 'b' } } })).toEqual({ type: 'object', properties: { a: { type: 'string' } } });
  });
});

describe('Gemini response', () => {
  it('reads text, thoughts, calls, pictures, signatures and usage', () => {
    const reader = new GeminiReader();
    const events: LLMStreamEvent[] = [
      ...reader.read({ candidates: [{ content: { parts: [{ text: 'Hmm', thought: true }, { text: 'Hello' }] } }] }),
      ...reader.read({ candidates: [{ content: { parts: [{ functionCall: { name: 'roll', args: { n: 2 } }, thoughtSignature: 'S1' }, { inlineData: { mimeType: 'image/png', data: 'IMG' } }, { text: '', thoughtSignature: 'S2' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, thoughtsTokenCount: 3, cachedContentTokenCount: 4 }, modelVersion: 'gemini-2.5-flash' }),
      ...reader.end(),
    ];
    expect(events.filter(e => e.type !== 'tool_call')).toEqual([
      { type: 'reasoning', delta: 'Hmm' },
      { type: 'text', delta: 'Hello' },
      { type: 'image', url: 'data:image/png;base64,IMG' },
      { type: 'signature', delta: JSON.stringify({ gemini: { text: 'S2', calls: ['S1'] } }) },
      { type: 'usage', input: 10, output: 8, cached: 4, reasoning: 3, model: 'gemini-2.5-flash' },
      { type: 'done', finishReason: 'stop' },
    ]);
    expect(events.find(e => e.type === 'tool_call')).toMatchObject({ index: 0, name: 'roll', argsDelta: '{"n":2}' });
  });

  it('reports a blocked prompt', () => {
    const reader = new GeminiReader();
    const events = [...reader.read({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }), ...reader.end()];
    expect(events).toEqual([{ type: 'error', message: 'Prompt was blocked due to: PROHIBITED_CONTENT' }]);
  });
});
