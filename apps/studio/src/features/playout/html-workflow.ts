import {
  canonicalJson,
  type HtmlCuesheetUsage,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  isHtmlImageValue,
  isHtmlPlayoutInput,
  type PlayoutBlock,
  type PlayoutHtmlCardStateValue,
  type PlayoutOutputSnapshotLayer,
  resolveHtmlCuesheetUsage,
} from "@webcg/contracts";
import type { HtmlProjectDraft } from "./HtmlProjectFields";

function isCompatibleFieldValue(
  field: HtmlGraphicPublication["document"]["fields"][number],
  value: unknown,
): value is HtmlCuesheetUsage["htmlInputs"][string] {
  if (field.type === "number")
    return typeof value === "number" && Number.isFinite(value);
  if (field.type === "boolean") return typeof value === "boolean";
  if (field.type === "image") return isHtmlImageValue(value);
  if (typeof value !== "string" || value.length > 10000) return false;
  if (field.type === "select") return !!field.options?.includes(value);
  if (field.type === "color") return /^#[0-9a-f]{6}$/i.test(value);
  return true;
}

/**
 * Merges a persisted standby JSONB snapshot with the project block source.
 * Incompatible fields or removed steps fall back safely to the project source.
 */
export function mergeStandbyHtmlUsage(
  block: PlayoutBlock,
  standby?: PlayoutHtmlCardStateValue,
  publication?: HtmlGraphicPublication,
): HtmlCuesheetUsage {
  if (!isCuesheetHtml(block.usage)) throw Error("html_required");
  if (!standby) return block.usage;
  // 1. 게시본 문서가 아직 로드되지 않았으면 저장된 입력과 단계를 그대로 오버레이한다.
  if (!publication) {
    return {
      ...block.usage,
      htmlStep: standby.htmlStep,
      htmlInputs: { ...block.usage.htmlInputs, ...standby.htmlInputs },
    };
  }
  // 2. 게시본 스키마의 각 필드 타입·옵션과 대조해 호환되는 값만 복원한다.
  const nextInputs = { ...block.usage.htmlInputs };
  for (const field of publication.document.fields) {
    if (!Object.hasOwn(standby.htmlInputs, field.id)) continue;
    const candidate = standby.htmlInputs[field.id];
    if (isCompatibleFieldValue(field, candidate)) {
      nextInputs[field.id] = candidate;
    }
  }
  // 3. 저장된 단계 ID가 현재 게시본 단계 목록에 존재할 때만 유지하고, 없으면 기준 단계로 폴백한다.
  const validStep = publication.document.steps.some(
    (step) => step.id === standby.htmlStep,
  );
  return {
    ...block.usage,
    htmlStep: validStep ? standby.htmlStep : block.usage.htmlStep,
    htmlInputs: nextInputs,
  };
}

/** Three-tier precedence: personal draft > confirmed PGM layer > standby JSONB > project source. */
export function htmlWorkingUsage(
  block: PlayoutBlock,
  layer?: PlayoutOutputSnapshotLayer,
  draft?: HtmlProjectDraft,
  standby?: PlayoutHtmlCardStateValue,
  publication?: HtmlGraphicPublication,
): HtmlCuesheetUsage {
  if (!isCuesheetHtml(block.usage)) throw Error("html_required");
  if (draft) return draft.item;
  if (layer && isHtmlPlayoutInput(layer.input)) {
    const input = layer.input;
    return {
      ...block.usage,
      htmlStep: input.step,
      htmlInputs: Object.fromEntries(
        input.document.fields
          .filter((field) => Object.hasOwn(input.data, field.key))
          .map((field) => [field.id, input.data[field.key]]),
      ),
    } as HtmlCuesheetUsage;
  }
  return mergeStandbyHtmlUsage(block, standby, publication);
}

export function htmlWorkingKey(
  publication: HtmlGraphicPublication,
  usage: HtmlCuesheetUsage,
) {
  const resolved = resolveHtmlCuesheetUsage(publication, usage);
  return canonicalJson([resolved.values, usage.htmlStep]);
}
