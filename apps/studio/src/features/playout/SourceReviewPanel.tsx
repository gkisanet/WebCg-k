import {
  canonicalJson,
  type GraphicPublication,
  type HtmlGraphicPublication,
  isCuesheetHtml,
  isHtmlImageValue,
  PLAYOUT_OBSERVATION_TTL_MS,
  type PlayoutProject,
  type PlayoutProjectSourceAddition,
  type PlayoutSourceApplyRequest,
  type PlayoutSourceCell,
  type PlayoutSourceReviewRow,
  playoutSourceFacetKey,
  playoutUsageReference,
} from "@webcg/contracts";
import { ChevronDown, RefreshCw } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import { adjustmentLabels } from "../../connected/cuesheet/cuesheet-adjustments";
import { editorAdjustmentLabels } from "../../connected/cuesheet/cuesheet-editor-adjustments";
import { tr, useLocale } from "../../i18n";
import type { GraphicApi } from "../../services/api";
import type { SessionState } from "../../services/session";
import type { SourceReviewWatch } from "./useSourceReview";
import "./source-review.css";

type Choice = "source" | "project";
type Selection = {
  checked: boolean;
  choice: Choice | "";
  reviewToken: string;
  position?: { startGu: number; trackId: string };
};
export type SourceReviewSelectionDraft = {
  scope: string;
  auth: SessionState;
  choices: Map<string, Selection>;
};
type Props = {
  api: GraphicApi;
  project: PlayoutProject;
  sequenceId: string;
  blocked: boolean;
  onApply: (request: PlayoutSourceApplyRequest) => void;
  commandFeedback?: ReactNode;
  watch: SourceReviewWatch;
  publications?: ReadonlyMap<string, GraphicPublication>;
  htmlPublications?: ReadonlyMap<string, HtmlGraphicPublication>;
  previewBlockId?: string | null;
  onRefreshProject?: () => void;
  selectionDraft?: SourceReviewSelectionDraft | null;
  onSelectionDraftChange?: (value: SourceReviewSelectionDraft | null) => void;
  renderAddition?: (
    value: PlayoutProjectSourceAddition,
    blocked: boolean,
  ) => ReactNode;
};
const selectionKey = (blockId: string, row: PlayoutSourceReviewRow) =>
  canonicalJson([blockId, playoutSourceFacetKey(row.facet)]);
const incoming = (row: PlayoutSourceReviewRow) =>
  row.comparison === "source-only" ||
  row.comparison === "converged" ||
  row.comparison === "conflict";
const deletionKey = (blockId: string) => canonicalJson([blockId, "deletion"]);
const positionKey = (blockId: string) => canonicalJson([blockId, "placement"]);
const structural = (row: PlayoutSourceReviewRow) =>
  ["parent", "section", "order"].includes(row.facet.kind);
const supported = (row: PlayoutSourceReviewRow) =>
  [
    "title",
    "design",
    "data",
    "overrides",
    "editorOverrides",
    "htmlInputs",
    "htmlStep",
    "motionStep",
    "parent",
    "section",
    "order",
  ].includes(row.facet.kind);
const comparisonLabels = {
  unchanged: "변경 없음",
  "source-only": "큐시트 수정",
  "project-only": "프로젝트에서만 수정 · 유지",
  converged: "양쪽이 같은 값으로 수정됨",
  conflict: "서로 다르게 수정됨",
} as const;
const fixedLabels = {
  title: "그래픽 이름",
  design: "디자인",
  parent: "유지 그래픽 연결",
  section: "섹션",
  order: "순서",
} as const;

function object(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function reference(value: unknown) {
  const record = object(value);
  return record && typeof record.id === "string"
    ? `${record.id} · r${String(record.revision)}`
    : "참조 확인 필요";
}
/** Compare references and values only. Rendering this view never fetches an
 * image, font, draft or other private resource to create a preview. */
function valueText(cell: PlayoutSourceCell): string {
  if (cell.state === "absent") return "값 없음 · 기본값 사용";
  const value = cell.value;
  if (value === null) return "없음";
  if (typeof value === "boolean") return value ? "사용" : "사용하지 않음";
  if (isHtmlImageValue(value)) return `사진 · 버전 ${value.asset.revision}`;
  if (typeof value === "string" && value.startsWith("data:image/"))
    return "포함된 사진";
  if (typeof value === "string") return value || "빈 문구";
  if (typeof value === "number") return String(value);
  const record = object(value);
  if (record?.type === "asset") return `사진 자산 ${reference(record.asset)}`;
  if (record?.type === "family") return `사진 묶음 ${reference(record.family)}`;
  if (record?.kind === "html") return `HTML 게시본 ${reference(record.ref)}`;
  if (record && "definitionRef" in record)
    return `게시본 ${reference(record.definitionRef)}${record.variantId ? ` · 변형 ${String(record.variantId)}` : ""}`;
  const labels = new Map<string, string>([
    ...Object.entries(editorAdjustmentLabels),
    ["type", "방식"],
    ["stops", "색상 지점"],
    ["offset", "위치"],
    ["angle", "각도"],
    ["start", "시작"],
    ["end", "끝"],
    ["center", "중심"],
    ["brightness", "밝기"],
    ["contrast", "대비"],
    ["saturation", "채도"],
    ["temperature", "색 온도"],
    ["blur", "흐림"],
  ]);
  const printable = (entry: unknown, depth: number): string => {
    if (depth > 5) return "…";
    if (Array.isArray(entry))
      return entry.map((item) => printable(item, depth + 1)).join("; ");
    const fields = object(entry);
    if (fields)
      return Object.entries(fields)
        .map(
          ([key, item]) =>
            `${labels.get(key) ?? key}: ${printable(item, depth + 1)}`,
        )
        .join(" · ");
    if (typeof entry === "boolean") return entry ? "사용" : "사용하지 않음";
    return entry === null ? "없음" : String(entry);
  };
  return printable(value, 0);
}

function facetLabel(
  row: PlayoutSourceReviewRow,
  publication: GraphicPublication | undefined,
  htmlPublication?: HtmlGraphicPublication,
) {
  const facet = row.facet;
  if (facet.kind === "htmlStep") return "HTML 시작 단계";
  if (facet.kind === "motionStep") return "모션 시작 단계";
  if (facet.kind === "htmlInputs")
    return (
      htmlPublication?.document.fields.find((field) => field.id === facet.key)
        ?.label ?? `HTML 입력 ${facet.key}`
    );
  if (facet.kind in fixedLabels)
    return fixedLabels[facet.kind as keyof typeof fixedLabels];
  if (!("key" in facet)) return "입력값";
  if (facet.kind === "data") {
    const field = publication?.definition.base.fields.find(
      (item) => item.id === facet.key,
    );
    return (
      field?.label ||
      (object(row.source.state === "value" ? row.source.value : null)
        ? "사진 입력"
        : "문구 입력")
    );
  }
  if (facet.kind === "overrides") {
    const property = publication?.definition.exposedProperties.find(
      (item) => item.id === facet.key,
    );
    return property ? adjustmentLabels[property.property] : "공개된 보정값";
  }
  const property = publication?.definition.editorExposedProperties?.find(
    (item) => item.id === facet.key,
  );
  return property
    ? editorAdjustmentLabels[property.property]
    : "공개된 정적 보정값";
}

/** Existing docked change panel, with explicit decisions about the next TAKE.
 * The parent owns the idempotent mutation and keeps command recovery shared. */
export function SourceReviewPanel({
  api,
  project,
  sequenceId,
  blocked,
  onApply,
  commandFeedback,
  watch,
  publications,
  htmlPublications,
  previewBlockId,
  onRefreshProject,
  selectionDraft,
  onSelectionDraftChange,
  renderAddition,
}: Props) {
  useLocale();
  const { auth, scope, allowed, current, nowMs } = watch;
  const canApply = allowed && api.allowed("playout.edit");
  const [localDraft, setLocalDraft] =
    useState<SourceReviewSelectionDraft | null>(null);
  const [expanded, setExpanded] = useState(() => new Set<string>());
  const draftCallback = useRef(onSelectionDraftChange);
  draftCallback.current = onSelectionDraftChange;
  const selected = selectionDraft === undefined ? localDraft : selectionDraft;
  const choices = useMemo(
    () =>
      allowed && selected?.scope === scope && selected.auth === auth
        ? selected.choices
        : new Map<string, Selection>(),
    [allowed, selected, scope, auth],
  );
  const store = (value: SourceReviewSelectionDraft | null) => {
    if (onSelectionDraftChange) onSelectionDraftChange(value);
    else setLocalDraft(value);
  };
  const response = current.response;
  const review = response?.review;
  const sequence = project.sequences.find((item) => item.id === sequenceId);
  const projectStale = !!review && review.projectRevision !== project.revision;
  const locked =
    !canApply || blocked || current.busy || !watch.fresh || projectStale;
  const draftMatches = selected?.scope === scope && selected.auth === auth;

  useEffect(() => {
    if ((!allowed || !draftMatches) && selected) {
      if (draftCallback.current) draftCallback.current(null);
      else setLocalDraft(null);
    }
  }, [allowed, draftMatches, selected]);

  useEffect(() => {
    void scope;
    void auth;
    setExpanded(new Set());
  }, [scope, auth]);

  const rows = useMemo(
    () =>
      review?.blocks.flatMap((block) =>
        block.rows.map((row) => ({
          block,
          row,
          key: selectionKey(block.blockId, row),
        })),
      ) ?? [],
    [review],
  );
  // Another operator may have applied or removed a previously selected facet.
  // Remove decisions that can no longer be used, while retaining decisions
  // about changed rows for explicit reconfirmation against the new token.
  useEffect(() => {
    if (
      !response ||
      current.paused ||
      !selected ||
      !draftMatches ||
      api.session.snapshot() !== auth
    )
      return;
    const available = new Set(
      rows
        .filter(
          ({ block, row }) =>
            block.state === "ready" &&
            (incoming(row) || row.requiresDesignReplacement) &&
            supported(row),
        )
        .map(({ key }) => key),
    );
    for (const block of review?.blocks ?? []) {
      if (
        block.state === "source-deleted" &&
        !(
          block.deletionAcknowledged &&
          selected.choices.get(deletionKey(block.blockId))?.choice ===
            "project" &&
          selected.choices.get(deletionKey(block.blockId))?.reviewToken !==
            response.token
        )
      )
        available.add(deletionKey(block.blockId));
      if (block.rows.some((row) => incoming(row) && structural(row)))
        available.add(positionKey(block.blockId));
    }
    const retained = new Map(
      [...selected.choices].filter(([key]) => available.has(key)),
    );
    if (retained.size === selected.choices.size) return;
    const next = retained.size ? { ...selected, choices: retained } : null;
    if (draftCallback.current) draftCallback.current(next);
    else setLocalDraft(next);
  }, [
    response,
    current.paused,
    selected,
    draftMatches,
    api,
    auth,
    rows,
    review,
  ]);
  const checked = rows.filter(({ block, row, key }) => {
    const value = choices.get(key);
    return (
      block.state === "ready" &&
      (incoming(row) || row.requiresDesignReplacement) &&
      supported(row) &&
      value?.checked &&
      value.reviewToken === response?.token
    );
  });
  const replacementBlocks = new Set(
    checked
      .filter(({ row }) => row.facet.kind === "design")
      .map(({ block }) => block.blockId),
  );
  const deleted =
    review?.blocks.filter((block) => block.state === "source-deleted") ?? [];
  const checkedDeleted = deleted.filter((block) => {
    const value = choices.get(deletionKey(block.blockId));
    return value?.checked && value.reviewToken === response?.token;
  });
  const unresolved =
    checkedDeleted.some(
      (block) => !choices.get(deletionKey(block.blockId))?.choice,
    ) ||
    checked.some(
      ({ key, block, row }) =>
        !choices.get(key)?.choice ||
        (row.requiresDesignReplacement &&
          !replacementBlocks.has(block.blockId)),
    ) ||
    rows.some(
      ({ block, row, key }) =>
        replacementBlocks.has(block.blockId) &&
        row.requiresDesignReplacement &&
        (!choices.get(key)?.checked ||
          choices.get(key)?.reviewToken !== response?.token ||
          !choices.get(key)?.choice),
    );
  const staleChoices = [...choices.values()].some(
    (value) => value.checked && value.reviewToken !== response?.token,
  );
  const writeSelection = (
    key: string,
    row: PlayoutSourceReviewRow,
    change: Partial<Pick<Selection, "checked" | "choice">>,
  ) => {
    if (
      locked ||
      !response ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    const previous = choices.get(key);
    const values = new Map(choices);
    const matched = rows.find((entry) => entry.key === key);
    if (
      matched &&
      row.facet.kind === "design" &&
      change.checked !== undefined
    ) {
      for (const entry of rows.filter(
        (entry) =>
          entry.block.blockId === matched.block.blockId &&
          entry.row.requiresDesignReplacement,
      )) {
        const old = values.get(entry.key);
        values.set(entry.key, {
          checked: change.checked,
          choice:
            old?.choice ??
            (entry.row.comparison === "conflict"
              ? ""
              : entry.row.comparison === "source-only" ||
                  entry.row.comparison === "converged"
                ? "source"
                : "project"),
          reviewToken: response.token,
        });
      }
    }
    values.set(key, {
      checked: previous?.checked ?? false,
      choice:
        previous?.choice ?? (row.comparison === "conflict" ? "" : "source"),
      reviewToken: response.token,
      ...change,
    });
    store({ scope, auth, choices: values });
  };
  const writeExtra = (key: string, change: Partial<Selection>) => {
    if (
      locked ||
      !response ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    const previous = choices.get(key);
    const values = new Map(choices);
    values.set(key, {
      checked: previous?.checked ?? false,
      choice: previous?.choice ?? "project",
      position: previous?.position,
      ...change,
      reviewToken: response.token,
    });
    store({ scope, auth, choices: values });
  };
  const apply = () => {
    if (
      locked ||
      !response ||
      !review ||
      (!checked.length && !checkedDeleted.length) ||
      unresolved ||
      api.session.snapshot() !== auth ||
      !api.allowed("playout.edit")
    )
      return;
    const byBlock = new Map<
      string,
      PlayoutSourceApplyRequest["blocks"][number]
    >();
    for (const { block, row, key } of checked) {
      const choice = choices.get(key)?.choice;
      if (!choice) return;
      const target = byBlock.get(block.blockId) ?? {
        blockId: block.blockId,
        decisions: [],
        ...(replacementBlocks.has(block.blockId)
          ? { replaceDesign: true }
          : {}),
      };
      if (structural(row)) {
        target.replaceStructure = true;
        if (choice === "source") {
          const local = sequence?.blocks.find((b) => b.id === block.blockId);
          const waiting = sequence?.waiting?.find(
            (b) => b.id === block.blockId,
          );
          const position = choices.get(positionKey(block.blockId))?.position;
          target.placement = position ?? {
            startGu: local?.startGu ?? waiting?.requested.startGu ?? 0,
            trackId:
              local?.trackId ??
              waiting?.requested.trackId ??
              sequence?.tracks[0]?.id ??
              "",
          };
        }
      }
      target.decisions.push({ facet: row.facet, choice });
      byBlock.set(block.blockId, target);
    }
    for (const block of checkedDeleted) {
      const choice = choices.get(deletionKey(block.blockId))?.choice;
      if (!choice) return;
      byBlock.set(block.blockId, {
        blockId: block.blockId,
        decisions: [],
        deletion: choice === "source" ? "remove" : "keep",
      });
    }
    onApply({
      sequenceId,
      blocks: [...byBlock.values()],
      expectedProjectRevision: review.projectRevision,
      expectedCuesheetRevision: review.cuesheetRevision,
      reviewToken: response.token,
    });
  };
  const outputCurrent =
    !!response?.output.confirmed &&
    response.output.lastConfirmedAtMs !== null &&
    response.output.serverNowMs >= response.output.lastConfirmedAtMs &&
    !current.paused &&
    nowMs >= current.receivedAtMs &&
    response.output.serverNowMs -
      response.output.lastConfirmedAtMs +
      (current.receivedAtMs - current.startedAtMs) +
      (nowMs - current.receivedAtMs) <=
      PLAYOUT_OBSERVATION_TTL_MS;
  const sourceNames = new Map(
    project.source.items.map((item) => [item.id, item.title]),
  );
  for (const block of review?.blocks ?? []) {
    const title = block.rows.find((row) => row.facet.kind === "title")?.source;
    sourceNames.set(
      block.sourceItemId,
      title?.state === "value" && typeof title.value === "string"
        ? title.value
        : block.title,
    );
  }
  for (const item of review?.additions ?? [])
    sourceNames.set(item.sourceItemId, item.title);
  for (const section of review?.sections ?? [])
    sourceNames.set(section.sourceItemId, section.title);
  const rowValue = (row: PlayoutSourceReviewRow, cell: PlayoutSourceCell) => {
    if (cell.state !== "value") return valueText(cell);
    const name = (id: unknown, empty: string) =>
      typeof id === "string"
        ? (sourceNames.get(id) ?? "연결 항목 확인 필요")
        : empty;
    if (row.facet.kind === "parent") return name(cell.value, "유지 부모 없음");
    if (row.facet.kind === "section") return name(cell.value, "섹션 없음");
    if (row.facet.kind === "order") {
      const value = object(cell.value);
      return `앞: ${name(value?.previousSourceItemId, "첫 항목")} / 뒤: ${name(value?.nextSourceItemId, "마지막 항목")}`;
    }
    return valueText(cell);
  };
  const showBlocks =
    review?.blocks.filter(
      (block) =>
        block.state !== "ready" ||
        block.rows.some((row) => row.comparison !== "unchanged"),
    ) ?? [];

  if (!allowed)
    return (
      <div className="playout-inspector source-review-panel">
        <p role="alert">{tr("큐시트 변경을 확인할 권한이 없습니다.")}</p>
      </div>
    );
  return (
    <div
      className="playout-inspector source-review-panel"
      data-source-review-token={response?.token ?? ""}
    >
      <h3>{project.source.title}</h3>
      <p>
        {tr("초기 고정본 r{{value0}} · 원본{{value1}}{{value2}}", {
          value0: project.source.revision,
          value1: " ",
          value2: review ? `r${review.cuesheetRevision}` : tr("확인 필요"),
        })}
      </p>
      <a
        href={`/cuesheets/${encodeURIComponent(project.source.cuesheetId)}/?workspace=${encodeURIComponent(api.workspace)}`}
        target="_blank"
        rel="noreferrer"
      >
        {tr("원본 큐시트 열기")}
      </a>
      <p>
        <strong>{sequence?.title ?? tr("선택 시퀀스")}</strong>
        {tr(" · 변경 검토")}
      </p>
      <div className="source-review-toolbar">
        <span>
          {review
            ? tr("미반영 {{value0}}개", { value0: review.pendingCount })
            : tr("변경 확인 중")}
        </span>
        <Button
          variant="quiet"
          size="sm"
          type="button"
          disabled={current.busy || blocked}
          onClick={watch.refresh}
        >
          <RefreshCw size={13} aria-hidden="true" />
          {tr("변경 다시 확인")}
        </Button>
      </div>
      {current.error && (
        <p role="alert" className="source-review-alert">
          {current.error}
        </p>
      )}
      {current.busy && !review && (
        <p role="status">{tr("비교 자료를 불러오는 중…")}</p>
      )}
      {staleChoices && (
        <p role="status" className="source-review-alert">
          {tr(
            "검토 내용이 바뀌었습니다. 고른 값은 남겨두었으며 최신 비교를 확인한 뒤 다시 체크해야 합니다.",
          )}
        </p>
      )}
      {projectStale && (
        <p role="status" className="source-review-alert">
          {tr(
            "프로젝트에 다른 변경이 있습니다. 최신 프로젝트를 확인한 뒤 반영해 주세요.",
          )}
          {onRefreshProject && (
            <Button
              variant="quiet"
              className="ui-tonal-action"
              size="sm"
              type="button"
              disabled={blocked}
              onClick={onRefreshProject}
            >
              {tr("최신 프로젝트 확인")}
            </Button>
          )}
        </p>
      )}
      {!canApply && (
        <p className="playout-muted">
          {tr("읽기 전용입니다. 비교 내용만 확인할 수 있습니다.")}
        </p>
      )}
      {blocked && (
        <p className="playout-muted">
          {tr("현재 프로젝트 작업의 저장 결과를 확인한 뒤 반영할 수 있습니다.")}
        </p>
      )}
      {review && !showBlocks.length && !review.additions.length && (
        <p>{tr("검토할 변경이 없습니다.")}</p>
      )}
      <div className="source-review-blocks">
        {showBlocks.map((block) => {
          const localBlock = [
            ...(sequence?.blocks ?? []),
            ...(sequence?.waiting ?? []),
          ].find((value) => value.id === block.blockId);
          const ref = localBlock
            ? playoutUsageReference(localBlock.usage)
            : null;
          const htmlPublication =
            localBlock && isCuesheetHtml(localBlock.usage) && ref
              ? htmlPublications?.get(`${ref.id}@${ref.revision}`)
              : undefined;
          const publication = ref
            ? publications?.get(`${ref.id}@${ref.revision}`)
            : undefined;
          const active = response?.output.blockIds.includes(block.blockId);
          const displayedRows = block.rows.filter(
            (row) =>
              row.comparison !== "unchanged" ||
              (block.design === "replacement-required" &&
                row.requiresDesignReplacement),
          );
          return (
            <details
              key={block.blockId}
              className="source-review-block"
              data-source-block-id={block.blockId}
              open={expanded.has(block.blockId)}
              onToggle={(event) => {
                const open = event.currentTarget.open;
                setExpanded((previous) => {
                  if (previous.has(block.blockId) === open) return previous;
                  const next = new Set(previous);
                  if (open) next.add(block.blockId);
                  else next.delete(block.blockId);
                  return next;
                });
              }}
            >
              <summary>
                <ChevronDown size={14} aria-hidden="true" />
                <strong>{block.title}</strong>
                <span>
                  {active
                    ? outputCurrent
                      ? tr("조회 시 출력 확인")
                      : tr("마지막 출력 관측 · 확인 중단")
                    : block.waiting
                      ? tr("배치 대기 · 프로젝트 고정본")
                      : previewBlockId === block.blockId
                        ? tr("개인 PVW 준비")
                        : tr("프로젝트 고정본")}
                </span>
              </summary>
              {expanded.has(block.blockId) && (
                <div className="source-review-block-body">
                  {block.state !== "ready" && (
                    <p className="source-review-alert">
                      {block.state === "source-deleted"
                        ? block.deletionAcknowledged
                          ? tr(
                              "원본 삭제를 확인하고 프로젝트 유지로 선택했습니다. 현재 출력은 유지됩니다.",
                            )
                          : tr(
                              "원본 큐시트에서 삭제되었습니다. 프로젝트 유지 또는 이 시퀀스에서 제거를 선택하세요. 현재 출력의 종료는 별도입니다.",
                            )
                        : tr(
                            "원본 항목의 형식이 바뀌었습니다. 연결을 따로 검토해야 합니다.",
                          )}
                    </p>
                  )}
                  {block.state === "source-deleted" && (
                    <section
                      className="source-review-facet"
                      data-source-deletion={block.blockId}
                    >
                      <label className="source-review-check">
                        <input
                          type="checkbox"
                          checked={
                            !!choices.get(deletionKey(block.blockId))
                              ?.checked &&
                            choices.get(deletionKey(block.blockId))
                              ?.reviewToken === response?.token
                          }
                          disabled={locked}
                          aria-label={tr("{{value0}} · 원본 삭제 변경 선택", {
                            value0: block.title,
                          })}
                          onChange={(event) =>
                            writeExtra(deletionKey(block.blockId), {
                              checked: event.target.checked,
                            })
                          }
                        />
                        <span>{tr("원본 삭제 확인")}</span>
                      </label>
                      <label className="source-review-choice">
                        {tr("반영할 처리")}
                        <select
                          aria-label={tr("{{value0}} · 삭제 반영할 처리", {
                            value0: block.title,
                          })}
                          value={
                            choices.get(deletionKey(block.blockId))?.choice ??
                            "project"
                          }
                          disabled={
                            locked ||
                            !choices.get(deletionKey(block.blockId))?.checked ||
                            choices.get(deletionKey(block.blockId))
                              ?.reviewToken !== response?.token
                          }
                          onChange={(event) =>
                            writeExtra(deletionKey(block.blockId), {
                              choice: event.target.value as Choice,
                            })
                          }
                        >
                          <option value="project">
                            {tr("프로젝트 유지 · 삭제 확인")}
                          </option>
                          <option value="source">
                            {tr("이 시퀀스에서 제거")}
                          </option>
                        </select>
                      </label>
                      <p>{tr("연결된 자식의 삭제·새 부모 연결 선택 필요")}</p>
                      {!!sequence?.blocks.filter(
                        (b) => b.parentBlockId === block.blockId,
                      ).length && (
                        <p>
                          {tr("연결된 자식:{{value0}}{{value1}}", {
                            value0: " ",
                            value1: sequence.blocks
                              .filter((b) => b.parentBlockId === block.blockId)
                              .map((b) => b.usage.title)
                              .join(", "),
                          })}
                        </p>
                      )}
                    </section>
                  )}
                  {block.design === "replacement-required" && (
                    <p className="source-review-alert">
                      {tr("디자인 교체 · 관련 입력·시작 단계 선택 필요")}
                    </p>
                  )}
                  {displayedRows.map((row, index) => {
                    const key = selectionKey(block.blockId, row);
                    const selection = choices.get(key);
                    const label = facetLabel(row, publication, htmlPublication);
                    const eligible =
                      block.state === "ready" &&
                      (incoming(row) || row.requiresDesignReplacement) &&
                      supported(row);
                    const isChecked =
                      !!selection?.checked &&
                      selection.reviewToken === response?.token;
                    return (
                      <section
                        key={key}
                        className="source-review-facet"
                        data-facet-kind={row.facet.kind}
                        data-facet-key={"key" in row.facet ? row.facet.key : ""}
                      >
                        <label className="source-review-check">
                          <input
                            type="checkbox"
                            checked={isChecked}
                            disabled={locked || !eligible}
                            aria-label={tr(
                              "{{value0}} · {{value1}} 변경 선택",
                              { value0: block.title, value1: label },
                            )}
                            onChange={(event) =>
                              writeSelection(key, row, {
                                checked: event.target.checked,
                              })
                            }
                          />
                          <span>
                            {label}
                            {!publication && "key" in row.facet
                              ? ` ${index + 1}`
                              : ""}
                          </span>
                        </label>
                        <p className="source-review-comparison">
                          {tr(comparisonLabels[row.comparison])}
                        </p>
                        <details className="source-review-values">
                          <summary>{tr("값 비교")}</summary>
                          <dl>
                            <div>
                              <dt>
                                {tr("이전에 반영한 값")}{" "}
                                <small>
                                  {tr("큐시트 r{{value0}}", {
                                    value0:
                                      row.baselineVersion.cuesheetRevision,
                                  })}
                                </small>
                              </dt>
                              <dd>{rowValue(row, row.baseline)}</dd>
                            </div>
                            <div>
                              <dt>{tr("큐시트 최신값")}</dt>
                              <dd>{rowValue(row, row.source)}</dd>
                            </div>
                            <div>
                              <dt>{tr("이 프로젝트 값")}</dt>
                              <dd>{rowValue(row, row.project)}</dd>
                            </div>
                          </dl>
                        </details>
                        {eligible ? (
                          <label className="source-review-choice">
                            {tr("반영할 값")}
                            <select
                              aria-label={tr(
                                "{{value0}} · {{value1}} 반영할 값",
                                { value0: block.title, value1: label },
                              )}
                              value={selection?.choice ?? ""}
                              disabled={locked || !isChecked}
                              onChange={(event) =>
                                writeSelection(key, row, {
                                  choice: event.target.value as Choice | "",
                                })
                              }
                            >
                              <option value="">{tr("값 선택")}</option>
                              <option value="source">
                                {tr("큐시트 최신값 사용")}
                              </option>
                              <option value="project">
                                {tr("이 프로젝트 값 유지")}
                              </option>
                            </select>
                            {row.comparison === "conflict" &&
                              isChecked &&
                              !selection?.choice && (
                                <small>
                                  {tr(
                                    "양쪽이 달라 사용할 값을 선택해야 합니다.",
                                  )}
                                </small>
                              )}
                          </label>
                        ) : (
                          incoming(row) && (
                            <p className="playout-muted">
                              {row.requiresDesignReplacement
                                ? tr("디자인 교체와 함께 검토할 값입니다.")
                                : tr(
                                    "연결·순서 변경은 별도 작업으로 검토합니다. 현재 배치는 유지합니다.",
                                  )}
                            </p>
                          )
                        )}
                      </section>
                    );
                  })}
                  {checked.some(
                    (entry) =>
                      entry.block.blockId === block.blockId &&
                      structural(entry.row) &&
                      choices.get(entry.key)?.choice === "source",
                  ) &&
                    sequence && (
                      <fieldset className="source-review-placement">
                        <legend>
                          {block.waiting
                            ? tr("확인할 대기 배치 계획")
                            : tr("확인할 블록 배치")}
                        </legend>
                        <label>
                          {tr("위치")}
                          <input
                            type="number"
                            min={0}
                            max={100000}
                            step={1}
                            aria-label={tr("{{value0}} 구조 위치", {
                              value0: block.title,
                            })}
                            disabled={locked}
                            value={
                              choices.get(positionKey(block.blockId))?.position
                                ?.startGu ??
                              (localBlock && "startGu" in localBlock
                                ? localBlock.startGu
                                : (localBlock?.requested.startGu ?? 0))
                            }
                            onChange={(event) =>
                              writeExtra(positionKey(block.blockId), {
                                checked: true,
                                position: {
                                  startGu: Number(event.target.value),
                                  trackId:
                                    choices.get(positionKey(block.blockId))
                                      ?.position?.trackId ??
                                    (localBlock && "trackId" in localBlock
                                      ? localBlock.trackId
                                      : (localBlock?.requested.trackId ??
                                        sequence.tracks[0]?.id ??
                                        "")),
                                },
                              })
                            }
                          />
                        </label>
                        <label>
                          {tr("트랙")}
                          <select
                            aria-label={tr("{{value0}} 구조 트랙", {
                              value0: block.title,
                            })}
                            disabled={locked}
                            value={
                              choices.get(positionKey(block.blockId))?.position
                                ?.trackId ??
                              (localBlock && "trackId" in localBlock
                                ? localBlock.trackId
                                : (localBlock?.requested.trackId ??
                                  sequence.tracks[0]?.id ??
                                  ""))
                            }
                            onChange={(event) =>
                              writeExtra(positionKey(block.blockId), {
                                checked: true,
                                position: {
                                  trackId: event.target.value,
                                  startGu:
                                    choices.get(positionKey(block.blockId))
                                      ?.position?.startGu ??
                                    (localBlock && "startGu" in localBlock
                                      ? localBlock.startGu
                                      : (localBlock?.requested.startGu ?? 0)),
                                },
                              })
                            }
                          >
                            {sequence.tracks.map((track) => (
                              <option key={track.id} value={track.id}>
                                {track.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <p>
                          {block.waiting
                            ? tr(
                                "배치 대기는 유지합니다. 저장한 연결·순서와 위치·트랙은 이후 명시적 배치에서 다시 확인합니다.",
                              )
                            : tr(
                                "선택한 블록만 이 위치로 반영합니다. 길이·문구·다른 블록은 보존하며 겹침·부모 범위·앞뒤 순서가 맞지 않으면 저장하지 않습니다.",
                              )}
                        </p>
                        {!!sequence.blocks.filter(
                          (b) => b.parentBlockId === block.blockId,
                        ).length && (
                          <p>
                            {tr(
                              "유지 범위를 확인할 자식:{{value0}}{{value1}}. 자식은 자동으로 이동하지 않습니다.",
                              {
                                value0: " ",
                                value1: sequence.blocks
                                  .filter(
                                    (b) => b.parentBlockId === block.blockId,
                                  )
                                  .map((b) => b.usage.title)
                                  .join(", "),
                              },
                            )}
                          </p>
                        )}
                      </fieldset>
                    )}
                </div>
              )}
            </details>
          );
        })}
      </div>
      {!!review?.additions.length && (
        <section
          className="source-review-additions"
          aria-label={tr("추가가 필요한 큐시트 항목")}
        >
          <h4>{tr("추가 검토 항목")}</h4>
          {review.additions.map((item) => (
            <div key={item.sourceItemId}>
              <p>
                <strong>{item.title}</strong> ·{" "}
                {item.state === "source-kind-changed"
                  ? tr("항목 형식 변경")
                  : item.sourceNew
                    ? tr("새 큐시트 항목")
                    : tr("이 시퀀스에 없음")}
              </p>
              {renderAddition?.(
                item,
                locked || projectStale || current.paused || !!current.error,
              )}
            </div>
          ))}
          <p className="playout-muted">{tr("새 항목 · 개별 추가")}</p>
        </section>
      )}
      {review && (
        <div className="source-review-apply">
          <p>
            {tr("선택한 변경 {{value0}}개 · 이 시퀀스에만 반영", {
              value0: checked.length + checkedDeleted.length,
            })}
          </p>
          <Button
            type="button"
            disabled={
              locked ||
              (!checked.length && !checkedDeleted.length) ||
              unresolved
            }
            onClick={apply}
          >
            {tr("선택 변경을 프로젝트에 반영")}
          </Button>
          <p className="playout-scope">{tr("다음 TAKE부터 반영")}</p>
        </div>
      )}
      {commandFeedback}
      <p className="playout-muted">
        {tr("가져온 시각{{value0}}{{value1}}", {
          value0: " ",
          value1: new Date(project.source.capturedAt).toLocaleString("ko-KR"),
        })}
      </p>
    </div>
  );
}
