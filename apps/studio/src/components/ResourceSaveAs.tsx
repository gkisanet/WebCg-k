import { Copy } from "lucide-react";
import { useId, useRef, useState } from "react";
import { tr, useLocale } from "../i18n";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "./ui/dialog";
import { Input } from "./ui/input";

export type SaveAsRecovery = {
  title: string;
  phase: "check" | "retry";
  busy: boolean;
  error: string;
};

/** The adapter saves a new resource, including the current unsaved document. */
export function ResourceSaveAs({
  title,
  disabled,
  onSave,
  recovery,
  triggerLabel = tr("다른 이름으로 저장"),
  triggerVariant = "outline",
  description,
}: {
  title: string;
  disabled?: boolean;
  onSave: (title: string) => void | Promise<void>;
  recovery?: SaveAsRecovery;
  triggerLabel?: string;
  triggerVariant?: React.ComponentProps<typeof Button>["variant"];
  description?: string;
}) {
  useLocale();
  const id = useId();
  const [open, setOpen] = useState(!!recovery);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const submitting = useRef(false);
  const locked = busy || !!recovery;
  return (
    <Dialog
      open={open || !!recovery}
      onOpenChange={(next) => !locked && setOpen(next)}
    >
      <DialogTrigger asChild>
        <Button
          variant={triggerVariant}
          size={triggerVariant === "quiet" ? "sm" : "default"}
          disabled={disabled && !recovery}
          onClick={() => {
            setName(`${title.trim() || "이름 없는 원본"} 복사본`.slice(0, 160));
            setError("");
            setOpen(true);
          }}
        >
          <Copy size={16} /> {triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        showCloseButton={!locked}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (
            (event.ctrlKey || event.metaKey) &&
            (event.key.toLowerCase() === "s" ||
              (["z", "y"].includes(event.key.toLowerCase()) &&
                !(event.target as HTMLElement).closest(
                  "input,textarea,[contenteditable=true]",
                )))
          )
            event.preventDefault();
        }}
      >
        <form
          className="grid gap-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (
              submitting.current ||
              recovery?.busy ||
              (!recovery && (!name.trim() || disabled))
            )
              return;
            submitting.current = true;
            setBusy(true);
            setError("");
            try {
              await onSave(name.trim());
              setOpen(false);
            } catch (reason) {
              setError(
                reason instanceof Error
                  ? reason.message
                  : "새 원본을 저장하지 못했습니다.",
              );
            } finally {
              submitting.current = false;
              setBusy(false);
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>{triggerLabel}</DialogTitle>
            <DialogDescription>
              {description ??
                tr(
                  "현재 편집 내용을 새 원본으로 저장하고 엽니다. 사본은 내 초안으로 만들며, 기존 원본과 게시 이력은 유지됩니다.",
                )}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <label htmlFor={id}>{tr("새 원본 이름")}</label>
            <Input
              id={id}
              value={recovery?.title ?? name}
              maxLength={160}
              required
              disabled={locked}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          {(error || recovery?.error) && (
            <p role="alert">{recovery?.error || error}</p>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={locked}
              onClick={() => setOpen(false)}
            >
              {tr("취소")}
            </Button>
            <Button
              type="submit"
              disabled={
                busy ||
                recovery?.busy ||
                (!recovery && (!name.trim() || disabled))
              }
            >
              {busy || recovery?.busy
                ? tr("저장 중…")
                : recovery
                  ? recovery.phase === "retry"
                    ? tr("같은 요청 다시 시도")
                    : tr("저장 결과 확인")
                  : tr("새 원본으로 저장")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
