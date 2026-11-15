import {
  aiApiSchemas,
  aiSvgRequestSchema,
  aiSvgResponseSchema,
  type SvgVector,
} from "@webcg/contracts";
import { useMemo } from "react";
import type { SvgAiTransport } from "../../features/graphic-editor/graphic-svg";
import {
  type GraphicApi,
  messageFor,
  RequestError,
  type ResourceScope,
  type StoredAsset,
} from "../../services/api";

export function useProductSvgAi(
  api: GraphicApi,
  scope: ResourceScope,
): SvgAiTransport {
  return useMemo(
    () => ({
      config: async (signal) =>
        aiApiSchemas.Config.parse(
          await api.request("/ai/svg/config", { signal }),
        ),
      generate: async (input, signal) => {
        aiSvgRequestSchema.parse(input);
        try {
          return aiSvgResponseSchema.parse(
            await api.request(
              "/ai/svg/generate",
              {
                method: "POST",
                body: JSON.stringify(input),
                headers: { "Content-Type": "application/json" },
                signal,
              },
              (r) => r.json(),
              130000,
            ),
          );
        } catch (error) {
          if (signal.aborted) throw error;
          try {
            const execution = aiApiSchemas.SvgExecution.parse(
              await api.request(
                `/ai/svg/executions/${encodeURIComponent(input.requestId)}`,
                { signal },
              ),
            );
            if (execution.status === "success" && execution.result)
              return execution.result;
          } catch {
            if (signal.aborted) throw error;
          }
          throw Error(
            error instanceof RequestError &&
              error.code === "cue_ai_invalid_response"
              ? "SVG 응답의 크기·표현을 검증하지 못했습니다. 요청과 이전 시안을 유지합니다."
              : error instanceof RequestError &&
                  error.code === "cue_ai_not_configured"
                ? "SVG 작업의 모델·API 키 설정과 사용 여부를 확인하세요."
                : messageFor(error),
          );
        }
      },
      register: async (vector: SvgVector, key, signal) => {
        const value = api.asset(
          await api.request<StoredAsset>(
            `/assets/images?scope=${scope}&name=${encodeURIComponent("AI SVG")}&fileName=graphic.svg`,
            {
              method: "POST",
              body: vector.svg,
              signal,
              headers: {
                "Content-Type": "image/svg+xml",
                "Idempotency-Key": key,
              },
            },
          ),
        );
        const digest = Array.from(
          new Uint8Array(
            await crypto.subtle.digest(
              "SHA-256",
              new TextEncoder().encode(vector.svg),
            ),
          ),
          (n) => n.toString(16).padStart(2, "0"),
        ).join("");
        if (
          value.kind !== "image" ||
          value.original?.mimeType !== "image/svg+xml" ||
          value.original.sha256 !== digest ||
          value.original.width !== vector.width ||
          value.original.height !== vector.height ||
          (scope === "workspace" && !value.access.workspaceUsable)
        )
          throw Error(
            "SVG 자산 응답을 확인하지 못했습니다. 같은 시안으로 다시 삽입하세요.",
          );
        return value.descriptor.url;
      },
    }),
    [api, scope],
  );
}
