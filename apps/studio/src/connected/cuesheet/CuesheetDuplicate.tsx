import { isCuesheetSection } from "@webcg/contracts";
import { Copy } from "lucide-react";
import { type ReactNode, useState } from "react";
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
import type { CuesheetRecord } from "../../services/api";
import { containingSection } from "./cuesheet-library";
import { cueBranchItems, duplicateCueBranch } from "./cuesheet-operations";

export function CuesheetDuplicate({
  record,
  selected,
  disabled,
  pending,
  save,
  recovery,
}: {
  record: CuesheetRecord;
  selected: string;
  disabled: boolean;
  pending: boolean;
  save: (record: CuesheetRecord, selected: string) => Promise<boolean>;
  recovery: ReactNode;
}) {
  useLocale();
  const item = record.items.find((item) => item.id === selected);
  const [open, setOpen] = useState(false),
    [title, setTitle] = useState<string | null>(null),
    [destination, setDestination] = useState<string | null>(null),
    [error, setError] = useState("");
  if (!item) return null;
  const section = isCuesheetSection(item),
    name = title ?? `${item.title} 복사`.slice(0, 160);
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!pending) setOpen(value);
      }}
    >
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={section ? tr("섹션 복제") : tr("그래픽 복제")}
          title={
            disabled
              ? tr("미저장 입력을 먼저 저장하세요.")
              : section
                ? tr("섹션 복제")
                : tr("그래픽 복제")
          }
          disabled={disabled}
        >
          <Copy size={15} />
        </Button>
      </DialogTrigger>
      <DialogContent className="cue-work-dialog">
        <DialogHeader>
          <DialogTitle>
            {section ? tr("섹션 복제") : tr("그래픽 복제")}
          </DialogTitle>
          <DialogDescription>
            {tr(
              "하위 항목을 포함한 {{value0}}개와 저장된 문구·사진·보정을 독립된 항목으로 복사합니다.",
              { value0: cueBranchItems(record.items, selected).length },
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            setError("");
            try {
              const result = duplicateCueBranch(
                record,
                selected,
                name,
                destination === ""
                  ? null
                  : (destination ?? containingSection(record, selected)),
              );
              if (await save(result.record, result.selected)) {
                setOpen(false);
                setTitle(null);
              }
            } catch (cause) {
              setError(
                cause instanceof Error
                  ? cause.message
                  : "복제할 내용을 확인하세요.",
              );
            }
          }}
        >
          <label htmlFor="cue-branch-copy-name">{tr("복제할 이름")}</label>
          <Input
            id="cue-branch-copy-name"
            value={name}
            maxLength={160}
            required
            disabled={pending}
            onChange={(event) => setTitle(event.target.value)}
          />
          {!section && (
            <label>
              {tr("복사할 섹션")}
              <select
                aria-label={tr("복사할 섹션")}
                value={destination ?? containingSection(record, selected) ?? ""}
                disabled={pending}
                onChange={(event) => setDestination(event.target.value)}
              >
                <option value="">{tr("섹션 밖")}</option>
                {record.items.filter(isCuesheetSection).map((section) => (
                  <option key={section.id} value={section.id}>
                    {section.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {error && <p role="alert">{tr(error)}</p>}
          {recovery}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={pending}
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="submit"
              disabled={disabled || pending || !name.trim()}
            >
              <Copy size={14} />
              {tr("복제하기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
