/**
 * Offline mock provider: streams a canned reply and exercises tool calls,
 * so the whole pipeline can be tested without spending API credits.
 * Calls the first extension-provided native tool once per input, then replies; an input
 * `[[mock-tool <name> <JSON arguments>]]` calls that tool with those arguments instead.
 */
import type { LLMRequest, LLMStreamEvent } from '../../core/llm/types';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function* streamMock(req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMStreamEvent> {
  const lastUser = [...req.messages].reverse().find(m => m.role === 'user' && !m.content.startsWith('<'))?.content ?? '';
  const lastUserIndex = req.messages.findLastIndex(m => m.role === 'user' && !m.content.startsWith('<'));
  const hadTools = req.messages.slice(lastUserIndex + 1).some(m => m.role === 'tool' || m.content.includes('<tool_result'));
  const scripted = lastUser.trim().match(/^\[\[mock-tool (\S+) ([\s\S]*)\]\]$/);
  const tool = scripted ? req.tools?.find(t => t.name === scripted[1]) : req.tools?.[0];
  yield { type: 'reasoning', delta: 'Mock reasoning: deciding what happens next.' };
  if (scripted && tool && !hadTools) {
    yield { type: 'tool_call', index: 0, id: `mock_${Date.now()}`, name: tool.name, argsDelta: scripted[2] };
    yield { type: 'usage', input: 1200, output: 30, cached: 800 };
    yield { type: 'done', finishReason: 'tool_calls' };
    return;
  }
  if (!hadTools && tool && req.tool_choice !== 'none') {
    const properties = (tool.parameters.properties ?? {}) as Record<string, any>;
    const args = Object.fromEntries(Object.entries(properties).map(([key, schema]) => [key,
      schema.default ?? schema.enum?.[0] ?? (schema.type === 'number' || schema.type === 'integer' ? 1 : schema.type === 'boolean' ? true : schema.type === 'array' ? [] : schema.type === 'object' ? {} : 'mock')]));
    yield { type: 'tool_call', index: 0, id: `mock_${Date.now()}`, name: tool.name, argsDelta: JSON.stringify(args) };
    yield { type: 'usage', input: 1200, output: 30, cached: 800 };
    yield { type: 'done', finishReason: 'tool_calls' };
    return;
  }
  // pictures that came back with tool results this turn, as the server delivers them (data URLs)
  const pictures = req.messages.slice(lastUserIndex + 1).flatMap(m => (m.blocks ?? []).filter(b => b.type === 'image_url').map(b => String(b.image_url?.url ?? '').match(/^data:([^;]+);base64,/)?.[1] ?? 'link'));
  const seen = pictures.length ? `\n\n（工具结果带来 ${pictures.length} 张图片：${pictures.join('、')}）` : '';
  const reply = `（模拟回复）你说的是：「${lastUser.slice(0, 80)}」。\n\n这是一段用于离线测试的流式文本，**Markdown** 也能正常渲染。${seen}`;
  for (const ch of reply.match(/.{1,6}/gs) ?? []) {
    if (signal.aborted) return;
    yield { type: 'text', delta: ch };
    await sleep(15);
  }
  yield { type: 'usage', input: 1500, output: reply.length, cached: 1000 };
  yield { type: 'done', finishReason: 'stop' };
}
