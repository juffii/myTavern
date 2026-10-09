/**
 * Model identity shared by pricing and cache rules: what a model id says about the model, without
 * what it says about the route that reached it (router prefixes, variants, cloud inference profiles).
 */

/** Bedrock: `us.anthropic.claude-opus-4-6-v1:0`, `anthropic.claude-sonnet-4-5-20250929-v1:0` */
const CLOUD_VERSION = /-v\d+:\d+$/;
const CLOUD_PROFILE = /^(?:(?:us|eu|apac|global|jp|au|ca)\.)?(?:anthropic|amazon|meta|mistral|cohere|ai21|deepseek|qwen|openai|writer)\./;

/**
 * Lowercase, without `vendor/` or `models/` prefixes, `:free`-style variants or cloud profile
 * prefixes. Version punctuation and dates are kept: rules may tell `gpt-5.5` from `gpt-5-5`.
 */
export function canonicalModel(id: string): string {
  return id.trim().toLowerCase()
    .replace(CLOUD_VERSION, '')
    .replace(/^.*\//, '')
    .replace(/:.*$/, '')
    .replace(CLOUD_PROFILE, '');
}

/**
 * A model id reduced to what identifies the model for pricing: the canonical id with dots as
 * dashes and no date or `-latest` suffix — so `anthropic/claude-sonnet-4.5`, `claude-sonnet-4-5`
 * and `claude-sonnet-4-5-20250929` are the same model.
 */
export function modelKey(id: string): string {
  return canonicalModel(id)
    .replace(/\./g, '-')
    .replace(/-(\d{8}|\d{4}-\d{2}-\d{2}|latest)$/, '');
}
