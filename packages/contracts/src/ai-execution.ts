export type AiUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd: number | null;
};
export type AiExecution = {
  id: string;
  workspaceId: string;
  feature: "html" | "proofread" | "cuesheet";
  actor: string;
  model: string;
  startedAt: string;
  durationMs: number;
  status: "success" | "error" | "cancelled";
  usage: AiUsage;
};
export const emptyAiUsage = (): AiUsage => ({
  inputTokens: null,
  outputTokens: null,
  costUsd: null,
});
export const aiCostLabel = (usage: AiUsage) =>
  usage.costUsd === null ? "비용 미확인" : `$${usage.costUsd.toFixed(6)}`;

export function readAiUsage(value: unknown): AiUsage {
  const record =
    value && typeof value === "object"
      ? (value as Record<string, unknown>)
      : {};
  const number = (v: unknown, integer = false) =>
    typeof v === "number" &&
    Number.isFinite(v) &&
    v >= 0 &&
    (!integer || Number.isSafeInteger(v))
      ? v
      : null;
  return {
    inputTokens: number(record.prompt_tokens, true),
    outputTokens: number(record.completion_tokens, true),
    costUsd: number(record.cost),
  };
}
