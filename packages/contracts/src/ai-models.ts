export const broadcastAiModels = [
  {
    id: "dots",
    provider: "openrouter",
    model: "dots-studio/dots-3-note-preview:free",
    label: "Dots3-Note · OpenRouter",
    schema: true,
    maxPrice: { prompt: 0, completion: 0 },
  },
  {
    id: "glm-openrouter",
    provider: "openrouter",
    model: "z-ai/glm-5.3",
    label: "GLM 5.3 · OpenRouter · 유료",
    schema: true,
    // USD per million tokens, sent as OpenRouter provider.max_price.
    maxPrice: { prompt: 1.4, completion: 4.4 },
    reasoningEffort: "low",
  },
  {
    id: "qwen",
    provider: "openrouter",
    model: "qwen/qwen3.8-27b:free",
    label: "Qwen3.8 27B · OpenRouter",
    schema: true,
    maxPrice: { prompt: 0, completion: 0 },
  },
] as const;
export type BroadcastAiModel = (typeof broadcastAiModels)[number];
