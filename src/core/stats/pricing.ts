export interface ModelPricing {
  inputPer1M: number; // USD per 1M uncached input tokens
  cachedInputPer1M: number; // USD per 1M cached input tokens
  outputPer1M: number; // USD per 1M output tokens
}

export interface CostBreakdown {
  inputCostUsd: number;
  cachedInputCostUsd: number;
  outputCostUsd: number;
  totalCostUsd: number;
  uncachedEquivalentUsd: number;
  cacheSavingsUsd: number;
}

const MODEL_PRICING_RULES: Array<{ match: RegExp; pricing: ModelPricing }> = [
  // DeepSeek
  { match: /^deepseek-flash/i, pricing: { inputPer1M: 0.14, cachedInputPer1M: 0.014, outputPer1M: 0.28 } },
  { match: /^deepseek-v4-pro/i, pricing: { inputPer1M: 0.55, cachedInputPer1M: 0.07, outputPer1M: 2.19 } },
  { match: /^deepseek-reasoner|^deepseek-r/i, pricing: { inputPer1M: 0.55, cachedInputPer1M: 0.14, outputPer1M: 2.19 } },
  { match: /^deepseek/i, pricing: { inputPer1M: 0.27, cachedInputPer1M: 0.07, outputPer1M: 1.1 } },

  // Google Gemini
  { match: /gemini-4-hydrogen/i, pricing: { inputPer1M: 0.1, cachedInputPer1M: 0.025, outputPer1M: 0.4 } },
  { match: /gemini-4-neon/i, pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.075, outputPer1M: 2.5 } },
  { match: /gemini-4-carbon/i, pricing: { inputPer1M: 1.25, cachedInputPer1M: 0.31, outputPer1M: 10.0 } },
  { match: /gemini-.*flash/i, pricing: { inputPer1M: 0.15, cachedInputPer1M: 0.0375, outputPer1M: 0.6 } },
  { match: /gemini-.*pro/i, pricing: { inputPer1M: 1.25, cachedInputPer1M: 0.3125, outputPer1M: 10.0 } },

  // Anthropic Claude
  { match: /claude-haiku/i, pricing: { inputPer1M: 0.8, cachedInputPer1M: 0.08, outputPer1M: 4.0 } },
  { match: /claude-opus/i, pricing: { inputPer1M: 15.0, cachedInputPer1M: 1.5, outputPer1M: 75.0 } },
  { match: /claude-sonnet|claude-fable|claude/i, pricing: { inputPer1M: 3.0, cachedInputPer1M: 0.3, outputPer1M: 15.0 } },

  // OpenAI
  { match: /gpt-6\.2-sol|gpt-4o-mini|o3-mini/i, pricing: { inputPer1M: 0.6, cachedInputPer1M: 0.15, outputPer1M: 2.4 } },
  { match: /gpt-6|gpt-5|gpt-4o/i, pricing: { inputPer1M: 2.5, cachedInputPer1M: 0.625, outputPer1M: 10.0 } },

  // GLM / Zhipu AI
  { match: /glm-5\.\d+-flash|glm-.*flash/i, pricing: { inputPer1M: 0.1, cachedInputPer1M: 0.02, outputPer1M: 0.3 } },
  { match: /glm/i, pricing: { inputPer1M: 0.7, cachedInputPer1M: 0.14, outputPer1M: 2.2 } },

  // Grok / xAI
  { match: /grok-4\.[567]/i, pricing: { inputPer1M: 3.0, cachedInputPer1M: 0.75, outputPer1M: 15.0 } },
  { match: /grok/i, pricing: { inputPer1M: 2.0, cachedInputPer1M: 0.5, outputPer1M: 10.0 } },

  // Qwen / DashScope
  { match: /qwen.*flash/i, pricing: { inputPer1M: 0.08, cachedInputPer1M: 0.02, outputPer1M: 0.32 } },
  { match: /qwen.*plus/i, pricing: { inputPer1M: 0.4, cachedInputPer1M: 0.1, outputPer1M: 1.2 } },
  { match: /qwen/i, pricing: { inputPer1M: 1.6, cachedInputPer1M: 0.4, outputPer1M: 6.4 } },

  // Moonshot / Kimi
  { match: /kimi|moonshot/i, pricing: { inputPer1M: 0.6, cachedInputPer1M: 0.15, outputPer1M: 2.5 } },

  // MiniMax
  { match: /minimax/i, pricing: { inputPer1M: 0.3, cachedInputPer1M: 0.06, outputPer1M: 1.2 } },

  // Hunyuan / Tencent HY
  { match: /^hy\d+-flash/i, pricing: { inputPer1M: 0.1, cachedInputPer1M: 0.02, outputPer1M: 0.4 } },
  { match: /^hy\d+|hunyuan/i, pricing: { inputPer1M: 0.5, cachedInputPer1M: 0.1, outputPer1M: 2.0 } },
];

export function getModelPricing(modelId?: string, provider?: string): ModelPricing | null {
  if (!modelId) return null;
  if (provider === 'ollama') return null;

  const cleanId = modelId.replace(/^models\//i, '').trim();
  for (const rule of MODEL_PRICING_RULES) {
    if (rule.match.test(cleanId)) {
      return rule.pricing;
    }
  }
  return null;
}

export function calculateTokenCost(
  usage: { promptTokens: number; completionTokens: number; cachedTokens: number },
  pricing: ModelPricing
): CostBreakdown {
  const promptTokens = Math.max(0, usage.promptTokens || 0);
  const cachedTokens = Math.min(promptTokens, Math.max(0, usage.cachedTokens || 0));
  const uncachedInputTokens = Math.max(0, promptTokens - cachedTokens);
  const completionTokens = Math.max(0, usage.completionTokens || 0);

  const inputCostUsd = (uncachedInputTokens / 1_000_000) * pricing.inputPer1M;
  const cachedInputCostUsd = (cachedTokens / 1_000_000) * pricing.cachedInputPer1M;
  const outputCostUsd = (completionTokens / 1_000_000) * pricing.outputPer1M;
  const totalCostUsd = inputCostUsd + cachedInputCostUsd + outputCostUsd;

  const uncachedEquivalentUsd = (promptTokens / 1_000_000) * pricing.inputPer1M + outputCostUsd;
  const cacheSavingsUsd = Math.max(0, uncachedEquivalentUsd - totalCostUsd);

  return {
    inputCostUsd,
    cachedInputCostUsd,
    outputCostUsd,
    totalCostUsd,
    uncachedEquivalentUsd,
    cacheSavingsUsd,
  };
}

export function formatUsd(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return '$0.00';
  if (amount < 0.0001) return '<$0.0001';
  if (amount < 0.01) return `$${amount.toFixed(4)}`;
  if (amount < 1) return `$${amount.toFixed(3)}`;
  return `$${amount.toFixed(2)}`;
}
