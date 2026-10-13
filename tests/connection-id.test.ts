import { describe, expect, it } from 'vitest';
import { CONNECTION_SERVICES, compileConnectionServices, identifyConnection, type ConnectionServicesFile } from '../src/core/llm/connection-id';
import raw from '../src/core/llm/connection-services.json';

describe('connection identity', () => {
  it('identifies service, protocol, upstream and model in one place', () => {
    expect(identifyConnection({ baseUrl: 'https://openrouter.ai/api/v1', extraBody: { provider: { only: ['Amazon Bedrock'], allow_fallbacks: false } } }, 'anthropic/claude-sonnet-4.5:free')).toMatchObject({
      service: 'openrouter', name: 'OpenRouter', matchedBy: 'endpoint', protocol: 'openai', protocolSupported: true,
      upstream: 'Amazon Bedrock', upstreamFixed: true, upstreamOpen: false, routeName: 'openrouter>amazon bedrock', canonicalModel: 'claude-sonnet-4.5',
    });
    expect(identifyConnection({ baseUrl: 'https://openrouter.ai/api/v1' }, 'x').upstreamOpen).toBe(true);
    // the panel's provider routing fixes the upstream the same way: one provider, no fallbacks
    const panel = { baseUrl: 'https://openrouter.ai/api/v1', openrouterProviders: ['Amazon Bedrock'], openrouterAllowFallbacks: false };
    expect(identifyConnection(panel, 'anthropic/claude-sonnet-4.5')).toMatchObject({ upstreamFixed: true, routeName: 'openrouter>amazon bedrock' });
    expect(identifyConnection({ ...panel, openrouterAllowFallbacks: true }, 'x').upstreamFixed).toBe(false);
    expect(identifyConnection({ ...panel, openrouterProviders: ['Amazon Bedrock', 'Anthropic'] }, 'x').upstreamFixed).toBe(false);
    expect(identifyConnection({ ...panel, openrouterUseFallback: true }, 'x').upstreamFixed).toBe(false);
    expect(identifyConnection({ ...panel, excludeBody: ['provider'] }, 'x').upstreamFixed).toBe(false);
    expect(identifyConnection({ provider: 'anthropic', baseUrl: 'https://api.minimax.io/anthropic' }, 'MiniMax-M2.7')).toMatchObject({ service: 'minimax', routeName: 'minimax@anthropic', protocolSupported: true });
    expect(identifyConnection({ source: 'deepseek', baseUrl: 'https://proxy.test/v1' })).toMatchObject({ service: 'deepseek', matchedBy: 'source' });
    expect(identifyConnection({ provider: 'anthropic', baseUrl: 'https://proxy.test' })).toMatchObject({ service: 'anthropic', matchedBy: 'protocol' });
    expect(identifyConnection({ baseUrl: 'https://proxy.test/v1' })).toMatchObject({ service: 'unknown', matchedBy: 'none', adapterSupported: true });
  });
  it('reports what the adapters can reach', () => {
    expect(identifyConnection({ baseUrl: 'https://x.openai.azure.com/openai/v1' }).adapterSupported).toBe(true);
    expect(identifyConnection({ baseUrl: 'https://x.openai.azure.com/openai/deployments/gpt' }).adapterSupported).toBe(false);
    expect(identifyConnection({ baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com' }).adapterSupported).toBe(false);
    expect(identifyConnection({ baseUrl: 'https://api.anthropic.com/v1' })).toMatchObject({ protocolSupported: false, streamUsage: false });
  });
  it('rejects broken service tables', () => {
    expect(Object.keys(CONNECTION_SERVICES).length).toBeGreaterThan(10);
    const broken = (mutate: (f: ConnectionServicesFile) => void) => { const f = structuredClone(raw) as ConnectionServicesFile; mutate(f); return () => compileConnectionServices(f); };
    expect(broken(f => { f.services.openrouter.aliases = ['openai']; })).toThrow(/alias openai/);
    expect(broken(f => { f.services.openai.hostPatterns = ['(']; })).toThrow(/connection-services\.json/);
    expect(broken(f => { f.services.openai.protocols = []; })).toThrow(/no protocols/);
  });
});
