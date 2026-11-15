import { z } from "zod";
import { broadcastAiModels as htmlAiModels } from "./ai-models.ts";

export const aiProviders = {
  openrouter: "OpenRouter",
  gemini: "Google Gemini",
  openai: "OpenAI",
  anthropic: "Anthropic",
  deepseek: "DeepSeek",
  groq: "Groq",
  github: "GitHub Models",
  cerebras: "Cerebras",
} as const;
export type AiProvider = keyof typeof aiProviders;
export const aiCapabilities = {
  text: "텍스트",
  code: "코드 생성",
  json: "구조화 출력",
  vision: "이미지 이해",
} as const;
export type AiCapability = keyof typeof aiCapabilities;
export const aiFeatures = [
  {
    id: "html",
    name: "HTML 그래픽 제작",
    area: "HTML 에디터",
    requires: ["code", "json"],
    live: true,
    description: "대화로 HTML·CSS·동작과 입력 필드를 수정합니다.",
  },
  {
    id: "cuesheet",
    name: "큐시트 초안 생성",
    area: "AI 큐시트",
    requires: ["text", "json"],
    live: true,
    description: "원고에서 섹션과 방송 그래픽 구성을 제안합니다.",
  },
  {
    id: "svg",
    name: "SVG 그래픽 생성",
    area: "그래픽 에디터",
    requires: ["code", "json"],
    live: true,
    description: "요청한 제작 영역에 맞는 벡터 그래픽을 만듭니다.",
  },
  {
    id: "proofread",
    name: "방송 문구 교정",
    area: "큐시트",
    requires: ["text", "json"],
    live: true,
    description: "오탈자·표기와 수정 제안을 검토합니다.",
  },
  {
    id: "summary",
    name: "원고 요약",
    area: "보도정보",
    requires: ["text"],
    live: false,
    description: "기사와 원고의 핵심 내용을 정리합니다.",
  },
  {
    id: "tagging",
    name: "그래픽 의미 태깅",
    area: "그래픽 태깅",
    requires: ["code", "json"],
    live: false,
    description: "그래픽 요소의 의미와 입력 항목을 제안합니다.",
  },
  {
    id: "mapping",
    name: "그래픽 입력 연결",
    area: "제작 준비",
    requires: ["text", "json"],
    live: false,
    description: "원고·데이터를 그래픽 입력 필드에 대응합니다.",
  },
  {
    id: "visual-review",
    name: "그래픽 시각 검토",
    area: "HTML 에디터",
    requires: ["vision", "text"],
    live: false,
    description: "미리보기 이미지에서 잘림과 배치 문제를 검토합니다.",
  },
] as const;
export type AiFeatureId = (typeof aiFeatures)[number]["id"];
export type AiModel = {
  id: string;
  name: string;
  provider: AiProvider;
  model: string;
  capabilities: AiCapability[];
  keyId: string;
  enabled: boolean;
};
export type AiKey = {
  id: string;
  name: string;
  provider: AiProvider;
  source: "environment" | "session" | "encrypted";
  masked: string;
  configured: boolean;
  enabled: boolean;
  updatedAt: string;
};
export type AiAssignment = {
  id: AiFeatureId;
  enabled: boolean;
  modelId: string;
  allowedModelIds: string[];
  allowOverride: boolean;
  maxOutputTokens: number;
};
export type AiSettings = {
  revision: number;
  workspaceId: string;
  models: AiModel[];
  keys: AiKey[];
  assignments: AiAssignment[];
};
export type AiCommand =
  | { type: "save-model"; value: AiModel }
  | { type: "delete-model"; id: string }
  | {
      type: "save-key";
      value: Pick<AiKey, "id" | "name" | "provider" | "enabled">;
      secret?: string;
    }
  | { type: "delete-key"; id: string }
  | { type: "save-assignment"; value: AiAssignment };

export function liveAiModel(model: AiModel) {
  return htmlAiModels.find(
    (entry) => entry.provider === model.provider && entry.model === model.model,
  );
}
export const recommendedAiModel = (model: AiModel) =>
  liveAiModel(model)?.id === "glm-openrouter";

export const paidAiModel = (model: AiModel) => {
  const price = liveAiModel(model)?.maxPrice;
  return !!price && (price.prompt > 0 || price.completion > 0);
};

export function aiPriceLabel(model: AiModel) {
  const runtime = liveAiModel(model);
  if (!runtime) return "요금 확인 필요";
  const price = runtime.maxPrice;
  return price.prompt || price.completion
    ? `유료 · 100만 토큰당 입력 $${price.prompt} / 출력 $${price.completion} 이하`
    : "무료 · 호출 시 요금 확인";
}

export function compatibleModel(model: AiModel, featureId: AiFeatureId) {
  return (
    aiFeatures
      .find((f) => f.id === featureId)
      ?.requires.every((cap) => model.capabilities.includes(cap)) ?? false
  );
}
export function modelIssue(model: AiModel, settings: AiSettings) {
  if (!model.enabled) return "사용 중지";
  const key = settings.keys.find(
    (k) => k.id === model.keyId && k.provider === model.provider,
  );
  if (!key?.configured) return "API 키 필요";
  if (!key.enabled) return "API 키 중지";
  return null;
}
export function modelUsage(settings: AiSettings, id: string) {
  return settings.assignments
    .filter((a) => a.modelId === id || a.allowedModelIds.includes(id))
    .map((a) => aiFeatures.find((f) => f.id === a.id)?.name ?? a.id);
}
export function assignmentStatus(
  assignment: AiAssignment,
  settings: AiSettings,
) {
  if (!assignment.enabled) return "사용 안 함";
  const model = settings.models.find((m) => m.id === assignment.modelId);
  if (!model) return "모델 필요";
  const issue = modelIssue(model, settings);
  if (issue) return issue;
  return aiFeatures.find((f) => f.id === assignment.id)?.live &&
    liveAiModel(model)
    ? "키 연결됨"
    : "연결 예정";
}

const aiId = z
  .string()
  .min(1)
  .max(120)
  .regex(/\S/)
  .refine(
    (value) => !["__proto__", "constructor", "prototype"].includes(value),
  );
const aiProviderSchema = z.enum(
  Object.keys(aiProviders) as [AiProvider, ...AiProvider[]],
);
export const aiModelSchema = z.strictObject({
  id: aiId,
  name: aiId,
  provider: aiProviderSchema,
  model: z
    .string()
    .min(1)
    .max(200)
    .regex(/^[a-zA-Z0-9._:/-]+$/),
  capabilities: z
    .array(z.enum(["text", "code", "json", "vision"]))
    .min(1)
    .max(4),
  keyId: z.string().max(120),
  enabled: z.boolean(),
});
const aiKeyDraftSchema = z.strictObject({
  id: aiId,
  name: aiId,
  provider: aiProviderSchema,
  enabled: z.boolean(),
});
export const aiAssignmentSchema = z.strictObject({
  id: z.enum(aiFeatures.map((f) => f.id) as [AiFeatureId, ...AiFeatureId[]]),
  enabled: z.boolean(),
  modelId: z.string().max(120),
  allowedModelIds: z.array(aiId).max(100),
  allowOverride: z.boolean(),
  maxOutputTokens: z.number().int().min(512).max(16000),
});
export const aiCommandSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("save-model"), value: aiModelSchema }),
  z.strictObject({ type: z.literal("delete-model"), id: aiId }),
  z.strictObject({
    type: z.literal("save-key"),
    value: aiKeyDraftSchema,
    secret: z.string().min(8).max(4096).regex(/^\S+$/).optional(),
  }),
  z.strictObject({ type: z.literal("delete-key"), id: aiId }),
  z.strictObject({
    type: z.literal("save-assignment"),
    value: aiAssignmentSchema,
  }),
]);
export const aiSettingsEnvelopeSchema = z.strictObject({
  settings: z.strictObject({
    workspaceId: z.string().min(1).max(160),
    revision: z.number().int().nonnegative(),
    models: z.array(aiModelSchema).max(100),
    keys: z
      .array(
        aiKeyDraftSchema.extend({
          source: z.enum(["environment", "session", "encrypted"]),
          masked: z.string().max(20),
          configured: z.boolean(),
          updatedAt: z.string().max(50),
        }),
      )
      .max(100),
    assignments: z.array(aiAssignmentSchema).length(aiFeatures.length),
  }),
  executionEnabled: z.boolean(),
});
