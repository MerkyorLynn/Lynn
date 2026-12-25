// Derived from Penro Loop v1.1.0 by Xiangjin Xie (muzhi-xie/penro-loop).
// Apache-2.0, see NOTICE and LICENSE-PENRO. Adapted for DSH Live Compact.

// [uncachedIn, cachedIn, output] per 1M

/** Built-in reference cards: standard USD per million text tokens [input, cache read, output].
 * Host-supplied priceRates or cost always take precedence.
 * DeepSeek uses off-peak rates. Pass actual host prices for unlisted models or other tiers.
 * https://developers.openai.com/api/docs/pricing
 * https://platform.claude.com/docs/en/about-claude/pricing
 * https://ai.google.dev/gemini-api/docs/pricing
 * https://api-docs.deepseek.com/quick_start/pricing
 */
const MODEL_CATALOG = {
  "gpt-5.4": { rates: [2.5, 0.25, 15], pricingCliffTokens: 272000 },
  // DSH bundled pi-ai reference cards (zai, opencode-go, openrouter).
  "glm-5.3": { rates: [1.4, 0.26, 4.4] },
  "glm-5.3-flash": { rates: [0.15, 0.03, 0.5] },
  "qwen3.8-flash": { rates: [0.15, 0.016, 0.47] },
  hy3: { rates: [0.14, 0.035, 0.58] },
  "hy4-preview": { rates: [0.834, 0.042, 2.501] },
  "step-3.7-flash": { rates: [0.2, 0.04, 1.15] },
  "claude-opus-4-6": { rates: [5, 0.5, 25] },
  "claude-opus-4-7": { rates: [5, 0.5, 25] },
  "gpt-5.4-mini": { rates: [0.75, 0.075, 4.5] },
  "gpt-4.1-mini": { rates: [0.4, 0.1, 1.6] },
  "gpt-4o": { rates: [2.5, 1.25, 10] },
  "claude-sonnet-4-5": { rates: [3, 0.3, 15] },
  "claude-sonnet-4-6": { rates: [3, 0.3, 15] },
  "gemini-2.5-flash-lite": { rates: [0.1, 0.01, 0.4] },
  "gemini-2.5-flash": { rates: [0.3, 0.03, 2.5] },
  "gemini-2.5-pro": { rates: [1.25, 0.125, 10], pricingCliffTokens: 200000 },
  "deepseek-flash": { rates: [0.15, 0.003, 0.6] },
  "deepseek-v4-flash": { rates: [0.15, 0.003, 0.6] },
  "deepseek-v4.1-flash": { rates: [0.15, 0.003, 0.6] },
  "deepseek-v4-pro": { rates: [0.66, 0.022, 1.98] },
};

// Strict calendar/preview snapshot suffixes: YYYY-MM-DD, YYYYMMDD, preview/exp-MM-DD, or MMDD.
const SNAPSHOT_SUFFIX =
  /-(?:20\d{2}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])|(?:preview|exp)-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])|(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01]))$/;

export function normalizeModelId(model) {
  const bare = model?.toLowerCase().split("/").at(-1) ?? "";
  if (!bare || Object.hasOwn(MODEL_CATALOG, bare)) return bare;
  return bare.replace(SNAPSHOT_SUFFIX, "");
}
export function resolvePricingCliff(model) {
  const key = normalizeModelId(model);
  return Object.hasOwn(MODEL_CATALOG, key) ? MODEL_CATALOG[key].pricingCliffTokens : undefined;
}
export function resolvePriceRates(model, explicit, cost) {
  const valid = (p) => p.length === 3 && p.every((n) => Number.isFinite(n) && n >= 0) && p[1] > 0 && p[0] >= p[1];
  if (explicit) {
    if (!valid(explicit)) throw Error("Invalid priceRates");
    return [...explicit];
  }
  if (cost) {
    const host = [cost.input, cost.cacheRead, cost.output];
    if (valid(host)) return host;
  }
  const key = normalizeModelId(model);

  // Only for models lacking exact cards. These are family estimates for
  // decisions, never billed rates. Explicit and host prices take precedence.
  const proxy = /^step-5\b/.test(key)
    ? "step-3.7-flash"
    : /^(?:tencent-)?hy4\b/.test(key)
      ? "hy4-preview"
      : undefined;
  const card = Object.hasOwn(MODEL_CATALOG, key) ? MODEL_CATALOG[key] : MODEL_CATALOG[proxy];
  return card ? [...card.rates] : [10, 1, 50];
}
