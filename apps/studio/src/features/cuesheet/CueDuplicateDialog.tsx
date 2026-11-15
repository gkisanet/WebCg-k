import { useRef, useState } from "react";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { tr, useLocale } from "../../i18n";
import { type Cue, newId } from "../program/program-data";
import { useCueEditing } from "./CueEditing";
import { cueBranch } from "./cue-tree";

export function CueDuplicateDialog({
  cue,
  id,
  open,
  onOpenChange,
  onCopied,
}: {
  cue: Cue;
  id: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCopied: (id: string) => void;
}) {
  useLocale();
  const section = cue.sections?.find((item) => item.id === id);
  const entry = cue.entries.find((item) => item.id === id);
  const [title, setTitle] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const submitted = useRef(false);
  const { commit } = useCueEditing();
  const name = title ?? `${section?.title ?? ""} 복사`.slice(0, 160);
  const sectionId = target ?? entry?.sectionId ?? cue.sections?.[0]?.id ?? "";
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="cue-work-dialog"
        onOpenAutoFocus={() => {
          submitted.current = false;
          opener.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          if (submitted.current)
            requestAnimationFrame(() =>
              document.getElementById("cue-work-detail-title")?.focus(),
            );
          else opener.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {section ? tr("섹션 복제") : tr("그래픽 복제")}
          </DialogTitle>
          <DialogDescription>
            {section
              ? tr(
                  "저장된 작업·전달사항과 그래픽 {{value0}}개를 함께 복사합니다.",
                  {
                    value0: cue.entries.filter((item) => item.sectionId === id)
                      .length,
                  },
                )
              : tr(
                  "하위 항목을 포함한 그래픽 {{value0}}개와 저장된 방송 입력을 함께 복사합니다.",
                  { value0: cueBranch(cue.entries, id).length },
                )}
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const copyId = newId();
            const success = section
              ? commit({
                  type: "duplicate-section",
                  id,
                  copyId,
                  title: name,
                  requestId: newId(),
                  entryIds: Object.fromEntries(
                    cue.entries
                      .filter((item) => item.sectionId === id)
                      .map((item) => [item.id, newId()]),
                  ),
                })
              : commit({
                  type: "duplicate-entry",
                  id,
                  copyId,
                  sectionId,
                  entryIds: Object.fromEntries(
                    cueBranch(cue.entries, id).map((e) => [
                      e.id,
                      e.id === id ? copyId : newId(),
                    ]),
                  ),
                });
            if (!success) return;
            submitted.current = true;
            onOpenChange(false);
            onCopied(copyId);
          }}
        >
          {section ? (
            <>
              <label htmlFor="cue-copy-title">{tr("복제할 섹션 이름")}</label>
              <Input
                id="cue-copy-title"
                maxLength={160}
                required
                value={name}
                onChange={(event) => setTitle(event.target.value)}
              />
            </>
          ) : (
            <>
              <label htmlFor="cue-copy-section">{tr("복사할 섹션")}</label>
              <select
                id="cue-copy-section"
                value={sectionId}
                onChange={(event) => setTarget(event.target.value)}
              >
                {cue.sections?.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="submit"
              disabled={section ? !name.trim() : !sectionId}
            >
              {tr("복제하기")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
