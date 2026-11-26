import type { ProgramSlotField } from "@webcg/contracts";
import { MoreHorizontal, Pencil, Plus, Trash2 } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { GraphicPropertyField } from "./GraphicPropertyField";
import { graphicInputConnected } from "./graphic-cue-editing";
import type { GraphicDocument, GraphicElement } from "./graphic-document";
import {
  addGraphicField,
  deleteGraphicField,
  graphicFieldLocked,
  MAX_GRAPHIC_FIELDS,
  updateGraphicField,
} from "./graphic-fields";
import { nodeIsLocked } from "./graphic-groups";
import "./graphic-fields.css";

export function GraphicFieldSettings({
  doc,
  node,
  editable,
  publication = false,
  slotFields,
  onChange,
}: {
  doc: GraphicDocument;
  node: GraphicElement;
  editable: boolean;
  publication?: boolean;
  slotFields?: readonly ProgramSlotField[];
  onChange: (doc: GraphicDocument) => void;
}) {
  useLocale();
  const [dialog, setDialog] = useState<"add" | "edit" | "delete" | null>(null);
  const [label, setLabel] = useState("");
  const [error, setError] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const dialogActive = useRef(false);
  const id = useId();
  const field = doc.fields?.find((f) => f.id === node.fieldId);
  const affected = field
    ? doc.elements.filter((n) => n.fieldId === field.id)
    : [];
  const locked = !!field && graphicFieldLocked(doc, field.id);
  const allowed = editable && !publication && !nodeIsLocked(doc, node);
  const open = (kind: "add" | "edit" | "delete") => {
    setLabel(kind === "add" ? node.name : (field?.label ?? ""));
    setError("");
    dialogActive.current = true;
    setDialog(kind);
  };
  const close = () => {
    dialogActive.current = false;
    setDialog(null);
  };

  const toggleDynamicField = () => {
    if (!allowed || node.type === "rect") return;
    if (field) {
      const others = doc.elements.some(
        (n) => n.id !== node.id && n.fieldId === field.id,
      );
      const isSlotField = !!slotFields?.some((sf) => sf.key === field.id);
      if (!others && !isSlotField && !locked) {
        onChange(deleteGraphicField(doc, field.id));
      } else {
        onChange({
          ...doc,
          elements: doc.elements.map((n) =>
            n.id === node.id
              ? { ...n, fieldId: undefined, contentDefault: undefined }
              : n,
          ),
        });
      }
      return;
    }

    // Bind the first unbound compatible slot field if available, else create a new field in 1 click.
    const unboundSlot = slotFields?.find(
      (sf) =>
        sf.type === node.type &&
        !doc.elements.some((n) => n.fieldId === sf.key),
    );
    if (unboundSlot) {
      const hasField = doc.fields?.some((f) => f.id === unboundSlot.key);
      const nextFields = hasField
        ? (doc.fields ?? [])
        : [
            ...(doc.fields ?? []),
            {
              id: unboundSlot.key,
              label: unboundSlot.label,
              type: unboundSlot.type,
              required: Boolean(unboundSlot.required),
            },
          ];
      onChange({
        ...doc,
        fields: nextFields,
        elements: doc.elements.map((n) =>
          n.id === node.id
            ? { ...n, fieldId: unboundSlot.key, contentDefault: undefined }
            : n,
        ),
      });
      return;
    }

    if ((doc.fields?.length ?? 0) >= MAX_GRAPHIC_FIELDS) return;
    const baseLabel =
      node.name.trim() || (node.type === "text" ? tr("문구") : tr("이미지"));
    onChange(
      addGraphicField(doc, node.id, {
        id: crypto.randomUUID(),
        label: baseLabel,
      }),
    );
  };

  return (
    <section className="ga-field-settings" aria-label={tr("큐시트 입력 연결")}>
      {node.type !== "rect" && (
        <>
          <h3>{tr("큐시트 입력 연결")}</h3>
          <button
            type="button"
            role="switch"
            aria-label={tr("큐시트에서 내용 변경")}
            aria-checked={!!field}
            className="ga-field-toggle"
            disabled={
              !allowed ||
              (!field &&
                !slotFields?.some(
                  (sf) =>
                    sf.type === node.type &&
                    !doc.elements.some((n) => n.fieldId === sf.key),
                ) &&
                (doc.fields?.length ?? 0) >= MAX_GRAPHIC_FIELDS)
            }
            onClick={toggleDynamicField}
          >
            <span className="ga-field-toggle-dot" aria-hidden="true" />
            <span>{tr("큐시트에서 내용 변경")}</span>
            <small>{field ? tr("사용 중") : tr("고정")}</small>
          </button>
          {field && (
            <GraphicPropertyField
              label={tr("표시 이름")}
              shortLabel={tr("표시명")}
            >
              {(control) => (
                <Input
                  {...control}
                  value={field.label}
                  maxLength={160}
                  disabled={!allowed}
                  onChange={(event) => {
                    const nextLabel = event.target.value;
                    if (!nextLabel.trim()) return;
                    onChange(
                      updateGraphicField(doc, field.id, {
                        id: field.id,
                        label: nextLabel,
                      }),
                    );
                  }}
                />
              )}
            </GraphicPropertyField>
          )}
          <div className="ga-field-connection">
            <GraphicPropertyField
              label={tr("연결할 입력")}
              shortLabel={tr("입력")}
            >
              {(control) => (
                <select
                  {...control}
                  value={node.fieldId ?? ""}
                  disabled={!allowed}
                  onChange={(e) =>
                    onChange({
                      ...doc,
                      elements: doc.elements.map((n) =>
                        n.id === node.id
                          ? {
                              ...n,
                              fieldId: e.target.value || undefined,
                              contentDefault: undefined,
                            }
                          : n,
                      ),
                    })
                  }
                >
                  <option value="">{tr("고정 내용")}</option>
                  {doc.fields
                    ?.filter((f) => f.type === node.type)
                    .map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.label}
                      </option>
                    ))}
                </select>
              )}
            </GraphicPropertyField>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  ref={trigger}
                  variant="outline"
                  size="xs"
                  aria-label={tr("큐시트 입력 관리")}
                  title={tr("입력 추가·수정·삭제")}
                  disabled={!allowed}
                >
                  <MoreHorizontal size={14} aria-hidden="true" />
                  {tr("관리")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                className="ga-field-menu"
                align="end"
                onCloseAutoFocus={(event) => {
                  if (dialogActive.current) event.preventDefault();
                }}
              >
                <DropdownMenuLabel>
                  {field
                    ? tr("선택 입력: {{value0}}", { value0: field.label })
                    : tr("큐시트 입력")}
                </DropdownMenuLabel>
                <DropdownMenuItem
                  disabled={!allowed || !field}
                  onSelect={() => open("edit")}
                >
                  <Pencil aria-hidden="true" />
                  {tr("선택 입력 수정")}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={!allowed || !field || locked}
                  onSelect={() => open("delete")}
                >
                  <Trash2 aria-hidden="true" />
                  {tr("선택 입력 삭제")}
                </DropdownMenuItem>
                {locked && (
                  <DropdownMenuLabel className="ga-field-menu-hint">
                    {tr("연결된 요소의 잠금을 해제하면 삭제할 수 있습니다.")}
                  </DropdownMenuLabel>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={
                    !allowed || (doc.fields?.length ?? 0) >= MAX_GRAPHIC_FIELDS
                  }
                  onSelect={() => open("add")}
                >
                  <Plus aria-hidden="true" />
                  {tr("새 입력 만들기")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          <Dialog
            open={dialog !== null}
            onOpenChange={(value) => !value && close()}
          >
            <DialogContent
              className="ga-field-dialog"
              onCloseAutoFocus={(event) => {
                event.preventDefault();
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              <DialogHeader>
                <DialogTitle>
                  {dialog === "add"
                    ? tr("큐시트 입력 만들기")
                    : dialog === "edit"
                      ? tr("큐시트 입력 수정")
                      : tr("큐시트 입력 삭제")}
                </DialogTitle>
                <DialogDescription>
                  {dialog === "delete"
                    ? tr(
                        "‘{{value0}}’ 입력과 {{value1}}개 요소의 연결을 삭제합니다. 요소의 문구와 이미지는 유지됩니다.",
                        { value0: field?.label, value1: affected.length },
                      )
                    : dialog === "edit"
                      ? tr(
                          "이 입력을 사용하는 {{value0}}개 요소의 입력 이름을 변경합니다.",
                          { value0: affected.length },
                        )
                      : tr(
                          "이 요소의 문구 또는 이미지를 방송 항목마다 다르게 입력할 수 있습니다.",
                        )}
                </DialogDescription>
              </DialogHeader>
              <form
                className="ga-field-edit-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (!allowed) return;
                  try {
                    const next =
                      dialog === "add"
                        ? addGraphicField(doc, node.id, {
                            id: crypto.randomUUID(),
                            label,
                          })
                        : field && dialog === "edit"
                          ? updateGraphicField(doc, field.id, {
                              id: field.id,
                              label,
                            })
                          : field && dialog === "delete"
                            ? deleteGraphicField(doc, field.id)
                            : null;
                    if (!next) throw Error("선택한 입력을 확인하세요.");
                    onChange(next);
                    close();
                  } catch (reason) {
                    setError(
                      reason instanceof Error
                        ? reason.message
                        : "입력을 확인하세요.",
                    );
                  }
                }}
              >
                {dialog !== "delete" && (
                  <>
                    <label htmlFor={`${id}-name`}>{tr("입력 이름")}</label>
                    <Input
                      id={`${id}-name`}
                      value={label}
                      maxLength={160}
                      disabled={!allowed}
                      aria-invalid={!!error}
                      aria-describedby={error ? `${id}-error` : undefined}
                      onChange={(event) => {
                        setLabel(event.target.value);
                        setError("");
                      }}
                    />
                  </>
                )}
                {error && (
                  <p id={`${id}-error`} role="alert">
                    {tr(error)}
                  </p>
                )}
                <DialogFooter>
                  <Button type="button" variant="outline" onClick={close}>
                    {tr("취소")}
                  </Button>
                  <Button
                    type="submit"
                    variant={dialog === "delete" ? "destructive" : "default"}
                    disabled={
                      !allowed || (dialog !== "delete" && !label.trim())
                    }
                  >
                    {dialog === "add"
                      ? tr("입력 연결")
                      : dialog === "edit"
                        ? tr("변경 적용")
                        : tr("입력 삭제")}
                  </Button>
                </DialogFooter>
              </form>
            </DialogContent>
          </Dialog>
        </>
      )}
      <p className="muted" role="status" aria-label={tr("이번만 편집 범위")}>
        {publication
          ? tr("게시 당시 수정 범위가 적용됩니다.")
          : nodeIsLocked(doc, node)
            ? tr("잠긴 요소는 이번만 편집에서 보정할 수 없습니다.")
            : graphicInputConnected(doc, node)
              ? tr("이번만 편집에서 내용과 디자인을 수정할 수 있습니다.")
              : tr("고정 요소 · 이번만 편집에서 수정할 수 없습니다.")}
      </p>
    </section>
  );
}
