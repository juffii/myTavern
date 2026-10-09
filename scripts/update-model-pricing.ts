/** Refresh the offline text-model price catalog: node --import tsx scripts/update-model-pricing.ts */
import fs from 'node:fs/promises';

const source = 'https://models.dev/api.json';
const target = new URL('../src/core/context/model-pricing.json', import.meta.url);
const providers: Record<string, RegExp> = {
  anthropic: /^claude-/i, openai: /^(gpt-|o[134](?:-|$))/i, google: /^gemini-/i,
  deepseek: /^deepseek-/i, xai: /^grok-/i, mistral: /^(mistral-|ministral-|open-mistral-|open-mixtral-|pixtral-|codestral-|devstral-|magistral-)/i,
  moonshotai: /^(kimi-|moonshot-)/i, alibaba: /^(qwen|qwq|qvq)/i, zhipuai: /^glm-/i,
  minimax: /^minimax-/i, xiaomi: /^mimo-/i, stepfun: /^step-/i,
};
const response = await fetch(source, { signal: AbortSignal.timeout(30_000) });
if (!response.ok) throw new Error(`models.dev: ${response.status}`);
const api = await response.json() as Record<string, { models: Record<string, any> }>;
const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const models = new Map<string, Record<string, unknown>>();
// Retain historical models that disappeared upstream so old requests can still be priced.
try {
  const old = JSON.parse(await fs.readFile(target, 'utf8'));
  for (const row of old.models) models.set(row.id.toLowerCase(), row);
} catch (err) {
  if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
}
for (const [provider, family] of Object.entries(providers)) {
  for (const model of Object.values(api[provider]?.models ?? {})) {
    if (!family.test(model.id) || !model.modalities?.input?.includes('text')
      || model.modalities?.output?.length !== 1 || model.modalities.output[0] !== 'text'
      || /embed|realtime|audio|transcri|asr|ocr|live-translate/i.test(model.id)
      || !valid(model.cost?.input) || !valid(model.cost?.output)) continue;
    models.set(model.id.toLowerCase(), {
      provider, id: model.id, name: model.name || model.id, input: model.cost.input, output: model.cost.output,
      ...(valid(model.cost.cache_read) ? { cacheRead: model.cost.cache_read } : {}),
      ...(valid(model.cost.cache_write) ? { cacheWrite: model.cost.cache_write } : {}),
    });
  }
}
if (models.size < 100) throw new Error('Incomplete models.dev catalog; keep the previous snapshot.');
const rank = (provider: string) => Object.keys(providers).indexOf(provider);
const rows = [...models.values()].sort((a, b) => rank(a.provider as string) - rank(b.provider as string)
  || String(a.id).localeCompare(String(b.id)));
const snapshot = { source, updated: new Date().toISOString().slice(0, 10), models: rows };
// One model per line keeps catalog updates reviewable.
await fs.writeFile(target, `{
  "source": ${JSON.stringify(snapshot.source)},
  "updated": ${JSON.stringify(snapshot.updated)},
  "models": [
${rows.map(row => `    ${JSON.stringify(row)}`).join(',\n')}
  ]
}\n`);
console.log(`Updated ${rows.length} model prices from ${Object.keys(providers).length} providers. Bump BUILTIN_PRICING_REVISION when shipping a new snapshot.`);
