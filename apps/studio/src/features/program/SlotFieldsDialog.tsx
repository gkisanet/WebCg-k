import type { ProgramSlotField } from "@webcg/contracts";
import {
  ArrowDown,
  ArrowUp,
  Download,
  Image as ImageIcon,
  Plus,
  Settings2,
  Trash2,
  Type,
} from "lucide-react";
import { useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";

function nextFieldKey(
  label: string,
  existing: readonly ProgramSlotField[],
): string {
  const used = new Set(existing.map((f) => f.key));
  const ascii = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  if (ascii && !used.has(ascii)) return ascii;
  for (let i = 1; i <= 50; i++) {
    const candidate = `field_${i}`;
    if (!used.has(candidate)) return candidate;
  }
  return `field_${crypto.randomUUID().slice(0, 8)}`;
}

function normalizeFields(
  fields: readonly ProgramSlotField[],
): ProgramSlotField[] {
  return fields.map((f) => ({
    key: f.key.trim(),
    label: f.label.trim(),
    type: f.type,
    ...(f.required ? { required: true } : {}),
  }));
}

export function SlotFieldsDialog({
  slotName,
  fields,
  disabled = false,
  busy = false,
  importSourceLabel,
  onImportFromGraphic,
  onSave,
}: {
  slotName: string;
  fields: readonly ProgramSlotField[];
  disabled?: boolean;
  busy?: boolean;
  importSourceLabel?: string;
  onImportFromGraphic?: () => Promise<ProgramSlotField[]> | ProgramSlotField[];
  onSave: (fields: ProgramSlotField[]) => void | Promise<void>;
}) {
  useLocale();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<ProgramSlotField[]>([]);
  const [importing, setImporting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const resetDraft = () => {
    setDraft(structuredClone([...fields]));
    setError("");
  };

  const addRow = () => {
    if (draft.length >= 20) return;
    const label = tr("입력 {{value0}}", { value0: draft.length + 1 });
    setDraft([
      ...draft,
      {
        key: nextFieldKey(label, draft),
        label,
        type: "text",
      },
    ]);
    setError("");
  };

  const moveRow = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= draft.length) return;
    const next = [...draft];
    const current = next[index];
    const swap = next[target];
    if (!current || !swap) return;
    next[index] = swap;
    next[target] = current;
    setDraft(next);
  };

  const importFields = async () => {
    if (!onImportFromGraphic || importing) return;
    setImporting(true);
    setError("");
    try {
      const imported = await onImportFromGraphic();
      if (!imported.length) {
        setError(tr("연결된 그래픽에 큐시트 입력 항목이 없습니다."));
      } else {
        setDraft(normalizeFields(imported));
      }
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : tr("그래픽 규격을 가져오지 못했습니다."),
      );
    } finally {
      setImporting(false);
    }
  };

  const hasEmpty = draft.some((f) => !f.label.trim() || !f.key.trim());
  const changed =
    JSON.stringify(normalizeFields(draft)) !==
    JSON.stringify(normalizeFields(fields));
  const blocked = disabled || busy || saving || importing;

  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!saving && !importing) {
          if (value) resetDraft();
          setOpen(value);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant={fields.length ? "secondary" : "ghost"}
          size="xs"
          className="slot-schema-trigger"
          disabled={disabled}
          aria-label={tr("{{value0}} 입력 규격 설정", { value0: slotName })}
          title={tr("이 용도에 필요한 텍스트·이미지 입력 규격을 정합니다.")}
        >
          <Settings2 size={12} aria-hidden="true" />
          <span>
            {fields.length
              ? tr("규격 {{value0}}", { value0: fields.length })
              : tr("규격 설정")}
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent className="slot-schema-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("{{value0}} · 입력 규격", { value0: slotName })}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "이 용도의 모든 테마 디자인이 공유할 방송 입력 항목을 정합니다. 새 그래픽을 만들면 이 슬롯이 자동으로 준비됩니다.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="slot-schema-body">
          {onImportFromGraphic && (
            <div className="slot-schema-import">
              <span>
                {importSourceLabel
                  ? tr("현재 연결: {{value0}}", { value0: importSourceLabel })
                  : tr("현재 연결된 그래픽 기준")}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={blocked}
                onClick={() => void importFields()}
              >
                <Download size={14} aria-hidden="true" />
                {importing
                  ? tr("불러오는 중…")
                  : tr("연결된 그래픽에서 규격 가져오기")}
              </Button>
            </div>
          )}
          {draft.length > 0 ? (
            <ul className="slot-schema-list">
              {draft.map((field, index) => (
                <li key={field.key} className="slot-schema-row">
                  <span className="slot-schema-index">{index + 1}</span>
                  <Input
                    aria-label={tr("입력 항목 {{value0}} 이름", {
                      value0: index + 1,
                    })}
                    value={field.label}
                    maxLength={160}
                    disabled={blocked}
                    placeholder={tr("예: 출연자 이름")}
                    onChange={(e) => {
                      const label = e.target.value;
                      setDraft((current) =>
                        current.map((item, i) =>
                          i === index ? { ...item, label } : item,
                        ),
                      );
                    }}
                  />
                  <fieldset
                    className="slot-schema-type-pill"
                    aria-label={tr("입력 항목 {{value0}} 종류", {
                      value0: index + 1,
                    })}
                  >
                    <button
                      type="button"
                      aria-pressed={field.type === "text"}
                      disabled={blocked}
                      onClick={() =>
                        setDraft((current) =>
                          current.map((item, i) =>
                            i === index ? { ...item, type: "text" } : item,
                          ),
                        )
                      }
                    >
                      <Type size={12} aria-hidden="true" />
                      {tr("텍스트")}
                    </button>
                    <button
                      type="button"
                      aria-pressed={field.type === "image"}
                      disabled={blocked}
                      onClick={() =>
                        setDraft((current) =>
                          current.map((item, i) =>
                            i === index ? { ...item, type: "image" } : item,
                          ),
                        )
                      }
                    >
                      <ImageIcon size={12} aria-hidden="true" />
                      {tr("이미지")}
                    </button>
                  </fieldset>
                  <label className="slot-schema-required">
                    <input
                      type="checkbox"
                      checked={!!field.required}
                      disabled={blocked}
                      onChange={(e) =>
                        setDraft((current) =>
                          current.map((item, i) =>
                            i === index
                              ? { ...item, required: e.target.checked }
                              : item,
                          ),
                        )
                      }
                    />
                    <span>{tr("필수")}</span>
                  </label>
                  <div className="slot-schema-row-actions">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={blocked || index === 0}
                      aria-label={tr("위로 이동")}
                      onClick={() => moveRow(index, -1)}
                    >
                      <ArrowUp size={13} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={blocked || index === draft.length - 1}
                      aria-label={tr("아래로 이동")}
                      onClick={() => moveRow(index, 1)}
                    >
                      <ArrowDown size={13} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      disabled={blocked}
                      aria-label={tr("입력 항목 삭제")}
                      onClick={() =>
                        setDraft((current) =>
                          current.filter((_, i) => i !== index),
                        )
                      }
                    >
                      <Trash2 size={13} />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="slot-schema-empty">
              {tr(
                "아직 공통 입력 규격이 없습니다. 항목을 추가하거나 연결된 그래픽에서 가져오세요.",
              )}
            </p>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={blocked || draft.length >= 20}
            onClick={addRow}
          >
            <Plus size={14} aria-hidden="true" />
            {tr("입력 항목 추가")}
          </Button>
          {error && (
            <p role="alert" className="slot-schema-error">
              {error}
            </p>
          )}
        </div>
        <DialogFooter className="slot-schema-footer">
          <Button
            type="button"
            variant="outline"
            disabled={saving || importing}
            onClick={() => setOpen(false)}
          >
            {tr("취소")}
          </Button>
          <Button
            type="button"
            disabled={blocked || hasEmpty || !changed}
            onClick={async () => {
              setSaving(true);
              setError("");
              try {
                await onSave(normalizeFields(draft));
                setOpen(false);
              } catch (reason) {
                setError(
                  reason instanceof Error
                    ? reason.message
                    : tr("입력 규격을 저장하지 못했습니다."),
                );
              } finally {
                setSaving(false);
              }
            }}
          >
            {saving ? tr("저장 중…") : tr("규격 저장")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
