import { type CuesheetItem, isCuesheetSection } from "@webcg/contracts";
import {
  ArrowDown,
  ArrowUp,
  IndentDecrease,
  IndentIncrease,
} from "lucide-react";
import { type ReactNode, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { tr, useLocale, useTranslator } from "../../i18n";
import type { CuesheetRecord } from "../../services/api";
import {
  canReviewStructure,
  type MoveCommand,
  movedItems,
  type StructureDraft,
  structureRows,
} from "./cuesheet-structure";

export function CuesheetMoveTools({
  record,
  selected,
  disabled,
  move,
}: {
  record: CuesheetRecord;
  selected: string;
  disabled: boolean;
  move: (command: MoveCommand) => void;
}) {
  useLocale();
  const [target, setTarget] = useState("");
  const item = record.items.find((i) => i.id === selected);
  if (!item) return null;
  const section = isCuesheetSection(item);
  const actions: { label: string; icon: ReactNode; command: MoveCommand }[] = [
    {
      get label() {
        return tr("선택 항목 위로");
      },
      icon: <ArrowUp size={15} />,
      command: {
        type: section ? "move-section" : "move-entry",
        id: selected,
        offset: -1,
      },
    },
    {
      get label() {
        return tr("선택 항목 아래로");
      },
      icon: <ArrowDown size={15} />,
      command: {
        type: section ? "move-section" : "move-entry",
        id: selected,
        offset: 1,
      },
    },
    ...(!section
      ? [
          {
            get label() {
              return tr("선택 그래픽 들여쓰기");
            },
            icon: <IndentIncrease size={15} />,
            command: { type: "indent-entry" as const, id: selected },
          },
          {
            get label() {
              return tr("선택 그래픽 내어쓰기");
            },
            icon: <IndentDecrease size={15} />,
            command: { type: "outdent-entry" as const, id: selected },
          },
        ]
      : []),
  ];
  const transfer: MoveCommand = {
    type: "reorder",
    id: selected,
    targetId: target,
    placement: "inside",
  };
  return (
    <fieldset
      className="connected-cue-move-tools"
      aria-label={tr("큐시트 배치 조작")}
    >
      {actions.map(({ label, icon, command }) => (
        <Button
          key={label}
          size="icon-sm"
          variant="outline"
          aria-label={label}
          title={label}
          disabled={disabled || !movedItems(record.items, command)}
          onClick={() => move(command)}
        >
          {icon}
        </Button>
      ))}
      {!section && (
        <>
          <select
            aria-label={tr("이동할 섹션")}
            disabled={disabled}
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">{tr("섹션 선택")}</option>
            {record.items.filter(isCuesheetSection).map((i) => (
              <option key={i.id} value={i.id}>
                {i.title}
              </option>
            ))}
          </select>
          <Button
            size="sm"
            variant="outline"
            disabled={disabled || !movedItems(record.items, transfer)}
            onClick={() => move(transfer)}
          >
            {tr("섹션으로 이동")}
          </Button>
        </>
      )}
    </fieldset>
  );
}
function Order({
  items,
  selected,
  label,
}: {
  items: CuesheetItem[];
  selected: string;
  label: string;
}) {
  "use memo";
  const tr = useTranslator();
  return (
    <section className="connected-cue-order" aria-label={label}>
      <h3>{label}</h3>
      <ol>
        {structureRows(items).map(({ item, depth }) => (
          <li
            key={item.id}
            data-selected={item.id === selected}
            style={{ paddingInlineStart: 12 + depth * 18 }}
          >
            <span>
              {isCuesheetSection(item)
                ? tr("섹션")
                : depth
                  ? tr("하위 {{value0}}층", { value0: depth })
                  : tr("그래픽")}
            </span>{" "}
            {item.title}
          </li>
        ))}
      </ol>
    </section>
  );
}
export function CuesheetStructureDialog({
  edit,
  remote,
  active,
  disabled,
  pending,
  save,
  close,
  recovery,
}: {
  edit: StructureDraft;
  remote: CuesheetRecord | null;
  active: boolean;
  disabled: boolean;
  pending: boolean;
  save: (edit: StructureDraft) => void;
  close: (adopt?: CuesheetRecord) => void;
  recovery: ReactNode;
}) {
  useLocale();
  const reviewable = !remote || canReviewStructure(edit, remote);
  const base = remote && reviewable ? remote : edit.base;
  const next = movedItems(base.items, edit.command);
  const removing =
    edit.command.type === "remove-entry" ||
    edit.command.type === "remove-section";
  const removed = next
    ? base.items.filter((item) => !next.some((saved) => saved.id === item.id))
    : [];
  return (
    <Dialog
      open={active}
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogContent className="cue-work-dialog connected-cue-structure-dialog">
        <DialogHeader>
          <DialogTitle>
            {removing
              ? edit.command.type === "remove-section"
                ? tr("섹션 삭제")
                : tr("그래픽 삭제")
              : tr("배치 변경 확인")}
          </DialogTitle>
          <DialogDescription>
            {removing
              ? tr(
                  "하위 항목을 포함한 {{value0}}개를 큐시트에서 삭제합니다. 원본 그래픽과 송출 프로젝트·현재 출력은 유지됩니다. 삭제된 항목의 미저장 입력은 보관합니다.",
                  { value0: removed.length },
                )
              : tr(
                  "섹션은 안의 그래픽 전체와 함께, 부모 그래픽은 하위 항목과 함께 이동합니다. 문구·사진·보정과 송출 프로젝트 고정본은 유지됩니다.",
                )}
          </DialogDescription>
        </DialogHeader>
        <div className="connected-cue-order-comparison">
          <Order
            items={remote?.items ?? edit.base.items}
            selected={edit.command.id}
            label={remote ? tr("최신 저장 배치") : tr("현재 저장 배치")}
          />
          {next && reviewable && (
            <Order
              items={next}
              selected={edit.command.id}
              label={removing ? tr("삭제 후 배치") : tr("저장할 배치")}
            />
          )}
        </div>
        {removing && !!removed.length && (
          <p>
            {tr("삭제할 항목: {{value0}}", {
              value0: removed.map((item) => item.title).join(", "),
            })}
          </p>
        )}
        {remote && (
          <p role={reviewable ? "status" : "alert"}>
            {reviewable
              ? tr(
                  "순서와 계층은 그대로입니다. 최신본의 문구·사진·보정을 유지하고 배치만 저장합니다.",
                )
              : tr(
                  "다른 사람이 순서나 계층을 변경했습니다. 최신 배치에서 이동 대상을 다시 선택하세요.",
                )}
          </p>
        )}
        {recovery}
        <div className="cue-work-form-actions">
          <Button
            variant="outline"
            disabled={pending}
            onClick={() => close(remote ?? undefined)}
          >
            {remote ? tr("배치 변경 취소하고 최신본 보기") : tr("취소")}
          </Button>
          <Button
            disabled={disabled || !reviewable || !next}
            onClick={() => save({ ...edit, base })}
          >
            {removing
              ? remote
                ? tr("최신본 확인 후 삭제")
                : tr("삭제")
              : remote
                ? tr("최신본에 배치만 저장")
                : tr("배치 저장")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
