import { aiApiSchemas } from "@webcg/contracts";
import { useMemo } from "react";
import type {
  HtmlAiConfig,
  HtmlAiRequest,
} from "../../features/html-editor/html-ai";
import { type GraphicApi, messageFor, RequestError } from "../../services/api";

export function useProductHtmlAi(api: GraphicApi) {
  return useMemo(
    () => ({
      config: async (signal?: AbortSignal): Promise<HtmlAiConfig> => ({
        ...aiApiSchemas.Config.parse(
          await api.request("/ai/html/config", { signal }),
        ),
        token: "",
        workspaceId: api.workspace,
      }),
      generate: async (
        _config: HtmlAiConfig,
        input: HtmlAiRequest,
        signal: AbortSignal,
      ) => {
        type Result = { proposal: unknown; model: string; provider: string };
        try {
          return await api.request<Result>(
            "/ai/html/generate",
            {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(input),
              signal,
            },
            (response) => response.json(),
            130000,
          );
        } catch (error) {
          if (signal.aborted) throw error;
          // Read-only recovery; never automatically repeat a paid request.
          try {
            const execution = await api.request<{
              status: string;
              result: Result | null;
            }>(`/ai/html/executions/${encodeURIComponent(input.requestId)}`, {
              signal,
            });
            if (execution.status === "success" && execution.result)
              return execution.result;
          } catch {
            if (signal.aborted) throw error;
          }
          throw Error(
            error instanceof RequestError && error.code.startsWith("cue_ai_")
              ? "AI 요청 결과를 확인하지 못했습니다. 모델·API 키 설정을 확인하세요. 현재 작업본은 유지됩니다."
              : messageFor(error),
          );
        }
      },
    }),
    [api],
  );
}
