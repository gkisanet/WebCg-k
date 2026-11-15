import {
  canonicalJson,
  isHtmlImageValue,
  isHtmlPlayoutInput,
  type PlayoutExecutionSession,
  type PlayoutOutputPreparation,
  type PlayoutOutputSnapshotLayer,
  type PlayoutProject,
  updatePlayoutOutputSnapshot,
} from "@webcg/contracts";
import { CircleOff, RefreshCw } from "lucide-react";
import {
  type Ref,
  type RefObject,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale } from "../../i18n";
import { HtmlAssetImage } from "../html-editor/HtmlAssetImage";
import { HintButton } from "./HintButton";
import type { PlayoutExecution } from "./usePlayoutExecution";

type Review = {
  preparation: PlayoutOutputPreparation;
  session: PlayoutExecutionSession;
  previous: PlayoutOutputSnapshotLayer;
  next: PlayoutOutputSnapshotLayer;
};
export type UpdateOutputControl = { open: () => Promise<void> };
function display(value: unknown): string {
  if (value === undefined) return "기본값 사용";
  if (typeof value === "string")
    return value.startsWith("data:image/") ? "포함된 사진" : value || "빈 문구";
  if (value && typeof value === "object") {
    const v = value as Record<string, unknown>;
    if (v.kind === "image-asset" || v.type === "asset") {
      const asset = v.asset as { id: string; revision: number };
      return `사진 ${asset.id.slice(0, 8)} · r${asset.revision}`;
    }
    return JSON.stringify(value, null, 2);
  }
  return String(value);
}
function changes(
  previous: PlayoutOutputSnapshotLayer,
  next: PlayoutOutputSnapshotLayer,
) {
  const oldInput = previous.input,
    newInput = next.input;
  const before = isHtmlPlayoutInput(oldInput)
    ? oldInput.data
    : oldInput.data.values;
  const after = isHtmlPlayoutInput(newInput)
    ? newInput.data
    : newInput.data.values;
  const labels = new Map(
    newInput.document.fields.map((f) => ["key" in f ? f.key : f.id, f.label]),
  );
  const rows: {
    key: string;
    label: string;
    before: unknown;
    after: unknown;
  }[] = [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key]))
    .map((key) => ({
      key,
      label: labels.get(key) ?? key,
      before: before[key],
      after: after[key],
    }));
  const a = previous.block.usage,
    b = next.block.usage;
  if ("instance" in a && "instance" in b) {
    for (const [key, label, before, after] of [
      [
        "overrides",
        "공개된 디자인 보정",
        a.instance.overrides,
        b.instance.overrides,
      ],
      [
        "editorOverrides",
        "이번 항목의 정적 보정",
        a.instance.editorOverrides,
        b.instance.editorOverrides,
      ],
    ] as const)
      if (canonicalJson(before) !== canonicalJson(after))
        rows.push({ key, label, before, after });
  }
  return rows;
}

function ReviewValue({ value, label }: { value: unknown; label: string }) {
  useLocale();
  if (isHtmlImageValue(value))
    return (
      <>
        <HtmlAssetImage value={value} alt={label} />
        <small>
          {value.width} × {value.height}px · r{value.asset.revision}
        </small>
      </>
    );
  return <pre>{display(value)}</pre>;
}

/** Explicit confirmation freezes candidate and observed state; later polling can
 * invalidate this review but must never silently replace its target or values. */
export function UpdateOutput({
  execution,
  project,
  selectedBlockId,
  blocked,
  outputReady,
  control,
  hideTrigger = false,
  returnFocus,
}: {
  execution: PlayoutExecution;
  project: PlayoutProject;
  selectedBlockId: string | null;
  blocked: boolean;
  outputReady: boolean;
  control?: Ref<UpdateOutputControl>;
  hideTrigger?: boolean;
  returnFocus?: RefObject<HTMLButtonElement | null>;
}) {
  useLocale();
  const [review, setReview] = useState<Review | null>(null);
  const preparation = execution.prepared,
    session = execution.session;
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const [comparisonError, setComparisonError] = useState("");
  const selectedOutput = session?.observed.snapshot.layers.find(
    (layer) => layer.blockId === selectedBlockId,
  );
  const sequence = project.sequences.find((item) =>
    item.blocks.some((block) => block.id === selectedBlockId),
  );
  async function compare() {
    if (blocked || !outputReady || !selectedBlockId || !sequence || !session)
      return;
    setReview(null);
    setComparisonError("");
    setOpen(true);
    const nextPreparation = await execution.prepare(
      sequence.id,
      selectedBlockId,
    );
    if (!nextPreparation) {
      setComparisonError(
        "변경 내용을 확인하지 못했습니다. 닫은 뒤 다시 시도하세요.",
      );
      return;
    }
    try {
      const snapshot = updatePlayoutOutputSnapshot(
        session.observed.snapshot,
        nextPreparation,
      );
      const previous = session.observed.snapshot.layers.find(
        (layer) => layer.blockId === selectedBlockId,
      );
      const next = snapshot.layers.find(
        (layer) => layer.blockId === selectedBlockId,
      );
      if (!previous || !next) throw new Error("update_target_missing");
      if (!changes(previous, next).length) {
        setComparisonError("현재 출력과 저장된 입력·보정이 같습니다.");
        return;
      }
      setReview({ preparation: nextPreparation, session, previous, next });
      execution.warmAction({
        kind: "update",
        preparationId: nextPreparation.id,
        digest: nextPreparation.digest,
        targetBlockId: selectedBlockId,
      });
    } catch {
      setComparisonError(
        "디자인이나 유지 관계가 달라 입력만 갱신할 수 없습니다. 해당 위치에서 Space로 송출하세요.",
      );
    }
  }
  const stale =
    !!review &&
    (!session ||
      review.preparation.id !== preparation?.id ||
      project.revision !== review.preparation.candidate.project.revision ||
      session.identity.sessionId !== review.session.identity.sessionId ||
      session.progress !== review.session.progress ||
      session.observed.hash !== review.session.observed.hash ||
      session.lease.epoch !== review.session.lease.epoch ||
      session.renderer?.bootId !== review.session.renderer?.bootId ||
      session.renderer?.generation !== review.session.renderer?.generation);
  useImperativeHandle(control, () => ({ open: compare }));
  useEffect(() => {
    const action = execution.command?.action;
    if (
      review &&
      action?.kind === "update" &&
      action.preparationId === review.preparation.id &&
      execution.command?.status !== "failed" &&
      !execution.uncertain
    ) {
      setReview(null);
      setOpen(false);
    }
  }, [review, execution.command, execution.uncertain]);
  const locked = execution.busy || execution.uncertain;
  const html =
    review && isHtmlPlayoutInput(review.previous.input)
      ? review.previous.input
      : null;
  return (
    <>
      {selectedOutput && !hideTrigger && (
        <HintButton
          ref={trigger}
          variant="outline"
          aria-label={tr("출력 내용 갱신")}
          hint={tr(
            "선택한 출력 그래픽의 저장된 문구·사진·보정을 비교한 뒤 반영합니다. 재생 단계는 유지합니다.",
          )}
          reason={
            !outputReady
              ? tr("현재 출력을 확인해야 갱신할 수 있습니다.")
              : blocked
                ? tr("미적용 입력·진행 중 요청·조작권을 확인하세요.")
                : !sequence
                  ? tr("현재 시퀀스에서 이 그래픽을 찾을 수 없습니다.")
                  : null
          }
          disabled={blocked || !outputReady || !sequence}
          onClick={() => void compare()}
        >
          <RefreshCw aria-hidden="true" />
          {tr(" 내용 갱신")}
        </HintButton>
      )}
      <Dialog
        open={open}
        onOpenChange={(nextOpen) => {
          if (!nextOpen && !locked) {
            setReview(null);
            setOpen(false);
            execution.restoreWarmPosition();
          }
        }}
      >
        <DialogContent
          className="playout-dialog playout-update-dialog"
          onCloseAutoFocus={(event) => {
            const target = returnFocus?.current ?? trigger.current;
            if (target) {
              event.preventDefault();
              target.focus();
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("출력 내용 갱신")}</DialogTitle>
            <DialogDescription>
              {tr("{{value0}} · 같은 게시본의 선택 항목만 갱신합니다.", {
                value0: project.title,
              })}
            </DialogDescription>
          </DialogHeader>
          {!review && !comparisonError && (
            <p role="status">
              {tr("저장된 내용과 현재 출력을 비교하고 있습니다.")}
            </p>
          )}
          {comparisonError && <p role="status">{comparisonError}</p>}
          {execution.error && !review && <p role="alert">{execution.error}</p>}
          {!review && execution.uncertain && (
            <Button
              variant="outline"
              disabled={execution.busy}
              onClick={() => void execution.resolve()}
            >
              {tr("결과 확인")}
            </Button>
          )}
          {review && (
            <>
              <p>
                <strong>{review.previous.block.usage.title}</strong>
                {tr(" · 출력 중 r")}
                {review.previous.projectRevision}
                {tr(" → 저장된 프로젝트 r")}
                {review.next.projectRevision}
              </p>
              <p>
                {tr(
                  "현재 활성 그래픽{{value0}}{{value1}}개 중 이 항목만 변경합니다. 유지 부모·다른 그래픽의 화면과 순서는 보존합니다.",
                  {
                    value0: " ",
                    value1: review.session.observed.snapshot.layers.length,
                  },
                )}
              </p>
              {html && (
                <p>
                  {tr("현재 단계:")}{" "}
                  <strong>
                    {html.document.steps.find((s) => s.id === html.step)
                      ?.label ?? html.step}
                  </strong>{" "}
                  {tr("· 이 단계를 유지합니다.")}
                </p>
              )}
              <div className="playout-update-values">
                {changes(review.previous, review.next).map((row) => (
                  <section key={row.key}>
                    <h3>{row.label}</h3>
                    <div>
                      <span>{tr("현재 출력")}</span>
                      <ReviewValue
                        value={row.before}
                        label={tr("현재 출력 {{value0}}", {
                          value0: row.label,
                        })}
                      />
                    </div>
                    <div>
                      <span>{tr("저장된 변경")}</span>
                      <ReviewValue
                        value={row.after}
                        label={tr("저장된 변경 {{value0}}", {
                          value0: row.label,
                        })}
                      />
                    </div>
                  </section>
                ))}
              </div>
              <p>
                {tr(
                  "새 시작 단계나 IN/OUT 전환을 실행하지 않습니다. 최종 반영 여부는 렌더러의 적용 확인으로 표시합니다.",
                )}
              </p>
              {stale && (
                <p role="alert">
                  {tr(
                    "비교 중 프로젝트나 출력 상태가 바뀌었습니다. 닫은 뒤 최신 내용으로 다시 비교하세요.",
                  )}
                </p>
              )}
              {!outputReady && (
                <p role="alert">
                  {tr(
                    "현재 출력을 확인하지 못했습니다. 연결과 상태를 확인하세요.",
                  )}
                </p>
              )}
              {execution.error && <p role="alert">{execution.error}</p>}
              <div className="playout-tools">
                <Button
                  disabled={blocked || !outputReady || stale || locked}
                  onClick={() =>
                    void execution.update(review.preparation, {
                      progress: review.session.progress,
                      hash: review.session.observed.hash,
                      epoch: review.session.lease.epoch,
                    })
                  }
                >
                  {tr("확인한 내용 반영")}
                </Button>
                {execution.uncertain && (
                  <Button
                    variant="outline"
                    disabled={execution.busy}
                    onClick={() => void execution.resolve()}
                  >
                    {tr("송출 결과 확인")}
                  </Button>
                )}
                <Button
                  variant="outline"
                  disabled={locked}
                  onClick={() => {
                    setReview(null);
                    setOpen(false);
                  }}
                >
                  {tr("취소")}
                </Button>
                <Button
                  variant="outline"
                  aria-label={tr("송출중단")}
                  disabled={execution.role !== "main" || execution.cutBusy}
                  onClick={() => void execution.cut()}
                >
                  <CircleOff />
                  {tr(" 송출중단")}
                </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
