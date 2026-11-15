import {
  type AiUsage,
  readAiUsage,
} from "../../../packages/contracts/src/ai-execution.ts";
import {
  type BroadcastAiModel as HtmlAiModel,
  broadcastAiModels as htmlAiModels,
} from "../../../packages/contracts/src/ai-models.ts";

export type Environment = Record<string, string | undefined>;
type Fetch = typeof fetch;
const providers = {
  openrouter: {
    url: "https://openrouter.ai/api/v1",
    key: "OPENROUTER_API_KEY",
  },
};
export class AiError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly retryAfter?: string,
  ) {
    super(message);
  }
}
async function limitedJson(
  response: Response,
  limit = 2_000_000,
): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new AiError("AI 서버가 빈 응답을 반환했습니다.", 502);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit)
        throw new AiError("AI 응답이 크기 한도를 넘었습니다.", 502);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new AiError(
      "AI 응답 JSON이 완성되지 않았습니다. 현재 작업본을 유지합니다.",
      502,
    );
  }
}
export const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const withinPrice = (value: unknown, maxPerMillion: number) =>
  typeof value === "string" &&
  value.trim() !== "" &&
  Number.isFinite(Number(value)) &&
  Number(value) >= 0 &&
  Number(value) <= maxPerMillion / 1_000_000;

function permittedPricing(pricing: unknown, model: HtmlAiModel) {
  if (!isRecord(pricing)) return false;
  const { prompt, completion } = model.maxPrice;
  return (
    withinPrice(pricing.prompt, prompt) &&
    withinPrice(pricing.completion, completion) &&
    Object.entries(pricing).every(([key, value]) => {
      const ceiling = [
        "prompt",
        "input_cache_read",
        "input_cache_write",
      ].includes(key)
        ? prompt
        : ["completion", "internal_reasoning"].includes(key)
          ? completion
          : 0;
      return withinPrice(value, ceiling);
    })
  );
}

/** Fixed model IDs and verified price ceilings prevent unapproved paid aliases
 * and user-controlled credential destinations. Free models retain zero caps. */
export function createAiGateway(
  env: Environment,
  fetcher: Fetch = fetch,
  onUsage: (usage: AiUsage) => void = () => {},
) {
  const checked = new Map<string, number>();
  const available = (model: HtmlAiModel) =>
    env.WEBCG_HTML_AI_DISABLED !== "1" &&
    !!env[providers[model.provider].key]?.trim();
  return {
    config: () =>
      htmlAiModels.map((m) => ({
        id: m.id,
        label: m.label,
        configured: available(m),
      })),
    async generate(
      input: {
        modelId: string;
        messages: { role: string; content: string }[];
        schema: object;
        schemaName: string;
      },
      signal: AbortSignal,
      maxOutputTokens = 16000,
      reportUsage: (usage: AiUsage) => void = () => {},
    ) {
      const model = htmlAiModels.find((m) => m.id === input?.modelId);
      if (!model) throw new AiError("허용된 AI 모델을 선택하세요.");
      if (!available(model))
        throw new AiError(
          "선택한 서비스의 서버 API 키가 설정되지 않았습니다.",
          503,
        );
      const messages = input.messages;
      const provider = providers[model.provider];
      if ((checked.get(model.id) ?? 0) < Date.now() - 300_000) {
        const catalogResponse = await fetcher(`${provider.url}/models`, {
          signal,
        });
        if (!catalogResponse.ok)
          throw new AiError(
            "모델 요금을 확인하지 못했습니다. 잠시 후 다시 시도하세요.",
            503,
          );
        const catalog = await limitedJson(catalogResponse, 8_000_000);
        const entry =
          isRecord(catalog) && Array.isArray(catalog.data)
            ? catalog.data.find(
                (m: unknown) => isRecord(m) && m.id === model.model,
              )
            : null;
        const pricing: unknown = isRecord(entry) ? entry.pricing : null;
        if (!permittedPricing(pricing, model))
          throw new AiError(
            "모델 요금이 허용 상한을 넘거나 확인되지 않았습니다. AI 모델 설정을 확인하세요.",
            503,
          );
        checked.set(model.id, Date.now());
      }
      const response = await fetcher(`${provider.url}/chat/completions`, {
        method: "POST",
        signal,
        headers: {
          Authorization: `Bearer ${env[provider.key]?.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: model.model,
          messages,
          stream: false,
          max_tokens: maxOutputTokens,
          ...("reasoningEffort" in model
            ? { reasoning: { effort: model.reasoningEffort, exclude: true } }
            : {}),
          response_format: model.schema
            ? {
                type: "json_schema",
                json_schema: {
                  name: input.schemaName,
                  strict: true,
                  schema: input.schema,
                },
              }
            : { type: "json_object" },
          provider: {
            require_parameters: true,
            allow_fallbacks: false,
            max_price: model.maxPrice,
          },
        }),
      });
      if (!response.ok) {
        // Never expose upstream bodies, headers or secrets.
        await response.body?.cancel();
        if (response.status === 402)
          throw new AiError(
            "OpenRouter 잔액 또는 API 키의 지출 한도가 부족합니다. 계정의 결제·한도를 확인하세요.",
            402,
          );
        if (response.status === 429)
          throw new AiError(
            "호출 한도 또는 제공 용량에 도달했습니다. 잠시 후 다시 요청하세요.",
            429,
            response.headers.get("retry-after") ?? undefined,
          );
        if (response.status === 401 || response.status === 403)
          throw new AiError(
            "서비스가 API 키 사용을 허용하지 않았습니다. 서버의 키와 허용 모델 설정을 확인하세요.",
            502,
          );
        throw new AiError(
          `AI 서비스 요청이 실패했습니다 (HTTP ${response.status}). 현재 작업본을 유지합니다.`,
          502,
        );
      }
      const body = await limitedJson(response);
      const usage = readAiUsage(isRecord(body) ? body.usage : null);
      onUsage(usage);
      reportUsage(usage);
      if (
        !isRecord(body) ||
        !Array.isArray(body.choices) ||
        !isRecord(body.choices[0])
      )
        throw new AiError("AI 서비스의 응답 형식을 확인할 수 없습니다.", 502);
      const choice = body.choices[0];
      if (choice.finish_reason !== "stop")
        throw new AiError(
          "AI 응답이 완료되지 않았습니다. 출력 한도·거절 여부를 확인하고 요청을 나누어 주세요.",
          502,
        );
      if (
        !isRecord(choice.message) ||
        typeof choice.message.content !== "string"
      )
        throw new AiError("AI가 변경안을 반환하지 않았습니다.", 502);
      let proposal: unknown;
      try {
        proposal = JSON.parse(choice.message.content);
      } catch {
        throw new AiError(
          "AI 변경안 JSON이 올바르지 않습니다. 현재 작업본을 유지합니다.",
          502,
        );
      }
      return { proposal, model: model.model, provider: model.provider, usage };
    },
  };
}
