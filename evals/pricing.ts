// Paid prices, so the report can say what a run WOULD cost.
// We ran on the free tier, so the real bill was 0.
export type Price = {
  input_per_million_usd: number;
  output_per_million_usd: number; // Google counts thinking tokens as output
  tier: string;
  source: string;
  checked_on: string;
};

export const PRICES: Record<string, Price> = {
  "gemini-3.5-flash-lite": {
    input_per_million_usd: 0.3, // text / image / video / audio
    output_per_million_usd: 2.5,
    tier: "Paid tier, Standard (not Batch, Flex or Priority)",
    // ai.google.dev/gemini-api/docs/pricing redirects here.
    source: "https://aistudio.google.com/docs/pricing",
    checked_on: "2026-12-25",
  },
};

export function costUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICES[model];
  if (!price) return null;
  return (inputTokens / 1e6) * price.input_per_million_usd + (outputTokens / 1e6) * price.output_per_million_usd;
}
