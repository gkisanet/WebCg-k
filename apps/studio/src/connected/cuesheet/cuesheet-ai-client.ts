import {
  type AiUsage,
  type CueAiText,
  type ProofreadRequest,
  type ProofreadResult,
  validateProofreadRequest,
  validateProofreadResult,
} from "@webcg/contracts";
import type { CuesheetRecord, GraphicApi } from "../../services/api";
import { validateCueRecord } from "./cuesheet-operations";

export type CueAiConfig = {
  enabled: boolean;
  defaultModelId: string;
  models: { id: string; label: string; configured: boolean }[];
};
export type CueProofreadResponse = {
  input: ProofreadRequest;
  texts: CueAiText[];
  result: ProofreadResult;
  baseRevision: number;
  usage: AiUsage;
};
export function validateCueProofread(
  value: CueProofreadResponse,
  base: CuesheetRecord,
  requestId: string,
) {
  validateProofreadRequest(value.input);
  validateProofreadResult(value.input, value.result);
  if (
    value.input.requestId !== requestId ||
    value.baseRevision !== base.cuesheet.revision ||
    !Array.isArray(value.texts) ||
    value.texts.length !== value.input.texts.length
  )
    throw Error("교정 결과의 저장본과 요청을 확인할 수 없습니다.");
  if (
    !value.usage ||
    ![
      value.usage.inputTokens,
      value.usage.outputTokens,
      value.usage.costUsd,
    ].every(
      (n) =>
        n === null || (typeof n === "number" && Number.isFinite(n) && n >= 0),
    )
  )
    throw Error("교정 사용량을 확인할 수 없습니다.");
  const ids = new Set<string>();
  for (const text of value.texts) {
    const input = value.input.texts.find((input) => input.id === text.id);
    if (
      !input ||
      ids.has(text.id) ||
      input.text !== text.text ||
      input.maxLength !== text.maxLength ||
      !["native", "html"].includes(text.kind) ||
      text.id !== JSON.stringify([text.itemId, text.kind, text.fieldId]) ||
      !base.items.some((item) => item.id === text.itemId)
    )
      throw Error("교정 결과의 입력 참조를 확인할 수 없습니다.");
    ids.add(text.id);
  }
  return value;
}
export function validateCueAiBase(
  base: CuesheetRecord,
  api: GraphicApi,
  cue: string,
) {
  validateCueRecord(base, api.workspace, cue);
}
export const cueAiPost = <T>(
  api: GraphicApi,
  path: string,
  body: unknown,
  signal: AbortSignal,
) =>
  api.request<T>(
    path,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    },
    (response) => response.json(),
    90000,
  );
