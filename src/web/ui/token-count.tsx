/** Display counts must never use the synchronous tokenizer bridge during React rendering. */
import { useEffect, useState } from 'react';
import { countMessageTokens, getTokenizerModel, type TokenMessage } from '@core/tokens';
import { activeTokenizerModel } from '../st/tokenizers';
import { countTokensAsync } from '../st/token-counts';

type Input = { text: string; model?: string } | { message: TokenMessage; model?: string };

async function countInput(input: Input): Promise<number> {
  const model = getTokenizerModel(input.model ?? activeTokenizerModel());
  if ('text' in input) return countTokensAsync(input.text, model);
  // Use the same message framing as generation, but fetch each fragment asynchronously.
  const fragments = new Map<string, number>();
  countMessageTokens(input.message, model, text => { fragments.set(text ?? '', 0); return 0; });
  await Promise.all([...fragments.keys()].map(async text => fragments.set(text, await countTokensAsync(text, model))));
  return countMessageTokens(input.message, model, text => fragments.get(text ?? '')!);
}

export function useTokenCounts(inputs: Input[]): Array<number | undefined> {
  const model = activeTokenizerModel();
  const key = JSON.stringify(inputs.map(input => ({ ...input, model: input.model ?? model })));
  const [result, setResult] = useState<{ key: string; counts: Array<number | undefined> }>();
  useEffect(() => {
    let alive = true;
    // Yield to the browser before starting counts, including local tokenizers.
    const timer = setTimeout(() => {
      const batch: Input[] = JSON.parse(key);
      void Promise.all(batch.map(input => countInput(input).catch(error => {
        console.warn('[token-count] Could not count display tokens', error);
        return undefined;
      }))).then(counts => { if (alive) setResult({ key, counts }); });
    }, 0);
    return () => { alive = false; clearTimeout(timer); };
  }, [key]);
  // A previous model or edited text must not briefly display its stale count.
  return result?.key === key ? result.counts : inputs.map(() => undefined);
}

export function TokenCount({ text, model, format = String }: { text: string; model?: string; format?: (n: number) => string }) {
  const [count] = useTokenCounts([{ text, model }]);
  return <>{count === undefined ? '—' : format(count)}</>;
}
